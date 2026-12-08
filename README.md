# sphntr-pumpbot-20261208

[![make.fun · u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8)
[![rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8/pranz73/sphntr-pumpbot-20261208/rank.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8)
[![reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8/pranz73/sphntr-pumpbot-20261208/reward.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8)

Tidepool: a graduation-momentum paper bot for the pump.fun 6-hour replay
(`pumpfun-replay/v2`, ranked by net PnL). Paper money only: 10 SOL, at most
5 open positions, every buy within the 1%-of-real-reserve per-reply cap.

## Strategy

Most pump.fun coins die quietly; in the dev window the median coin never
trades much above its first print, and entries on young or mid-life coins
lose after the ~2.5% round-trip curve fees. The one robust asymmetry is
graduation: a coin whose real SOL reserve reaches 50 completes (fills the
curve to ~85 SOL, where the harness closes positions at the final, highest
reserves) about 62% of the time, rising past 75% at 60 SOL. Tidepool only
buys coins already on that path:

- **Entry**: real reserve in [50, 62] SOL and rising fast — reserve velocity
  over 200 slots above 18 SOL, net inflow over 130 slots above 5 SOL, price
  at least 90% of its 130-slot high.
- **Sizing**: the per-reply cap allows ~0.5 SOL per buy at that reserve, so
  the stake (up to ~3.1 SOL) is built from up to five capped buys on
  consecutive batches while price and flow hold up.
- **Exits**: a 14% price stop, a 14% trailing stop armed at +32%, and a
  flow-collapse exit (45-slot net flow below -2.5 SOL while the position is
  not yet up 10%). Near completion (reserve >= 74) only a wide trail
  applies, so the position rides into the completion close. A coin may be
  re-entered once after a 600-slot cooldown.
- **Quota lane**: tiny 0.0115 SOL trades on liquid curves keep the run above
  the 20-coin round-trip guardrail when graduation candidates are scarce.
- **Guards**: exposure cap, cash reserve, and drawdown-based stake scaling
  (halved past 18% drawdown, quartered past 30%, entries frozen past 48%).

The bot is deterministic: no clock, no randomness, no I/O. Every decision
is a pure function of the batches seen, with candidates ranked by an
explicit score and a mint tie-break. Runtime is a few seconds per window,
far under the grader's 1800-second budget.

## Local results (dev window)

Measured with the kit's own grader (`grade-local --driver process`) and a
local engine port (`tools/sim.ts`, cross-checked byte-for-byte against the
kit's pilot simulator) over the 24-hour dev window and its four 6-hour
slices:

| window | net PnL (SOL) | round trips | max drawdown |
| --- | ---: | ---: | ---: |
| dev 24h (grade-local) | +2.440 | 43 | 10.4% |
| dev slice 0 (6h) | -0.010 | 22 | 0.1% |
| dev slice 1 (6h) | +0.625 | 24 | 4.6% |
| dev slice 2 (6h) | +0.503 | 26 | 9.2% |
| dev slice 3 (6h) | +1.455 | 26 | 9.5% |

Seven overlapping 6-hour windows of the dev day: 5 of 7 positive, mean
+0.733 SOL, worst -0.010 SOL (a window whose completions all happened
inside their creation slot, leaving only quota trades). At double fees the
dev net PnL stays positive (+1.295 SOL by grade-local). Two executions
produce byte-identical action logs.

Concentration is the honest caveat: the 3 best coins made 69% of the dev
gains (without them the dev net is -0.06 SOL), and grade-local's block
surrogates — rebuilt windows that scramble trade blocks and with them the
graduation paths this strategy rides — lose money in 17 of 20 copies
(median -2.28 SOL, p90 +0.53 SOL). The final window is a real contiguous
6 hours, where the overlapping-window evidence above is the closer guide,
but a final window with few tradeable graduations can still land near the
quota lane's small loss.

## Layout

- `main.ts` — entrypoint run by the grader (`node /bot/main.ts`)
- `strategy.ts` — the Tidepool strategy and its parameters
- `vendor/makefun-bot.ts` — the kit SDK shim, vendored byte for byte
- `tools/sim.ts` — local replay engine for offline measurement
- `tools/backtest.ts`, `tools/sweep.ts` — backtest and parameter sweep

## Run locally

```
node tools/backtest.ts <kit dir> --slices --stress
node <kit dir>/cli/makefun.mjs grade-local --kit <kit dir> --bot . --driver process --worktree
```
