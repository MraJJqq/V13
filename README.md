# VEGAS V12 · Bitget

V12 is an independent Bitget-native rebuild. V11 is not modified.

## Scope
- Bitget USDT-FUTURES market data only.
- Native K-line intervals: 1H, 4H, 6H and 1D. No synthetic/aggregated intervals.
- REST history bootstrap and repair, WebSocket live updates, IndexedDB persistence.
- Cache-first display, timestamp-gap checks plus exchange-time freshness checks.
- EMA periods 12/36/43/144/169/576/676 calculated locally from closed candles only.

## Run
Serve this directory from a static HTTP server (IndexedDB and WebSocket require a secure context or localhost). Open `index.html`.

## Validation
Run `npm test` with Node.js 22+. Live contract availability and browser WebSocket behavior must be checked against Bitget; unsupported catalog instruments are explicitly reported and not silently substituted.

V12 does not auto-deploy. No Pages deployment workflow is configured.