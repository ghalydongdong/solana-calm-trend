# Solana Calm Trend

[![make.fun](https://make.fun/badge/u-tidy-panda-57-1115-free-solana-e325f39e.svg)](https://make.fun/bounty/u-tidy-panda-57-1115-free-solana-e325f39e?utm_source=github&utm_medium=readme&utm_campaign=u-tidy-panda-57-1115-free-solana-e325f39e)
[![rank](https://make.fun/badge/u-tidy-panda-57-1115-free-solana-e325f39e/ghalydongdong/solana-calm-trend/rank.svg)](https://make.fun/bounty/u-tidy-panda-57-1115-free-solana-e325f39e/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-tidy-panda-57-1115-free-solana-e325f39e)
[![reward](https://make.fun/badge/u-tidy-panda-57-1115-free-solana-e325f39e/ghalydongdong/solana-calm-trend/reward.svg)](https://make.fun/bounty/u-tidy-panda-57-1115-free-solana-e325f39e?utm_source=github&utm_medium=readme&utm_campaign=u-tidy-panda-57-1115-free-solana-e325f39e)

An original hourly Solana strategy: calm-trend rotation with a cash brake.
It ranks symbols by 12-hour return per unit of hourly volatility, holds only positive trends, and rebalances every 8 bars.
Positions target 24 percent of equity each, with a 7 percent stop and 20 percent take-profit per position.
If too few trades have fired late in the window, it refreshes once so the minimum-trade guardrail is met.
Deterministic integer-style comparisons, long only, no network, no randomness.
Run with the make.fun bars harness: `node main.ts`.
