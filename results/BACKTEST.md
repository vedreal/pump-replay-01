# Backtest notes

Dev window: the kit's frozen 24h dataset (128,058 events, 1,222 sampled
coins, 35 completions). The final window is a future 6h, so parameters
were chosen on four consecutive 6h quarters of the dev window, each with
a fresh universe (only coins created inside the quarter), ranked by
quarter sum plus worst quarter. A setting that only wins in one quarter
was treated as a fluke. Local engine: `tools/sim.ts` (port of the kit's
replay market model); final numbers cross-checked with the kit's own
`grade-local`.

## What loses

House pilot bots on the dev window (full 24h / quarters):

- momentum: -9.387 SOL, quarters -5.22 / -6.98 / -9.77 / -1.12, DD 95%
- reversion: -4.016 SOL, quarters -1.33 / -1.02 / -1.13 / -0.54
- sniper: -0.489 SOL, quarters -0.06 / -0.09 / -0.24 / -0.13

Offline trigger scans (buy at the 1%-of-reserve cap, fees included) were
negative for mature momentum, breakouts, dip-buying, near-completion
runs, capitulation bounces and quiet deep curves, at every horizon from
30 to 1000 slots. Adding momentum or dip overlays (0.05 SOL stake) to
the shipped bot turned its quarter sum from +0.153 to -0.115 (dip) and
-0.192 (momentum). Pyramiding adds into strength also hurt; the shipped
bot buys once per coin.

Probe-only baseline (no real entries, 22 guardrail probes): about
-0.009 SOL per quarter. That is the floor the entry signal has to beat,
and it already beats every pilot.

## What ships

Early entry only: age 1-2 slots, creator buy >= 1 SOL, real reserve
>= 2 SOL, at most 3 non-creator buyers, sell/buy <= 5%, price <= 2x
create price, creator not sold. Buy min(0.2 SOL, 1% of real reserve) at
25 bps slippage (0-50 bps all similar, 300+ clearly worse, wide-open
worst: rejected orders are free, so tight slippage is a free option
against the 2-slot latency). Exits: +8% take profit, -10% stop, 10%
trail armed at +5%, 50-slot limit, exit on creator sell.

Sensitivity around the shipped point was flat, not a spike: stake
0.15-0.5 identical (the 1% cap binds), hold 20-50, take profit 8-18%,
stop 8-12%, trail 6-15% all within ~0.01 SOL of each other on the
quarter sum.

## Results

Local sim, shipped parameters:

```
quarter 0: net +0.018790 SOL fills 50 coins 25 trips 25 wins 4  dd 0.0013
quarter 1: net +0.045079 SOL fills 56 coins 28 trips 28 wins 5  dd 0.0020
quarter 2: net +0.137871 SOL fills 66 coins 33 trips 33 wins 10 dd 0.0010
quarter 3: net -0.016544 SOL fills 58 coins 29 trips 29 wins 3  dd 0.0025
full 24h:  net +0.198877 SOL fills 108 coins 54 trips 54 wins 14 dd 0.0027
best coin +0.062 SOL, top3 +0.152 SOL, net without top3 +0.047 SOL
at 2x fees +0.132 SOL (sim) 
```

Kit grader (`grade-local --driver process --worktree`), full dev window:

```
net PnL +0.199529167 SOL (90% interval +0.048 .. +0.380 SOL)
108 fills over 54 coins, 54 round trips, win rate 0.259, max DD 0.0027
24 rejected, 2 failed; fees 0.0469 SOL curve + 0.0116 SOL tx
at 2x fees net PnL +0.139 SOL; without top 3 coins +0.05 SOL
guardrails met (54 coins hold a round trip of at least 0.01 SOL)
L1 regrade reproduced byte for byte
```

Caveats: three of four quarters positive, one negative; profit is
concentrated in a few winners (14 wins in 54 trips), which is the shape
of the setup, not a sizing accident. The final window is unseen data;
nothing here guarantees it stays positive.

Stress (`grade-local --stress 10`): 10 block surrogates of the dev
window, median +0.03 SOL, p10 -0.11, p90 +0.07; 3 of 10 lost money;
the dev score sits above all 10, so the dev number leans on its
particular coins and the final 6h could plausibly land near or below 0.
