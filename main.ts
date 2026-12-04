// BTC Ledger bot: per-asset EMA trend-following with drawdown control.
//
// Reads one 15-minute candle per line on stdin (agent-fun/btc-ledger/v1):
//   {"asset":"ETH","t":<ms>,"open":"…","high":"…","low":"…","close":"…","volume":"0"}
// Prices are decimal integer strings in pBTC (10^-12 BTC) per whole unit.
// Answers exactly one decision line per candle on stdout:
//   {"action":"hold"} | {"action":"buy","pct":N} | {"action":"sell","pct":N}, N whole 20..100.
//
// Fully deterministic: no randomness, no clock, no Date.now(), no network.
// All prices are compared and tracked as BigInt; no float ever touches a price.
//
// Strategy (see STRATEGY.md for the full write-up):
//   * Per asset, a fast EMA (4 candles) and a slow EMA (12 candles) of the close.
//   * Buy when the fast EMA has sat above the slow EMA for 3+ consecutive
//     closes (confirmed uptrend) and the bot holds none of that asset.
//   * Sell everything when the fast EMA has sat below the slow EMA for 3+
//     consecutive closes (confirmed downtrend) and the bot holds some.
//   * Buy size scales with trend strength, 20%..60% of total holdings, so a
//     cash buffer always remains and no single asset can eat the whole stack.
//   * Drawdown control: when equity falls more than 3% below its peak, no new
//     buys are opened until it recovers (sells still run).
//   * No new position is opened on the last 2 steps: an order decided there
//     never fills, so it would only waste the trade.
//   * A single-candle spike never triggers a trade: the crossover must survive
//     two more candles first.

const STEP_MS = 15 * 60_000;
const START_PBTC = 1_000_000_000_000n; // 1 BTC in pBTC
const SCALE = 1_000_000_000_000n; // quantity is counted in 10^-12 units
const FAST_N = 4n; // fast EMA length in candles
const SLOW_N = 12n; // slow EMA length in candles
const CONFIRM = 3; // consecutive closes a crossover must survive
const MIN_STRENGTH_BPS = 20; // fast must beat slow by >= 0.20% to buy
const MAX_DRAWDOWN_BPS = 300; // stop new buys when equity is >3% below its peak
const FINAL_STEPS_NO_BUY = 2; // never open a position on the last 2 steps: it cannot fill
const TOTAL_STEPS = 288; // the replay window is 288 fifteen-minute steps
const HOLD = { action: 'hold' } as const;

interface Pending {
  side: 'buy' | 'sell';
  t: number;
  spend: bigint; // buy: pBTC spent at fill; sell: unused (qty is what matters)
  qty: bigint; // sell: pUnits sold at fill; buy: unused (computed at fill)
}

interface AssetState {
  fast: bigint | null; // fast EMA of close, pBTC
  slow: bigint | null; // slow EMA of close, pBTC
  up: number; // consecutive closes with fast > slow
  down: number; // consecutive closes with fast < slow
  qty: bigint; // position held, in 10^-12 units
  lastClose: bigint; // latest close seen, pBTC per whole unit
  pending: Pending | null;
  lines: number; // candles seen for this asset
}

const assets = new Map<string, AssetState>();
let cash = START_PBTC; // BTC balance, pBTC
let stepsSeen = 0;
let lastStepT = -1;
let equityPeak = START_PBTC; // highest total holdings seen so far, pBTC

/** EMA step with exact integer math: ema += (price - ema) * 2 / (n + 1). */
function emaStep(ema: bigint, price: bigint, n: bigint): bigint {
  return ema + ((price - ema) * 2n) / (n + 1n);
}

/** Total holdings E: cash plus every position valued at its latest close. */
function totalHoldings(): bigint {
  let e = cash;
  for (const a of assets.values()) {
    if (a.qty > 0n && a.lastClose > 0n) e += (a.qty * a.lastClose) / SCALE;
  }
  return e;
}

/** Trend strength in basis points: (fast - slow) / slow * 10000, floored. */
function strengthBps(fast: bigint, slow: bigint): bigint {
  if (slow <= 0n) return 0n;
  return ((fast - slow) * 10000n) / slow;
}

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

function decide(line: string): object {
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
    !Number.isSafeInteger(t) ||
    typeof open !== 'string' ||
    typeof close !== 'string' ||
    !/^[0-9]{1,20}$/.test(open) ||
    !/^[0-9]{1,20}$/.test(close)
  ) {
    return HOLD;
  }
  const tt = t as number;
  const o = BigInt(open);
  const k = BigInt(close);
  if (o <= 0n || k <= 0n) return HOLD;

  if (tt !== lastStepT) {
    lastStepT = tt;
    stepsSeen += 1;
  }

  let a = assets.get(asset);
  if (a === undefined) {
    a = { fast: null, slow: null, up: 0, down: 0, qty: 0n, lastClose: 0n, pending: null, lines: 0 };
    assets.set(asset, a);
  }
  a.lines += 1;

  // Settle the order decided on this asset's previous line: it filled at this
  // candle's open only when this candle is exactly the next step. A later
  // candle means the asset had no candle at the next step, so the order was
  // rejected and nothing changed.
  if (a.pending !== null && tt === a.pending.t + STEP_MS) {
    const p = a.pending;
    if (p.side === 'buy') {
      const qty = ((p.spend * 9970n) / 10000n) * SCALE / o;
      if (qty > 0n && p.spend <= cash) {
        cash -= p.spend;
        a.qty += qty;
      }
    } else {
      const proceeds = ((p.qty * o) / SCALE) * 9970n / 10000n;
      if (p.qty > 0n && p.qty <= a.qty) {
        cash += proceeds;
        a.qty -= p.qty;
      }
    }
  }
  a.pending = null;
  a.lastClose = k;

  // Update the EMAs from this candle's close, then count confirmation.
  a.fast = a.fast === null ? k : emaStep(a.fast, k, FAST_N);
  a.slow = a.slow === null ? k : emaStep(a.slow, k, SLOW_N);
  if (a.fast > a.slow) {
    a.up += 1;
    a.down = 0;
  } else if (a.fast < a.slow) {
    a.down += 1;
    a.up = 0;
  } else {
    a.up = 0;
    a.down = 0;
  }

  const e = totalHoldings();
  if (e > equityPeak) equityPeak = e;
  const drawdownBps = equityPeak > 0n ? ((equityPeak - e) * 10000n) / equityPeak : 0n;
  // Drawdown freeze: when equity has fallen more than 3% from its peak, stop
  // opening new positions until it recovers; sells still run so a falling
  // position can be exited.
  const buyFrozen = drawdownBps > MAX_DRAWDOWN_BPS;
  // End-of-window guard: an order decided on one of the last steps never
  // fills, so opening a position there only wastes the trade.
  const tooLateToBuy = stepsSeen > TOTAL_STEPS - FINAL_STEPS_NO_BUY;

  // SELL: confirmed downtrend and holding some of this asset. Exit the whole
  // position: a half-exit leaves the drawdown exposed for no extra upside.
  if (a.down >= CONFIRM && a.qty > 0n) {
    const sellValue = (a.qty * k) / SCALE;
    let pct = Number((sellValue * 100n) / (e > 0n ? e : 1n));
    if (pct < 20) pct = 20; // a sell above the position closes it anyway
    if (pct > 100) pct = 100;
    const qty = ((((e * BigInt(pct)) / 100n) * SCALE) / k) >= a.qty ? a.qty : (((e * BigInt(pct)) / 100n) * SCALE) / k;
    if (qty <= 0n) return HOLD;
    a.pending = { side: 'sell', t: tt, spend: 0n, qty };
    return { action: 'sell', pct };
  }

  // BUY: confirmed uptrend, strong enough to beat noise, not holding this
  // asset yet. Size scales with trend strength, capped at 60% of holdings so
  // cash always remains for the next opportunity.
  if (a.up >= CONFIRM && a.qty === 0n && !buyFrozen && !tooLateToBuy) {
    const strength = strengthBps(a.fast, a.slow);
    if (strength < MIN_STRENGTH_BPS) return HOLD;
    let pct = 20 + Number(strength / 50n);
    if (pct > 60) pct = 60;
    const spend = (e * BigInt(pct)) / 100n;
    if (spend <= 0n || spend > cash) return HOLD;
    a.pending = { side: 'buy', t: tt, spend, qty: 0n };
    return { action: 'buy', pct };
  }

  return HOLD;
}

for await (const line of stdinLines()) {
  if (!process.stdout.write(`${JSON.stringify(decide(line))}\n`)) {
    await new Promise<void>((resolve) => process.stdout.once('drain', resolve));
  }
}
