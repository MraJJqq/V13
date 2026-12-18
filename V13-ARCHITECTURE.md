# V13 architecture and verification boundaries

## 1. Data ownership
Bitget USDT-FUTURES is the sole configured market source. The only intervals are native 1H, 4H, 6H and 1D. No synthetic or aggregated timeframe path is part of V13.

## 2. Transport and history
- REST latest: /api/v2/mix/market/candles.
- REST history: /api/v2/mix/market/history-candles.
- WebSocket: wss://ws.bitget.com/v2/ws/public.
- WebSocket owns live candle and ticker subscriptions, heartbeat, acknowledgement tracking and reconnect.
- REST owns initial history, cache repair and post-disconnect reconciliation.
- A subscription acknowledgement is not a historical-data readiness signal.

## 3. Cache and integrity
- Database: vegas-v13-bitget-cache; candle primary key is (series key, candle timestamp).
- Cache is rendered before background repair.
- Completeness uses two independent dimensions: cache continuity/alignment and exchange-time freshness of the latest closed candle.
- 6H and daily alignment follows the UTC+8 session.
- History is paginated backward until the exchange history boundary is reached or a bounded safety ceiling is hit. Hitting the ceiling leaves the series incomplete.
- Source timestamps prevent stale REST/WS writes from overwriting newer candle data.
- Failed repairs use bounded retry backoff; there is no high-frequency full-market polling loop.

## 4. EMA
- EMA periods: 12, 36, 43, 144, 169, 576 and 676.
- EMA source candles are closed candles only.
- EMA is seeded from the earliest available closed history with an SMA, then advanced with the standard recurrence.
- EMA values are cached separately and validated against source signature, build version, candle count and timestamps.
- Rendering consumes the EMA arrays and chart viewport; dragging/zooming must not initiate market-data repair.

## 5. Rendering and interaction
- Chart rendering and EMA overlay are separate from REST and WebSocket transport.
- The Logo, card carousel, timeframe wheel and drawing tools remain separate UI modules.
- Symbol/timeframe transitions are coordinated by the application runtime; stale selection results are guarded by selection tokens in the series controller.
- The runtime currently remains the integration coordinator. This release does not claim a full rewrite of every legacy-named UI file; legacy filenames are retained where changing them would create unnecessary import risk.

## 6. V13 isolation
- IndexedDB: vegas-v13-bitget-cache.
- Service worker cache: vegas-v13-static-*.
- localStorage: V13-specific selected timeframe, random-start, drawings and viewport keys.
- Runtime API: window.V13Kline.
- V12 repository and deployment are not modified.

## 7. Verification boundary
CI runs Node.js syntax checks and deterministic tests for candle normalization, native boundary alignment, gaps, EMA closed-candle behavior, cache-first display contracts, WebSocket lifecycle contracts and UI static contracts. CI does not emulate a browser, verify live Bitget contract listings, or prove reconnect behavior under real network failures.
