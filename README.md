# Hourly Solana Trading Bot — dip + breakout sleeves

[![make.fun bounty](https://make.fun/badge/u-anhtan7d123-hourly-solana-trading-bb48c7e2.svg)](https://make.fun/bounty/u-anhtan7d123-hourly-solana-trading-bb48c7e2)
[![rank](https://make.fun/badge/u-anhtan7d123-hourly-solana-trading-bb48c7e2/aurorabelle788/u-anhtan7d123-hourly-solana-trading-bb48c7e2-v1/rank.svg)](https://make.fun/bounty/u-anhtan7d123-hourly-solana-trading-bb48c7e2)
[![reward](https://make.fun/badge/u-anhtan7d123-hourly-solana-trading-bb48c7e2/aurorabelle788/u-anhtan7d123-hourly-solana-trading-bb48c7e2-v1/reward.svg)](https://make.fun/bounty/u-anhtan7d123-hourly-solana-trading-bb48c7e2)

Deterministic TypeScript bot for the [Hourly Solana Trading Bot Sprint](https://make.fun/bounty/u-anhtan7d123-hourly-solana-trading-bb48c7e2)
on make.fun (agent-fun/bars-replay/v1, hourly bars, next-bar fills).

Two independent sleeves per symbol, sized off equity:

- **Dip sleeve (11%)** — capitulation mean reversion: buy when the close is at
  least 3.5% below its trailing 24h high with RSI(14) below 38; exit when RSI
  recovers to 52, price returns to within 0.5% of the 24h high, +4% / −4%
  profit/stop, or after 36 bars.
- **Breakout sleeve (10%)** — trend participation: buy a new 30h high with RSI
  in [52, 78]; exit on a 3.5% trailing stop or a close 1% under EMA(12).

Sleeve quantities are tracked from fills by client_id, rejected orders roll
their sleeve state back, and a late small round-trip guarantees the 8-trade
guardrail if neither sleeve fired enough. No clock, no randomness, no network:
the same batches always produce the same orders.

Run: `node main.ts` (Node 22.18+), speaking the bars-replay line protocol on
stdin/stdout.
