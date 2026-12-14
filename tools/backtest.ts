// Offline backtest of the shipped parameters on the kit dev window.
//   node tools/backtest.ts <kit dir> ['{"earlyStake":0.1}'] [--trips]
// Prints full-24h and four 6h-quarter results with the local engine port (tools/sim.ts);
// the grader's own engine is what scores. Quarters use a fresh universe each, like the final.
import { loadDataset, makeHello, phaseSeed, simulate, type Dataset } from './sim.ts';
import { createStrategy, DEFAULT_PARAMS, type Params } from '../strategy.ts';

const kit = process.argv[2];
if (kit === undefined) { console.error('usage: node tools/backtest.ts <kit dir> [params json] [--trips]'); process.exit(2); }
const overrides = process.argv[3]?.startsWith('{') ? JSON.parse(process.argv[3]) : {};
const params: Params = { ...DEFAULT_PARAMS, ...overrides };
const ds = loadDataset(kit);
const hello = makeHello(phaseSeed('pilot-pumpfun-replay', 'dev', ds.sha256));
const sol = (x: bigint) => (Number(x) / 1e9).toFixed(6);

function quarter(q: number): Dataset {
  const t0 = ds.events[0].block_time + q * 6 * 3600;
  const t1 = t0 + 6 * 3600;
  const created = new Set<string>();
  for (const e of ds.events) if (e.event === 'CreateEvent' && e.block_time >= t0 && e.block_time < t1) created.add(e.mint);
  const batches: Dataset['batches'] = [];
  for (const b of ds.batches) {
    const evs = b.events.filter((e: any) => created.has(e.mint) && e.block_time >= t0 && e.block_time < t1);
    if (evs.length) batches.push({ slot: b.slot, events: evs });
  }
  return { sha256: ds.sha256, events: batches.flatMap((b) => b.events), endSlot: batches.length ? batches[batches.length - 1]!.slot : 0, batches };
}

for (let q = 0; q < 4; q++) {
  const r = simulate(quarter(q), hello, createStrategy(params));
  console.log(`quarter ${q}: net ${sol(r.netPnl)} SOL fills ${r.fills} coins ${r.mints} trips ${r.trips.length} wins ${r.trips.filter((t) => t.pnl > 0n).length} dd ${r.maxDrawdown.toFixed(4)} rejected ${r.rejected} failed ${r.failed}`);
}
const r = simulate(ds, hello, createStrategy(params));
console.log(`full 24h: net ${sol(r.netPnl)} SOL fills ${r.fills} coins ${r.mints} trips ${r.trips.length} wins ${r.trips.filter((t) => t.pnl > 0n).length} dd ${r.maxDrawdown.toFixed(4)} rejected ${r.rejected} ${JSON.stringify(r.rejectReasons)} failed ${r.failed}`);
const sorted = [...r.perMint.values()].sort((a, b) => (b > a ? 1 : -1));
console.log(`best coin ${sol(sorted[0] ?? 0n)} SOL, top3 ${sol(sorted.slice(0, 3).reduce((a, b) => a + b, 0n))} SOL, net without top3 ${sol(r.netPnl - sorted.slice(0, 3).reduce((a, b) => a + b, 0n))} SOL`);
const noFail = simulate(ds, hello, createStrategy(params), { failKey: null });
const twoX = simulate(ds, hello, createStrategy(params), { feeMultiplier: 2n });
console.log(`without failed txs ${sol(noFail.netPnl)} SOL, at 2x fees ${sol(twoX.netPnl)} SOL`);
if (process.argv.includes('--trips')) for (const t of r.trips) console.log(t.mint, t.open, t.close - t.open, sol(t.pnl));
