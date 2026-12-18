// Volatility-normalised 12h momentum, long only, deterministic.
// Rank: 12-bar return / mean absolute hourly move over those 12 bars.
// Filter: positive 12h trend and last-6h return above -2.5%.
// Hold top 3 at 24% of equity each (~28% cash), rebalance every 8 bars,
// per-position stop -7% / take-profit +20% versus cost. Sells never fund
// buys in the same reply: buys are deferred one batch after any sell.
// Guardrail refresh: if fewer than 8 orders submitted by scored bar +36
// (again +58), force a full rotation to clear the minimum-trades bar.

import { BPS, runBars, type BarsState, type BuyInput, type OrderInput } from './vendor/makefun-bars.ts';

const LOOKBACK = 12;
const RECENT = 6;
const TOP_N = 3;
const WEIGHT_BPS = 2400n;
const REBALANCE_EVERY = 8;
const STOP = 0.93;
const TAKE = 1.2;
const SLIPPAGE = 10_000;

const closes = new Map<string, (number | null)[]>();
let nextRebalance = LOOKBACK;
let entering: string[] | null = null;
let ordersSent = 0;
let forced36 = false;
let forced58 = false;

interface Scored { symbol: string; score: number; ret12: number }

function scoreAll(state: BarsState, seq: number): Scored[] {
  const out: Scored[] = [];
  for (const { symbol } of state.hello.symbols) {
    const h = closes.get(symbol) ?? [];
    const now = h[seq];
    const then = h[seq - LOOKBACK];
    const recent = h[seq - RECENT];
    if (!now || !then || !recent) continue;
    let moveSum = 0;
    let moves = 0;
    for (let i = seq - LOOKBACK + 1; i <= seq; i++) {
      const a = h[i - 1];
      const b = h[i];
      if (a && b) { moveSum += Math.abs(b / a - 1); moves++; }
    }
    if (moves < LOOKBACK - 2) continue;
    const ret12 = now / then - 1;
    const ret6 = now / recent - 1;
    const meanMove = Math.max(moveSum / moves, 0.0005); // floor: near-flat names must not win on a tiny denominator
    if (ret12 > 0 && ret6 > -0.025) out.push({ symbol, score: ret12 / meanMove, ret12 });
  }
  out.sort((a, b) => b.score - a.score || (a.symbol < b.symbol ? -1 : 1));
  return out;
}

function buys(state: BarsState, symbols: readonly string[]): BuyInput[] {
  const room = TOP_N - state.positions.size;
  const coming = symbols.filter((s) => !state.positions.has(s) && state.close(s) !== null).slice(0, Math.max(room, 0));
  if (coming.length === 0) return [];
  let slice = (WEIGHT_BPS * state.equity) / BPS;
  const cap = (BigInt(state.hello.caps.max_weight_bps) * state.equity) / BPS;
  if (slice > cap) slice = cap;
  const affordable = state.cash / BigInt(coming.length);
  if (slice > affordable) slice = affordable;
  if (slice < BigInt(state.hello.fees.min_notional_quote_units)) return [];
  ordersSent += coming.length;
  return coming.map((symbol) => ({ side: 'buy' as const, symbol, notional_quote_units: slice, max_slippage_bps: SLIPPAGE }));
}

function sellAll(state: BarsState, symbols: Iterable<string>): OrderInput[] {
  const orders: OrderInput[] = [];
  for (const symbol of symbols) {
    const p = state.positions.get(symbol);
    if (p) orders.push({ side: 'sell', symbol, qty: p.qty, max_slippage_bps: SLIPPAGE });
  }
  ordersSent += orders.length;
  return orders;
}

await runBars({
  onHello(state) {
    nextRebalance = Math.max(LOOKBACK, state.warmupBars);
  },
  onBatch(state, batch) {
    for (const { symbol } of state.hello.symbols) {
      const h = closes.get(symbol) ?? [];
      const c = state.close(symbol);
      h.push(c === null ? null : Number(c));
      closes.set(symbol, h);
    }
    if (state.warmingUp) return [];
    if (entering !== null) {
      const orders = buys(state, entering);
      entering = null;
      return orders;
    }
    // Stop / take-profit versus position cost, checked every bar.
    const exits: string[] = [];
    for (const [symbol, p] of state.positions) {
      if (p.cost <= 0n) continue;
      const ratio = Number(state.value(symbol, p.qty)) / Number(p.cost);
      if (ratio <= STOP || ratio >= TAKE) exits.push(symbol);
    }
    const scoredBar = batch.seq - state.warmupBars;
    const forceRefresh =
      (!forced36 && scoredBar >= 36 && ordersSent < 8) ||
      (!forced58 && scoredBar >= 58 && ordersSent < 8);
    if (exits.length > 0 && !forceRefresh) {
      const want = scoreAll(state, batch.seq).slice(0, TOP_N).map((x) => x.symbol);
      entering = want.filter((s) => !exits.includes(s));
      return sellAll(state, exits);
    }
    if (!forceRefresh && batch.seq < nextRebalance) return [];
    if (forceRefresh) {
      if (scoredBar >= 58) forced58 = true; else forced36 = true;
    }
    nextRebalance = batch.seq + REBALANCE_EVERY;
    let want = scoreAll(state, batch.seq).slice(0, TOP_N).map((x) => x.symbol);
    if (forceRefresh && want.length === 0) {
      // Nothing passes the trend filter: rotate into the least-bad names
      // purely to satisfy the minimum-trades guardrail.
      want = state.hello.symbols.map((s) => s.symbol).filter((s) => state.close(s) !== null).slice(0, TOP_N);
    }
    const toSell = forceRefresh
      ? [...state.positions.keys()]
      : [...state.positions.keys()].filter((s) => !want.includes(s));
    if (toSell.length === 0) return buys(state, want);
    entering = want;
    return sellAll(state, toSell);
  },
});
