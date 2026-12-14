// Offline sweep: node tools/sweep.ts <kit dir> '<grid json>' [--base '<json>'] [--top N] [--full]
// Each combo runs on four consecutive 6h quarters of the dev window (fresh universe per
// quarter, like the final) and is ranked by sum + worst quarter, so a setting that only
// wins in one quarter does not top the list. --full also runs the whole 24h dev window.
import { loadDataset, makeHello, phaseSeed, simulate, type Dataset } from './sim.ts';
import { createStrategy, DEFAULT_PARAMS, type Params } from '../strategy.ts';

const kit = process.argv[2]!;
const grid: Record<string, unknown[]> = JSON.parse(process.argv[3] ?? '{}');
const arg = (k: string) => { const i = process.argv.indexOf(k); return i >= 0 ? process.argv[i + 1] : undefined; };
const base: Params = { ...DEFAULT_PARAMS, ...JSON.parse(arg('--base') ?? '{}') };
const top = Number(arg('--top') ?? '25');
const ds = loadDataset(kit);
const hello = makeHello(phaseSeed('pilot-pumpfun-replay', 'dev', ds.sha256));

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
const quarters = [0, 1, 2, 3].map(quarter);

let combos: Record<string, unknown>[] = [{}];
for (const [k, vs] of Object.entries(grid)) combos = combos.flatMap((c) => vs.map((v) => ({ ...c, [k]: v })));

const rows = [];
for (const c of combos) {
  const params = { ...base, ...c } as Params;
  const qs = quarters.map((qd) => simulate(qd, hello, createStrategy(params)));
  const nets = qs.map((r) => Number(r.netPnl) / 1e9);
  const sum = nets.reduce((a, b) => a + b, 0);
  const worst = Math.min(...nets);
  const trips = qs.map((r) => r.trips.length);
  const coins = qs.map((r) => r.mints);
  const guardFail = coins.some((c) => c < 20) || qs.some((r) => r.maxDrawdown > 0.5);
  const dd = Math.max(...qs.map((r) => r.maxDrawdown));
  let full = '';
  if (process.argv.includes('--full')) {
    const r = simulate(ds, hello, createStrategy(params));
    full = ` full24 ${(Number(r.netPnl) / 1e9).toFixed(4)} f${r.fills} c${r.mints} trips${r.trips.length} dd${r.maxDrawdown.toFixed(3)} rej${r.rejected}`;
  }
  rows.push({ score: sum + worst - (guardFail ? 100 : 0), coins, sum, worst, nets, trips, dd, label: JSON.stringify(c), full });
}
rows.sort((a, b) => b.score - a.score);
for (const r of rows.slice(0, top)) {
  console.log(`score ${r.score.toFixed(4)} sum ${r.sum.toFixed(4)} worst ${r.worst.toFixed(4)} [${r.nets.map((n) => n.toFixed(3)).join(' ')}] trips [${r.trips.join(' ')}] coins [${r.coins.join(' ')}] dd ${r.dd.toFixed(3)} ${r.label}${r.full}`);
}
console.log(`${combos.length} combos`);
