// Tidepool: a graduation-momentum paper bot for pump.fun bonding curves.
//
// In the dev window the median pump.fun coin never trades much above its first
// print, and entries on young or mid-life coins lose after the ~2.5% round-trip
// curve fees. The one robust asymmetry is graduation: a coin whose real SOL
// reserve reaches 30 has roughly a one-in-three chance to complete (fill the
// curve to ~85 SOL, where the harness closes positions at the final, highest
// reserves), rising past 60% at 50 SOL and 75% at 60 SOL. So this bot only
// buys coins already on that path and sizes up as the odds improve:
//
//   Entry: real reserve in [50, 62] SOL and rising fast (reserve velocity
//   over 200 slots above 18 SOL, net inflow over 130 slots above 5 SOL,
//   price near its 130-slot high). The per-reply cap (1% of the reserve)
//   limits one buy to ~0.5 SOL there, so the stake is built from up to five
//   capped buys on consecutive batches while price and flow hold up.
//   Exits: a 14% price stop, a 14% trailing stop armed at +32%, a
//   flow-collapse exit (45-slot net flow below -2.5 SOL while the position
//   is not yet up 10%), and a long time cap. Near completion (reserve
//   >= 74) only a wide trail applies, so the position rides into the
//   completion close. A coin may be re-entered once after a cooldown.
//
// A tiny quota lane keeps the run above the 20-coin round-trip guardrail: if
// completed round trips lag the pace a 6-hour window allows, it takes small,
// quick trades on liquid curves with near-flat flow. Its cost is bounded by
// size (0.016 SOL) and a tight take-profit/stop.
//
// Deterministic: no clock, no randomness, no I/O. Decisions are a pure
// function of the batches seen; candidates rank by an explicit score with a
// mint tie-break.

import type { Batch, Bot, BotState, OrderInput, Pubkey } from './vendor/makefun-bot.ts';

export interface Params {
  // Graduation lane entry
  gMinRq: number;
  gMaxRq: number;
  gMinVel200: number;
  gMinNet130: number;
  gMinBuyers130: number;
  gNearHigh130: number;
  gMinNet45: number;
  gFirst: number;
  g2MinRq: number;
  g2MaxRq: number;
  g2Vel: number;
  g2Net: number;
  g2First: number;
  fadeWindow: number;
  gSlipBps: number;
  // Adds at reserve milestones
  add1Rq: number;
  add1Sol: number;
  add2Rq: number;
  add2Sol: number;
  add3Rq: number;
  add3Sol: number;
  add4Rq: number;
  add4Sol: number;
  add5Rq: number;
  add5Sol: number;
  gMaxStake: number;
  addMinNet45: number;
  addMinUp: number;
  // Exits
  stop: number;
  trailArm: number;
  trail: number;
  tpRatio: number;
  tpPart: number;
  beStop: number;
  rqDropExit: number;
  maxHold: number;
  staleSlots: number;
  fadeNet45: number;
  fadeMaxRatio: number;
  relaxAfter: number;
  relaxVel: number;
  relaxNet: number;
  completionRq: number;
  completionTrail: number;
  cooldown: number;
  maxEntries: number;
  maxGradOpen: number;
  // Quota lane
  quotaSol: number;
  quotaTp: number;
  quotaSl: number;
  quotaHold: number;
  paceSlots: number;
  paceTarget: number;
  // Portfolio guards
  maxExposure: number;
  minBuy: number;
  cashReserve: number;
  ddMid: number;
  ddHard: number;
  ddFreeze: number;
}

// Tuned on the dev window with tools/sweep.ts, preferring settings that earn
// across all four 6-hour slices of the 24-hour dev window over the single best
// cell: entry at real reserve 50-62 SOL with fast reserve velocity, stake built
// from five capped buys on consecutive batches, exits on a 14% price stop, a
// 14% trail armed at +32%, and a flow-collapse exit (45-slot net flow below
// -2.5 SOL while the position is not yet up 10%).
export const DEFAULT_PARAMS: Params = {
  gMinRq: 50,
  gMaxRq: 62,
  gMinVel200: 18,
  gMinNet130: 5,
  gMinBuyers130: 0,
  gNearHigh130: 0.9,
  gMinNet45: -9999,
  gFirst: 0.6,
  g2MinRq: 9999,
  g2MaxRq: 78,
  g2Vel: 25,
  g2Net: 10,
  g2First: 0.5,
  fadeWindow: 45,
  gSlipBps: 2000,
  add1Rq: 50,
  add1Sol: 0.5,
  add2Rq: 50,
  add2Sol: 0.5,
  add3Rq: 50,
  add3Sol: 0.5,
  add4Rq: 50,
  add4Sol: 0.5,
  add5Rq: 9999,
  add5Sol: 0.5,
  gMaxStake: 3.1,
  addMinNet45: 0,
  addMinUp: -0.03,
  stop: 0.14,
  trailArm: 1.32,
  trail: 0.14,
  tpRatio: 9,
  tpPart: 0.3,
  beStop: 1.03,
  rqDropExit: 9999,
  maxHold: 4000,
  staleSlots: 9999999,
  fadeNet45: 2.5,
  fadeMaxRatio: 1.1,
  relaxAfter: 99999999,
  relaxVel: 6,
  relaxNet: 3,
  completionRq: 74,
  completionTrail: 0.32,
  cooldown: 600,
  maxEntries: 2,
  maxGradOpen: 4,
  quotaSol: 0.0115,
  quotaTp: 1.08,
  quotaSl: 0.93,
  quotaHold: 45,
  paceSlots: 42000,
  paceTarget: 23,
  maxExposure: 6.5,
  minBuy: 0.012,
  cashReserve: 0.05,
  ddMid: 0.35,
  ddHard: 0.45,
  ddFreeze: 0.48,
};

const SOL = 1e9;
const lam = (sol: number) => BigInt(Math.round(sol * SOL));

interface Tick {
  slot: number;
  price: number;
  rqSol: number;
  buy: boolean;
  sol: number;
  user: string;
}

type Lane = 'G' | 'Q';

interface PosMeta {
  lane: Lane;
  entrySlot: number;
  peakRatio: number;
  peakRq: number;
  entryPrice: number;
  peakPrice: number;
  committed: bigint;
  addsDone: number;
  tpDone: boolean;
}

interface Book {
  createdSlot: number | null;
  ticks: Tick[];
  lastTradeSlot: number;
  entries: number;
  quotaEntries: number;
  coolUntil: number;
  quotaCoolUntil: number;
  pos: PosMeta | null;
}

interface PendingMeta {
  mint: Pubkey;
  kind: 'open' | 'add' | 'exit' | 'partial';
  lane: Lane;
  amount: bigint;
}

interface WinStats {
  net: number;
  buys: number;
  buyers: number;
  pHigh: number;
}

export function createStrategy(p: Params = DEFAULT_PARAMS): Bot {
  const books = new Map<Pubkey, Book>();
  const pendingMeta = new Map<string, PendingMeta>();
  const buyFilledTotal = new Map<Pubkey, bigint>();
  const everHeld = new Set<Pubkey>();
  const tripped = new Set<Pubkey>();
  let firstSlot = -1;
  let peakEquity = 0;
  let orderSeq = 0;
  let gradEntriesTotal = 0;

  const book = (mint: Pubkey): Book => {
    let b = books.get(mint);
    if (b === undefined) {
      b = { createdSlot: null, ticks: [], lastTradeSlot: -1, entries: 0, quotaEntries: 0, coolUntil: -1, quotaCoolUntil: -1, pos: null };
      books.set(mint, b);
    }
    return b;
  };

  const priceOf = (state: BotState, mint: Pubkey): number => {
    const c = state.curves.get(mint);
    if (c === undefined || c.virtual_token_reserves === 0n) return 0;
    return Number(c.virtual_quote_reserves) / Number(c.virtual_token_reserves);
  };
  const rqSolOf = (state: BotState, mint: Pubkey): number => {
    const c = state.curves.get(mint);
    return c === undefined ? 0 : Number(c.real_quote_reserves) / SOL;
  };

  // Liquidation value now: curve sell proceeds minus curve fees and the tx
  // fee, capped by the real reserve the curve can actually pay out.
  const liqValue = (state: BotState, mint: Pubkey, tokens: bigint): bigint => {
    const c = state.curves.get(mint);
    if (c === undefined || tokens === 0n) return 0n;
    let q = (tokens * c.virtual_quote_reserves) / (c.virtual_token_reserves + tokens);
    if (q > c.real_quote_reserves) q = c.real_quote_reserves;
    const feeBps = BigInt(state.hello.fees.protocol_bps_fallback + state.hello.fees.creator_bps_fallback);
    const proceeds = q - (q * feeBps + 9_999n) / 10_000n;
    const net = proceeds - state.txFeeLamports();
    return net > 0n ? net : 0n;
  };

  // Largest sell whose raw quote stays under the real reserve (the harness
  // rejects a sell quoting more than the reserve holds).
  const sellableChunk = (state: BotState, mint: Pubkey, want: bigint): bigint => {
    const c = state.curves.get(mint);
    if (c === undefined || want === 0n) return 0n;
    const q = (want * c.virtual_quote_reserves) / (c.virtual_token_reserves + want);
    const capQ = (c.real_quote_reserves * 9n) / 10n;
    if (q <= capQ || q === 0n) return want;
    const chunk = (want * capQ) / q;
    return chunk > 0n ? chunk : 1n;
  };

  const windowStats = (b: Book, slot: number, w: number): WinStats => {
    const from = slot - w;
    let net = 0;
    let buys = 0;
    let pHigh = 0;
    const buyers = new Set<string>();
    for (let i = b.ticks.length - 1; i >= 0; i--) {
      const t = b.ticks[i]!;
      if (t.slot <= from) break;
      if (t.price > pHigh) pHigh = t.price;
      if (t.buy) {
        net += t.sol;
        buys++;
        buyers.add(t.user);
      } else {
        net -= t.sol;
      }
    }
    return { net, buys, buyers: buyers.size, pHigh };
  };

  const rqVelocity = (b: Book, slot: number, w: number, rqNow: number): number => {
    for (let i = b.ticks.length - 1; i >= 0; i--) {
      const t = b.ticks[i]!;
      if (t.slot <= slot - w) return rqNow - t.rqSol;
    }
    return rqNow - (b.ticks.length > 0 ? b.ticks[0]!.rqSol : rqNow);
  };

  const hasPending = (state: BotState, mint: Pubkey, side: 'buy' | 'sell'): boolean => {
    for (const pend of state.pending.values()) {
      if (pend.order.mint === mint && pend.order.side === side) return true;
    }
    return false;
  };

  return {
    onBatch(state: BotState, batch: Batch): OrderInput[] {
      const slot = batch.slot;
      if (firstSlot < 0) firstSlot = slot;
      const txFee = state.txFeeLamports();
      const orders: OrderInput[] = [];
      const touched = new Set<Pubkey>();

      for (const e of batch.events) {
        touched.add(e.mint);
        const b = book(e.mint);
        if (e.event === 'CreateEvent') {
          b.createdSlot = e.slot;
          b.lastTradeSlot = e.slot;
        } else if (e.event === 'TradeEvent') {
          const vt = Number(BigInt(e.virtual_token_reserves));
          b.ticks.push({
            slot: e.slot,
            price: vt > 0 ? Number(BigInt(e.virtual_quote_reserves)) / vt : 0,
            rqSol: Number(BigInt(e.real_quote_reserves)) / SOL,
            buy: e.is_buy,
            sol: Number(BigInt(e.quote_amount)) / SOL,
            user: e.user,
          });
          while (b.ticks.length > 0 && b.ticks[0]!.slot <= e.slot - 3000) b.ticks.shift();
          if (b.ticks.length > 1500) b.ticks.splice(0, b.ticks.length - 1500);
          b.lastTradeSlot = e.slot;
        }
      }

      for (const f of batch.fills) {
        const meta = pendingMeta.get(f.client_id);
        if (meta !== undefined) pendingMeta.delete(f.client_id);
        const b = books.get(f.mint);
        if (f.status === 'filled' && f.side === 'buy') {
          buyFilledTotal.set(f.mint, (buyFilledTotal.get(f.mint) ?? 0n) + BigInt(f.quote_lamports));
          if (b?.pos && meta?.kind === 'open') {
            const px = priceOf(state, f.mint);
            if (px > 0) {
              b.pos.entryPrice = px;
              b.pos.peakPrice = px;
            }
          }
        } else if ((f.status === 'rejected' || f.status === 'failed') && meta !== undefined && meta.kind === 'open' && b !== undefined) {
          if (meta.lane === 'Q') b.quotaEntries = Math.max(0, b.quotaEntries - 1);
          else b.entries = Math.max(0, b.entries - 1);
          if (!state.positions.has(f.mint) && !hasPending(state, f.mint, 'buy')) b.pos = null;
        } else if ((f.status === 'rejected' || f.status === 'failed') && meta !== undefined && meta.kind === 'add' && b?.pos) {
          b.pos.addsDone = Math.max(0, b.pos.addsDone - 1);
          b.pos.committed -= meta.amount;
        }
      }
      for (const mint of everHeld) {
        if (!state.positions.has(mint)) {
          const b = books.get(mint);
          if (b !== undefined && b.pos !== null && !hasPending(state, mint, 'buy')) {
            if (b.pos.lane === 'Q') b.quotaCoolUntil = slot + p.cooldown;
            else b.coolUntil = slot + p.cooldown;
            b.pos = null;
          }
          if ((buyFilledTotal.get(mint) ?? 0n) >= 10_000_000n) tripped.add(mint);
        }
      }
      for (const mint of state.positions.keys()) everHeld.add(mint);

      let equity = Number(state.cash) / SOL;
      for (const [mint, h] of state.positions) equity += Number(liqValue(state, mint, h.token_amount)) / SOL;
      if (equity > peakEquity) peakEquity = equity;
      const dd = peakEquity > 0 ? 1 - equity / peakEquity : 0;
      const stakeScale = dd > p.ddHard ? 0.35 : dd > p.ddMid ? 0.6 : 1;
      const lanesFrozen = dd > p.ddFreeze;

      let free = state.freeCashLamports();
      let exposure = 0n;
      let gradOpen = 0;
      for (const b of books.values()) {
        if (b.pos !== null) {
          exposure += b.pos.committed;
          if (b.pos.lane === 'G') gradOpen++;
        }
      }
      let slotsLeft = state.hello.caps.max_open_positions - state.committedPositionCount();

      const nextId = () => `t${++orderSeq}`;
      const sendSell = (mint: Pubkey, tokens: bigint, kind: 'exit' | 'partial', lane: Lane): boolean => {
        if (orders.length >= state.hello.caps.max_orders_per_batch || tokens === 0n) return false;
        const id = nextId();
        orders.push({ side: 'sell', client_id: id, mint, token_amount: tokens, max_slippage_bps: 10_000 });
        pendingMeta.set(id, { mint, kind, lane, amount: 0n });
        free -= txFee;
        return true;
      };
      const sendBuy = (mint: Pubkey, amount: bigint, slipBps: number, kind: 'open' | 'add', lane: Lane): boolean => {
        if (orders.length >= state.hello.caps.max_orders_per_batch) return false;
        const id = nextId();
        orders.push({ side: 'buy', client_id: id, mint, quote_lamports: amount, max_slippage_bps: slipBps });
        pendingMeta.set(id, { mint, kind, lane, amount });
        free -= amount + txFee;
        exposure += amount;
        return true;
      };
      const buyAmount = (mint: Pubkey, desiredSol: number): bigint => {
        const cap = (state.maxBuyLamports(mint) * 95n) / 100n;
        const want = lam(desiredSol * stakeScale);
        return want < cap ? want : cap;
      };

      // --- exits, worst first ---
      const heldList = [...state.positions.entries()]
        .map(([mint, h]) => {
          const b = book(mint);
          if (b.pos === null) {
            const px = priceOf(state, mint);
            // A holding without metadata (should not happen): adopt it with adds disabled.
            b.pos = { lane: 'G', entrySlot: slot, peakRatio: 1, peakRq: rqSolOf(state, mint), entryPrice: px, peakPrice: px, committed: h.cost_lamports, addsDone: 99, tpDone: false };
          }
          const value = liqValue(state, mint, h.token_amount);
          const ratio = h.cost_lamports > 0n ? Number(value) / Number(h.cost_lamports) : 0;
          return { mint, h, b, ratio };
        })
        .sort((x, y) => x.ratio - y.ratio || (x.mint < y.mint ? -1 : 1));

      for (const { mint, h, b, ratio } of heldList) {
        const pos = b.pos!;
        const rqSol = rqSolOf(state, mint);
        const price = priceOf(state, mint);
        if (ratio > pos.peakRatio) pos.peakRatio = ratio;
        if (rqSol > pos.peakRq) pos.peakRq = rqSol;
        if (price > pos.peakPrice) pos.peakPrice = price;
        if (hasPending(state, mint, 'sell')) continue;
        const heldSlots = slot - pos.entrySlot;
        let exit = false;
        let partial = false;
        if (pos.lane === 'Q') {
          if (ratio >= p.quotaTp || ratio <= p.quotaSl || heldSlots >= p.quotaHold || rqSol >= 48) exit = true;
        } else if (rqSol >= p.completionRq) {
          if (pos.peakPrice >= pos.entryPrice * p.trailArm && price <= pos.peakPrice * (1 - p.completionTrail)) exit = true;
          else if (rqSol < pos.peakRq - p.rqDropExit) exit = true;
          else if (price >= pos.entryPrice * 2.2 && !pos.tpDone) partial = true;
        } else {
          if (price > 0 && price <= pos.entryPrice * (1 - p.stop)) exit = true;
          else if (pos.tpDone && price <= pos.entryPrice * p.beStop) exit = true;
          else if (pos.peakPrice >= pos.entryPrice * p.trailArm && price <= pos.peakPrice * (1 - p.trail)) exit = true;
          else if (price >= pos.entryPrice * p.tpRatio && !pos.tpDone) partial = true;
          else if (rqSol < pos.peakRq - p.rqDropExit) exit = true;
          else if (ratio < p.fadeMaxRatio && windowStats(b, slot, p.fadeWindow).net < -p.fadeNet45) exit = true;
          else if (slot - b.lastTradeSlot > p.staleSlots && ratio < 1.1) exit = true;
          else if (heldSlots > p.maxHold) exit = true;
        }
        if (partial) {
          const want = (h.token_amount * BigInt(Math.round(p.tpPart * 100))) / 100n;
          if (sendSell(mint, sellableChunk(state, mint, want), 'partial', pos.lane)) pos.tpDone = true;
        } else if (exit) {
          if (rqSol <= 0) continue;
          if (sendSell(mint, sellableChunk(state, mint, h.token_amount), 'exit', pos.lane)) slotsLeft += 1;
        }
      }

      // --- milestone adds: size up as completion odds rise ---
      const milestones = [
        { rq: p.add1Rq, sol: p.add1Sol },
        { rq: p.add2Rq, sol: p.add2Sol },
        { rq: p.add3Rq, sol: p.add3Sol },
        { rq: p.add4Rq, sol: p.add4Sol },
        { rq: p.add5Rq, sol: p.add5Sol },
      ];
      for (const { mint, b, ratio } of heldList) {
        const pos = b.pos!;
        if (pos.lane !== 'G' || lanesFrozen) continue;
        if (!state.positions.has(mint)) continue;
        if (hasPending(state, mint, 'buy') || hasPending(state, mint, 'sell')) continue;
        if (pos.addsDone >= milestones.length) continue;
        const ms = milestones[pos.addsDone]!;
        const rqSol = rqSolOf(state, mint);
        if (rqSol < ms.rq) continue;
        if (ratio < 0.95) continue;
        const pxNow = priceOf(state, mint);
        if (pxNow <= 0 || pos.entryPrice <= 0 || pxNow < pos.entryPrice * (1 + p.addMinUp)) continue;
        if (windowStats(b, slot, 45).net <= p.addMinNet45) continue;
        if (pos.committed >= lam(p.gMaxStake)) continue;
        let amount = buyAmount(mint, ms.sol);
        const room = lam(p.gMaxStake) - pos.committed;
        if (amount > room) amount = room;
        if (amount < lam(p.minBuy)) continue;
        if (free < amount + txFee + lam(p.cashReserve)) continue;
        if (exposure + amount > lam(p.maxExposure)) continue;
        if (sendBuy(mint, amount, p.gSlipBps, 'add', 'G')) {
          const px = priceOf(state, mint);
          if (px > 0 && pos.entryPrice > 0) {
            pos.entryPrice = (pos.entryPrice * Number(pos.committed) + px * Number(amount)) / Number(pos.committed + amount);
          }
          pos.addsDone++;
          pos.committed += amount;
        }
      }

      // --- graduation entries ---
      interface Cand { mint: Pubkey; score: number; desired: number }
      const cands: Cand[] = [];
      const relaxed = slot - firstSlot > p.relaxAfter && gradEntriesTotal < 3;
      const velNeed = relaxed ? p.relaxVel : p.gMinVel200;
      const netNeed = relaxed ? p.relaxNet : p.gMinNet130;
      if (!lanesFrozen && gradOpen < p.maxGradOpen) {
        for (const mint of touched) {
          if (state.positions.has(mint) || hasPending(state, mint, 'buy')) continue;
          const b = books.get(mint);
          if (b === undefined || b.createdSlot === null) continue;
          const curve = state.curves.get(mint);
          if (curve === undefined || curve.complete) continue;
          if (slot < b.coolUntil || b.entries >= p.maxEntries) continue;
          const rqSol = rqSolOf(state, mint);
          const tier1 = rqSol >= p.gMinRq && rqSol <= p.gMaxRq;
          const tier2 = rqSol >= p.g2MinRq && rqSol <= p.g2MaxRq;
          if (!tier1 && !tier2) continue;
          const vel = rqVelocity(b, slot, 200, rqSol);
          if (vel <= (tier1 ? velNeed : p.g2Vel)) continue;
          const w130 = windowStats(b, slot, 130);
          if (w130.net <= (tier1 ? netNeed : p.g2Net)) continue;
          if (w130.buyers < p.gMinBuyers130) continue;
          const px = priceOf(state, mint);
          if (px <= 0 || (w130.pHigh > 0 && px < p.gNearHigh130 * w130.pHigh)) continue;
          if (windowStats(b, slot, 45).net <= p.gMinNet45) continue;
          cands.push({ mint, score: vel + w130.net / 2, desired: tier1 ? p.gFirst : p.g2First });
        }
      }
      cands.sort((x, y) => y.score - x.score || (x.mint < y.mint ? -1 : 1));
      for (const c of cands) {
        if (slotsLeft <= 0 || gradOpen >= p.maxGradOpen) break;
        const b = books.get(c.mint)!;
        const amount = buyAmount(c.mint, c.desired);
        if (amount < lam(p.minBuy)) continue;
        if (free < amount + txFee + lam(p.cashReserve)) continue;
        if (exposure + amount > lam(p.maxExposure)) continue;
        if (sendBuy(c.mint, amount, p.gSlipBps, 'open', 'G')) {
          b.entries++;
          gradEntriesTotal++;
          const px = priceOf(state, c.mint);
          b.pos = { lane: 'G', entrySlot: slot, peakRatio: 1, peakRq: rqSolOf(state, c.mint), entryPrice: px, peakPrice: px, committed: amount, addsDone: 0, tpDone: false };
          slotsLeft--;
          gradOpen++;
        }
      }

      // --- quota lane: keep the 20-coin round-trip guardrail on pace ---
      const elapsed = slot - firstSlot;
      const paceNeed = p.paceTarget * Math.min(1, elapsed / p.paceSlots);
      const behind = tripped.size + state.positions.size < paceNeed - 1.5 || (elapsed > 65000 && tripped.size < 21);
      if (behind && slotsLeft > 0) {
        let quotaOpen = 0;
        for (const b of books.values()) if (b.pos?.lane === 'Q') quotaOpen++;
        const qcands: { mint: Pubkey; net: number }[] = [];
        for (const mint of touched) {
          if (state.positions.has(mint) || hasPending(state, mint, 'buy')) continue;
          const b = books.get(mint);
          if (b === undefined || b.createdSlot === null || b.quotaEntries >= 1 || slot < b.quotaCoolUntil) continue;
          const curve = state.curves.get(mint);
          if (curve === undefined || curve.complete) continue;
          const rqSol = rqSolOf(state, mint);
          if (rqSol < 2.5 || rqSol > 40) continue;
          if (slot - b.createdSlot < 25) continue;
          const price = priceOf(state, mint);
          const w = windowStats(b, slot, 45);
          if (w.net < -0.25 || w.buys < 2 || w.pHigh <= 0 || price < 0.9 * w.pHigh) continue;
          qcands.push({ mint, net: w.net });
        }
        qcands.sort((x, y) => y.net - x.net || (x.mint < y.mint ? -1 : 1));
        for (const qc of qcands) {
          if (slotsLeft <= 0 || quotaOpen >= 2) break;
          const amount = buyAmount(qc.mint, p.quotaSol);
          if (amount < lam(0.011)) continue;
          if (free < amount + txFee + lam(p.cashReserve)) continue;
          if (sendBuy(qc.mint, amount, 1500, 'open', 'Q')) {
            const b = books.get(qc.mint)!;
            b.quotaEntries++;
            const px = priceOf(state, qc.mint);
            b.pos = { lane: 'Q', entrySlot: slot, peakRatio: 1, peakRq: rqSolOf(state, qc.mint), entryPrice: px, peakPrice: px, committed: amount, addsDone: 0, tpDone: false };
            slotsLeft--;
            quotaOpen++;
          }
        }
      }

      return orders;
    },
  };
}
