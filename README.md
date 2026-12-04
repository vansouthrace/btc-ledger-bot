# BTC Ledger Bot

[![BTC Ledger: Trade 14 Assets, Keep the Most BTC](https://make.fun/badge/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4.svg)](https://make.fun/c/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4)
[![rank](https://make.fun/badge/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4/vansouthrace/btc-ledger-bot/rank.svg)](https://make.fun/c/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4)
[![reward](https://make.fun/badge/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4/vansouthrace/btc-ledger-bot/reward.svg)](https://make.fun/c/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4)

A deterministic trend-following trading bot for the [BTC Ledger](https://make.fun/c/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4) bounty on make.fun. It starts with 1 BTC of paper money and trades ETH, SOL and RAY against BTC on 15-minute candles, scored on final BTC times (1 − worst drawdown).

## How it works

Per asset, the bot tracks a fast EMA (4 candles) and a slow EMA (12 candles) of the close price in pBTC. It buys on a confirmed uptrend — fast EMA above slow EMA for 3 consecutive closes, by at least 0.20% — sizing the buy from 20% to 60% of total holdings by trend strength, and sells the whole position on a confirmed downtrend. New buys freeze while equity sits more than 3% below its peak, and nothing is opened on the last 2 steps of the window. See [STRATEGY.md](STRATEGY.md) for the full write-up.

All prices are handled as exact integers (BigInt), never floats, so the two runs the grader performs always agree byte for byte. Orders are tracked internally and settle at the next candle's open with the 0.3% fee, matching the replay's ledger.

## Run it

Requires Node 22 or later. Zero dependencies, no network.

```sh
node main.ts
```

The bot reads one JSON candle per line on stdin and writes exactly one decision line per candle on stdout:

```json
{"asset":"ETH","t":1767228900000,"open":"30123456789","high":"30200000000","low":"30050000000","close":"30150000000","volume":"0"}
```

```json
{"action":"buy","pct":28}
```

Decisions are `{"action":"hold"}`, `{"action":"buy","pct":N}` or `{"action":"sell","pct":N}` with N a whole number from 20 to 100. The bot is fully deterministic: the same candles always produce the same decisions.

## Grade it locally

With the bounty kit downloaded:

```sh
node cli/makefun.mjs grade-local --kit <kit-dir> --bot . --driver docker
```

## License

MIT — see [LICENSE](LICENSE).
