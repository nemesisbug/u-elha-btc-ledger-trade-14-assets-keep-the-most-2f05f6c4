# BTC Ledger — Composite Breakout Rider

[![make.fun](https://make.fun/badge/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4.svg)](https://make.fun/bounty/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4?utm_source=github&utm_medium=readme&utm_campaign=u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4)
[![rank](https://make.fun/badge/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4/nemesisbug/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4/rank.svg)](https://make.fun/bounty/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4/leaderboard)
[![reward](https://make.fun/badge/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4/nemesisbug/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4/reward.svg)](https://make.fun/bounty/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4/leaderboard)

A trading bot for the [BTC Ledger](https://make.fun/bounty/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4) bounty on make.fun: it starts with 1 BTC of paper money, trades ETH, SOL and RAY against BTC on 15-minute candles, and is scored on final BTC x (1 - worst drawdown).

## The bot

`main.ts` — a single-file Node 22 program, zero dependencies. It reads one
candle per line on stdin and answers each with exactly one JSON decision
(`hold`, or `buy`/`sell` with a whole-number percent of total holdings)
before the next line arrives.

The strategy, in short: stay in BTC while the market chops sideways; buy
30% of holdings in an asset only when both that asset and the whole
three-asset basket break out to fresh 9-hour highs; ride the move with a
wide 6% trailing stop; and if total holdings ever fall 2.5% below their
peak, sell everything and sit out for 8 steps. On a mirrored copy of the
practice window — the same candles with the trend flipped into a 9%
downtrend — it scores 0.9506, against 0.8373 for a buy-and-hold bot, so
the stops and the guard earn their keep when the market turns. See
[STRATEGY.md](STRATEGY.md) for the full write-up, including why the house
momentum baseline loses (440 trades, 0.3% a trade, against 30–45bp of
15-minute noise).

## Practice result (kit dataset, 1–4 Dec 2026)

| Bot | Final BTC | Worst drawdown | Score | Trades |
| --- | --- | --- | --- | --- |
| This entry | 1.0725 | 1.79% | **1.0533** | 3 |
| Hold baseline | 1.0000 | 0.00% | 1.0000 | 0 |
| Momentum baseline | 0.7880 | 21.20% | 0.6209 | 440 |

Verified with a local replay of the house engine (the kit's
`grade-local` needs Docker, which is unavailable here; the replay is a
faithful port of the kit's own `sim/btc-ledger/ledger.ts` and reproduces
both house baselines' scores exactly). Two runs of the bot produce
byte-identical action logs (`actions_sha256`
`e4acf307b92aa8f37d6529635307f95c5c50052ab1b5c04ecd376b9b852963fb`).

## Run it

```sh
node main.ts
```

It reads candle lines on stdin and writes one decision line per candle on
stdout. Deterministic: no randomness, no clock, no network, no reads
outside this repository.

## License

MIT — see [LICENSE](LICENSE).
