import { createLifecycleScope } from "./shared/lifecycle.js";
import { readCardQuoteCache, writeCardQuoteCache } from "./card-quote-cache.js";
import { normalizeBitgetCardTicker } from "../cards/bitget-card-ticker.js";
import { INSTRUMENTS, createSessionQueue } from "./shared/universe-v13.js";
import { mountV9DrawingTools } from "./drawing-tools/v9-drawing-tools.js";
import { createPageLifecycle } from "./shared/page-lifecycle-v9.js";
import { createV9KlineView } from "../kline/v9-kline-view.js";
import { createBitgetKlineController } from "../kline/bitget-kline-controller.js";
import { createBitgetWebSocketSubscriptions } from "../kline/bitget-websocket-subscriptions.js";
import { createKlineRotationPause } from "./kline-rotation-pause.js";

const lifecycle=createLifecycleScope();
const app=document.getElementById("app"),rollingFrame=document.getElementById("rolling-cards-frame"),logoFrame=document.getElementById("logo-frame"),timeframeFrame=document.getElementById("timeframe-frame"),klineHost=document.getElementById("kline-host");
const STORAGE="vegas-v13-selected-timeframe",RANDOM_START="vegas-v13-last-random-start",TIMEFRAMES=["15m","30m","1H","4H","D"];
let timeframe="4H",destroyed=false,logoIndex=0,rotationTimer=null,transitionTimer=null,interactionResumeTimer=null,userRotationPaused=true,transitionActive=false,activeTarget=null,queuedTarget=null,transitionRun=0,pageLifecycle=null,subscriptionManager=null,controller=null,activeUniverse=INSTRUMENTS,universeReady=false,controllerReady=false,pendingRealtime=[],cardQuoteRefreshPromise=null,cardQuoteInterval=null;
const interactionLocks=new Set();
let logoPrepareSequence=0;
const logoPrepareWaiters=new Map();
function prepareLogoSymbol(symbol){
 const requestId=++logoPrepareSequence;
 return new Promise(resolve=>{
  const timeout=setTimeout(()=>{logoPrepareWaiters.delete(requestId);resolve(false);},4000);
  logoPrepareWaiters.set(requestId,{resolve,timeout});
  logoFrame?.contentWindow?.postMessage({type:"VEGAS_LOGO_PREPARE",symbol,requestId},location.origin);
 });
}
let sessionQueue=[...createSessionQueue()],previous="";
try{const saved=localStorage.getItem(STORAGE);if(TIMEFRAMES.includes(saved))timeframe=saved;previous=localStorage.getItem(RANDOM_START)||"";const first=sessionQueue.findIndex(item=>item.symbol!==previous);if(first>0)sessionQueue=[...sessionQueue.slice(first),...sessionQueue.slice(0,first)];else if(first<0&&sessionQueue.length>1)sessionQueue.push(sessionQueue.shift());localStorage.setItem(RANDOM_START,sessionQueue[0]?.symbol||"");}catch{}
const hidden=()=>pageLifecycle?pageLifecycle.isSuspended():document.hidden;
function sendLogoSymbol(index=logoIndex){const item=sessionQueue[index];if(item)logoFrame?.contentWindow?.postMessage({type:"VEGAS_LOGO_SET_SYMBOL",symbol:item.symbol},location.origin);}
function sendLogoTimeframe(value=timeframe){logoFrame?.contentWindow?.postMessage({type:"VEGAS_LOGO_SET_TIMEFRAME",timeframe:value},location.origin);}
function sendLogoState(index=logoIndex,value=timeframe){sendLogoSymbol(index);sendLogoTimeframe(value);}
function sendTimeframeState(value=timeframe){timeframeFrame?.contentWindow?.postMessage({type:"VEGAS_TIMEFRAME_SET",timeframe:value},location.origin);}
function setInteractionLock(source,active){
 if(destroyed)return;
 if(active){interactionLocks.add(source);if(interactionResumeTimer!==null){clearTimeout(interactionResumeTimer);interactionResumeTimer=null;}if(rotationTimer!==null){clearTimeout(rotationTimer);rotationTimer=null;}return;}
 interactionLocks.delete(source);
 if(interactionLocks.size||interactionResumeTimer!==null||transitionActive)return;
 interactionResumeTimer=setTimeout(()=>{interactionResumeTimer=null;if(!destroyed&&!hidden()&&!interactionLocks.size&&!userRotationPaused)scheduleSymbolRotation();},0);
}
const view=createV9KlineView({host:klineHost,onInteractionChange:setInteractionLock});
const drawingTools=mountV9DrawingTools({app,onModeChange:active=>setInteractionLock("drawing-tools",active)});
let drawingRefresh1=null,drawingRefresh2=null;
function refreshDrawingLayout(){if(destroyed||drawingRefresh1!==null||drawingRefresh2!==null)return;drawingRefresh1=lifecycle.animationFrame(()=>{drawingRefresh1=null;drawingRefresh2=lifecycle.animationFrame(()=>{drawingRefresh2=null;if(!destroyed)drawingTools.refreshLayout();});});}
lifecycle.listen(window,"resize",refreshDrawingLayout,{passive:true});
lifecycle.listen(window,"orientationchange",refreshDrawingLayout,{passive:true});
if(window.screen?.orientation)lifecycle.listen(window.screen.orientation,"change",refreshDrawingLayout,{passive:true});
if(window.visualViewport)lifecycle.listen(window.visualViewport,"resize",refreshDrawingLayout,{passive:true});
function setUserRotationPaused(paused){if(userRotationPaused===paused)return;userRotationPaused=paused;if(paused){if(rotationTimer!==null){clearTimeout(rotationTimer);rotationTimer=null;}if(interactionResumeTimer!==null){clearTimeout(interactionResumeTimer);interactionResumeTimer=null;}return;}if(!destroyed&&!hidden()&&!interactionLocks.size&&!transitionActive)scheduleSymbolRotation();}
const rotationPause=createKlineRotationPause({target:klineHost,onToggle:()=>setUserRotationPaused(!userRotationPaused)});
lifecycle.listen(document,"keydown",event=>{if(event.code!=="Space"||event.repeat)return;const t=event.target;if(t&&(t.isContentEditable||/^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName)))return;event.preventDefault();setUserRotationPaused(!userRotationPaused);},{capture:true,passive:false});
const apiBase="https://api.bitget.com";
const controllerState=()=>controller?.state||{symbol:"",contract:"",timeframe};
controller=createBitgetKlineController({view,instruments:INSTRUMENTS,isHidden:hidden,onState:state=>{if(["repair-failed","selection-failed","realtime-gap-repair-failed"].includes(state.status))console.warn("[V13 Bitget]",state);}});
function selectSymbol(symbol){const item=activeUniverse.find(x=>x.symbol===symbol);if(!item)return Promise.resolve(false);drawingTools.setSymbol(symbol);return controller.select(symbol,item.contract,timeframe);}
const cardWsTickerAt=new Map();
const cardQuoteFreshAt=new Map();
function persistCardQuote(contract,last,open){void writeCardQuoteCache(contract,last,open).catch(error=>console.warn("[V13 card cache write]",contract,String(error)));}
async function restoreCardQuotesFromCache(){
 try{
  const rows=await readCardQuoteCache();
  const updates=[];
  for(const row of rows){
   if(cardQuoteFreshAt.has(row.contract))continue;
   const item=INSTRUMENTS.find(value=>value.contract===row.contract);
   if(!item)continue;
   updates.push([item.index,Number(row.last),Number(row.open)>0?Number(row.open):undefined]);
  }
  if(updates.length&&typeof window.updateQuotes==="function")window.updateQuotes(updates);
  console.info("[V13 card cache restored]",updates.length);
  return updates.length;
 }catch(error){console.warn("[V13 card cache read]",String(error));return 0;}
}
function publishCardQuote(contract,row,source="ws"){
 const item=INSTRUMENTS.find(value=>value.contract===contract),quote=normalizeBitgetCardTicker(contract,row);
 if(!item||!quote)return false;
 if(source==="ws")cardWsTickerAt.set(contract,Date.now());
 else if(Date.now()-(cardWsTickerAt.get(contract)||0)<15000)return false;
 if(typeof window.updateQuotes!=="function"){console.error("[V13] window.updateQuotes is unavailable");return false;}
 cardQuoteFreshAt.set(contract,Date.now());
 window.updateQuotes([[item.index,quote.last,quote.open]]);
 persistCardQuote(contract,quote.last,quote.open);
 return true;
}
const cardQuoteRequests=new Set();
async function refreshCardQuote(item){
 if(!item||hidden()||cardQuoteRequests.has(item.contract))return false;
 cardQuoteRequests.add(item.contract);
 let lastError=null;
 try{
  for(let attempt=0;attempt<3;attempt++){
   if(hidden())return false;
   try{
    const url=apiBase+"/api/v2/mix/market/ticker?productType=USDT-FUTURES&symbol="+encodeURIComponent(item.contract);
    const response=await fetch(url,{cache:"no-store",headers:{Accept:"application/json"}});
    if(!response.ok)throw new Error("Bitget ticker HTTP "+response.status);
    const json=await response.json();if(json.code!=="00000")throw new Error("Bitget ticker response "+json.code);
    const row=Array.isArray(json.data)?json.data[0]:json.data;
    if(!row||!(Number(row.lastPr)>0))throw new Error("Bitget ticker payload invalid");
    if(publishCardQuote(item.contract,row,"rest"))return true;
    if(Date.now()-(cardWsTickerAt.get(item.contract)||0)<15000)return true;
    throw new Error("Bitget ticker payload rejected");
   }catch(error){
    lastError=error;
    if(attempt<2)await new Promise(resolve=>setTimeout(resolve,500*Math.pow(2,attempt)));
   }
  }
  console.warn("[V13 card REST fallback exhausted]",item.contract,String(lastError));
  return false;
 }finally{cardQuoteRequests.delete(item.contract)}
}
async function refreshAllCardQuotes(){
 if(hidden())return false;
 if(cardQuoteRefreshPromise)return cardQuoteRefreshPromise;
 cardQuoteRefreshPromise=(async()=>{
  let missing=[...INSTRUMENTS];
  try{
   const response=await fetch(apiBase+"/api/v2/mix/market/tickers?productType=USDT-FUTURES",{cache:"no-store",headers:{Accept:"application/json"}});
   if(!response.ok)throw new Error("Bitget tickers HTTP "+response.status);
   const json=await response.json();if(json.code!=="00000"||!Array.isArray(json.data))throw new Error("Bitget tickers response invalid");
   const rows=new Map(json.data.map(row=>[row.symbol,row]));
   missing=[];
   for(const item of INSTRUMENTS){
    const row=rows.get(item.contract);
    if(row&&publishCardQuote(item.contract,row,"rest"))continue;
    if(Date.now()-(cardWsTickerAt.get(item.contract)||0)<15000)continue;
    missing.push(item);
   }
  }catch(error){
   console.warn("[V13 card batch REST]",String(error));
  }
  // Match the backup's full-universe refresh, and recover any missing symbol individually.
  for(let i=0;i<missing.length;i+=3){
   if(hidden())return false;
   await Promise.all(missing.slice(i,i+3).map(item=>refreshCardQuote(item)));
  }
  return true;
 })().finally(()=>{cardQuoteRefreshPromise=null});
 return cardQuoteRefreshPromise;
}
function startCardQuoteRefreshTimer(){
 if(cardQuoteInterval||destroyed)return;
 cardQuoteInterval=lifecycle.interval(()=>{if(!hidden())void refreshAllCardQuotes()},300000);
}
function startMarketSubscriptions(instruments=activeUniverse){
 if(subscriptionManager)return;
 subscriptionManager=createBitgetWebSocketSubscriptions({
  instruments,
  tickerInstruments:INSTRUMENTS,
  onCandle:(contract,tf,rows,meta)=>{
   if(!controllerReady){if(pendingRealtime.length>=500)pendingRealtime.shift();pendingRealtime.push([contract,tf,rows,meta]);return}
   void controller.ingestRealtime(contract,tf,rows,meta).catch(error=>console.warn("[V13 Bitget realtime write]",error));
  },
  onTicker:(contract,row)=>publishCardQuote(contract,row),
  onResync:()=>{if(controllerReady)void controller.resyncLatest().catch(error=>console.warn("[V13 Bitget resync]",error))},
  isHidden:hidden,
  onState:state=>{
   if(["subscribing","subscription-acknowledged","subscription-error","subscription-ack-timeout","socket-error","socket-closed","reconnect-scheduled","ticker-stale","ticker-recovered","ticker-resubscribe"].includes(state.status)){
    const log=["subscription-error","subscription-ack-timeout","socket-error","socket-closed","ticker-stale"].includes(state.status)?"warn":"info";
    console[log]("[V13 Bitget WS]",state);
   }
   if(state.status==="ticker-stale"){const item=INSTRUMENTS.find(value=>value.contract===state.contract);if(item)void refreshCardQuote(item)}
  }
 });
 if(!hidden())subscriptionManager.start();
}
function clearRotationTimers(){if(rotationTimer!==null){clearTimeout(rotationTimer);rotationTimer=null;}if(transitionTimer!==null){clearTimeout(transitionTimer);transitionTimer=null;}}
function desiredTarget(){return queuedTarget||activeTarget||{symbolIndex:logoIndex,timeframe};}
function beginTransition(target){
 if(destroyed||hidden())return;
 const next={symbolIndex:target.symbolIndex,timeframe:target.timeframe};
 if(next.symbolIndex===logoIndex&&next.timeframe===timeframe){scheduleSymbolRotation();return;}
 transitionActive=true;activeTarget=next;
 const previousState={symbolIndex:logoIndex,timeframe},run=++transitionRun;
 const symbolChanged=next.symbolIndex!==logoIndex,timeframeChanged=next.timeframe!==timeframe;
 const targetItem=sessionQueue[next.symbolIndex];
 const logoReady=symbolChanged?prepareLogoSymbol(targetItem.symbol):Promise.resolve(true);
 if(rotationTimer!==null){clearTimeout(rotationTimer);rotationTimer=null;}
 // Only symbol changes use the backup repository's 1.5s outgoing fade.
 if(symbolChanged){
  app.classList.add("is-symbol-transitioning");
 }
 void (async()=>{
  transitionTimer=null;
  if(destroyed||hidden()||run!==transitionRun)return;
  if(symbolChanged)await new Promise(resolve=>setTimeout(resolve,1500));
  if(destroyed||hidden()||run!==transitionRun)return;
  const item=targetItem,previousItem=sessionQueue[previousState.symbolIndex];
  let selectionApplied=false;
  try{selectionApplied=await controller.select(item.symbol,item.contract,next.timeframe);}
  catch(error){console.warn("[V13] viewport selection failed",error);}
  if(destroyed||hidden()||run!==transitionRun)return;
  if(symbolChanged)await logoReady;
  if(destroyed||hidden()||run!==transitionRun)return;
  const selected=controllerState();
  const committed=selectionApplied===true&&selected.symbol===item.symbol&&selected.contract===item.contract&&selected.timeframe===next.timeframe;
  if(!committed){
   console.warn("[V13] viewport selection not committed; restoring the last committed state",{
    expected:{symbol:item.symbol,contract:item.contract,timeframe},
    actual:{symbol:selected.symbol,contract:selected.contract,timeframe},
    selectionApplied
   });
   if(!previousItem){transitionActive=false;activeTarget=null;return;}
   logoIndex=previousState.symbolIndex;
   timeframe=previousState.timeframe;
   try{localStorage.setItem(STORAGE,timeframe)}catch{}
   sendLogoState(logoIndex,timeframe);
   sendTimeframeState(timeframe);
   drawingTools.setSymbol(previousItem.symbol);
   let restored=false;
   try{restored=await controller.select(previousItem.symbol,previousItem.contract,timeframe);}
   catch(error){console.warn("[V13] previous viewport restore failed",error);}
   if(destroyed||hidden()||run!==transitionRun)return;
   const state=controllerState();
   const restoredOk=restored===true&&state.symbol===previousItem.symbol&&state.contract===previousItem.contract&&state.timeframe===timeframe;
   if(symbolChanged&&restoredOk)app.classList.remove("is-symbol-transitioning");
   else if(symbolChanged&&!restoredOk)console.error("[V13] previous viewport restore not committed; keeping viewport hidden",{restored,actual:state});
   transitionActive=false;activeTarget=null;
   const queued=queuedTarget;queuedTarget=null;
   if(queued&&(queued.symbolIndex!==logoIndex||queued.timeframe!==timeframe))beginTransition(queued);
   else if(restoredOk&&!interactionLocks.size&&!userRotationPaused)scheduleSymbolRotation();
   return;
  }
  if(symbolChanged){
   logoFrame?.contentWindow?.postMessage({type:"VEGAS_LOGO_COMMIT",requestId:logoPrepareSequence},location.origin);
  }
  // Commit visible state after the target K-line is painted; timeframe-only changes never fade.
  logoIndex=next.symbolIndex;
  timeframe=next.timeframe;
  try{localStorage.setItem(STORAGE,timeframe)}catch{}
  if(timeframeChanged)sendTimeframeState(timeframe);
  if(symbolChanged||timeframeChanged)sendLogoTimeframe(timeframe);
  if(symbolChanged)drawingTools.setSymbol(item.symbol);
  if(symbolChanged){
   app.classList.remove("is-symbol-transitioning");
   transitionTimer=setTimeout(()=>{
    transitionTimer=null;
    if(destroyed||hidden()||run!==transitionRun)return;
    transitionActive=false;activeTarget=null;
    const queued=queuedTarget;queuedTarget=null;
    if(queued&&(queued.symbolIndex!==logoIndex||queued.timeframe!==timeframe))beginTransition(queued);
    else if(!interactionLocks.size&&!userRotationPaused)scheduleSymbolRotation();
   },1500);
   return;
  }
  transitionActive=false;activeTarget=null;
  const queued=queuedTarget;queuedTarget=null;
  if(queued&&(queued.symbolIndex!==logoIndex||queued.timeframe!==timeframe))beginTransition(queued);
  else if(!interactionLocks.size&&!userRotationPaused)scheduleSymbolRotation();
 })();
}
function resolveSupportedIndex(index,direction=1){if(!sessionQueue.length)return -1;let candidate=((index%sessionQueue.length)+sessionQueue.length)%sessionQueue.length;for(let n=0;n<sessionQueue.length;n++){if(activeUniverse.some(item=>item.symbol===sessionQueue[candidate].symbol))return candidate;candidate=(candidate+direction+sessionQueue.length)%sessionQueue.length;}return -1;}
function requestTransition(patch){if(destroyed||hidden()||!sessionQueue.length)return;const next={...desiredTarget(),...patch};if(Object.hasOwn(patch,"symbolIndex")){next.symbolIndex=resolveSupportedIndex(next.symbolIndex,1);if(next.symbolIndex<0)return;}if(transitionActive){queuedTarget=next;return;}if(next.symbolIndex===logoIndex&&next.timeframe===timeframe)return;beginTransition(next);}
function switchTimeframe(next){if(!TIMEFRAMES.includes(next)||next===desiredTarget().timeframe)return;requestTransition({timeframe:next});}
function scheduleSymbolRotation(){if(destroyed||hidden()||interactionLocks.size||userRotationPaused||transitionActive)return;if(rotationTimer!==null)clearTimeout(rotationTimer);rotationTimer=setTimeout(()=>{rotationTimer=null;requestTransition({symbolIndex:(logoIndex+1)%sessionQueue.length});},7000);}
function transitionToIndex(index){if(destroyed||hidden()||interactionLocks.size||!sessionQueue.length)return;const normalized=resolveSupportedIndex(index,index>=desiredTarget().symbolIndex?1:-1);if(normalized<0||normalized===desiredTarget().symbolIndex)return;requestTransition({symbolIndex:normalized});}
lifecycle.listen(document,"keydown",event=>{if(event.key!=="ArrowLeft"&&event.key!=="ArrowRight")return;const t=event.target;if(t&&(t.isContentEditable||/^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName)))return;if(destroyed||hidden()||interactionLocks.size||!sessionQueue.length)return;event.preventDefault();transitionToIndex(desiredTarget().symbolIndex+(event.key==="ArrowRight"?1:-1));},{capture:true,passive:false});
function startSymbolRotation(){if(destroyed||hidden())return;sendLogoState();scheduleSymbolRotation();}
function stopSymbolRotation(){transitionRun++;clearRotationTimers();transitionActive=false;activeTarget=null;queuedTarget=null;app.classList.remove("is-symbol-transitioning");}
function initializeCards(){if(typeof window.setCardOrder!=="function")return false;const ok=window.setCardOrder(sessionQueue.map(x=>x.symbol));if(ok){rollingFrame?.classList.add("is-ready");}return ok;}
if(!initializeCards()&&document.readyState!=="complete")lifecycle.listen(window,"load",initializeCards,{once:true});
function suspendRuntime(){if(destroyed)return;subscriptionManager?.suspend();drawingTools.cancelInteractions();interactionLocks.clear();if(interactionResumeTimer!==null){clearTimeout(interactionResumeTimer);interactionResumeTimer=null;}document.documentElement.classList.add("vegas-page-hidden");stopSymbolRotation();}
async function resumeRuntime(){if(destroyed||hidden()||!universeReady)return;document.documentElement.classList.remove("vegas-page-hidden");if(drawingTools.enabled)setInteractionLock("drawing-tools",true);if(!controllerState().contract)await selectSymbol(sessionQueue[logoIndex].symbol);subscriptionManager?.resume();subscriptionManager?.start();void refreshAllCardQuotes();void controller.resumeMaintenance().catch(error=>console.warn("[V13 Bitget maintenance resume]",error));void controller.resyncLatest().catch(error=>console.warn("[V13 Bitget resume resync]",error));refreshDrawingLayout();startSymbolRotation();}
function teardown(){if(destroyed)return;destroyed=true;for(const waiter of logoPrepareWaiters.values()){clearTimeout(waiter.timeout);waiter.resolve(false)}logoPrepareWaiters.clear();drawingTools.destroy();if(interactionResumeTimer!==null)clearTimeout(interactionResumeTimer);interactionLocks.clear();pageLifecycle?.destroy();subscriptionManager?.destroy();controller?.destroy();stopSymbolRotation();rotationPause.destroy();view.destroy();lifecycle.destroy();}
pageLifecycle=createPageLifecycle({documentRef:document,windowRef:window,onSuspend:suspendRuntime,onResume:resumeRuntime,onPageHideFinal:teardown});
document.documentElement.classList.toggle("vegas-page-hidden",hidden());
lifecycle.listen(window,"beforeunload",teardown,{once:true});
lifecycle.listen(logoFrame,"load",()=>{if(!hidden())sendLogoState();});
lifecycle.listen(timeframeFrame,"load",()=>sendTimeframeState());
lifecycle.listen(window,"message",event=>{
 if(event.origin!==location.origin)return;
 if(event.source===timeframeFrame?.contentWindow){
  if(event.data?.type==="VEGAS_TIMEFRAME_CHANGE"&&typeof event.data.timeframe==="string"){switchTimeframe(event.data.timeframe);return;}
  if(event.data?.type==="VEGAS_TIMEFRAME_INTERACTION"&&typeof event.data.active==="boolean"){setInteractionLock("timeframe-wheel",event.data.active);return;}
  if(event.data?.type==="VEGAS_KEYBOARD_ACTION"){const key=event.data.key;if(key==="Space"){if(!event.data.repeat&&!destroyed&&!hidden())setUserRotationPaused(!userRotationPaused);return;}if(key==="ArrowLeft"||key==="ArrowRight"){if(destroyed||hidden()||interactionLocks.size)return;transitionToIndex(desiredTarget().symbolIndex+(key==="ArrowRight"?1:-1));return;}}
  return;
 }
 if(event.source===logoFrame?.contentWindow&&event.data?.type==="VEGAS_LOGO_READY"&&Number.isInteger(event.data.requestId)){
  const waiter=logoPrepareWaiters.get(event.data.requestId);
  if(waiter){clearTimeout(waiter.timeout);logoPrepareWaiters.delete(event.data.requestId);waiter.resolve(event.data.ready===true);}
  return;
 }
 if(event.source!==window)return;
 if(event.data?.type==="VEGAS_CARD_INTERACTION"&&typeof event.data.active==="boolean"){setInteractionLock("rolling-cards",event.data.active);return;}
 if(event.data?.type==="VEGAS_CARD_SELECT"&&typeof event.data.symbol==="string"){const index=sessionQueue.findIndex(item=>item.symbol===event.data.symbol);if(index>=0)transitionToIndex(index);}
});
async function boot(){
 void restoreCardQuotesFromCache();
 void refreshAllCardQuotes();
 try{
  await controller.initialize();
  if(!hidden())await selectSymbol(sessionQueue[logoIndex].symbol);
  controllerReady=true;
  for(const [contract,tf,rows,meta] of pendingRealtime.splice(0))void controller.ingestRealtime(contract,tf,rows,meta).catch(error=>console.warn("[V13 Bitget queued realtime write]",error));
  let supported=INSTRUMENTS;
  try{
   const response=await fetch(apiBase+"/api/v2/mix/market/contracts?productType=USDT-FUTURES",{cache:"no-store",headers:{Accept:"application/json"}});
   if(!response.ok)throw new Error("Bitget contracts HTTP "+response.status);
   const json=await response.json();if(json.code!=="00000"||!Array.isArray(json.data))throw new Error("Bitget contracts response invalid");
   const available=new Set(json.data.map(item=>item.symbol));
   supported=INSTRUMENTS.filter(item=>available.has(item.contract));
   const unsupported=INSTRUMENTS.filter(item=>!available.has(item.contract));
   if(unsupported.length)console.warn("[V13] Bitget unsupported contracts",unsupported.map(x=>x.contract));
   if(!supported.length)throw new Error("Bitget returned no configured contracts");
  }catch(error){
   console.warn("[V13] Contract-list validation unavailable; starting ticker subscriptions for configured contracts",String(error));
   supported=INSTRUMENTS;
  }
  activeUniverse=supported;universeReady=true;
  startMarketSubscriptions(activeUniverse);
  startCardQuoteRefreshTimer();
  const selectedIndex=sessionQueue.findIndex(item=>item.contract===controllerState().contract&&supported.some(x=>x.contract===item.contract));
  const initial=selectedIndex>=0?selectedIndex:sessionQueue.findIndex(item=>supported.some(x=>x.contract===item.contract));
  if(initial>=0){logoIndex=initial;const item=sessionQueue[initial];if(controllerState().contract!==item.contract){drawingTools.setSymbol(item.symbol);if(!hidden())await selectSymbol(item.symbol);}}
  if(!hidden())void controller.repairUniverse({skipActive:true,instruments:activeUniverse});
  startSymbolRotation();sendLogoState();sendTimeframeState();
 }catch(error){
  activeUniverse=INSTRUMENTS;
  startMarketSubscriptions(activeUniverse);
  startCardQuoteRefreshTimer();
  universeReady=true;console.error("[V13 boot]",error);console.warn("V13 Bitget contract validation or startup failed; cached K-lines remain available.");
  if(!hidden()){startSymbolRotation();}
 }
}
window.V13Kline=Object.freeze({select:selectSymbol,setTimeframe:switchTimeframe,refresh:()=>controller.resyncLatest(),repairSeries:(symbol,tf)=>{const item=INSTRUMENTS.find(x=>x.symbol===symbol);if(!item||!TIMEFRAMES.includes(tf))return Promise.reject(new TypeError("Unsupported V13 repair target"));return controller.repairSeries(item,tf,{forceHistory:true});},exportDiagnostics:()=>controller.exportDiagnostics(),get state(){return controllerState();},get maintenanceState(){return controller?.maintenanceState||null;}});
void boot();
console.info("[VEGAS V13] modular runtime mounted",INSTRUMENTS.length,"instruments",TIMEFRAMES);
