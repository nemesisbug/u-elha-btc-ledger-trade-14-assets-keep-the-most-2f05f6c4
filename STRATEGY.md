# STRATEGY.md — Composite Breakout Rider

## The game

The bot starts with 1 BTC of paper money and trades ETH, SOL and RAY
against BTC on 15-minute candles. Every trade pays 0.3% and fills at the
next candle's open. Score = final BTC x (1 - worst drawdown). Both halves
matter: a bot that spikes and crashes loses to one that grinds steadily up.

## What the data said

On the practice window (1–4 Dec 2026, 288 steps) the three assets rose
7–10% against BTC, but the move was back-loaded: prices were flat to down
for the first two days, then surged in the last day. At the 15-minute scale
returns are slightly mean-reverting (lag-1 autocorrelation about -0.13 for
ETH, -0.16 for SOL), so chasing every up candle loses: the house momentum
baseline, which buys each up candle and sells each down candle, makes 440
trades, pays away ~13% in fees and scores 0.6209. The lesson is that
15-minute noise is 30–45bp a step while a round trip costs 60bp — any
strategy that trades often bleeds to death. The winning shape is: trade
rarely, only on a real multi-hour breakout, and ride it with a wide stop.

## The rules

1. **Breakout entry, confirmed twice.** An asset is bought only when its
   close is a fresh 36-step high (9 hours) AND the composite basket — the
   mean of the three assets, each normalised by its first-seen close — is
   also at a fresh 36-step high. One asset spiking alone is usually noise;
   the whole basket breaking out together is a real move. Each entry buys
   30% of total holdings, so at most ~90% is ever invested and a small BTC
   buffer always remains, so a buy is never rejected for lack of balance.
2. **Wide trailing stop.** Once in, an asset is sold only when its close
   falls 6% below the highest close since entry, backed by a hard stop 6%
   below the entry price. 6% is deliberately wide: it is far above
   15-minute noise, so chop cannot shake the position out, but it still
   caps the damage if a trend genuinely reverses.
3. **Portfolio drawdown guard.** If total holdings fall 2.5% below their
   running peak, every position is sold and the bot stays flat for 8 steps.
   The peak then resets to current holdings, so the bot can re-enter — a
   guard that never resets would strand it flat forever after one dip.
4. **Shadow ledger.** The bot tracks its own BTC balance, positions and
   pending orders from its own decisions and the candles it has seen, using
   the house engine's exact fill rules (fills at the next candle's open,
   0.3% fee, orders rejected when the asset has no candle at the next
   step). That is what sizes the buys as a percent of total holdings and
   what the guard reads. Position state per asset is exact: a pending order
   is settled the moment the asset's next line arrives, by comparing its
   close time with the decision time.

## What it does not do

No shorting (the market does not allow it), no leverage, no averaging down
into a falling asset, no re-entry chasing after an exit — a new entry needs
a fresh breakout. No randomness, no clock, no network: the same candles
always produce the same decisions.

## Practice results (kit dataset, 1–4 Dec 2026)

| Bot | Final BTC | Worst drawdown | Score | Trades |
| --- | --- | --- | --- | --- |
| Composite Breakout Rider (this entry) | 1.0725 | 1.79% | **1.0533** | 3 |
| Buy-and-hold (30% each, never sell) | 1.0735 | 2.23% | 1.0496 | 3 |
| Hold baseline (house) | 1.0000 | 0.00% | 1.0000 | 0 |
| Momentum baseline (house) | 0.7880 | 21.20% | 0.6209 | 440 |

The rider beats buy-and-hold on the practice window while trading just as
rarely — and it is far more robust when the trend goes the other way: on a
mirrored copy of the practice window (a 9% downtrend instead of a rally)
it scores 0.9506 against buy-and-hold's 0.8373, because the trailing stop
and the drawdown guard get it out. Parameters were picked for the best
average score across the practice window plus mirrored, scaled and
block-shuffled copies of it — not for the best score on the practice
window alone.

## Parameters

- Breakout lookback: 36 steps (9h), asset and composite alike
- Buy size: 30% of total holdings per asset
- Trailing stop / hard stop: 6% (600bp)
- Drawdown guard: 2.5% (250bp), 8-step cooldown, peak resets after it
