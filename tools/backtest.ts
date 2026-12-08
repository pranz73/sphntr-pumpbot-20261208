// Offline measurement of strategy.ts with tools/sim.ts on the kit dev window.
//
//   node tools/backtest.ts <kit dir> ['{"aFirst":0.1}'] [--trips] [--slices] [--stress]
//
// Prints net PnL (SOL), fills, coins, qualifying round trips, win count, max
// drawdown, reject reasons and wall time. --slices also scores four consecutive
// 6-hour slices of the 24-hour dev window (the final phase is a fresh 6 hours,
// so a setting that only wins on the full day is not trusted). --stress reruns
// with several failed-transaction draws and doubled fees.

import { createStrategy, DEFAULT_PARAMS, type Params } from '../strategy.ts';
import { loadDataset, makeHello, phaseSeed, simulate, sliceDataset, type Dataset, type SimResult } from './sim.ts';

const COMP = 'u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8';
const kit = process.argv[2];
if (kit === undefined) {
  console.error('usage: node tools/backtest.ts <kit dir> [params json] [--trips] [--slices] [--stress]');
  process.exit(2);
}
const overrides = process.argv[3] !== undefined && process.argv[3].startsWith('{') ? (JSON.parse(process.argv[3]) as Partial<Params>) : {};
const params: Params = { ...DEFAULT_PARAMS, ...overrides };
const ds = loadDataset(kit);
const hello = makeHello(phaseSeed(COMP, 'dev', ds.sha256));
const sol = (x: bigint) => (Number(x) / 1e9).toFixed(6);

function report(label: string, r: SimResult): void {
  const wins = r.trips.filter((t) => t.pnl > 0n).length;
  const perCoin = [...r.perMint.values()].map((v) => Number(v) / 1e9).sort((a, b) => b - a);
  const exTop3 = Number(r.netPnl) / 1e9 - perCoin.slice(0, 3).reduce((a, b) => a + b, 0);
  console.log(
    `${label}: net ${sol(r.netPnl)} SOL  fills ${r.fills}  coins ${r.mints}  roundTrips ${r.roundTrips}  trips ${r.trips.length}  wins ${wins}  dd ${r.maxDrawdown.toFixed(4)}  exTop3 ${exTop3.toFixed(4)}  rejected ${r.rejected} ${JSON.stringify(r.rejectReasons)}  failed ${r.failed}  wall ${r.wallMs}ms`,
  );
}

const main = simulate(ds, hello, createStrategy(params));
report('dev24h', main);
if (process.argv.includes('--trips')) {
  for (const t of main.trips) console.log(t.mint, t.open, t.close - t.open, sol(t.pnl));
}
if (process.argv.includes('--slices')) {
  const span = ds.endSlot - ds.startSlot;
  const sliceLen = Math.floor(span / 4);
  for (let i = 0; i < 4; i++) {
    const from = ds.startSlot + i * sliceLen;
    const sliced: Dataset = sliceDataset(ds, from, from + sliceLen);
    report(`slice${i}`, simulate(sliced, hello, createStrategy(params)));
  }
}
if (process.argv.includes('--stress')) {
  for (const fk of [11n, 22n, 33n, 44n]) {
    report(`failKey${fk}`, simulate(ds, hello, createStrategy(params), { failKey: fk }));
  }
  report('noFail', simulate(ds, hello, createStrategy(params), { failKey: null }));
  report('fees2x', simulate(ds, hello, createStrategy(params), { feeMultiplier: 2n }));
}
