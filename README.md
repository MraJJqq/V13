# VEGAS V13 · Bitget

V13 is an isolated deployment line created from the V12 Bitget-native baseline. V12 remains unchanged.

## Market contract
- 11 configured instruments; contract availability is checked against Bitget USDT-FUTURES.
- Native intervals only: 15m, 30m, 1H, 4H and D (native 1D candles, UTC+8 aligned). No synthetic interval aggregation.
- REST is used for history bootstrap and repair. WebSocket is used for live candles and ticker quotes.
- IndexedDB, local storage, service-worker cache and drawing/viewport state use V13-only namespaces.

## Runtime layers
1. **Application coordinator** — modules/v13-runtime.js; owns app lifecycle, symbol/timeframe transitions and coordination.
2. **Market transport** — kline/bitget-websocket-subscriptions.js; manages native subscriptions, ticker feed, acknowledgements, heartbeat and reconnect.
3. **Series controller** — kline/bitget-kline-controller.js; owns REST history, IndexedDB, cache-first selection, integrity checks and persistent repair retries. REST requests have bounded timeouts, prioritized scheduling and transient HTTP retry handling.
4. **Calculation** — kline/ema-engine.js; calculates EMA from closed candles; the controller owns EMA cache validation.
5. **Rendering** — kline/v9-kline-view.js, kline/v9-vegas-ema.js; owns chart and overlay rendering independently of transport.
6. **UI modules** — cards, Logo, timeframe wheel, drawing tools and responsive shell.

The coordinator remains the main integration point; the data controller, transport, EMA calculation and chart rendering are separate modules. This V13 pass isolates storage/release namespaces and deployment without rewriting verified rendering behavior.

## Run and validate
- Serve index.html over localhost or HTTPS.
- Node.js 22+: npm test.
- GitHub Actions runs deterministic/static tests before publishing GitHub Pages.
- Live Bitget contract availability, real browser rendering and long-running WebSocket recovery still require runtime observation; CI cannot prove exchange/network behavior.

V13 has its own IndexedDB database (vegas-v13-bitget-cache), service-worker cache (vegas-v13-static-*), selected-timeframe keys and drawing/viewport keys.
