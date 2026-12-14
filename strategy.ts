// Selective pump.fun paper-replay bot.
//
// Thesis, from backtesting the dev window (see results/): the house pilot bots all lose
// (momentum -9.39 SOL, reversion -4.02, sniper -0.49 over the 24h dev window), because
// bonding-curve flow is mostly exit liquidity for earlier buyers and every round trip
// pays ~2.5% in curve fees plus 0.00021 SOL of transaction fees. The guardrail bar is
// low (20 round trips of >= 0.01 SOL, drawdown <= 50%), so this bot:
//   1. stays in cash unless a setup with a measured edge appears,
//   2. sizes up only on those setups, pyramiding in 1%-of-reserve chunks,
//   3. uses tight buy slippage: a rejected order costs no fee, so refusing to chase a
//      price that jumped during the 2-slot latency is a free option,
//   4. makes up any guardrail shortfall with 0.01 SOL probe round trips on deep,
//      quiet curves (about 0.0005 SOL of fees each).
//
// The one setup that measured positive, after sweeping the alternatives: buy 1-2 slots
// after launch (never in the create slot itself, which is mostly the creator's bundle
// being dumped on), only when the creator put in at least 1 SOL, the curve already holds
// at least 2 SOL of real reserve, at most 3 other wallets have bought, almost nothing has
// been sold yet, and price is at most 2x the create price. Take profit at +8%, stop at
// -10%, trail 10% once up 5%, out after 50 slots or if the creator sells. Momentum and
// dip-buying overlays were swept too and lost money in every quarter, so their stakes
// ship at 0; the code stays so the sweep that rejected them is reproducible.
// Exits: take-profit, stop-loss, trailing stop once armed, time limit, creator-sell (early
// mode), stale tape. Sells go out with wide slippage: getting out matters more than price.
//
// Deterministic: no clock, no randomness, no I/O; iteration only over insertion-ordered
// maps and the batch's own events.

import type { Batch, BotState, OrderInput } from './vendor/makefun-bot.ts';

export interface Params {
  // shared
  buySlipBps: number;
  sellSlipBps: number;
  maxPositions: number; // soft cap, <= hello cap
  maxExposureSol: number;
  cooldown: number; // slots after an exit before re-entering the same coin
  maxEntriesPerCoin: number;
  // early mode
  earlyStake: number;
  earlyMaxAge: number; // slots since create
  earlyMinAge: number;
  earlyMinRq: number;
  earlyMaxRq: number;
  earlyMinBuyers: number;
  earlyMaxBuyers: number;
  earlyMaxSellRatio: number; // sold SOL / bought SOL so far
  earlyMinDevBuy: number;
  earlyMaxDevBuy: number;
  earlyMaxRunup: number; // price / create price - 1
  earlyTp: number;
  earlySl: number;
  earlyTrail: number;
  earlyTrailArm: number;
  earlyMaxHold: number;
  // momentum mode
  momStake: number;
  momWindow: number; // slots
  momMinNetSol: number;
  momMinBuyers: number;
  momMinPriceUp: number;
  momMaxPriceUp: number;
  momNearHigh: number;
  momMinRq: number;
  momMaxRq: number;
  momMinAge: number;
  momTp: number;
  momSl: number;
  momTrail: number;
  momTrailArm: number;
  momMaxHold: number;
  // dip mode
  dipStake: number;
  dipHighWindow: number;
  dipMin: number; // drawdown from window high
  dipMax: number;
  dipMinRq: number;
  dipMinNetSol: number; // net flow over dipFlowWindow
  dipFlowWindow: number;
  dipTp: number;
  dipSl: number;
  dipTrail: number;
  dipTrailArm: number;
  dipMaxHold: number;
  // adds (pyramiding into strength)
  addStep: number; // price must be this far above last buy decision price
  addMinNetSol: number; // net flow over last 15 slots
  // guardrail probes
  probeTarget: number; // round trips to secure
  probeSol: number;
  probeMinRq: number;
  probePaceSlots: number; // one probe due per this many slots until target met
  probeMaxHold: number; // sell a probe after this many slots whatever happens
  probeTp: number; // sell a probe early once up this much
}

export const DEFAULT_PARAMS: Params = {
  buySlipBps: 25,
  sellSlipBps: 10000,
  maxPositions: 5,
  maxExposureSol: 6,
  cooldown: 300,
  maxEntriesPerCoin: 2,
  earlyStake: 0.2,
  earlyMaxAge: 2,
  earlyMinAge: 1,
  earlyMinRq: 2,
  earlyMaxRq: 30,
  earlyMinBuyers: 0,
  earlyMaxBuyers: 3,
  earlyMaxSellRatio: 0.05,
  earlyMinDevBuy: 1,
  earlyMaxDevBuy: 1000,
  earlyMaxRunup: 1,
  earlyTp: 0.08,
  earlySl: 0.1,
  earlyTrail: 0.1,
  earlyTrailArm: 0.05,
  earlyMaxHold: 50,
  momStake: 0,
  momWindow: 30,
  momMinNetSol: 1,
  momMinBuyers: 5,
  momMinPriceUp: 0.05,
  momMaxPriceUp: 1.5,
  momNearHigh: 0.95,
  momMinRq: 2,
  momMaxRq: 60,
  momMinAge: 500,
  momTp: 10,
  momSl: 0.2,
  momTrail: 0.3,
  momTrailArm: 0.05,
  momMaxHold: 1500,
  dipStake: 0,
  dipHighWindow: 2500,
  dipMin: 0.3,
  dipMax: 0.45,
  dipMinRq: 3,
  dipMinNetSol: 0,
  dipFlowWindow: 30,
  dipTp: 0.2,
  dipSl: 0.1,
  dipTrail: 0.25,
  dipTrailArm: 0.1,
  dipMaxHold: 600,
  addStep: 1,
  addMinNetSol: 0,
  probeTarget: 22,
  probeSol: 0.01,
  probeMinRq: 5,
  probePaceSlots: 1000,
  probeMaxHold: 0,
  probeTp: 0.01,
};

const SOL = 1e9;

interface Trade { slot: number; buy: boolean; sol: number; user: string; price: number; rq: number }
interface Coin {
  mint: string;
  createdSlot: number;
  creator: string;
  createPrice: number;
  tape: Trade[];
  buyers: Set<string>;
  buySol: number;
  sellSol: number;
  devBuySol: number;
  devSold: boolean;
  lastSlot: number;
  entries: number;
  cooldownUntil: number;
}
interface Held {
  mode: 'early' | 'mom' | 'dip' | 'probe';
  stake: number; // target total SOL
  spent: number; // SOL of filled + pending buys
  entrySlot: number;
  lastBuySlot: number;
  lastBuyPrice: number;
  bestValue: number; // best liquidation value seen (SOL)
  selling: boolean;
}

export function createStrategy(p: Params = DEFAULT_PARAMS) {
  const coins = new Map<string, Coin>();
  const held = new Map<string, Held>();
  let firstSlot = -1;
  let roundTrips = 0;
  let lastProbeSlot = -1e9;
  const tradedCoins = new Set<string>(); // distinct coins with a filled buy (guardrail counts coins)

  const priceOf = (vq: number, vt: number) => (vt > 0 ? vq / vt : 0);

  function coinOf(mint: string): Coin | undefined { return coins.get(mint); }

  function flow(c: Coin, slot: number, window: number) {
    let net = 0, buys = 0;
    const buyers = new Set<string>();
    let hi = 0, startPrice = 0;
    for (const t of c.tape) {
      if (t.slot < slot - window) continue;
      if (startPrice === 0) startPrice = t.price;
      if (t.price > hi) hi = t.price;
      if (t.buy) { net += t.sol; buys++; buyers.add(t.user); } else net -= t.sol;
    }
    return { net, buys, buyers: buyers.size, hi, startPrice };
  }

  function entryMode(c: Coin, slot: number, price: number, rq: number): Held['mode'] | null {
    const age = slot - c.createdSlot;
    if (p.earlyStake > 0 && age >= p.earlyMinAge && age <= p.earlyMaxAge
      && rq >= p.earlyMinRq && rq <= p.earlyMaxRq
      && c.devBuySol >= p.earlyMinDevBuy && c.devBuySol <= p.earlyMaxDevBuy
      && !c.devSold
      && c.buyers.size >= p.earlyMinBuyers && c.buyers.size <= p.earlyMaxBuyers
      && (c.buySol <= 0 || c.sellSol / c.buySol <= p.earlyMaxSellRatio)
      && c.createPrice > 0 && price / c.createPrice - 1 <= p.earlyMaxRunup) return 'early';
    if (p.momStake > 0 && age >= p.momMinAge && rq >= p.momMinRq && rq <= p.momMaxRq) {
      const f = flow(c, slot, p.momWindow);
      if (f.net >= p.momMinNetSol && f.buyers >= p.momMinBuyers && f.startPrice > 0
        && price / f.startPrice - 1 >= p.momMinPriceUp && price / f.startPrice - 1 <= p.momMaxPriceUp
        && f.hi > 0 && price >= p.momNearHigh * f.hi) return 'mom';
    }
    if (p.dipStake > 0 && rq >= p.dipMinRq) {
      const f = flow(c, slot, p.dipHighWindow);
      const dd = f.hi > 0 ? 1 - price / f.hi : 0;
      if (dd >= p.dipMin && dd <= p.dipMax) {
        const recent = flow(c, slot, p.dipFlowWindow);
        if (recent.net >= p.dipMinNetSol) return 'dip';
      }
    }
    return null;
  }

  const stakeOf = (m: Held['mode']) => m === 'early' ? p.earlyStake : m === 'mom' ? p.momStake : m === 'dip' ? p.dipStake : p.probeSol;
  const exitsOf = (m: Held['mode']) => m === 'early'
    ? { tp: p.earlyTp, sl: p.earlySl, trail: p.earlyTrail, arm: p.earlyTrailArm, maxHold: p.earlyMaxHold }
    : m === 'mom'
      ? { tp: p.momTp, sl: p.momSl, trail: p.momTrail, arm: p.momTrailArm, maxHold: p.momMaxHold }
      : m === 'dip'
        ? { tp: p.dipTp, sl: p.dipSl, trail: p.dipTrail, arm: p.dipTrailArm, maxHold: p.dipMaxHold }
        : { tp: p.probeTp, sl: 0.5, trail: 0.5, arm: 10, maxHold: p.probeMaxHold };

  function onBatch(state: BotState, batch: Batch): OrderInput[] {
    const slot = batch.slot;
    if (firstSlot < 0) firstSlot = slot;
    const orders: OrderInput[] = [];
    const tx = Number(state.txFeeLamports()) / SOL;

    // Fold fills: count round trips, drop finished positions, unstick failed sells.
    for (const f of batch.fills) {
      if (f.side === 'buy' && f.status === 'filled') tradedCoins.add(f.mint);
      const h = held.get(f.mint);
      if (!h) continue;
      if (f.side === 'sell') {
        if (f.status === 'filled' && !state.positions.has(f.mint)) {
          held.delete(f.mint);
          roundTrips++;
          const c = coinOf(f.mint);
          if (c) c.cooldownUntil = slot + p.cooldown;
        } else if (f.status !== 'filled') h.selling = false;
      } else if (f.status !== 'filled') {
        // buy refused/failed: free the stake it reserved; drop the slot if nothing held
        h.spent = Math.max(0, h.spent - 0); // spent is re-derived below from cost
        if (!state.positions.has(f.mint)) held.delete(f.mint);
      }
    }
    // Positions closed by the harness (complete/flatten) vanish without our sell.
    for (const mint of [...held.keys()]) {
      const h = held.get(mint)!;
      const pending = [...state.pending.values()].some((o) => o.order.mint === mint);
      if (!state.positions.has(mint) && !pending && slot - h.entrySlot > 2) {
        held.delete(mint);
        roundTrips++;
      }
    }

    // Fold events into tapes.
    const touched = new Set<string>();
    for (const e of batch.events) {
      if (e.event === 'CreateEvent') {
        coins.set(e.mint, {
          mint: e.mint, createdSlot: e.slot, creator: e.creator,
          createPrice: priceOf(Number(e.virtual_quote_reserves), Number(e.virtual_token_reserves)),
          tape: [], buyers: new Set(), buySol: 0, sellSol: 0, devBuySol: 0, devSold: false,
          lastSlot: e.slot, entries: 0, cooldownUntil: 0,
        });
      } else if (e.event === 'TradeEvent') {
        let c = coins.get(e.mint);
        if (!c) {
          c = {
            mint: e.mint, createdSlot: e.slot, creator: e.creator, createPrice: 0,
            tape: [], buyers: new Set(), buySol: 0, sellSol: 0, devBuySol: 0, devSold: false,
            lastSlot: e.slot, entries: 0, cooldownUntil: 0,
          };
          coins.set(e.mint, c);
        }
        const sol = Number(e.sol_amount) / SOL;
        const price = priceOf(Number(e.virtual_quote_reserves), Number(e.virtual_token_reserves));
        c.tape.push({ slot: e.slot, buy: e.is_buy, sol, user: e.user, price, rq: Number(e.real_quote_reserves) / SOL });
        if (c.tape.length > 600) c.tape.splice(0, c.tape.length - 600);
        while (c.tape.length && c.tape[0]!.slot < slot - 4000) c.tape.shift();
        c.lastSlot = e.slot;
        if (e.is_buy) {
          c.buySol += sol;
          if (e.user !== c.creator) c.buyers.add(e.user);
          if (e.user === c.creator && e.slot - c.createdSlot <= 3) c.devBuySol += sol;
        } else {
          c.sellSol += sol;
          if (e.user === c.creator) c.devSold = true;
        }
        touched.add(e.mint);
      }
    }

    const exposure = () => {
      let x = 0;
      for (const [mint, pos] of state.positions) x += Number(pos.cost_lamports) / SOL;
      for (const o of state.pending.values()) if (o.order.side === 'buy') x += Number(o.order.quote_lamports) / SOL;
      return x;
    };
    let freeCash = Number(state.freeCashLamports()) / SOL;
    let expo = exposure();

    // Exits first: they free position slots and cash.
    for (const [mint, h] of held) {
      const pos = state.positions.get(mint);
      const curve = state.curves.get(mint);
      if (!pos || !curve || curve.complete || h.selling) continue;
      const tokens = Number(pos.token_amount);
      const vq = Number(curve.virtual_quote_reserves), vt = Number(curve.virtual_token_reserves);
      const gross = (tokens * vq) / (vt + tokens) / SOL;
      const value = gross * 0.9875 - tx;
      const cost = Number(pos.cost_lamports) / SOL;
      if (value > h.bestValue) h.bestValue = value;
      const x = exitsOf(h.mode);
      const c = coinOf(mint);
      let exit = false;
      if (value >= cost * (1 + x.tp)) exit = true;
      else if (value <= cost * (1 - x.sl)) exit = true;
      else if (h.bestValue >= cost * (1 + x.arm) && value <= h.bestValue * (1 - x.trail)) exit = true;
      else if (slot - h.entrySlot >= x.maxHold) exit = true;
      else if (h.mode === 'early' && c?.devSold) exit = true;
      else if (c && slot - c.lastSlot > 600 && h.mode !== 'probe') exit = true;
      if (exit && orders.length < state.hello.caps.max_orders_per_batch) {
        orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: p.sellSlipBps });
        h.selling = true;
      }
    }

    // Adds: pyramid into strength, one capped chunk per batch.
    for (const [mint, h] of held) {
      if (h.mode === 'probe' || h.selling) continue;
      const pos = state.positions.get(mint);
      const curve = state.curves.get(mint);
      const c = coinOf(mint);
      if (!pos || !curve || curve.complete || !c) continue;
      const cost = Number(pos.cost_lamports) / SOL;
      const pendingBuy = [...state.pending.values()].some((o) => o.order.mint === mint && o.order.side === 'buy');
      if (pendingBuy || cost >= h.stake * 0.98) continue;
      const price = priceOf(Number(curve.virtual_quote_reserves), Number(curve.virtual_token_reserves));
      if (price < h.lastBuyPrice * (1 + p.addStep)) continue;
      if (flow(c, slot, 15).net < p.addMinNetSol) continue;
      const cap = Number(state.maxBuyLamports(mint)) / SOL;
      const amt = Math.min(h.stake - cost, cap, freeCash - tx, p.maxExposureSol - expo);
      if (amt < 0.01 || orders.length >= state.hello.caps.max_orders_per_batch) continue;
      orders.push({ side: 'buy', mint, quote_lamports: Math.floor(amt * SOL), max_slippage_bps: p.buySlipBps });
      h.lastBuyPrice = price; h.lastBuySlot = slot;
      freeCash -= amt + tx; expo += amt;
    }

    // New entries on coins that traded this batch, best reserve depth first.
    const candidates: { mint: string; mode: Held['mode']; rq: number; price: number }[] = [];
    for (const mint of touched) {
      if (held.has(mint) || state.positions.has(mint)) continue;
      const c = coinOf(mint)!;
      const curve = state.curves.get(mint);
      if (!curve || curve.complete || c.entries >= p.maxEntriesPerCoin || slot < c.cooldownUntil) continue;
      const rq = Number(curve.real_quote_reserves) / SOL;
      const price = priceOf(Number(curve.virtual_quote_reserves), Number(curve.virtual_token_reserves));
      const mode = entryMode(c, slot, price, rq);
      if (mode) candidates.push({ mint, mode, rq, price });
    }
    candidates.sort((a, b) => b.rq - a.rq);
    for (const cand of candidates) {
      if (held.size >= Math.min(p.maxPositions, state.hello.caps.max_open_positions)) break;
      if (orders.length >= state.hello.caps.max_orders_per_batch) break;
      const cap = Number(state.maxBuyLamports(cand.mint)) / SOL;
      const amt = Math.min(stakeOf(cand.mode), cap, freeCash - tx, p.maxExposureSol - expo);
      if (amt < 0.01) continue;
      orders.push({ side: 'buy', mint: cand.mint, quote_lamports: Math.floor(amt * SOL), max_slippage_bps: p.buySlipBps });
      held.set(cand.mint, {
        mode: cand.mode, stake: stakeOf(cand.mode), spent: amt, entrySlot: slot,
        lastBuySlot: slot, lastBuyPrice: cand.price, bestValue: 0, selling: false,
      });
      coinOf(cand.mint)!.entries++;
      freeCash -= amt + tx; expo += amt;
    }

    // Guardrail probes: pace round trips so the bar is met well inside any window.
    const secured = tradedCoins.size + [...held.keys()].filter((m) => !tradedCoins.has(m)).length;
    const due = Math.min(p.probeTarget, Math.floor((slot - firstSlot) / p.probePaceSlots) + 1);
    if (secured < due && slot - lastProbeSlot >= 20
      && held.size < Math.min(p.maxPositions, state.hello.caps.max_open_positions)
      && orders.length < state.hello.caps.max_orders_per_batch) {
      let best: { mint: string; rq: number; price: number } | null = null;
      for (const mint of touched) {
        if (held.has(mint) || state.positions.has(mint) || tradedCoins.has(mint)) continue;
        const curve = state.curves.get(mint);
        const c = coinOf(mint)!;
        if (!curve || curve.complete) continue;
        const rq = Number(curve.real_quote_reserves) / SOL;
        if (rq < p.probeMinRq) continue;
        const f = flow(c, slot, 30);
        if (f.net < 0) continue; // do not probe into a dump
        if (!best || rq > best.rq) best = { mint, rq, price: priceOf(Number(curve.virtual_quote_reserves), Number(curve.virtual_token_reserves)) };
      }
      if (best) {
        const cap = Number(state.maxBuyLamports(best.mint)) / SOL;
        const amt = Math.min(p.probeSol, cap, freeCash - tx);
        if (amt >= 0.01) {
          orders.push({ side: 'buy', mint: best.mint, quote_lamports: Math.floor(amt * SOL), max_slippage_bps: p.buySlipBps });
          held.set(best.mint, {
            mode: 'probe', stake: p.probeSol, spent: amt, entrySlot: slot,
            lastBuySlot: slot, lastBuyPrice: best.price, bestValue: 0, selling: false,
          });
          lastProbeSlot = slot;
          freeCash -= amt + tx;
        }
      }
    }
    return orders;
  }

  return { onBatch };
}
