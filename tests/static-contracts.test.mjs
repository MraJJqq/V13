import test from "node:test";
import assert from "node:assert/strict";
import {readFile,access} from "node:fs/promises";
import {spawnSync} from "node:child_process";
import {fileURLToPath} from "node:url";
import path from "node:path";
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),"..");
const read=async p=>readFile(path.join(root,p),"utf8");
const controller=await read("kline/bitget-kline-controller.js");
const ws=await read("kline/bitget-websocket-subscriptions.js");
const runtime=await read("modules/v13-runtime.js");
const logo=await read("modules/logo/logo.js");
const wheel=await read("modules/timeframe-switch/index.html");
const index=await read("index.html");
test("all JavaScript modules parse",async()=>{
 const files=["modules/v13-runtime.js","app-update.js","service-worker.js","modules/shared/instrument-catalog.js","cards/bitget-card-ticker.js","modules/shared/config.js","modules/shared/universe-v13.js","modules/shared/lifecycle.js","modules/shared/page-lifecycle-v9.js","modules/logo/logo.js","cards/rolling-cards.js","modules/drawing-tools/v9-drawing-tools.js","modules/kline-rotation-pause.js","kline/bitget-kline-controller.js","kline/bitget-websocket-subscriptions.js","kline/v9-kline-view.js","kline/v9-vegas-ema.js","kline/ema-engine.js","kline/v9-viewport-state.js"];
 for(const file of files){const result=spawnSync(process.execPath,["--check",path.join(root,file)],{encoding:"utf8"});assert.equal(result.status,0,file+": "+result.stderr);}
});
test("embedded timeframe script parses",()=>{
 const start=wheel.indexOf("<script>"),end=wheel.indexOf("</script>",start);assert.ok(start>=0&&end>start);
 const result=spawnSync(process.execPath,["--check"],{input:wheel.slice(start+8,end),encoding:"utf8"});assert.equal(result.status,0,result.stderr);
});
test("timeframe wheel clears stale pending input on authoritative sync and ends lost pointer capture",()=>{
 assert.ok(wheel.includes("wheel.addEventListener('lostpointercapture',end)"));
 assert.ok(wheel.includes("clearTimeout(idle);idle=0;pendingPeriod=null;drag=false;tapCard=-1;moved=0;"));
 assert.ok(wheel.includes("cur=index;render();wake();"));
});
test("V13 symbol transition waits for outgoing fade and rolls back failures",()=>{
 const start=runtime.indexOf("function beginTransition(target){"),end=runtime.indexOf("\n}",start);
 const body=start>=0&&end>start?runtime.slice(start,end+2):"";
 assert.ok(body,"beginTransition must exist");
 const fadeOut=body.indexOf('app.classList.add("is-symbol-transitioning")');
 const select=body.indexOf("controller.select(item.symbol,item.contract,next.timeframe)");
 const verify=body.indexOf("selectionApplied===true&&selected.symbol===item.symbol");
 const fadeIn=body.lastIndexOf('app.classList.remove("is-symbol-transitioning")');
 assert.ok(fadeOut>=0&&select>fadeOut,"selection starts as soon as transition begins");
 assert.ok(body.includes("if(symbolChanged)await new Promise(resolve=>setTimeout(resolve,1500));"),"symbol changes preserve the 1.5s outgoing fade");
 assert.ok(verify>select&&fadeIn>verify,"selection is verified before fade-in");
 assert.ok(body.includes("timeframe=previousState.timeframe"));
 assert.ok(body.includes("controller.select(previousItem.symbol,previousItem.contract,timeframe)"));
 assert.ok(body.includes("const restoredOk="));
});
test("V13 Logo preload synchronizes symbol transitions without delaying timeframe changes",()=>{
 assert.ok(runtime.includes("function prepareLogoSymbol(symbol)"));
 assert.ok(runtime.includes("VEGAS_LOGO_PREPARE"));
 assert.ok(runtime.includes("VEGAS_LOGO_READY"));
 assert.ok(runtime.includes("if(symbolChanged)await logoReady;"));
 assert.ok(runtime.includes("if(symbolChanged)await new Promise(resolve=>setTimeout(resolve,1500));"));
 assert.ok(runtime.includes("VEGAS_LOGO_COMMIT"));
 const commit=logo.slice(logo.indexOf("function commitPrepared(requestId)"),logo.indexOf("function setSymbol(symbol)"));
 assert.ok(!commit.includes("lifecycle.timeout"));
 assert.ok(logo.includes("function prepareSymbol(symbol,requestId)"));
 const prepare=logo.slice(logo.indexOf("function prepareSymbol(symbol,requestId)"),logo.indexOf("function commitPrepared(requestId)"));
 assert.ok(prepare.includes('brand.style.opacity="0"'));
 assert.ok(logo.includes("function commitPrepared(requestId)"));
 assert.ok(logo.includes('if(symbol===current){brand.style.opacity="1";return;}'));
});

test("V13 animates symbol changes only; timeframe-only changes switch immediately",()=>{
 const start=runtime.indexOf("function beginTransition(target){"),end=runtime.indexOf("\nfunction resolveSupportedIndex",start);
 const body=runtime.slice(start,end);
 assert.ok(body.includes("if(symbolChanged){\n  app.classList.add(\"is-symbol-transitioning\");"));
 assert.ok(body.includes("if(symbolChanged)await new Promise(resolve=>setTimeout(resolve,1500));"));
 assert.ok(body.includes("if(symbolChanged)await logoReady;"));
 assert.ok(body.includes("VEGAS_LOGO_COMMIT"));
 assert.ok(body.includes("if(symbolChanged){\n   app.classList.remove(\"is-symbol-transitioning\");"));
 assert.ok(body.includes("transitionActive=false;activeTarget=null;\n  const queued=queuedTarget"));
});
test("card WebSocket subscriptions start only after exchange contract validation filters the instrument universe",()=>{
 const boot=runtime.slice(runtime.indexOf("async function boot(){"));
 assert.ok(!boot.startsWith("async function boot(){\n startMarketSubscriptions();"));
 assert.ok(boot.indexOf("activeUniverse=supported;universeReady=true;")<boot.indexOf("startMarketSubscriptions(activeUniverse)"));
 assert.ok(runtime.includes("function startMarketSubscriptions(instruments=activeUniverse)"));
 const start=runtime.indexOf("function startMarketSubscriptions("),end=runtime.indexOf("\nfunction clearRotationTimers",start);
 assert.ok(runtime.slice(start,end).includes("instruments,"));
 assert.ok(runtime.slice(start,end).includes("void refreshAllCardQuotes();"));
});

test("V13 restores the V11 modular UI shell",async()=>{
 for(const token of ['id="kline-host"','id="logo-frame"','id="timeframe-frame"','id="rolling-cards-frame"','modules/v13-runtime.js','app-update.js'])assert.ok(index.includes(token));
 for(const file of ["cards/rolling-cards.js","cards/rolling-cards.css","modules/logo/logo.js","modules/drawing-tools/v9-drawing-tools.js","kline/v9-kline-view.js","kline/v9-vegas-ema.js","assets/css/full-screen-dynamic.css"])await access(path.join(root,file));
 assert.ok(runtime.indexOf("await selectSymbol(sessionQueue[logoIndex].symbol)")<runtime.indexOf("let supported=INSTRUMENTS"));
});
test("five timeframe cards use the original wheel span",()=>{
  assert.ok(wheel.includes("function wrap(p){return((p+2.5)%5+5)%5-2.5}"));
  assert.ok(wheel.includes("wrap((i-pos)*1)"));
  assert.ok(wheel.includes("RAW=['15m','30m','1H','4H','D']"));
  assert.ok(wheel.includes("height:calc(var(--ch)*6.4)"));
 });
 test("V13 configures four native intraday Bitget periods and native UTC+8 daily candles",()=>{
  assert.ok(controller.includes('{"15m":900,"30m":1800,"1H":3600,"4H":14400,"D":86400}'));
  assert.ok(controller.includes('{"15m":"15m","30m":"30m","1H":"1H","4H":"4H","D":"1D"}'));
  assert.ok(controller.includes('tf==="D"?28800:0'));
  assert.ok(wheel.includes("RAW=['15m','30m','1H','4H','D']"));
  assert.ok(ws.includes('"15m":"15m","30m":"30m","1H":"1H","4H":"4H","D":"1D"'));
  assert.ok(runtime.includes('TIMEFRAMES=["15m","30m","1H","4H","D"]'));
 });
 test("V13 Bitget data path contains no derived 8H timeframe engine",()=>{
  const source=(controller+ws+runtime).toLowerCase();
  for(const token of ["gateio","gate.io","aggregate8h","8h"])assert.ok(!source.includes(token));
 });
test("REST history uses native granularity, bounded pages and exhausts history",()=>{
 assert.ok(controller.includes('/api/v2/mix/market/history-candles'));
 assert.ok(controller.includes('const PAGE=200,WINDOW=90*86400000,MAX_PAGES=1000'));
 assert.ok(controller.includes('if(!page.length){historyBoundaryReached=true;break;}'));
 assert.ok(controller.includes('const complete=result.ok&&historyBoundaryReached'));
 assert.ok(!controller.includes("TARGET_BARS"));
});
test("cache/time integrity requires internal continuity and latest closed candle",()=>{
 assert.ok(controller.includes("function gaps(rows,tf)"));
 assert.ok(controller.includes("function expected(tf,now)"));
 assert.ok(controller.includes("lastServerSyncAttemptAt>5*60*1000"));
 assert.ok(controller.includes("lag===0"));
 assert.ok(controller.includes("const verified=Boolean(meta?.historyBoundaryReached&&meta?.complete===true)"));
 assert.ok(controller.includes("cachedVerified=Boolean(meta?.historyBoundaryReached&&quick.ok)"));
 assert.ok(controller.includes('complete:false,integrityPending:true'));
});
test("IndexedDB stores candles, metadata and separately cached EMA values",()=>{
 assert.ok(controller.includes('indexedDB.open("vegas-v13-bitget-cache",4)'));
 assert.ok(controller.includes('createObjectStore("candles"'));
 assert.ok(controller.includes('createObjectStore("meta"'));
 assert.ok(controller.includes('createObjectStore("ema"'));
 assert.ok(controller.includes("emaSourceSignature"));
 assert.ok(controller.includes("emaBuildVersion"));
 assert.ok(controller.includes("ingestQueues.size>0"));
 assert.ok(controller.includes("values.length!==requiredLength"));
 assert.ok(controller.includes("emaBuildVersion"));
});
test("symbol selection paints cached K-lines before asynchronously hydrating EMA and metadata",()=>{
 const select=controller.slice(controller.indexOf("async function select("),controller.indexOf("async function ingestRealtimeNow"));
 assert.ok(select.includes("const cached=await seriesPromise"));
 assert.ok(select.indexOf("await applyView(cached,verifiedMeta")>=0);
 assert.ok(select.indexOf("await applyView(cached,verifiedMeta")<select.indexOf("void metaPromise.then"));
 assert.ok(select.includes("void metaPromise.then(meta=>"));
 assert.ok(select.includes("if(!hotEma){"));
 assert.ok(select.includes("const emaPromise=hotEma?Promise.resolve(null):readEma(key)"));
 assert.ok(select.includes("prepareEmaDisplay(key,cached,tf,token,revision,symbol,contract,payload)"));
 assert.ok(!select.includes("emaCacheMatches("),"selection must not pre-scan EMA cache before background validation");
 assert.ok(select.includes("void repairSeries(instrument,tf)"));
 assert.ok(!select.includes("await repairSeries(instrument,tf)"));
});
test("K-line cache displays immediately while EMA cache verification and rebuild run in the background",()=>{
 const apply=controller.slice(controller.indexOf("async function applyView("),controller.indexOf("async function fetchLatest("));
 assert.ok(apply.indexOf("view.setCandles(rows)")>=0);
 assert.ok(apply.indexOf("view.setCandles(rows)")<apply.indexOf("prepareEmaDisplay("));
 assert.ok(!apply.includes("await readEma("));
 assert.ok(controller.includes("const hotEmaCache=new Map()"));
 assert.ok(controller.includes("async function prepareEmaDisplay("));
 assert.ok(controller.includes("emaCacheMatches(cached,targetRows,tf,now,closed,true)"));
 const prepare=controller.slice(controller.indexOf("async function prepareEmaDisplay("),controller.indexOf("async function applyView("));
 assert.equal(prepare.split("gaps(targetRows,tf)").length-1,1,"EMA preparation performs only one full continuity scan");
 assert.ok(controller.includes("view.setVegasEmaCandles(rows,null,true);"));
});
test("newly closed candles update EMA incrementally from the previous closed EMA",()=>{
 assert.ok(controller.includes("advanceEmaValue, seedEmaValue"));
 assert.ok(controller.includes("function incrementalEmaArrays("));
 assert.ok(controller.includes("getHotEmaForRollover(key,previousRows,tf"));
 assert.ok(controller.includes("setHotEma(key,merged,computed.values,tf,now)"));
 const live=controller.slice(controller.indexOf('const sourceTime=Number(streamMeta.pushTime)'),controller.indexOf('function ingestRealtime(contract'));
 assert.ok(live.includes("if(candleRolled)emaBuildVersion.set"));
});
test("bounded hot K-line and metadata caches avoid repeated IndexedDB reads on carousel switches",()=>{
 assert.ok(controller.includes("const hotSeriesCache=new Map(),hotMetaCache=new Map()"));
 assert.ok(controller.includes("function getHotSeries(key)"));
 assert.ok(controller.includes("const hot=getHotSeries(key);if(hot)return hot;"));
 assert.ok(controller.includes("setHotSeries(key,rows)"));
 assert.ok(controller.includes("new BroadcastChannel(\"vegas-v13-bitget-cache-v1\")"));
});
test("EMA is calculated from closed candles only and seeded from earliest available history",()=>{
 assert.ok(controller.includes("function closedRows(rows,tf,now){return rows.filter(row=>row.t+TF[tf]<=now/1000);}"));
 assert.ok(controller.includes("calculateVegasEma(closed)"));
 assert.ok(controller.includes("meta?.historyBoundaryReached"));
});
test("Bitget REST requests are prioritized and cache writes are coordinated across tabs",()=>{
 assert.ok(controller.includes("const REST_CONCURRENCY=3"));
 assert.ok(controller.includes("function scheduleRestRequest(dedupeKey,priority,run)"));
 assert.ok(controller.includes('request("/api/v2/mix/market/candles"'));
 assert.ok(controller.includes('"latest",seriesKey(contract,tf)'));
 assert.ok(controller.includes("async function withSeriesWriteLock(key,work)"));
 assert.ok(controller.includes('locks.request("vegas-v13-bitget-series:"+key'));
 assert.ok(controller.includes("return withSeriesWriteLock(key,async()=>"));
 assert.ok(controller.includes("latestRows=getHotSeries(key)||await readSeries(key)"));
 assert.ok(controller.includes("signature!==emaSourceSignature(closedRows(latestRows,tf,now))"));
});
test("REST and WebSocket writes are ordered by source timestamps",()=>{
 assert.ok(controller.includes("Number(old.sourceTime||0)<=sourceTime"));
 assert.ok(controller.includes("const requestStartedAt=Date.now()+serverOffset"));
 assert.ok(controller.includes("Number(streamMeta.pushTime)||Date.now()+serverOffset"));
 assert.ok(controller.includes("tx.oncomplete=()=>{invalidateHotCaches(key);resolve(accepted)}"));
 assert.ok(controller.includes("merge(activeRows,rows)"));
 assert.ok(controller.includes("const job=previous.catch(()=>{}).then(()=>ingestRealtimeNow(contract,tf,incoming,streamMeta))"));
 assert.ok(controller.includes("universeRepairAgain=options"));
});
test("live K-line rendering is not blocked by IndexedDB persistence or full-history scans",()=>{
 const live=controller.slice(controller.indexOf('const sourceTime=Number(streamMeta.pushTime)'),controller.indexOf('function ingestRealtime(contract'));
 assert.ok(live.indexOf("view.setCandles(merged)")<live.indexOf("const persistence=writeRows("));
 assert.ok(live.includes("writeRows(key,rows,\"websocket\",sourceTime).then(()=>{if(activeKey===key)setHotSeries(key,activeRows)}).catch"));
 assert.ok(!live.includes("await applyView("));
 assert.ok(!live.includes("await readSeries(key)"));
});
test("native Bitget WebSocket has ack, heartbeat, reconnect and planned rotation",()=>{
 for(const token of ['wss://ws.bitget.com/v2/ws/public','op:"subscribe"','subscription-ack-timeout','socket.send("ping")','pong timeout','23*3600000'])assert.ok(ws.includes(token));
 assert.ok(ws.includes('onResync("socket-closed")'));
 assert.ok(ws.includes('socket?.close(4003,"socket error")'));
});
test("card REST initialization follows V14 full-universe ticker refresh rules",()=>{
 assert.ok(runtime.includes('"/api/v2/mix/market/tickers?productType=USDT-FUTURES"'));
 assert.ok(runtime.includes("const rows=new Map(json.data.map(row=>[String(row.symbol||\"\"),row]))"));
 assert.ok(runtime.includes('for(const item of INSTRUMENTS)publishCardQuote(item.contract,rows.get(item.contract),"rest")'));
 assert.ok(!runtime.includes("missing.slice(i,i+3)"));
 assert.ok(!runtime.includes("cardQuoteRefreshPromise"));
 assert.ok(!runtime.includes("startCardQuoteRefreshTimer"));
});
test("card prices use native ticker pushes, V14 REST refresh, and stale fallback",()=>{
 assert.ok(ws.includes('channel:"ticker"'));
 assert.ok(ws.includes('if(channel==="ticker")'));
 assert.ok(runtime.includes('onTicker:(contract,row)=>publishCardQuote(contract,row)'));
 assert.ok(runtime.includes("window.updateQuotes([[item.index,quote.last,quote.open]])"));
 assert.ok(runtime.includes("normalizeBitgetCardTicker(contract,row)"));
 assert.ok(runtime.includes("/api/v2/mix/market/tickers?productType=USDT-FUTURES"));
 assert.ok(runtime.includes("async function refreshCardQuote(item)"));
 assert.ok(runtime.includes("const cardQuoteRequests=new Set()"));
 assert.ok(runtime.includes("cardQuoteRequests.has(item.symbol)"));
 assert.ok(runtime.includes("finally{cardQuoteRequests.delete(item.symbol)}"));
 assert.ok(runtime.includes("cardWsTickerAt"));
 assert.ok(runtime.includes("Date.now()-(cardWsTickerAt.get(contract)||0)<15000"));
 assert.ok(runtime.includes('state.status==="ticker-stale"'));
 assert.ok(runtime.includes("void refreshAllCardQuotes()"));
 assert.ok(runtime.includes("void refreshAllCardQuotes();void controller.resumeMaintenance()"));
 assert.ok(!runtime.includes("300000"));
 assert.ok(!runtime.includes("restoreCardQuotesFromCache"));
 assert.ok(!runtime.includes("writeCardQuoteCache"));
});
test("card ticker startup survives contract-list REST failure and falls back to configured contracts",()=>{
 assert.ok(runtime.includes("Contract-list validation unavailable"));
 assert.ok(runtime.includes("supported=INSTRUMENTS"));
});
test("card ticker subscriptions are independent from the filtered K-line universe",()=>{
 assert.ok(ws.includes("tickerInstruments=instruments"));
 assert.ok(ws.includes("for(const item of tickerInstruments)args.push({instType:\"USDT-FUTURES\",channel:\"ticker\""));
 assert.ok(ws.includes("for(const item of instruments)for(const [tf,interval] of Object.entries(INTERVALS))"));
 assert.ok(ws.includes('(channel==="ticker"?tickerInstruments:instruments)'));
 assert.ok(runtime.includes("tickerInstruments:INSTRUMENTS"));
});

test("partial ticker subscription failures trigger isolated ticker recovery",()=>{
 assert.ok(ws.includes('emit("ticker-stale",{contract,reason,retry:count})'));
 assert.ok(ws.includes('retryTicker(contract,"ticker-ack-timeout")'));
 assert.ok(ws.includes('send("unsubscribe",[arg])'));
 assert.ok(ws.includes('send("subscribe",[arg])'));
 assert.ok(!ws.includes('socket?.close(4002,"subscription ack timeout")'));
});
test("ticker quote publisher validates the card update API",()=>{
 assert.ok(runtime.includes("function publishCardQuote(contract,row,source="));
 assert.ok(runtime.includes('typeof window.updateQuotes!=="function"'));
});

test("realtime cache gaps trigger automatic repair",()=>{
 assert.ok(controller.includes('emit("realtime-gap"'));
 assert.ok(controller.includes('await repairSeries(instrument,tf)'));
 assert.ok(runtime.includes("controller.ingestRealtime(contract,tf,rows,meta)"));
 assert.ok(runtime.includes("void controller.resyncLatest().catch(error=>console.warn(\"[V13 Bitget resync]\",error))"));
});
test("repair failures use bounded backoff and block unsafe app reloads",()=>{
 assert.ok(controller.includes("function scheduleRepairRetry(instrument,tf)"));
 assert.ok(controller.includes("15000*2**Math.min(attempt-1,6)"));
 assert.ok(controller.includes("retryTimers.size>0"));
 assert.ok(controller.includes("backfillRetryPending:retryTimers.size>0"));
});
test("V13 preserves V11 drawing and viewport isolation",async()=>{
 assert.ok((await read("modules/drawing-tools/v9-drawing-tools.js")).includes("vegas-v13-drawings:"));
 assert.ok((await read("kline/v9-viewport-state.js")).includes("vegas-v13-kline-viewport-v1"));
});
test("V13 app update and service worker use isolated release/cache namespaces",async()=>{
 const updater=await read("app-update.js"),worker=await read("service-worker.js"),version=JSON.parse(await read("version.json"));
 assert.ok(updater.includes("vegas-v13-update-reload:"));
 assert.ok(runtime.includes("get maintenanceState(){return controller?.maintenanceState||null;}"));assert.ok(worker.includes("vegas-v13-static-"));assert.equal(version.version,"v13-bitget-20261219-05");
});
test("CI does not deploy automatically",async()=>{
 const workflow=await read(".github/workflows/ci.yml");
 assert.ok(workflow.includes("npm test"));
 assert.ok(!workflow.includes("pages-deploy")&&!workflow.includes("deploy-pages")&&!workflow.includes("gh-pages"));
});

test("Bitget candle subscription ACK failures force reconnect and resync after full acknowledgement",()=>{
 assert.ok(ws.includes('socket?.close(4002,"candle subscription ack timeout")'));
 assert.ok(ws.includes('socket?.close(4002,"candle subscription error")'));
 assert.ok(ws.includes('onResync("subscriptions-acknowledged")'));
});
test("REST scheduler bounds requests and retries transient rate-limit/server failures",()=>{
 assert.ok(controller.includes('15000ms'));
 assert.ok(controller.includes('attempt<5'));
 assert.ok(controller.includes('response.status===408||response.status===429||response.status>=500'));
 assert.ok(controller.includes('response.headers.get("Retry-After")'));
});
test("failed backfills persist in IndexedDB and resume after page restoration",()=>{
 assert.ok(controller.includes('createObjectStore("maintenance",{keyPath:"key"})'));
 assert.ok(controller.includes("putMaintenanceTask(instrument,tf,attempt,nextAt)"));
 assert.ok(controller.includes('createObjectStore("leases",{keyPath:"key"})'));
 assert.ok(controller.includes("acquireIndexedDbLease(key)"));
 assert.ok(controller.includes("readMaintenanceTasks()"));
 assert.ok(controller.includes("resumeMaintenance:resumePendingRepairs"));
 assert.ok(controller.includes("Persist the complete maintenance backlog before starting the sequential"));
 assert.ok(runtime.includes("controller.resumeMaintenance()"));
 assert.ok(controller.includes("await deleteMaintenanceTask(key)"));
});
test("Logo prepared-image failure falls back to the normal asset loader",()=>{
 const commit=logo.slice(logo.indexOf("function commitPrepared(requestId)"),logo.indexOf("function setSymbol(symbol)"));
 assert.ok(commit.includes("apply(prepared.symbol)"));
 assert.ok(commit.includes('brand.style.opacity="1"')||logo.includes('brand.style.opacity="1"'));
});
test("README documents the configured V13 native intervals",async()=>{
 const readme=await read("README.md");
 assert.ok(readme.includes("15m, 30m, 1H, 4H and D"));
 assert.ok(!readme.includes("1H, 4H, 6H and 1D"));
});

test("Bitget card ticker normalization rejects invalid prices and normalizes missing open values",async()=>{
 const {normalizeBitgetCardTicker}=await import("../cards/bitget-card-ticker.js");
 assert.deepEqual(normalizeBitgetCardTicker("BTCUSDT",{lastPr:"100",open24h:"90"}),{contract:"BTCUSDT",last:100,open:90});
 assert.deepEqual(normalizeBitgetCardTicker("BTCUSDT",{lastPr:"100"}),{contract:"BTCUSDT",last:100,open:null});
 assert.equal(normalizeBitgetCardTicker("BTCUSDT",{lastPr:"0",open24h:"90"}),null);
});
test("V13 card quote runtime no longer uses a separate IndexedDB cache",()=>{
 assert.ok(!runtime.includes("card-quote-cache.js"));
 assert.ok(!runtime.includes("readCardQuoteCache"));
 assert.ok(!runtime.includes("writeCardQuoteCache"));
});
test("card updates clear a stale open price when the new ticker has no valid open value",async()=>{
 const cards=await read("cards/rolling-cards.js");
 assert.ok(cards.includes("open[i]=Number.isFinite(q[2])&&q[2]>0?q[2]:0"));
});
