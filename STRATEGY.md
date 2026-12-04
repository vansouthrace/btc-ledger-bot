# BTC Ledger Bot — Strategy

A deterministic, trend-following trading bot for the BTC Ledger bounty. It trades
ETH, SOL and RAY against BTC on 15-minute candles, starting from 1 BTC of paper
money, and is scored on final BTC multiplied by (1 − worst drawdown). Every
decision below is computed from the candle stream alone: no randomness, no clock,
no network, no outside data.

## How it decides

Each asset gets its own independent state. The bot keeps two exponential moving
averages of the asset's close price (quoted in pBTC):

- **Fast EMA** — 4 candles. Reacts quickly to a new move.
- **Slow EMA** — 12 candles. The trend baseline.
- **Confirmation** — a crossover must survive **3 consecutive closes** before
  the bot acts, so a single-candle spike or a one-candle whipsaw never
  triggers a trade.

Prices are handled as exact integers (BigInt) throughout, so the two runs the
grader performs always produce byte-identical decisions.

### Buy

The bot buys an asset when **all** of these hold:

1. The fast EMA has been above the slow EMA for **3 consecutive closes**
   (confirmation — a single-candle spike can never trigger a trade).
2. The trend is real, not noise: fast EMA exceeds slow EMA by at least **0.20%**.
3. The bot holds **none** of that asset (one position per asset at a time).
4. Equity is **not** more than 3% below its peak (drawdown freeze, see below).
5. It is **not** one of the last 2 steps of the window (an order decided there
   never fills).

Buy size scales with trend strength: `20% + strength / 50`, capped at **60% of
total holdings**. A weak-but-confirmed trend buys 20%; a strong trend buys up
to 60%. The cap keeps a cash buffer, so the bot can still act when the next
opportunity appears, and a buy is skipped entirely when the cash on hand cannot
cover it.

### Sell

The bot sells when the fast EMA has been below the slow EMA for **3 consecutive
closes** and it holds some of that asset. It exits the **whole position** (100%
of the position, sized as a percent of total holdings, minimum 20%). A half-exit
would leave the drawdown exposed for no extra upside, and the score punishes
drawdown as hard as it rewards final BTC.

### What it does not do

- **No chasing spikes.** One up candle is never enough; the crossover must
  survive two more candles.
- **No all-in bets.** Buys are capped at 60% of holdings, and at most one
  position per asset.
- **No revenge trading.** After a sell, the bot must see a fresh 3-candle
  confirmed uptrend before it buys the same asset again.
- **No end-of-window orders.** Nothing is opened on the last 2 steps.

## Drawdown control

The score is `final BTC × (1 − worst drawdown)`, so protecting the peak matters
as much as growing it. The bot tracks total holdings (cash + every position at
its latest close) against the highest value seen so far:

- While equity is within 3% of its peak, the bot trades normally.
- Once equity falls more than 3% below its peak, **new buys freeze** until
  equity recovers. Sells keep running, so a falling position is still exited.
- Full exits on confirmed downtrends are the main drawdown defence: the bot
  would rather sit in BTC (which cannot fall against itself) than ride a
  downtrend down.

## Fills and bookkeeping

Orders fill at the **next candle's open** with a 0.3% fee, so the bot tracks
each pending order itself: a buy decided on one line is settled when the same
asset's next line arrives exactly one step (15 minutes) later; if the next line
is later, the asset had no candle at the next step and the order was rejected,
so nothing changed. The bot tracks its own cash balance and positions in exact
integers, which is what lets it size buys against real cash instead of guessing.

One subtlety worth stating plainly: the bot's internal bookkeeping is an
estimate of the replay's ledger, not the ledger itself. A buy the replay
rejects (for example, because another pending buy already committed the cash)
still looks "held" to the bot until the next line proves otherwise — the
3-candle confirmation and the cash check at decision time keep that window
narrow, and a sell that finds no position is simply a rejected order, not a
failed run.

## Worked example

Take SOL quoted in BTC. Suppose its closes drift up over a morning: the fast
EMA crosses above the slow EMA at the 10:00 candle and stays above it at 10:15
and 10:30. That third confirming close is the buy signal. If the fast EMA is
0.4% above the slow EMA, the bot buys `20 + 400/50 = 28%` of total holdings.
The order fills at the 10:45 open. Days later the trend turns: fast EMA drops
below slow EMA at 14:00 and stays below at 14:15 and 14:30, so the bot sells
the whole SOL position, filling at the 14:45 open, and sits in BTC until the
next confirmed uptrend.

## Why this shape wins

Crypto trends on 15-minute candles persist for hours, and the EMA crossover
with a 3-candle confirmation catches the middle of a move while filtering out
most whipsaws. Full exits cap the damage of a reversal, the 60% buy cap and
cash buffer keep the bot liquid, and the drawdown freeze stops it from buying
into a slide. Steady small wins, shallow drawdowns — exactly what the score
rewards.
