# V12 Bitget architecture and verification boundaries

## Native data only
The only configured intervals are `1H`, `4H`, `6H`, and `D` (`1D` at the Bitget API boundary). Every series is fetched, cached, subscribed, and validated independently. There is no interval aggregation path and no Gate data dependency.

## REST and pagination
- Latest candles: `GET /api/v2/mix/market/candles`.
- Historical candles: `GET /api/v2/mix/market/history-candles`.
- Historical endpoint pagination is bounded to 200 rows per request and 90-day query windows. The client walks backward by the oldest returned timestamp and refuses a cursor that does not move backward.
- The client continues until the history endpoint returns an empty page. A 1,000-page safety ceiling prevents unbounded requests; reaching it leaves the series incomplete. There is no 720-bar cutoff.
- Latest candles are persisted and displayed as soon as the latest REST snapshot arrives; older history continues loading in the background.
- REST remains the authoritative history and repair path. A WebSocket subscription acknowledgement is never treated as a history snapshot.

## WebSocket
- Classic futures public endpoint: `wss://ws.bitget.com/v2/ws/public`.
- Native channels: `candle1H`, `candle4H`, `candle6H`, `candle1D`.
- A maximum of 44 configured channels (11 instruments × 4 intervals) is sent in batches of 40.
- Client ping every 30 seconds, pong timeout, exponential reconnect, full REST reconciliation after disconnect, and planned reconnect before 24 hours.
- Subscription acknowledgements are counted. Realtime messages are serialized per series; only writes accepted by IndexedDB are merged into the active chart.
- A detected gap, failed cache write, or incomplete subscription triggers REST repair. Failed repairs use bounded retry delays (15, 30, 60, 120, and 240 seconds); there is no periodic full-market scan.

## Cache and completeness
- IndexedDB database: `vegas-v12-bitget-cache`; compound primary key is `(seriesKey, candleStartTimestamp)`.
- Cache is read and drawn before REST repair.
- Integrity checks cover internal timestamp gaps, exact native interval alignment, and the latest closed candle using Bitget server time. Server time is refreshed when stale, with a five-minute retry throttle.
- Native `6H` and `1D` boundaries, REST query alignment, and latest-closed-candle checks use the exchange's UTC+8 session; `6Hutc`/`1Dutc` are not substituted.
- A series is marked complete only when the history endpoint boundary has been reached and continuity, alignment, and latest-closed-candle checks all pass.
- Source timestamps prevent an older REST response or delayed WebSocket message from overwriting newer data. Cache metadata is merged rather than discarded during incremental writes.

## EMA
EMA inputs exclude the still-forming candle. Each EMA is seeded with an SMA from the earliest available closed candle in the fully paged local series, then advanced with the standard EMA recurrence. EMA values are cached separately with a source signature and build version; invalid or wrong-length cached arrays are rebuilt. The still-forming candle is represented as unavailable and never enters the official EMA input. If fewer than 676 closed candles exist at the API history boundary, shorter EMA periods remain available while EMA 576/676 are unavailable.

## UI and app shell
The V11 UI modules have been migrated: rolling-card carousel, Logo iframe and fade transition, native four-period wheel, K-line/EMA viewport, drawing tools, full-screen responsive layout, and the 11-instrument catalog. V12 uses separate local-storage keys for drawings and chart viewport state, a separate IndexedDB namespace, and V12-isolated app-update/service-worker cache names.

The controller initializes the selected series from cache first, then repairs it. A one-time background queue initializes the remaining Bitget-supported symbol/timeframe series. On WebSocket interruption or incomplete subscription acknowledgements, REST reconciliation is run across all supported series.

## Verification limits
- The V11 instrument list is retained, but Bitget contract availability is checked at startup. An unavailable contract is reported and excluded from subscriptions and background repair rather than mapped to a different market.
- CI runs JavaScript syntax checks, deterministic candle/EMA boundary tests, and static architecture regression tests.
- CI does not run a real browser, verify every symbol's live contract availability, or prove live REST/WS behavior under exchange/network failures. Those require live runtime testing.
- No Pages deploy workflow exists in this repository, and no production deployment has been performed.
