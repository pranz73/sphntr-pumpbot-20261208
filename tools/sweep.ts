// Grid sweep of strategy parameters, scored for robustness across windows.
//
//   node tools/sweep.ts <kit dir> '<base json>' '<grid json>' [top N]
//
// Every combination runs on the full dev window and on four consecutive
// 6-hour slices of it (the final phase is a fresh 6 hours). Ranking prefers
// settings that earn in every slice over a single lucky window:
// score = sum(slices) + 2 * worst(slice) + dev/4. Also prints the slice
// nets, round trips and worst drawdown so fragile winners stand out.

import { createStrategy, DEFAULT_PARAMS, type Params } from '../strategy.ts';
import { loadDataset, makeHello, phaseSeed, simulate, sliceDataset } from './sim.ts';

const COMP = 'u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8';
const [kit, baseJson, gridJson, topArg] = process.argv.slice(2);
if (kit === undefined || gridJson === undefined) {
  console.error("usage: node tools/sweep.ts <kit dir> '<base json>' '<grid json>' [top]");
  process.exit(2);
}
const base: Params = { ...DEFAULT_PARAMS, ...(JSON.parse(baseJson ?? '{}') as Partial<Params>) };
const grid = JSON.parse(gridJson) as Record<string, unknown[]>;
const ds = loadDataset(kit);
const hello = makeHello(phaseSeed(COMP, 'dev', ds.sha256));
const span = ds.endSlot - ds.startSlot;
const sliceLen = Math.floor(span / 4);
const slices = [0, 1, 2, 3].map((i) => sliceDataset(ds, ds.startSlot + i * sliceLen, ds.startSlot + (i + 1) * sliceLen));

const keys = Object.keys(grid);
let combos: Record<string, unknown>[] = [{}];
for (const k of keys) {
  const next: Record<string, unknown>[] = [];
  for (const c of combos) for (const v of grid[k]!) next.push({ ...c, [k]: v });
  combos = next;
}

interface Row {
  c: Record<string, unknown>;
  score: number;
  dev: number;
  sliceNets: number[];
  worst: number;
  minRt: number;
  maxDd: number;
}
const rows: Row[] = [];
const sol = (x: bigint) => Number(x) / 1e9;
for (const c of combos) {
  const params = { ...base, ...c } as Params;
  const dev = simulate(ds, hello, createStrategy(params));
  const sliceNets: number[] = [];
  let minRt = Infinity;
  let maxDd = dev.maxDrawdown;
  for (const s of slices) {
    const r = simulate(s, hello, createStrategy(params));
    sliceNets.push(sol(r.netPnl));
    minRt = Math.min(minRt, r.roundTrips);
    maxDd = Math.max(maxDd, r.maxDrawdown);
  }
  const worst = Math.min(...sliceNets);
  const sum = sliceNets.reduce((a, b) => a + b, 0);
  const score = sum + 2 * worst + sol(dev.netPnl) / 4;
  rows.push({ c, score, dev: sol(dev.netPnl), sliceNets, worst, minRt, maxDd });
}
rows.sort((a, b) => b.score - a.score);
for (const r of rows.slice(0, Number(topArg ?? 20))) {
  console.log(
    `score ${r.score.toFixed(3)} dev ${r.dev.toFixed(3)} slices [${r.sliceNets.map((x) => x.toFixed(3)).join(' ')}] worst ${r.worst.toFixed(3)} minRt ${r.minRt} dd ${r.maxDd.toFixed(3)} ${JSON.stringify(r.c)}`,
  );
}
console.log(`${combos.length} combos`);
