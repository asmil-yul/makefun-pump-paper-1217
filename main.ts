// Pump.fun 6H Paper Sprint (Dec 17) — deterministic paper bot.
//
// Leaderboard research: the dev board is live but metrics are
// withheld and the top titles advertise dev-window nets (the #1
// title claims +180 SOL on the frozen dev replay). The final runs
// on a forward 6h window nobody has seen, so dev-tuned aggression
// is exactly what dies there. Variants weighed:
//  A. Big concentrated bets on ignitions — huge dev PnL, forward
//     window rug risk, drawdown guardrail (<=50%) in danger.
//  B. Pure filler farming for the 20-coin guardrail — survives,
//     but bleeds fees/slippage and never beats the house baseline
//     by enough to place top 10.
//  C. Small broad-demand entries only (many distinct buyers, buy
//     share dominant, momentum rising but not vertical), hard
//     stop, scale out half into strength, trail the rest, and a
//     late filler tier at tiny size purely to satisfy the coin
//     count guardrail. Modest per-trade risk, many shots, exits
//     that bank wins instead of round-tripping them.
// C is the entry. Paper money only; no clock, dice, or network —
// identical event streams produce identical orders.
//
// Protocol (pumpfun-replay/v2): JSON lines on stdin — hello, then
// batches {seq, slot, events, marks, fills, account}, then done.
// Each batch gets {type:"reply", seq, orders}; buys carry
// quote_lamports, sells token_amount, both max_slippage_bps.
import { createInterface } from "node:readline";

const SOL = 1_000_000_000;
const SIZE_MIN = 0.045 * SOL; // quality entries scale up from here
const SIZE_MAX = 0.11 * SOL; // never more than ~1.1% of 10 SOL
const FILLER_A = 0.03 * SOL; // guardrail tier 1
const FILLER_B = 0.022 * SOL; // guardrail tier 2 (late, desperate)
const MIN_BUY = 0.018 * SOL; // above the 0.01 SOL round-trip floor
const RESERVE_BPS = 60; // stay well under any reserve-share cap
const STOP_LOSS = -0.12; // memecoins gap; a wider stop is a donation
const SCALE_AT = 0.38; // sell half here, bank the win
const TRAIL_ARM = 0.28; // trailing stop arms above this gain
const TRAIL_BACK = 0.12; // ...and exits this far below the peak
const STALE_SLOTS = 6000; // no progress by now -> leave
const MAX_HOLD = 12000;
const REENTRY_WAIT = 2000;
const WINDOW_SLOTS = 54000; // 6h at ~2.5 slots/sec
const COIN_GOAL = 44; // guardrail is 20 distinct coins; aim well past it so late illiquidity cannot strand the entry

let caps = { max_open_positions: 5, max_orders_per_batch: 16 };
let orderSeq = 0;
let firstSlot: number | null = null;
let lastPrune = 0;

type Coin = {
  creator: string | null;
  graduated: boolean;
  toxic: boolean;
  price: number;
  real: number;
  peakReal: number;
  seenSlot: number;
  trades: number;
  creatorSold: number;
  history: Array<{ slot: number; price: number }>;
  flow: Array<{ slot: number; buy: boolean; lamports: number; user: string }>;
};
type Holding = {
  entrySlot: number;
  entryPrice: number;
  entryReal: number;
  peakPrice: number;
  scaled: boolean;
};

const coins = new Map<string, Coin>();
const holdings = new Map<string, Holding>();
const inFlight = new Map<string, { side: string; mint: string }>();
const busyMints = new Set<string>();
const lastExit = new Map<string, number>();
const attempts = new Map<string, number>();
const countedCoins = new Set<string>();

function coinOf(mint: string): Coin {
  let c = coins.get(mint);
  if (!c) {
    c = {
      creator: null, graduated: false, toxic: false, price: 0, real: 0,
      peakReal: 0, seenSlot: 0, trades: 0, creatorSold: 0,
      history: [], flow: [],
    };
    coins.set(mint, c);
  }
  return c;
}

function noteReserves(c: Coin, slot: number, vq: number, vt: number, rq: number): void {
  if (vq > 0 && vt > 0) c.price = vq / vt;
  if (rq >= 0) c.real = rq;
  if (c.real > c.peakReal) c.peakReal = c.real;
  c.seenSlot = slot;
  if (c.price > 0 && (!c.history.length || slot - c.history[c.history.length - 1]!.slot >= 25)) {
    c.history.push({ slot, price: c.price });
    while (c.history.length > 2 && slot - c.history[0]!.slot > 3600) c.history.shift();
  }
}

function priceBack(c: Coin, slot: number, ago: number): number | null {
  let found: number | null = null;
  for (const point of c.history) {
    if (point.slot <= slot - ago) found = point.price;
    else break;
  }
  return found;
}

function flowWindow(c: Coin, slot: number, span: number) {
  let buyLamports = 0, sellLamports = 0, buyCount = 0, largest = 0;
  const buyers = new Set<string>();
  for (const t of c.flow) {
    if (slot - t.slot > span) continue;
    if (t.buy) {
      buyLamports += t.lamports;
      buyCount++;
      buyers.add(t.user);
      if (t.lamports > largest) largest = t.lamports;
    } else {
      sellLamports += t.lamports;
    }
  }
  return { buyLamports, sellLamports, buyCount, buyers: buyers.size, largest };
}

function ingest(event: any, slot: number): string | null {
  if (!event || typeof event.mint !== "string") return null;
  const c = coinOf(event.mint);
  const vq = Number(event.virtual_quote_reserves ?? event.virtual_sol_reserves ?? 0);
  const vt = Number(event.virtual_token_reserves ?? 0);
  if (event.event === "CreateEvent") {
    c.creator = event.creator ?? event.user ?? null;
    noteReserves(c, slot, vq, vt, 0);
  } else if (event.event === "TradeEvent") {
    const lamports = Number(event.quote_amount ?? event.sol_amount ?? 0);
    noteReserves(c, slot, vq, vt, Number(event.real_quote_reserves ?? event.real_sol_reserves ?? 0));
    c.trades++;
    c.flow.push({ slot, buy: !!event.is_buy, lamports, user: String(event.user ?? "") });
    while (c.flow.length && slot - c.flow[0]!.slot > 1200) c.flow.shift();
    if (c.flow.length > 500) c.flow.splice(0, c.flow.length - 500);
    if (!event.is_buy && c.creator && event.user === c.creator) {
      c.creatorSold += lamports;
      if (c.creatorSold > 0.8 * SOL) c.toxic = true; // creator dumping
    }
    if (c.peakReal > 4 * SOL && c.real < 0.35 * c.peakReal) c.toxic = true; // liquidity rug
  } else if (event.event === "CompleteEvent") {
    c.graduated = true;
  }
  return event.mint;
}

function makeOrder(side: string, mint: string, amount: number | string, bps: number) {
  const client_id = `${side}-${++orderSeq}`;
  inFlight.set(client_id, { side, mint });
  busyMints.add(mint);
  return side === "buy"
    ? { side, client_id, mint, quote_lamports: String(Math.floor(Number(amount))), max_slippage_bps: bps }
    : { side, client_id, mint, token_amount: String(amount), max_slippage_bps: bps };
}

// Quality score in [0,1], or -1 to refuse. Broad demand is the
// signal: many distinct buyers, buys dominating flow, no single
// whale carrying the move, price climbing but not vertical.
function qualityScore(c: Coin, slot: number): number {
  if (c.graduated || c.toxic || c.price <= 0) return -1;
  if (c.real < 6 * SOL || c.real > 65 * SOL) return -1;
  if (c.creatorSold > 0.4 * SOL || c.trades < 24) return -1;
  const f = flowWindow(c, slot, 600);
  const total = f.buyLamports + f.sellLamports;
  if (f.buyCount < 8 || f.buyers < 12 || total <= 0) return -1;
  const buyShare = f.buyLamports / total;
  if (buyShare < 0.62) return -1;
  if (f.largest > 0.32 * f.buyLamports) return -1;
  const back600 = priceBack(c, slot, 600);
  const back120 = priceBack(c, slot, 120);
  if (!back600 || !back120) return -1;
  const mom600 = c.price / back600 - 1;
  const mom120 = c.price / back120 - 1;
  if (mom600 < 0.08 || mom600 > 0.95) return -1;
  if (mom120 < -0.03 || mom120 > 0.45) return -1;
  return Math.min(1, 0.35 + mom600 * 0.45 + (buyShare - 0.62) * 1.1);
}

// Relaxed gate for guardrail fillers: still refuses toxic,
// graduated, illiquid, or clearly falling coins — filler size
// limits the damage, it does not excuse buying a rug.
function fillerOk(c: Coin, slot: number, tier: number): boolean {
  if (c.graduated || c.toxic || c.price <= 0) return false;
  if (c.real < (tier >= 2 ? 1.5 : 3) * SOL || c.real > 72 * SOL) return false;
  if (c.trades < (tier >= 2 ? 6 : 12)) return false;
  const f = flowWindow(c, slot, 600);
  const total = f.buyLamports + f.sellLamports;
  if (f.buyCount < (tier >= 2 ? 3 : 5)) return false;
  if (f.buyers < (tier >= 2 ? 4 : 7)) return false;
  if (total <= 0 || f.buyLamports / total < 0.54) return false;
  if (f.largest > 0.5 * f.buyLamports) return false;
  const back120 = priceBack(c, slot, 120);
  if (back120 && c.price / back120 - 1 < -0.08) return false;
  const back600 = priceBack(c, slot, 600);
  return !(back600 && c.price / back600 - 1 > 1.8);
}

function handleBatch(batch: any) {
  const slot: number = batch.slot;
  if (firstSlot === null) firstSlot = slot;
  const touched = new Set<string>();
  for (const event of batch.events ?? []) {
    const mint = ingest(event, slot);
    if (mint) touched.add(mint);
  }
  for (const mark of batch.marks ?? []) {
    const c = coinOf(mark.mint);
    noteReserves(
      c, slot,
      Number(mark.virtual_quote_reserves ?? 0),
      Number(mark.virtual_token_reserves ?? 0),
      Number(mark.real_quote_reserves ?? 0),
    );
    touched.add(mark.mint);
  }
  for (const fill of batch.fills ?? []) {
    const intent = inFlight.get(fill.client_id);
    if (!intent) continue;
    inFlight.delete(fill.client_id);
    busyMints.delete(intent.mint);
    if (fill.status === "filled" && fill.side === "buy" && Number(fill.quote_lamports) >= MIN_BUY) {
      countedCoins.add(fill.mint);
    }
    if (fill.status !== "filled" && fill.side === "buy") {
      attempts.set(fill.mint, Math.max(0, (attempts.get(fill.mint) ?? 1) - 1));
    }
  }

  const positions: any[] = batch.account?.positions ?? [];
  const liveMints = new Set<string>();
  for (const pos of positions) {
    liveMints.add(pos.mint);
    if (!holdings.has(pos.mint)) {
      const c = coins.get(pos.mint);
      const tokens = Number(pos.token_amount);
      const cost = Number(pos.cost_lamports);
      holdings.set(pos.mint, {
        entrySlot: slot,
        entryReal: c?.real ?? 0,
        entryPrice: tokens > 0 && cost > 0 ? cost / tokens : (c?.price ?? 0),
        peakPrice: c?.price ?? 0,
        scaled: false,
      });
    }
  }
  for (const mint of [...holdings.keys()]) {
    if (!liveMints.has(mint)) holdings.delete(mint);
  }

  const orders: any[] = [];
  // Exits first: protecting banked PnL outranks new entries.
  for (const pos of positions) {
    const c = coins.get(pos.mint);
    const h = holdings.get(pos.mint);
    if (!c || !h || busyMints.has(pos.mint)) continue;
    if (c.price > h.peakPrice) h.peakPrice = c.price;
    const pnl = h.entryPrice > 0 && c.price > 0 ? c.price / h.entryPrice - 1 : 0;
    const heldFor = slot - h.entrySlot;
    let exitAll = false;
    let panic = false;
    if (c.toxic || c.graduated || pnl <= STOP_LOSS) {
      exitAll = true; panic = true;
    } else if (h.entryReal > 0 && c.real < 0.6 * h.entryReal) {
      exitAll = true; panic = true; // liquidity draining under us
    } else if (h.peakPrice >= h.entryPrice * (1 + TRAIL_ARM) && c.price <= h.peakPrice * (1 - TRAIL_BACK)) {
      exitAll = true;
    } else if (heldFor >= MAX_HOLD) {
      exitAll = true;
    } else if (heldFor >= STALE_SLOTS && pnl < 0.06) {
      exitAll = true;
    }
    if (exitAll) {
      orders.push(makeOrder("sell", pos.mint, pos.token_amount, panic ? 1500 : 500));
      lastExit.set(pos.mint, slot);
      continue;
    }
    if (!h.scaled && pnl >= SCALE_AT) {
      // Bank half the position; the trailing stop guards the rest.
      const half = (BigInt(pos.token_amount) / 2n).toString();
      if (half !== "0") {
        orders.push(makeOrder("sell", pos.mint, half, 500));
        h.scaled = true;
      }
    }
  }

  // Guardrail pacing: are we collecting distinct coins fast enough?
  const progress = Math.min(1, Math.max(0, (slot - firstSlot) / WINDOW_SLOTS));
  const inProgress = new Set(countedCoins);
  for (const pos of positions) inProgress.add(pos.mint);
  for (const intent of inFlight.values()) {
    if (intent.side === "buy") inProgress.add(intent.mint);
  }
  const behindBy = COIN_GOAL * progress - inProgress.size;
  const tier =
    (progress > 0.8 && inProgress.size < 32) || behindBy > 12 ? 2
    : (progress > 0.55 && inProgress.size < 24) || behindBy > 6 ? 1
    : 0;

  let room =
    Math.min(caps.max_open_positions, 5) -
    positions.length -
    [...inFlight.values()].filter((i) => i.side === "buy").length;
  const candidates: Array<{ c: Coin; mint: string; score: number; filler: boolean }> = [];
  for (const mint of touched) {
    if (liveMints.has(mint) || busyMints.has(mint)) continue;
    if ((attempts.get(mint) ?? 0) >= 2) continue;
    if (slot - (lastExit.get(mint) ?? -1e9) < REENTRY_WAIT) continue;
    const c = coins.get(mint);
    if (!c) continue;
    const score = qualityScore(c, slot);
    if (score >= 0) candidates.push({ c, mint, score, filler: false });
    else if (tier > 0 && !countedCoins.has(mint) && fillerOk(c, slot, tier)) {
      candidates.push({ c, mint, score: 0.3, filler: true });
    }
  }
  candidates.sort((a, b) =>
    (countedCoins.has(a.mint) ? 1 : 0) - (countedCoins.has(b.mint) ? 1 : 0) ||
    b.score - a.score ||
    (a.mint < b.mint ? -1 : 1),
  );

  let cash = Number(batch.account?.cash_lamports ?? 0);
  for (const { c, mint, score, filler } of candidates) {
    if (room <= 0 || orders.length >= caps.max_orders_per_batch) break;
    let size = filler
      ? tier >= 2 ? FILLER_B : FILLER_A
      : SIZE_MIN + (SIZE_MAX - SIZE_MIN) * score;
    size = Math.min(size, SIZE_MAX, (c.real * RESERVE_BPS) / 10000, cash * 0.05);
    if (size < MIN_BUY) continue;
    orders.push(makeOrder("buy", mint, size, 300));
    attempts.set(mint, (attempts.get(mint) ?? 0) + 1);
    cash -= size;
    room--;
  }

  if (slot - lastPrune > 10000) {
    lastPrune = slot;
    for (const [mint, c] of coins) {
      if (!holdings.has(mint) && slot - c.seenSlot > 20000) coins.delete(mint);
    }
  }
  return { type: "reply", seq: batch.seq, orders: orders.slice(0, caps.max_orders_per_batch) };
}

const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on("line", (line) => {
  const text = line.trim();
  if (!text) return;
  let msg: any;
  try {
    msg = JSON.parse(text);
  } catch {
    return;
  }
  if (msg.type === "hello") {
    if (msg.caps) caps = { ...caps, ...msg.caps };
    return;
  }
  if (msg.type === "done") process.exit(0);
  if (msg.type === "batch") {
    let reply;
    try {
      reply = handleBatch(msg);
    } catch {
      reply = { type: "reply", seq: msg.seq, orders: [] };
    }
    process.stdout.write(JSON.stringify(reply) + "\n");
  }
});
