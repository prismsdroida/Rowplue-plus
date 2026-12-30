# SignalSight — Candlestick Reader & Call Guard

A phone-first installable PWA. Photograph a live candlestick chart, read up to 25 red and green bars, get BUY, SELL or WAIT from four bots, then lock the call for a hold time and watch for changes.

## What it does

1. **Read** — `src/chart-reader.ts` finds red and green pixels on-device, separates candle shapes (wick + body), keeps the latest 25 bars, and normalizes OHLC to a 0–100 range. It filters trading-platform screen parts on any theme (dark or light): wide buttons, tags, icons and banners, bottom-aligned volume bars, and rows of text such as order book numbers, tickers, labels and toolbar names. Text has thin strokes in short shapes, so it fails the candle body test. The candle row with the most tall bars wins over rows of small shapes. When a frame is hard to read it retries with a low-colour pass for dim or washed-out photos, a channel pass that ignores colour casts, a split of candles that glow or blur joins together, and a zoom into the coloured chart area.
2. **Decide** — `src/analysis.ts` runs four bots on the reconstructed candles:

   | Bot | Weight | Reads |
   | --- | --- | --- |
   | Trend | 30% | EMA spread, slope, higher highs / lower lows |
   | Momentum | 25% | RSI, last-5-bar move, body pressure |
   | Pattern | 25% | Engulfing, star, hammer, doji, marubozu and plain candles |
   | Risk / location | 20% | Where the close sits in the recent range |

   A directional call needs a weighted score of at least ±22, at least 60% bot agreement and at least 55% confidence. Otherwise the call is WAIT. Confidence includes a small penalty for charts with fewer bars.

3. **Show the live numbers** — the Call Guard panel shows the numbers read from each frame: bars used, green and red counts, last close position, RSI (14), panel score, agreement and the bot call, plus the closes of the latest bars. While live watch is on, these update with every frame. The camera scanner shows the same readout while you point at the chart.

4. **Guard** — `src/hold.ts` is the pure hold-time state machine used by the UI:
   - Pick a hold of 15, 30, 45 … 180 seconds (15-second steps).
   - The call is locked for the hold.
   - Live camera frames are read about once a second. If the computed call differs, the user is told once (toast, banner, screen-reader announcement, vibration). The call does not change.
   - Small moves that do not change the call, or frames with no readable chart, are ignored.
   - At hold expiry the call switches only if the background call is still different. The switch is announced (`BUY → SELL`) and a new hold starts for the new call. If the background call matches again, the call stays and the next check window starts with no alert.
   - A call can change at most once per hold period.

You can add a chart in five ways: **Take a photo** (live camera view), **Choose image** (phone gallery or files), paste with **Ctrl+V / Cmd+V**, drop a file anywhere on the page, or use a demo chart. The camera view also has **Use phone camera** and **Choose an image** buttons when the live camera is blocked.

The demo charts are generated at build time by `scripts/build-assets.mjs` and go through the same pixel reader. If a demo image cannot be read, the app falls back to the built-in demo series.

## Commands

Run from the project root with Bun:

```sh
bun install
bun run dev        # Vite on 0.0.0.0:3001
bun run assets     # regenerate PWA icons and public/demo-{buy,sell,wait}.png
bun test           # unit tests: analysis, hold state machine, pixel reader
bun run typecheck
bun run build
```

The service worker is registered only in production builds.

## Limits

- Everything runs in the browser. Photos and camera frames stay on the device; there is no account, upload or market order.
- Live camera needs HTTPS (or localhost). On first use the browser asks for camera permission. If the camera is blocked, the app says how to allow it (site settings → Camera → Allow) and offers a Try again button. The Take a photo button opens an in-app live view that reads a frame about every 0.4 s and gives a hint when no candles are found. If the live view is not available, Use phone camera opens the phone's own camera app, and Choose image still works. If no camera is available, the app shows a clear message.
- The live watch compares camera frames while the results screen stays open. Mobile browsers pause timers and camera capture when the screen is off or the browser is fully backgrounded, so this is a screen-on guardrail, not an OS background service.
- The reader expects a candlestick chart with solid red and green bodies. It reads thin, small, dim or colour-shifted candles, but heavy overlays, hollow/outlined candle styles or extreme glare can cause misses. The scanner reports when too few candles are found or when a photo is truncated to the latest 25.
- Research aid only. Not financial advice.
