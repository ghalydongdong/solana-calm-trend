// Original strategy: calm-trend rotation with a cash brake (hourly bars, long only).
// Rank by 12-bar return divided by mean absolute hourly move (return per unit of
// jiggle), keep only symbols whose 12-bar trend is positive and whose last 6 bars
// are not collapsing (> -2.5%), hold the top 3 at 24% of equity each (~28% cash
// brake vs fully-invested buy-and-hold), rebalance every 8 bars, per-position
// -7% stop / +20% take checked every bar. Sells never fund same-reply buys.
// Trade-count guard: if fewer than 8 orders have been sent by first-trade+36 and
// again by +58, sell all and re-enter next bar (guardrail insurance, rarely used).
// Deterministic: no clock, no randomness, ties break by symbol order.
import { BPS, runBars, type BarsState, type BuyInput, type OrderInput } from './vendor/makefun-bars.ts';

const LOOKBACK = 12, RECENT = 6, TOP_N = 3, REBALANCE_EVERY = 8;
const TARGET_WEIGHT_BPS = 2400n, STOP_BPS = -700n, TAKE_BPS = 2000n;
const MIN_RECENT_BPS = -250n;
const BUY_SLIP = 300, SELL_SLIP = 300, STOP_SLIP = 1000;

const history = new Map<string, (bigint | null)[]>();
let nextRebalance: number | null = null;
let entering: string[] | null = null;
let ordersSent = 0;
let firstTradeSeq: number | null = null;
const refreshed = new Set<number>();

function retBps(closes: (bigint | null)[], back: number): bigint | null {
  const now = closes[closes.length - 1], then = closes[closes.length - 1 - back];
  if (now === null || now === undefined || then === null || then === undefined || then <= 0n) return null;
  return (now * BPS) / then - BPS;
}
// Mean absolute hourly move in bps over the lookback (volatility proxy, integer math).
function jiggleBps(closes: (bigint | null)[]): bigint | null {
  let sum = 0n, n = 0n;
  for (let i = closes.length - LOOKBACK; i < closes.length; i++) {
    const a = closes[i - 1], b = closes[i];
    if (a === null || a === undefined || b === null || b === undefined || a <= 0n) return null;
    const diff = b > a ? b - a : a - b;
    sum += (diff * BPS) / a; n += 1n;
  }
  return n === 0n ? null : sum / n;
}
function target(state: BarsState): string[] {
  const scored: { score: bigint; symbol: string }[] = [];
  for (const { symbol } of state.hello.symbols) {
    const closes = history.get(symbol)!;
    if (closes.length <= LOOKBACK) continue;
    const r = retBps(closes, LOOKBACK), recent = retBps(closes, RECENT), jig = jiggleBps(closes);
    if (r === null || recent === null || jig === null || jig <= 0n) continue;
    if (r <= 0n || recent <= MIN_RECENT_BPS || state.close(symbol) === null) continue;
    scored.push({ score: (r * 1000n) / jig, symbol });
  }
  scored.sort((a, b) => (a.score === b.score ? (a.symbol < b.symbol ? -1 : 1) : a.score > b.score ? -1 : 1));
  return scored.slice(0, TOP_N).map((x) => x.symbol);
}
function buys(state: BarsState, symbols: readonly string[]): BuyInput[] {
  const room = Math.min(TOP_N, state.hello.caps.max_open_positions) - state.positions.size;
  const coming = symbols.filter((s) => !state.positions.has(s) && state.close(s) !== null).slice(0, Math.max(room, 0));
  if (coming.length === 0) return [];
  const want = (state.equity * TARGET_WEIGHT_BPS) / BPS;
  const cashEach = state.cash / BigInt(coming.length);
  const orders: BuyInput[] = [];
  for (const symbol of coming) {
    let size = want < cashEach ? want : cashEach;
    const roomW = state.weightRoom(symbol);
    if (size > roomW) size = roomW;
    if (size < BigInt(state.hello.fees.min_notional_quote_units)) continue;
    orders.push({ side: 'buy', symbol, notional_quote_units: size, max_slippage_bps: BUY_SLIP });
  }
  ordersSent += orders.length;
  return orders;
}
function sellAll(state: BarsState, symbols: readonly string[], slip: number): OrderInput[] {
  const orders: OrderInput[] = symbols
    .filter((s) => state.positions.has(s))
    .map((s) => ({ side: 'sell' as const, symbol: s, qty: state.positions.get(s)!.qty, max_slippage_bps: slip }));
  ordersSent += orders.length;
  return orders;
}

await runBars({
  onBatch(state, batch) {
    for (const { symbol } of state.hello.symbols) {
      const closes = history.get(symbol) ?? [];
      closes.push(state.close(symbol));
      history.set(symbol, closes);
    }
    if (state.warmingUp) return [];
    const limit = state.hello.caps.max_orders_per_bar;
    const seq = batch.seq;
    if (firstTradeSeq === null && ordersSent > 0) firstTradeSeq = seq;

    // Per-position stop / take, every bar.
    const exits: string[] = [];
    for (const [symbol, hold] of state.positions) {
      if (hold.cost <= 0n) continue;
      const gain = (state.value(symbol, hold.qty) * BPS) / hold.cost - BPS;
      if (gain <= STOP_BPS || gain >= TAKE_BPS) exits.push(symbol);
    }
    if (exits.length > 0) { entering = null; return sellAll(state, exits.sort(), STOP_SLIP).slice(0, limit); }

    if (entering !== null) {
      const want = entering; entering = null;
      return buys(state, want).slice(0, limit);
    }
    // Minimum-trade guardrail insurance.
    if (firstTradeSeq !== null && state.positions.size > 0 && ordersSent < 8) {
      for (const at of [36, 58]) {
        if (seq - firstTradeSeq >= at && !refreshed.has(at)) {
          refreshed.add(at);
          entering = target(state);
          return sellAll(state, [...state.positions.keys()].sort(), SELL_SLIP).slice(0, limit);
        }
      }
    }
    if (nextRebalance === null) nextRebalance = seq;
    if (seq < nextRebalance) return [];
    nextRebalance = seq + REBALANCE_EVERY;
    const want = target(state);
    const leaving = [...state.positions.keys()].filter((s) => !want.includes(s)).sort();
    if (leaving.length > 0) { entering = want; return sellAll(state, leaving, SELL_SLIP).slice(0, limit); }
    return buys(state, want).slice(0, limit);
  },
});
