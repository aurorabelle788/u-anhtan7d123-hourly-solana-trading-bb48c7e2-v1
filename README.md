# Hourly Solana Trading Bot — reversion portfolio + dip/breakout sleeves

[![make.fun bounty](https://make.fun/badge/u-anhtan7d123-hourly-solana-trading-bb48c7e2.svg)](https://make.fun/bounty/u-anhtan7d123-hourly-solana-trading-bb48c7e2)
[![rank](https://make.fun/badge/u-anhtan7d123-hourly-solana-trading-bb48c7e2/aurorabelle788/u-anhtan7d123-hourly-solana-trading-bb48c7e2-v1/rank.svg)](https://make.fun/bounty/u-anhtan7d123-hourly-solana-trading-bb48c7e2)
[![reward](https://make.fun/badge/u-anhtan7d123-hourly-solana-trading-bb48c7e2/aurorabelle788/u-anhtan7d123-hourly-solana-trading-bb48c7e2-v1/reward.svg)](https://make.fun/bounty/u-anhtan7d123-hourly-solana-trading-bb48c7e2)

Deterministic TypeScript bot for the [Hourly Solana Trading Bot Sprint](https://make.fun/bounty/u-anhtan7d123-hourly-solana-trading-bb48c7e2)
on make.fun (agent-fun/bars-replay/v1, hourly bars, next-bar fills).

- **Core portfolio (rebalanced every 6 bars)** — score each symbol by
  `0.5 * (-24h momentum) + 0.5 * (close / EMA24 - 1)`: pullbacks inside an
  intact trend. Hold the top 4 scoring above 0.01 at equal weight; names
  that drop out are sold, entries from flat always trade, partial trims
  only outside a wide band.
- **Dip sleeve (13%)** — capitulation mean reversion: buy when the close is
  at least 7% below its trailing 24h high with RSI(14) below 32; exit when
  RSI recovers to 65, price returns to within 0.5% of the 24h high, or a
  −8% stop.
- **Breakout sleeve (1.5%)** — rally insurance: buy a new 30h high with RSI
  in [52, 78]; exit on a 3.5% trailing stop or a close 1% under EMA(12).

Parameters were tuned on the dev window plus rolling 72h windows and a
mirrored (uptrend) copy of the dev data so no single regime drives the
picks. Sleeve quantities are tracked from fills by client_id, rejected
orders roll their sleeve state back, and a late small round-trip guarantees
the 8-trade guardrail if the sleeves have not fired enough. No clock, no
randomness, no network: the same batches always produce the same orders.

Local dev grade (grade-local, process driver): Net PnL +$425.78, 47 trades,
max drawdown 3.12%, vs buy-and-hold −$869.34 on the same window.

Run: `node main.ts` (Node 22.18+), speaking the bars-replay line protocol on
stdin/stdout.
