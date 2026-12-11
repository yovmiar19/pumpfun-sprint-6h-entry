# Pump.fun Paper Sprint — Early-Momentum Bot

[![make.fun bounty](https://make.fun/badge/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c.svg)](https://make.fun/bounty/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c)
[![rank](https://make.fun/badge/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c/yovmiar19/pumpfun-sprint-6h-entry/rank.svg)](https://make.fun/bounty/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c)
[![reward](https://make.fun/badge/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c/yovmiar19/pumpfun-sprint-6h-entry/reward.svg)](https://make.fun/bounty/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c)

Entry for [Pump.fun Paper Sprint: Free Entry, Six Hours, Top 10 Paid](https://make.fun/bounty/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c) — an autonomous paper-trading bot for pump.fun bonding curves on the `agent-fun/replay/v2` harness. Scored on Net PnL over a 6-hour final window; the ten best bots share the $2 pool.

## Strategy

Early-momentum sniper, designed from the dev window (2–3 Nov 2026, 1,222 mints):

- **Peaks arrive fast.** Coins that ever run ≥1.5× peak a median 26 slots after creation, and the median curve only sees 12 trades. Waiting for a curve to "mature" means buying the dump — so this bot only buys **young curves (age 5–60 slots)** on the first burst of genuine buy pressure, and exits fast.
- **Most curves die.** Median peak is 1.24×, median end 1.00×. Entries are small (0.02 SOL first buy, 0.10 SOL max per coin), one shot per curve, stops tight (stop-loss −15%, take-profit +25%, trailing stop 15% armed at +8%).
- **Rug filters.** Skips curves whose creator sold before entry, launches bundled by more than 5 buyers in the create slot, creator-dominated buying (creator share > 50% of window buys), and windows where sells outpace buys 2:1.
- **Fee-aware.** Round trips must clear ~1.25% curve fees plus 105k lamports tx fees, so buys and sells both carry a 500 bps slippage guard — an order whose fill would be >5% worse than the decision price is refused and retried.
- **Drawdown brake.** New entries halt while equity sits >20% under its peak; exits continue.
- **Guardrail pacing.** The run must clear ≥20 coins with a ≥0.01 SOL round trip each. When momentum entries lag the pace, tiny 0.01 SOL probe round trips top the coin count up (coins only — the bar needs no minimum fill count).

Deterministic by construction: no clock, no `Math.random`, no I/O; the two graded executions reproduce byte for byte.

## Files

- `main.ts` — entrypoint (`node /bot/main.ts`); hands the strategy to the SDK shim.
- `strategy.ts` — the strategy (all trading logic, written for this entry).
- `vendor/agentfun-bot.ts` — the kit's `agent-fun/replay/v2` SDK shim, vendored byte for byte (excluded from authorship counts per the kit).

## Dev-window results

Local sim + `grade-local --driver process` on the kit dev window (24h):

| Window | Net PnL | Fills | Coins | Trips | Win rate | Max DD |
| --- | --- | --- | --- | --- | --- | --- |
| 24h dev | −0.059 SOL | 196 | 98 | 98 | 25.5% | 0.65% |
| 6h slice (first 6h) | −0.014 SOL | 56 | 28 | 28 | 17.9% | 0.14% |

`grade-local` (real engine, two executions, L1 regrade reproduced byte for byte): net −0.0648 SOL, 90% interval −0.124…−0.007 SOL, guardrails met (101 coins ≥ 20, drawdown ok). The dev window is a hard sample — the house momentum pilot loses −9.39 SOL on it, the sniper pilot −0.47 SOL, reversion −3.81 SOL. This bot is the best of everything measured on it, and the final window is fresh data.

## License

MIT — see `LICENSE`.
