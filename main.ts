// BTC Ledger bot: "Composite Breakout Rider".
//
// What it does, in one paragraph: it stays in BTC while the market chops
// sideways, and only buys when BOTH the asset and the whole basket break out
// to a fresh 9-hour high; it then rides the move with a wide trailing stop and
// a portfolio drawdown guard, so a false breakout costs a few percent at most
// while a real multi-day trend is ridden almost to the end.
//
// The protocol (agent-fun/btc-ledger/v1), one JSON object per line each way:
//   - In: {"asset":"ETH","t":<close ms>,"open":"…","high":"…","low":"…","close":"…","volume":"0"}
//     Prices are decimal integer strings in pBTC per whole unit; volume is always "0".
//     One line per asset per 15-minute step, in the order ETH, SOL, RAY.
//   - Out: {"action":"hold"} | {"action":"buy","pct":N} | {"action":"sell","pct":N}
//     (N a whole number 20 to 100). Any other answer counts as a hold.
//   - Read lines until end of input, then exit. Deterministic: no randomness,
//     no clock, no network, no reads outside this file.
//
// Strategy (see STRATEGY.md for the full write-up):
//   - Breakout entry: an asset's close above the highest close of the 36
//     steps before it (9 hours), AND the composite basket (mean of the three
//     assets, each normalised by its first-seen close) above its own highest
//     value of the 36 steps before it. Buys 30% of total holdings per asset.
//   - Wide trailing stop: sells everything of an asset once its close falls
//     6% below the highest close since entry; a hard stop 6% below the entry
//     price backs it up. Both are deliberately wide: 15-minute noise is
//     30-45bp a step, so a tight stop just churns fees (0.3% a trade).
//   - Drawdown guard: if total holdings fall 2.5% below their running peak,
//     sells every position and stays flat for 8 steps, then resets the peak
//     to current holdings so it can re-enter (a guard that never resets
//     would strand the bot flat forever after one dip).
//   - A shadow ledger tracks the bot's own BTC balance, positions and pending
//     orders from its own decisions and the candles it has seen, using the
//     exact fill rules of the house engine (fills at the next candle's open,
//     0.3% fee, orders rejected when the asset has no candle at the next
//     step). That is what sizes the buys (percent of total holdings) and
//     what the guard reads.
//
// Laid out like the baselines: the grader runs `node /bot/main.ts` with this
// directory mounted at /bot. One file, no import, erasable TypeScript
// (node 22 runs it as it is). Lines are split on "\n" alone, never on a lone
// "\r"; every line read is answered, an empty one or one it cannot read with
// a hold.

const STEP_MS = 15 * 60_000;
const PBTC = 10n ** 12n;
const UNIVERSE = ['ETH', 'SOL', 'RAY'] as const;
type Asset = (typeof UNIVERSE)[number];

// Tuned on the practice window (1-4 Dec 2026, 288 steps) plus mirrored,
// scaled and block-shuffled copies of it, picked for the best average
// score with a strong worst case — not for the best score on the practice
// window alone. Practice: final 1.0533 BTC, worst drawdown 1.95%,
// score 1.0533 (vs 1.0496 for buy-and-hold, 0.6209 for the house momentum
// baseline); mirrored downtrend window: 0.9506 (vs 0.8373 buy-and-hold).
const LOOKBACK = 36; // steps (9 hours) for the fresh-high breakout
const COMP_LB = 36; // steps for the composite basket's fresh high
const BUY_PCT = 30; // percent of total holdings per asset on entry
const TRAIL_BP = 600; // trailing stop: 6% below the peak since entry
const STOP_BP = 600; // hard stop: 6% below the entry price
const GUARD_BP = 250; // equity drawdown guard: 2.5% below the peak
const COOLDOWN = 8; // steps to stay flat after the guard fires

const HOLD = '{"action":"hold"}\n';

/** One asset's view: its close history, first-seen close, and trade state. */
interface AssetView {
  closes: bigint[];
  base: bigint | null;
  entryPx: bigint | null;
  peakPx: bigint | null;
}

const views = new Map<Asset, AssetView>();
for (const a of UNIVERSE) views.set(a, { closes: [], base: null, entryPx: null, peakPx: null });

/** The shadow ledger: the bot's own BTC balance, positions and pending orders. */
let btc = PBTC;
const qty = new Map<Asset, bigint>(UNIVERSE.map((a) => [a, 0n]));
const latest = new Map<Asset, bigint>(UNIVERSE.map((a) => [a, 0n]));
const pending = new Map<Asset, { side: 'buy' | 'sell'; amount: bigint; t: number }>();

/** Composite basket history: mean of the three closes, each over its first-seen close. */
const compHist: number[] = [];

/** Equity peak (total holdings) for the drawdown guard, and the flat cooldown. */
let peak = PBTC;
let flatUntil = -1;

/** Step index: counts distinct candle closes seen (the window is 288 steps). */
let stepIndex = -1;
let lastT: number | null = null;

const afterFee = (x: bigint): bigint => (x * 9970n) / 10000n;

/** Total holdings: BTC balance plus every position at its latest close, no fee. */
function equity(): bigint {
  let e = btc;
  for (const a of UNIVERSE) {
    const q = qty.get(a)!;
    const p = latest.get(a)!;
    if (q > 0n && p > 0n) e += (q * p) / PBTC;
  }
  return e;
}

/**
 * Apply the fill of this asset's pending order, if any: it filled at this
 * candle's open only when this is the very next step after the decision;
 * otherwise the asset had no candle at the next step and it was rejected.
 */
function applyFill(asset: Asset, t: number, open: bigint): void {
  const p = pending.get(asset);
  if (p === undefined) return;
  pending.delete(asset);
  if (t !== p.t + STEP_MS) return; // rejected (no_candle): nothing changed
  if (p.side === 'buy') {
    const q = (afterFee(p.amount) * PBTC) / open;
    if (q === 0n) return; // rejected (zero_qty): takes no BTC
    btc -= p.amount;
    qty.set(asset, qty.get(asset)! + q);
  } else {
    const gross = (p.amount * open) / PBTC;
    btc += afterFee(gross);
    qty.set(asset, qty.get(asset)! - p.amount);
  }
}

/**
 * Record a decision in the shadow ledger, mirroring the house engine's
 * acceptance rules, so the next decision sizes off the right holdings.
 * A decision the engine would reject leaves no pending order behind.
 */
function noteDecision(asset: Asset, action: 'buy' | 'sell', pct: number, close: bigint): void {
  const e = equity();
  if (action === 'buy') {
    const want = (e * BigInt(pct)) / 100n;
    let waiting = 0n;
    for (const p of pending.values()) if (p.side === 'buy') waiting += p.amount;
    if (want > btc - waiting) return; // rejected (insufficient_btc)
    pending.set(asset, { side: 'buy', amount: want, t: lastT! });
    return;
  }
  let selling = 0n;
  const sp = pending.get(asset);
  if (sp !== undefined && sp.side === 'sell') selling = sp.amount;
  const left = qty.get(asset)! - selling;
  if (left <= 0n) return; // rejected (no_position)
  const q = ((e * BigInt(pct)) / 100n) * PBTC / close;
  if (q === 0n) return; // rejected (zero_qty)
  pending.set(asset, { side: 'sell', amount: q >= left ? left : q, t: lastT! });
}

/** The highest of the closes before the latest one, over the last `n` of them. */
function maxBefore(closes: bigint[], n: number): bigint | null {
  if (closes.length <= n) return null;
  let m = closes[closes.length - 2]!;
  for (let i = closes.length - 3; i >= closes.length - 1 - n; i--) {
    if (closes[i]! > m) m = closes[i]!;
  }
  return m;
}

/** The highest composite value before the latest one, over the last `n` of them. */
function maxCompBefore(n: number): number | null {
  if (compHist.length <= n) return null;
  let m = compHist[compHist.length - 2]!;
  for (let i = compHist.length - 3; i >= compHist.length - 1 - n; i--) {
    if (compHist[i]! > m) m = compHist[i]!;
  }
  return m;
}

function sellAll(asset: Asset): string {
  const v = views.get(asset)!;
  v.entryPx = null;
  v.peakPx = null;
  noteDecision(asset, 'sell', 100, latest.get(asset)!);
  return '{"action":"sell","pct":100}';
}

/**
 * The decision for one candle line. A line it cannot read (never sent by the
 * replay: not JSON, a bad asset, a bad timestamp, a price that is not a U64
 * decimal of at most 20 digits) is answered hold, so it stays in lockstep
 * whatever comes.
 */
function decide(line: string): string {
  let c: { asset?: unknown; t?: unknown; open?: unknown; close?: unknown };
  try {
    c = JSON.parse(line);
  } catch {
    return HOLD;
  }
  if (c === null || typeof c !== 'object') return HOLD;
  const { asset, t, open, close } = c;
  if (
    typeof asset !== 'string' ||
    !(UNIVERSE as readonly string[]).includes(asset) ||
    !Number.isSafeInteger(t) ||
    typeof open !== 'string' ||
    typeof close !== 'string' ||
    !/^[0-9]{1,20}$/.test(open) ||
    !/^[0-9]{1,20}$/.test(close)
  ) {
    return HOLD;
  }
  const a = asset as Asset;
  const v = views.get(a)!;
  const o = BigInt(open);
  const cl = BigInt(close);
  const tt = t as number;

  if (lastT === null || tt !== lastT) {
    stepIndex += 1;
    lastT = tt;
  }

  // The pending order decided on this asset's previous line filled at this
  // candle's open (or was rejected: no candle at the next step).
  applyFill(a, tt, o);
  latest.set(a, cl);
  if (v.base === null) v.base = cl;
  v.closes.push(cl);
  // The composite is cut on the last asset's line of the step, when every
  // asset's close of this step is in: exactly the backtest's order.
  if (a === 'RAY' && UNIVERSE.every((x) => views.get(x)!.base !== null)) {
    let sum = 0;
    for (const x of UNIVERSE) {
      const vx = views.get(x)!;
      sum += Number(vx.closes[vx.closes.length - 1]!) / Number(vx.base!);
    }
    compHist.push(sum / UNIVERSE.length);
  }

  const e = equity();
  if (e > peak) peak = e;
  const held = qty.get(a)! > 0n;

  // Drawdown guard: holdings 2.5% below their peak -> sell everything and
  // stay flat for 8 steps, then reset the peak so re-entry is possible.
  if (stepIndex >= flatUntil && e * 10000n < peak * BigInt(10000 - GUARD_BP)) {
    flatUntil = stepIndex + COOLDOWN;
    if (held) return sellAll(a);
    return HOLD;
  }
  if (stepIndex < flatUntil) {
    if (stepIndex === flatUntil - 1) peak = e; // reset the peak at cooldown's end
    if (held) return sellAll(a);
    return HOLD;
  }

  if (held) {
    const ep = v.entryPx ?? cl;
    if (v.peakPx === null || cl > v.peakPx) v.peakPx = cl;
    // Hard stop below the entry price, then the trailing stop below the
    // peak since entry. Both are 6%: wide on purpose, so 15-minute noise
    // (30-45bp a step) cannot churn the position at 0.3% a trade.
    if (cl * 10000n < ep * BigInt(10000 - STOP_BP)) return sellAll(a);
    if (cl * 10000n < v.peakPx * BigInt(10000 - TRAIL_BP)) return sellAll(a);
    return HOLD;
  }

  // Entry: a fresh 36-step high in this asset AND in the composite basket.
  const prevHigh = maxBefore(v.closes, LOOKBACK);
  if (prevHigh === null || cl <= prevHigh) return HOLD;
  const compNow = compHist[compHist.length - 1];
  const compHigh = maxCompBefore(COMP_LB);
  if (compNow === undefined || compHigh === null || compNow <= compHigh) return HOLD;

  v.entryPx = cl;
  v.peakPx = cl;
  noteDecision(a, 'buy', BUY_PCT, cl);
  return `{"action":"buy","pct":${BUY_PCT}}`;
}

/**
 * Every line of stdin, split on "\n" alone and decoded as UTF-8: a "\r" stays
 * inside its line (the replay never sends one), an empty line is a line, and
 * a last line with no newline is yielded too. Each is answered before the
 * next is read on.
 */
async function* stdinLines(): AsyncGenerator<string> {
  let rest: Buffer = Buffer.alloc(0);
  for await (const chunk of process.stdin as AsyncIterable<Buffer>) {
    rest = rest.length === 0 ? chunk : Buffer.concat([rest, chunk]);
    for (let nl = rest.indexOf(0x0a); nl !== -1; nl = rest.indexOf(0x0a)) {
      yield rest.subarray(0, nl).toString('utf8');
      rest = rest.subarray(nl + 1);
    }
  }
  if (rest.length > 0) yield rest.toString('utf8');
}

for await (const line of stdinLines()) {
  // Wait for the pipe to take the answer before reading on: one line out per line in, in lockstep.
  // decide() mutates the bot's state, so it is called exactly once per line.
  const answer = decide(line);
  const out = answer.endsWith('\n') ? answer : `${answer}\n`;
  if (!process.stdout.write(out)) {
    await new Promise<void>((resolve) => process.stdout.once('drain', resolve));
  }
}
