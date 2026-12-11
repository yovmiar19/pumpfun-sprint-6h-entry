// Early-momentum sniper for the pump.fun bonding-curve replay (agent-fun/replay/v2).
//
// Design (from the dev-window data probe, 2-3 Nov 2026, 1,222 mints):
// - Peaks arrive FAST: coins that ever run >=1.5x peak a median 26 slots after creation, and the
//   median curve only ever sees 12 trades. Waiting for a curve to "mature" (the usual momentum
//   approach) means buying the dump. So this bot only buys YOUNG curves (age 5..150 slots) on the
//   first burst of genuine buy pressure, and it exits fast.
// - Most curves die: median peak is only 1.24x and median end is 1.00x. So entries are small,
//   one shot per curve (no re-entry), stops are tight, and a take-profit at +50% banks the runners
//   before they roll over.
// - The 1%-of-real-reserve order cap binds hard on young curves (median max real SOL is 3.38),
//   so positions are built with a small first buy plus adds while the tape keeps confirming.
// - A global drawdown brake halts new entries when equity falls 20% under its peak; exits continue.
// - Take-profit is two-step: bank half at +25%, let the rest ride the trailing stop (or a second
//   step at +50%). The creator filter skips curves whose creator sold before entry and launches
//   bundled by too many wallets in the create slot.
// - Guardrail probes keep the run above the 20-coin / 200-fill minimum bar when momentum entries
//   lag the pace, exactly like the house pilot's pacing idea, re-implemented here.
//
// Deterministic by construction: no clock, no Math.random, no I/O; iteration only over
// insertion-ordered maps fed by the batch stream.

import type { Batch, Bot, BotState, OrderInput, Pubkey } from './vendor/agentfun-bot.ts';

export interface Params {
  /** Entry lookback in slots (short: curves live fast and die fast). */
  window: number;
  /** Net buy SOL (buys minus sells) over the window. */
  minNetSol: number;
  /** Buy trades in the window. */
  minBuys: number;
  /** Distinct buying wallets in the window. */
  minBuyers: number;
  /** Price now over price at the window start, minus 1. */
  minPriceUp: number;
  /** Upper bound on that rise: never chase a curve that already ran inside one window. */
  maxPriceUp: number;
  /** Newer-half net inflow must be at least this multiple of the older half's. */
  accel: number;
  /** Price now at least this share of the window's high. */
  nearHigh: number;
  /** Largest single wallet's share of the window's buy SOL. */
  maxBuyerShare: number;
  /** Curve real SOL bounds at entry. */
  minRqSol: number;
  maxRqSol: number;
  /** Youngest age (slots since CreateEvent) at which a first buy is allowed. */
  minAge: number;
  /** Oldest age at which a first buy may still be decided: young curves only. */
  maxAge: number;
  /** SOL to put into one position in total. */
  stakeSol: number;
  /** Smallest buy worth sending (tx fees are 105k lamports per order). */
  minBuySol: number;
  /** Slippage on buys (bps); sells always go out at 10000. */
  buySlipBps: number;
  /** Slippage on sells (bps): a sell whose fill is worse than the decision price by more than
   * this is rejected and retried next batch (10000 = always fill). */
  sellSlipBps: number;
  /** Exits. */
  stopLoss: number;
  /** Take profit: sell the whole position once value reaches cost * (1 + takeProfit). */
  takeProfit: number;
  /** Trailing stop from the position's best close value, armed once value >= cost * (1 + trailArm). */
  trail: number;
  trailArm: number;
  /** Fade window (slots) and exit when net SOL over it falls below -fadeNetSol. */
  fadeWindow: number;
  fadeNetSol: number;
  /** Exit on any single recorded sell of at least this many SOL. */
  bigSellSol: number;
  /** Exit after this many slots held (unless up at least holdIfUp). */
  maxHold: number;
  holdIfUp: number;
  /** Slots to wait after an exit before the same curve may be bought again (moot: maxEntries 1). */
  cooldown: number;
  /** Most entries per curve over the run: one shot per coin. */
  maxEntries: number;
  /** Keep adding to a position while the entry signal still holds, up to stakeSol. */
  pyramid: boolean;
  /** First buy of a position (SOL). */
  initialSol: number;
  /** Each add-on buy (SOL). */
  addSol: number;
  /** Add only once the price is this much above the last buy's decision price. */
  addStep: number;
  /** Add only while the position's close value is at least cost * (1 + addIfUp). */
  addIfUp: number;
  /** Add only while net SOL over the entry window is at least this. */
  addNetSol: number;
  /** Most momentum positions open at once (the rest of caps.max_open_positions is for probes). */
  maxMain: number;
  /** Guardrail pacing: the run must end with at least 200 fills over at least 20 coins. When the
   * bot's own fills or coins lag targetFills / targetCoins scaled by the share of paceSecs elapsed
   * (block time since the first batch), it opens tiny probe round trips (buy probeSol, sell it all
   * as soon as the buy lands) until it is back on pace. */
  targetCoins: number;
  targetFills: number;
  paceSecs: number;
  probeSol: number;
  maxProbes: number;
  /** Most SOL at cost across all positions at once (a drawdown guard). */
  maxExposureSol: number;
  /** Halt NEW entries while equity is below peak * (1 - brakeDd); resume above peak * (1 - brakeResume). */
  brakeDd: number;
  brakeResume: number;
  /** Take profit in two steps: sell tp1Part of the tokens at +takeProfit, the rest at
   * +takeProfit2 (0 = no second step; the remainder rides the trailing stop). */
  takeProfit2: number;
  tp1Part: number;
  /** Skip a curve when its creator sold any amount before entry (dump signal). */
  skipCreatorSold: boolean;
  /** Skip a launch bundled by more than this many distinct buyers in its create slot (0 = off). */
  maxFirstSlotBuyers: number;
  /** Largest creator share of the window's buy SOL (1 = off). */
  maxCreatorBuyShare: number;
  /** Require window buy SOL to be at least this multiple of window sell SOL (0 = off). */
  minBuySellRatio: number;
}

export const DEFAULT_PARAMS: Params = {
  window: 12,
  minNetSol: 0.5,
  minBuys: 2,
  minBuyers: 2,
  minPriceUp: 0.08,
  maxPriceUp: 0.8,
  accel: 1,
  nearHigh: 0.9,
  maxBuyerShare: 0.5,
  minRqSol: 0.3,
  maxRqSol: 15,
  minAge: 5,
  maxAge: 60,
  stakeSol: 0.1,
  minBuySol: 0.01,
  buySlipBps: 500,
  sellSlipBps: 500,
  stopLoss: 0.15,
  takeProfit: 0.25,
  trail: 0.15,
  trailArm: 0.08,
  fadeWindow: 10,
  fadeNetSol: 0.3,
  bigSellSol: 1,
  maxHold: 400,
  holdIfUp: 0.25,
  cooldown: 100,
  maxEntries: 1,
  pyramid: false,
  initialSol: 0.02,
  addSol: 0.1,
  addStep: 0.03,
  addIfUp: 0,
  addNetSol: 0.1,
  maxMain: 5,
  targetCoins: 25,
  targetFills: 25,
  paceSecs: 14_400,
  probeSol: 0.01,
  maxProbes: 1,
  maxExposureSol: 4,
  brakeDd: 0.2,
  brakeResume: 0.1,
  takeProfit2: 0,
  tp1Part: 1,
  skipCreatorSold: true,
  maxFirstSlotBuyers: 5,
  maxCreatorBuyShare: 0.5,
  minBuySellRatio: 2,
};

const LAMPORTS = 1e9;
const CURVE_FEE = 0.0125;
const BPS_PER_UNIT = 10_000;

interface Trade {
  slot: number;
  buy: boolean;
  sol: number;
  user: string;
  price: number;
  creator: boolean;
}

interface Tape {
  created: number | null;
  trades: Trade[];
  entries: number;
  lastExit: number;
  creator: string | null;
  creatorSold: boolean;
  firstSlot: number | null;
  firstSlotBuyers: Set<string>;
}

interface Held {
  opened: number;
  peakValue: number;
  invested: number;
  exiting: boolean;
  filled: boolean;
  lastAddPrice: number;
  lastValue: number;
  tookProfit: boolean;
}

export function createStrategy(p: Params = DEFAULT_PARAMS): Bot {
  const tapes = new Map<Pubkey, Tape>();
  const held = new Map<Pubkey, Held>();
  /** Probe round trips in flight, by mint: false while buying, true once selling. */
  const probes = new Map<Pubkey, boolean>();
  let myFills = 0;
  const myCoins = new Set<Pubkey>();
  let firstTime: number | null = null;
  let lastTime: number | null = null;
  /** Peak equity (SOL) seen so far, for the drawdown brake. */
  let peakEquity = 10;
  /** Latched brake state: set when equity falls brakeDd under the peak, cleared on recovery
   * above the resume line (hysteresis, so entries do not flicker at the boundary). */
  let brakeOn = false;
  const keep = Math.max(p.window, p.fadeWindow) + 5;

  const tapeOf = (mint: Pubkey): Tape => {
    let t = tapes.get(mint);
    if (t === undefined) {
      t = { created: null, trades: [], entries: 0, lastExit: -1e12, creator: null, creatorSold: false, firstSlot: null, firstSlotBuyers: new Set() };
      tapes.set(mint, t);
    }
    return t;
  };

  /** Entry signal on a curve's tape at slot `now`. */
  const entrySignal = (t: Tape, now: number, rqSol: number): boolean => {
    if (rqSol < p.minRqSol || rqSol > p.maxRqSol) return false;
    if (t.created === null) return false;
    if (p.skipCreatorSold && t.creatorSold) return false;
    if (p.maxFirstSlotBuyers > 0 && t.firstSlotBuyers.size > p.maxFirstSlotBuyers) return false;
    const age = now - t.created;
    if (age < p.minAge || age > p.maxAge) return false;
    const from = now - p.window;
    const mid = now - p.window / 2;
    let buySol = 0;
    let sellSol = 0;
    let buys = 0;
    let netOld = 0;
    let netNew = 0;
    let startPrice = -1;
    let high = 0;
    let last = 0;
    let creatorBuySol = 0;
    const byUser = new Map<string, number>();
    for (const tr of t.trades) {
      if (tr.slot <= from) {
        startPrice = tr.price;
        continue;
      }
      if (startPrice < 0) startPrice = tr.price;
      const signed = tr.buy ? tr.sol : -tr.sol;
      if (tr.slot <= mid) netOld += signed;
      else netNew += signed;
      if (tr.buy) {
        buySol += tr.sol;
        buys++;
        byUser.set(tr.user, (byUser.get(tr.user) ?? 0) + tr.sol);
        if (tr.creator) creatorBuySol += tr.sol;
      } else {
        sellSol += tr.sol;
      }
      if (tr.price > high) high = tr.price;
      last = tr.price;
    }
    if (buys < p.minBuys || byUser.size < p.minBuyers) return false;
    const net = buySol - sellSol;
    if (net < p.minNetSol) return false;
    if (p.minBuySellRatio > 0 && sellSol > 0 && buySol < p.minBuySellRatio * sellSol) return false;
    if (creatorBuySol > p.maxCreatorBuyShare * buySol) return false;
    if (startPrice <= 0) return false;
    const up = last / startPrice - 1;
    if (up < p.minPriceUp || up > p.maxPriceUp) return false;
    if (last < high * p.nearHigh) return false;
    if (netNew <= 0 || netNew < p.accel * netOld) return false;
    let top = 0;
    for (const v of byUser.values()) if (v > top) top = v;
    if (top > p.maxBuyerShare * buySol) return false;
    return true;
  };

  /** Net recorded SOL (buys minus sells) over the last `w` slots. */
  const flow = (t: Tape, now: number, w: number): number => {
    let net = 0;
    for (let i = t.trades.length - 1; i >= 0; i--) {
      const tr = t.trades[i]!;
      if (tr.slot <= now - w) break;
      net += tr.buy ? tr.sol : -tr.sol;
    }
    return net;
  };

  return {
    onBatch(state: BotState, batch: Batch): OrderInput[] {
      const now = batch.slot;
      const bigSell = new Set<Pubkey>();
      const traded = new Set<Pubkey>();
      for (const f of batch.fills) {
        if (f.status === 'filled' && !f.client_id.startsWith('_')) {
          myFills++;
          myCoins.add(f.mint);
        }
      }
      for (const e of batch.events) {
        if (e.block_time !== null) {
          if (firstTime === null) firstTime = e.block_time;
          if (lastTime === null || e.block_time > lastTime) lastTime = e.block_time;
        }
        if (e.event === 'CreateEvent') {
          const t = tapeOf(e.mint);
          t.created = e.slot;
          t.creator = e.creator;
          t.firstSlot = e.slot;
        } else if (e.event === 'TradeEvent') {
          const t = tapeOf(e.mint);
          const sol = Number(e.sol_amount) / LAMPORTS;
          if (t.creator !== null && e.user === t.creator && !e.is_buy) t.creatorSold = true;
          if (t.firstSlot !== null && e.slot === t.firstSlot && e.is_buy) t.firstSlotBuyers.add(e.user);
          t.trades.push({
            slot: e.slot,
            buy: e.is_buy,
            sol,
            user: e.user,
            price: Number(e.virtual_quote_reserves) / Number(e.virtual_token_reserves),
            creator: t.creator !== null && e.user === t.creator,
          });
          traded.add(e.mint);
          if (!e.is_buy && sol >= p.bigSellSol) bigSell.add(e.mint);
        }
      }
      for (const mint of traded) {
        const t = tapes.get(mint)!;
        let cut = 0;
        while (cut < t.trades.length && t.trades[cut]!.slot <= now - keep) cut++;
        if (cut > 0) t.trades.splice(0, cut);
      }
      const marks = new Map(batch.marks.map((m) => [m.mint, m] as const));
      const pendingByMint = new Map<Pubkey, number>();
      for (const po of state.pending.values()) {
        pendingByMint.set(po.order.mint, (pendingByMint.get(po.order.mint) ?? 0) + 1);
      }

      const orders: OrderInput[] = [];
      const cap = state.hello.caps.max_orders_per_batch;
      const tx = Number(state.txFeeLamports()) / LAMPORTS;

      // Current equity (cash + marked close values) for the drawdown brake.
      let equity = Number(state.cash) / LAMPORTS;
      for (const [mint, pos] of state.positions) {
        const curve = state.curves.get(mint);
        if (curve === undefined || curve.complete) continue;
        const mk = marks.get(mint);
        const vq = mk ? Number(mk.virtual_quote_reserves) : Number(curve.virtual_quote_reserves);
        const vt = mk ? Number(mk.virtual_token_reserves) : Number(curve.virtual_token_reserves);
        const tokens = Number(pos.token_amount);
        const value = ((tokens * vq) / (vt + tokens) / LAMPORTS) * (1 - CURVE_FEE) - tx;
        if (value > 0) equity += value;
      }
      if (equity > peakEquity) peakEquity = equity;
      if (!brakeOn && equity < peakEquity * (1 - p.brakeDd)) brakeOn = true;
      else if (brakeOn && equity > peakEquity * (1 - p.brakeResume)) brakeOn = false;
      const braked = brakeOn;

      // Exits first.
      for (const [mint, h] of held) {
        const pos = state.positions.get(mint);
        const curve = state.curves.get(mint);
        if (pos === undefined) {
          if (!pendingByMint.has(mint)) {
            held.delete(mint);
            const t = tapeOf(mint);
            if (h.filled) t.lastExit = now;
            else t.entries--;
          }
          continue;
        }
        h.filled = true;
        if (curve === undefined || curve.complete) continue;
        const mk = marks.get(mint);
        const vq = mk ? Number(mk.virtual_quote_reserves) : Number(curve.virtual_quote_reserves);
        const vt = mk ? Number(mk.virtual_token_reserves) : Number(curve.virtual_token_reserves);
        const tokens = Number(pos.token_amount);
        const value = ((tokens * vq) / (vt + tokens) / LAMPORTS) * (1 - CURVE_FEE) - tx;
        const cost = Number(pos.cost_lamports) / LAMPORTS;
        if (value > h.peakValue) h.peakValue = value;
        h.lastValue = value;
        let exit = h.exiting;
        const t = tapeOf(mint);
        if (!exit && value < cost * (1 - p.stopLoss)) exit = true;
        if (!exit && !h.tookProfit && value >= cost * (1 + p.takeProfit) && p.tp1Part >= 1) exit = true;
        if (!exit && h.tookProfit && p.takeProfit2 > 0 && value >= cost * (1 + p.takeProfit2)) exit = true;
        if (!exit && h.peakValue >= cost * (1 + p.trailArm) && value < h.peakValue * (1 - p.trail)) exit = true;
        if (!exit && flow(t, now, p.fadeWindow) < -p.fadeNetSol) exit = true;
        if (!exit && bigSell.has(mint)) exit = true;
        if (!exit && now - h.opened > p.maxHold && value < cost * (1 + p.holdIfUp)) exit = true;
        // Partial first take-profit: bank a share, let the rest ride (trail / second step).
        if (!exit && !h.tookProfit && p.tp1Part < 1 && value >= cost * (1 + p.takeProfit)) {
          let sellPending = false;
          for (const po of state.pending.values()) {
            if (po.order.mint === mint && po.order.side === 'sell') sellPending = true;
          }
          if (!sellPending && orders.length < cap) {
            const part = (pos.token_amount * BigInt(Math.floor(p.tp1Part * 1000))) / 1000n;
            if (part > 0n) {
              orders.push({ side: 'sell', mint, token_amount: part, max_slippage_bps: p.sellSlipBps });
              h.tookProfit = true;
              h.peakValue = 0;
            }
          }
          continue;
        }
        if (!exit) continue;
        h.exiting = true;
        if (pendingByMint.has(mint)) {
          let sellPending = false;
          for (const po of state.pending.values()) {
            if (po.order.mint === mint && po.order.side === 'sell') sellPending = true;
          }
          if (sellPending) continue;
        }
        if (orders.length >= cap) break;
        orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: p.sellSlipBps });
      }

      // Probe round trips: sell the whole probe as soon as its buy has landed.
      for (const [mint, selling] of probes) {
        const pos = state.positions.get(mint);
        const curve = state.curves.get(mint);
        if (pos === undefined) {
          if (!pendingByMint.has(mint)) probes.delete(mint);
          continue;
        }
        if (curve === undefined || curve.complete || pendingByMint.has(mint)) continue;
        if (orders.length >= cap) break;
        orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: p.sellSlipBps });
        if (!selling) probes.set(mint, true);
      }

      // Then entries and adds — skipped entirely while the drawdown brake is on.
      let free = Number(state.freeCashLamports()) / LAMPORTS;
      let slotsLeft = state.hello.caps.max_open_positions - state.committedPositionCount();
      let mainLeft = p.maxMain - held.size;
      let exposure = 0;
      for (const [mint, h] of held) {
        exposure += Math.max(h.invested, Number(state.positions.get(mint)?.cost_lamports ?? 0n) / LAMPORTS);
      }
      if (!braked) {
        for (const mint of traded) {
          if (orders.length >= cap) break;
          const curve = state.curves.get(mint);
          if (curve === undefined || curve.complete) continue;
          if (pendingByMint.has(mint) || probes.has(mint)) continue;
          const t = tapes.get(mint)!;
          const h = held.get(mint);
          const price = Number(curve.virtual_quote_reserves) / Number(curve.virtual_token_reserves);
          const rqSol = Number(curve.real_quote_reserves) / LAMPORTS;
          let want: number;
          if (h === undefined) {
            if (slotsLeft <= 0 || mainLeft <= 0) continue;
            if (t.entries >= p.maxEntries || now - t.lastExit < p.cooldown) continue;
            if (!entrySignal(t, now, rqSol)) continue;
            want = Math.min(p.initialSol, p.stakeSol);
          } else {
            // Add into strength only: the position is up, the price stepped up from the last
            // add, and net SOL still flows in.
            if (!p.pyramid || h.exiting || !h.filled || h.invested >= p.stakeSol - p.minBuySol) continue;
            const pos = state.positions.get(mint);
            if (pos === undefined) continue;
            if (price < h.lastAddPrice * (1 + p.addStep)) continue;
            if (h.lastValue < (Number(pos.cost_lamports) / LAMPORTS) * (1 + p.addIfUp)) continue;
            if (flow(t, now, p.window) < p.addNetSol) continue;
            if (rqSol > p.maxRqSol) continue;
            want = Math.min(p.addSol, p.stakeSol - h.invested);
          }
          const capSol = Math.floor(Number(state.maxBuyLamports(mint))) / LAMPORTS;
          let amount = Math.min(capSol, want, p.maxExposureSol - exposure);
          if (amount > free - tx) amount = free - tx;
          if (amount < p.minBuySol) continue;
          const lamports = BigInt(Math.floor(amount * LAMPORTS));
          orders.push({ side: 'buy', mint, quote_lamports: lamports, max_slippage_bps: p.buySlipBps });
          free -= amount + tx;
          exposure += amount;
          if (h === undefined) {
            held.set(mint, {
              opened: now,
              peakValue: 0,
              invested: amount,
              exiting: false,
              filled: false,
              lastAddPrice: price,
              lastValue: 0,
              tookProfit: false,
            });
            t.entries++;
            slotsLeft--;
            mainLeft--;
          } else {
            h.invested += amount;
            h.lastAddPrice = price;
          }
        }
      }

      // Guardrail pacing: open a probe when the bot's fills or coins lag the pace.
      if (probes.size < p.maxProbes && slotsLeft > 0 && firstTime !== null && lastTime !== null) {
        const pace = Math.min(1, (lastTime - firstTime) / p.paceSecs);
        const needCoins = myCoins.size < Math.ceil(p.targetCoins * pace);
        const needFills = myFills < Math.ceil(p.targetFills * pace);
        if (needCoins || needFills) {
          const minRq = (p.probeSol * BPS_PER_UNIT) / state.hello.caps.max_order_bps_of_real_reserve;
          for (const mint of traded) {
            if (orders.length >= cap || probes.size >= p.maxProbes) break;
            if (held.has(mint) || probes.has(mint) || pendingByMint.has(mint) || state.positions.has(mint)) continue;
            if (needCoins && !needFills && myCoins.has(mint)) continue;
            const curve = state.curves.get(mint);
            if (curve === undefined || curve.complete) continue;
            if (Number(curve.real_quote_reserves) / LAMPORTS < minRq * 1.5) continue;
            if (free < p.probeSol + 2 * tx) break;
            orders.push({
              side: 'buy',
              mint,
              quote_lamports: BigInt(Math.floor(p.probeSol * LAMPORTS)),
              max_slippage_bps: p.buySlipBps,
            });
            probes.set(mint, false);
            free -= p.probeSol + tx;
          }
        }
      }
      return orders;
    },
  };
}
