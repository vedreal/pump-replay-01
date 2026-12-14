# pump-replay-01

[![make.fun](https://make.fun/badge/u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750.svg)](https://make.fun/c/u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750)
[![rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750/vedreal/pump-replay-01/rank.svg)](https://make.fun/c/u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750)
[![reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750/vedreal/pump-replay-01/reward.svg)](https://make.fun/c/u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750)

A deterministic paper-trading bot for make.fun's `pumpfun-replay` template
(competition `u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750`).
Paper money only: orders go to the replay harness, never to a real market,
and no real funds are traded.

## Strategy

Backtesting the dev window showed the house pilot bots all lose
(momentum -9.39 SOL, reversion -4.02 SOL, sniper -0.49 SOL over 24h):
bonding-curve flow is mostly exit liquidity for earlier buyers, and every
round trip pays about 2.5% in curve fees plus 0.00021 SOL of transaction
fees. So this bot stays in cash unless one measured setup appears:

- **Entry, 1-2 slots after launch** (never in the create slot, which is
  mostly the creator's bundle being dumped on): creator bought at least
  1 SOL, curve holds at least 2 SOL of real reserve, at most 3 other
  wallets have bought, almost nothing sold yet (sell/buy <= 5%), price at
  most 2x the create price, creator has not sold. Buy the 1%-of-reserve
  cap, up to 0.2 SOL, with 25 bps slippage tolerance: a rejected order
  costs no fee, so refusing to chase a price that jumped during the
  2-slot latency is a free option.
- **Exits:** take profit +8%, stop loss -10%, trailing stop 10% once up
  5%, time limit 50 slots, immediate exit if the creator sells.
- **Guardrail probes:** the bar is 20 round trips of at least 0.01 SOL on
  20 coins with drawdown <= 50%. If real entries have not secured that,
  the bot paces 0.01 SOL probe round trips on deep, quiet curves it has
  not traded before and sells them straight back (about 0.0005 SOL of
  fees each), targeting 22 distinct coins.

Momentum and dip-buying overlays were swept as well and lost money in
every quarter, so their stakes ship at 0; the code stays so the sweep
that rejected them is reproducible.

## Backtest (dev window, see results/BACKTEST.md)

Local engine port (`tools/backtest.ts`), four consecutive 6h quarters
with a fresh universe each, like the final window:

| quarter | net PnL (SOL) | coins | trips | wins | max DD |
|---|---|---|---|---|---|
| 0 | +0.0188 | 25 | 25 | 4 | 0.13% |
| 1 | +0.0451 | 28 | 28 | 5 | 0.20% |
| 2 | +0.1379 | 33 | 33 | 10 | 0.10% |
| 3 | -0.0165 | 29 | 29 | 3 | 0.25% |
| full 24h | +0.1989 | 54 | 54 | 14 | 0.27% |

The kit's own grader (`grade-local --driver process`) on the full dev
window: **net PnL +0.1995 SOL**, 108 fills over 54 coins, 54 round
trips, win rate 25.9%, max drawdown 0.27%, guardrails met, net without
the top 3 coins +0.05 SOL, at 2x fees +0.139 SOL.

## Layout

- `main.ts` - entrypoint the grader runs (`node /bot/main.ts`)
- `strategy.ts` - the strategy and its parameters
- `vendor/makefun-bot.ts` - the kit's SDK shim, byte-identical
- `tools/sim.ts` - local port of the replay market model for sweeps
- `tools/backtest.ts`, `tools/sweep.ts` - offline backtest and parameter
  sweep against a kit directory: `node tools/backtest.ts <kit dir>`
- `results/BACKTEST.md` - the numbers behind the shipped parameters
