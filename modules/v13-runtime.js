import { createLifecycleScope } from "./shared/lifecycle.js";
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
let timeframe="4H",destroyed=false,logoIndex=0,rotationTimer=null,transitionTimer=null,interactionResumeTimer=null,userRotationPaused=true,transitionActive=false,activeTarget=null,queuedTarget=null,transitionRun=0,pageLifecycle=null,subscriptionManager=null,controller=null,activeUniverse=INSTRUMENTS,universeReady=false,controllerReady=false,pendingRealtime=[];
const interactionLocks=new Set();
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
function publishCardQuote(contract,row,source="ws"){
 const item=INSTRUMENTS.find(value=>value.contract===contract),last=Number(row?.lastPr),rawOpen=Number(row?.open24h),open=Number.isFinite(rawOpen)&&rawOpen>0?rawOpen:undefined;
 if(!item||!(last>0)||!Number.isFinite(last))return false;
 if(source==="ws")cardWsTickerAt.set(contract,Date.now());
 else if(Date.now()-(cardWsTickerAt.get(contract)||0)<15000)return false;
 if(typeof window.updateQuotes!=="function"){console.error("[V13] window.updateQuotes is unavailable");return false;}
 window.updateQuotes([[item.index,last,open]]);return true;
}
const cardQuoteRequests=new Set();
async function refreshCardQuote(item){
 if(!item||hidden()||cardQuoteRequests.has(item.contract))return;
 cardQuoteRequests.add(item.contract);
 try{
  const url=apiBase+"/api/v2/mix/market/ticker?productType=USDT-FUTURES&symbol="+encodeURIComponent(item.contract);
  const response=await fetch(url,{cache:"no-store",headers:{Accept:"application/json"}});
  if(!response.ok)throw new Error("Bitget ticker HTTP "+response.status);
  const json=await response.json();if(json.code!=="00000")throw new Error("Bitget ticker response "+json.code);
  const row=Array.isArray(json.data)?json.data[0]:json.data;
  if(!publishCardQuote(item.contract,row,"rest"))throw new Error("Bitget ticker payload invalid");
 }catch(error){console.warn("[V13 card REST fallback]",item.contract,String(error))}
 finally{cardQuoteRequests.delete(item.contract)}
}
async function refreshAllCardQuotes(){
 if(hidden())return;
 try{
  const response=await fetch(apiBase+"/api/v2/mix/market/tickers?productType=USDT-FUTURES",{cache:"no-store",headers:{Accept:"application/json"}});
  if(!response.ok)throw new Error("Bitget tickers HTTP "+response.status);
  const json=await response.json();if(json.code!=="00000"||!Array.isArray(json.data))throw new Error("Bitget tickers response invalid");
  const rows=new Map(json.data.map(row=>[row.symbol,row]));
  for(const item of INSTRUMENTS){const row=rows.get(item.contract);if(row)publishCardQuote(item.contract,row,"rest")}
 }catch(error){console.warn("[V13 card initial REST]",String(error))}
}
function startMarketSubscriptions(){
 if(subscriptionManager)return;
 subscriptionManager=createBitgetWebSocketSubscriptions({
  instruments:INSTRUMENTS,
  onCandle:(contract,tf,rows,meta)=>{
   if(!controllerReady){if(pendingRealtime.length>=500)pendingRealtime.shift();pendingRealtime.push([contract,tf,rows,meta]);return}
   void controller.ingestRealtime(contract,tf,rows,meta).catch(error=>console.warn("[V13 Bitget realtime write]",error));
  },
  onTicker:(contract,row)=>publishCardQuote(contract,row),
  onResync:()=>{if(controllerReady)void controller.repairUniverse({skipActive:false,instruments:activeUniverse})},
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
 void refreshAllCardQuotes();
}
function clearRotationTimers(){if(rotationTimer!==null){clearTimeout(rotationTimer);rotationTimer=null;}if(transitionTimer!==null){clearTimeout(transitionTimer);transitionTimer=null;}}
function desiredTarget(){return queuedTarget||activeTarget||{symbolIndex:logoIndex,timeframe};}
function beginTransition(target){
 if(destroyed||hidden())return;
 const next={symbolIndex:target.symbolIndex,timeframe:target.timeframe};
 if(next.symbolIndex===logoIndex&&next.timeframe===timeframe){scheduleSymbolRotation();return;}
 transitionActive=true;activeTarget=next;const previousState={symbolIndex:logoIndex,timeframe},run=++transitionRun;
 if(rotationTimer!==null){clearTimeout(rotationTimer);rotationTimer=null;}
 const symbolChanged=next.symbolIndex!==logoIndex,timeframeChanged=next.timeframe!==timeframe;
 if(!symbolChanged&&timeframeChanged){
  app.classList.add("is-symbol-transitioning");
  timeframe=next.timeframe;try{localStorage.setItem(STORAGE,timeframe)}catch{}if(!queuedTarget||queuedTarget.timeframe===timeframe)sendTimeframeState(timeframe);sendLogoTimeframe(timeframe);
  const item=sessionQueue[logoIndex],previousItem=sessionQueue[previousState.symbolIndex];
  // Start loading the target timeframe immediately while the existing 1.5s fade-out runs.
  const item=sessionQueue[logoIndex],previousItem=sessionQueue[previousState.symbolIndex],selectionStarted=Date.now();
  let applied=false;
  try{applied=await controller.select(item.symbol,item.contract,timeframe);}
  catch(error){console.warn("[V13] timeframe selection failed",error);}
  if(destroyed||hidden()||run!==transitionRun)return;
  const fadeRemaining=Math.max(0,1500-(Date.now()-selectionStarted));
  if(fadeRemaining>0)await new Promise(resolve=>setTimeout(resolve,fadeRemaining));
  if(destroyed||hidden()||run!==transitionRun)return;
  const selected=controllerState();
  const committed=applied===true&&selected.symbol===item.symbol&&selected.contract===item.contract&&selected.timeframe===timeframe;
  if(!committed){
   console.warn("[V13] timeframe selection not committed; restoring previous timeframe",{
    expected:{symbol:item.symbol,contract:item.contract,timeframe},
    actual:{symbol:selected.symbol,contract:selected.contract,timeframe},
    selectionApplied:applied
   });
   timeframe=previousState.timeframe;try{localStorage.setItem(STORAGE,timeframe)}catch{}
   sendTimeframeState(timeframe);sendLogoTimeframe(timeframe);
   if(previousItem){
    try{
     const restored=await controller.select(previousItem.symbol,previousItem.contract,timeframe),state=controllerState();
     if(restored!==true||state.symbol!==previousItem.symbol||state.contract!==previousItem.contract||state.timeframe!==timeframe){
      console.warn("[V13] previous timeframe restore not committed",{restored,actual:state});
     }
    }catch(error){console.warn("[V13] previous timeframe restore failed",error);}
   }
  }
  if(destroyed||hidden()||run!==transitionRun)return;
  // New candles are now committed and the fade-out has elapsed; fade them in.
  app.classList.remove("is-symbol-transitioning");
  transitionTimer=setTimeout(()=>{
   transitionTimer=null;if(destroyed||hidden()||run!==transitionRun)return;
   transitionActive=false;activeTarget=null;const queued=queuedTarget;queuedTarget=null;
   if(queued&&(queued.symbolIndex!==logoIndex||queued.timeframe!==timeframe))beginTransition(queued);
   else if(!interactionLocks.size&&!userRotationPaused)scheduleSymbolRotation();
  },1500);
  return;
 }
 app.classList.add("is-symbol-transitioning");
 if(symbolChanged)sendLogoSymbol(next.symbolIndex);
 transitionTimer=setTimeout(async()=>{
  transitionTimer=null;if(destroyed||hidden()||run!==transitionRun)return;
  logoIndex=next.symbolIndex;
  if(timeframeChanged){timeframe=next.timeframe;try{localStorage.setItem(STORAGE,timeframe)}catch{}if(!queuedTarget||queuedTarget.timeframe===timeframe)sendTimeframeState(timeframe);sendLogoTimeframe(timeframe);}
  const item=sessionQueue[logoIndex];
  if(symbolChanged)drawingTools.setSymbol(item.symbol);
  let selected=false;try{selected=await controller.select(item.symbol,item.contract,timeframe);}catch(error){console.warn("[V13] selection failed",error);}
  if(destroyed||hidden()||run!==transitionRun)return;
  const state=controllerState(),selectionCommitted=state.symbol===item.symbol&&state.contract===item.contract&&state.timeframe===timeframe;
  if(!selectionCommitted){
   const prior=sessionQueue[previousState.symbolIndex];logoIndex=previousState.symbolIndex;timeframe=previousState.timeframe;try{localStorage.setItem(STORAGE,timeframe)}catch{}sendLogoState(logoIndex,timeframe);sendTimeframeState(timeframe);if(prior)drawingTools.setSymbol(prior.symbol);
   if(prior)await controller.select(prior.symbol,prior.contract,timeframe);
  }else if(!selected)console.warn("[V13] selected cache displayed, integrity repair remains pending");
  if(destroyed||hidden()||run!==transitionRun)return;
  app.classList.remove("is-symbol-transitioning");
  transitionTimer=setTimeout(()=>{transitionTimer=null;if(run!==transitionRun)return;transitionActive=false;activeTarget=null;const queued=queuedTarget;queuedTarget=null;if(queued&&(queued.symbolIndex!==logoIndex||queued.timeframe!==timeframe))beginTransition(queued);else if(!interactionLocks.size&&!userRotationPaused)scheduleSymbolRotation();},1500);
 },1500);
}
function resolveSupportedIndex(index,direction=1){if(!sessionQueue.length)return -1;let candidate=((index%sessionQueue.length)+sessionQueue.length)%sessionQueue.length;for(let n=0;n<sessionQueue.length;n++){if(activeUniverse.some(item=>item.symbol===sessionQueue[candidate].symbol))return candidate;candidate=(candidate+direction+sessionQueue.length)%sessionQueue.length;}return -1;}
function requestTransition(patch){if(destroyed||hidden()||!sessionQueue.length)return;const next={...desiredTarget(),...patch};if(Object.hasOwn(patch,"symbolIndex")){next.symbolIndex=resolveSupportedIndex(next.symbolIndex,1);if(next.symbolIndex<0)return;}if(transitionActive){queuedTarget=next;return;}if(next.symbolIndex===logoIndex&&next.timeframe===timeframe)return;beginTransition(next);}
function switchTimeframe(next){if(!TIMEFRAMES.includes(next)||next===desiredTarget().timeframe)return;try{localStorage.setItem(STORAGE,next)}catch{}requestTransition({timeframe:next});}
function scheduleSymbolRotation(){if(destroyed||hidden()||interactionLocks.size||userRotationPaused||transitionActive)return;if(rotationTimer!==null)clearTimeout(rotationTimer);rotationTimer=setTimeout(()=>{rotationTimer=null;requestTransition({symbolIndex:(logoIndex+1)%sessionQueue.length});},7000);}
function transitionToIndex(index){if(destroyed||hidden()||interactionLocks.size||!sessionQueue.length)return;const normalized=resolveSupportedIndex(index,index>=desiredTarget().symbolIndex?1:-1);if(normalized<0||normalized===desiredTarget().symbolIndex)return;requestTransition({symbolIndex:normalized});}
lifecycle.listen(document,"keydown",event=>{if(event.key!=="ArrowLeft"&&event.key!=="ArrowRight")return;const t=event.target;if(t&&(t.isContentEditable||/^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName)))return;if(destroyed||hidden()||interactionLocks.size||!sessionQueue.length)return;event.preventDefault();transitionToIndex(desiredTarget().symbolIndex+(event.key==="ArrowRight"?1:-1));},{capture:true,passive:false});
function startSymbolRotation(){if(destroyed||hidden())return;sendLogoState();scheduleSymbolRotation();}
function stopSymbolRotation(){transitionRun++;clearRotationTimers();transitionActive=false;activeTarget=null;queuedTarget=null;app.classList.remove("is-symbol-transitioning");}
function initializeCards(){if(typeof window.setCardOrder!=="function")return false;const ok=window.setCardOrder(sessionQueue.map(x=>x.symbol));if(ok){rollingFrame?.classList.add("is-ready");}return ok;}
if(!initializeCards()&&document.readyState!=="complete")lifecycle.listen(window,"load",initializeCards,{once:true});
function suspendRuntime(){if(destroyed)return;subscriptionManager?.suspend();drawingTools.cancelInteractions();interactionLocks.clear();if(interactionResumeTimer!==null){clearTimeout(interactionResumeTimer);interactionResumeTimer=null;}document.documentElement.classList.add("vegas-page-hidden");stopSymbolRotation();}
async function resumeRuntime(){if(destroyed||hidden()||!universeReady)return;document.documentElement.classList.remove("vegas-page-hidden");if(drawingTools.enabled)setInteractionLock("drawing-tools",true);if(!controllerState().contract)await selectSymbol(sessionQueue[logoIndex].symbol);subscriptionManager?.resume();subscriptionManager?.start();void controller.repairUniverse({skipActive:false,instruments:activeUniverse});refreshDrawingLayout();startSymbolRotation();}
function teardown(){if(destroyed)return;destroyed=true;drawingTools.destroy();if(interactionResumeTimer!==null)clearTimeout(interactionResumeTimer);interactionLocks.clear();pageLifecycle?.destroy();subscriptionManager?.destroy();controller?.destroy();stopSymbolRotation();rotationPause.destroy();view.destroy();lifecycle.destroy();}
pageLifecycle=createPageLifecycle({documentRef:document,windowRef:window,onSuspend:suspendRuntime,onResume:resumeRuntime,onPageHideFinal:teardown});
document.documentElement.classList.toggle("vegas-page-hidden",hidden());
lifecycle.listen(window,"beforeunload",teardown,{once:true});
lifecycle.listen(logoFrame,"load",()=>{if(!hidden()){if(transitionActive&&activeTarget)sendLogoState(activeTarget.symbolIndex,timeframe);else sendLogoState();}});
lifecycle.listen(timeframeFrame,"load",()=>sendTimeframeState());
lifecycle.listen(window,"message",event=>{
 if(event.origin!==location.origin)return;
 if(event.source===timeframeFrame?.contentWindow){
  if(event.data?.type==="VEGAS_TIMEFRAME_CHANGE"&&typeof event.data.timeframe==="string"){switchTimeframe(event.data.timeframe);return;}
  if(event.data?.type==="VEGAS_TIMEFRAME_INTERACTION"&&typeof event.data.active==="boolean"){setInteractionLock("timeframe-wheel",event.data.active);return;}
  if(event.data?.type==="VEGAS_KEYBOARD_ACTION"){const key=event.data.key;if(key==="Space"){if(!event.data.repeat&&!destroyed&&!hidden())setUserRotationPaused(!userRotationPaused);return;}if(key==="ArrowLeft"||key==="ArrowRight"){if(destroyed||hidden()||interactionLocks.size)return;transitionToIndex(desiredTarget().symbolIndex+(key==="ArrowRight"?1:-1));return;}}
  return;
 }
 if(event.source!==window)return;
 if(event.data?.type==="VEGAS_CARD_INTERACTION"&&typeof event.data.active==="boolean"){setInteractionLock("rolling-cards",event.data.active);return;}
 if(event.data?.type==="VEGAS_CARD_SELECT"&&typeof event.data.symbol==="string"){const index=sessionQueue.findIndex(item=>item.symbol===event.data.symbol);if(index>=0)transitionToIndex(index);}
});
async function boot(){
 startMarketSubscriptions();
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
  const selectedIndex=sessionQueue.findIndex(item=>item.contract===controllerState().contract&&supported.some(x=>x.contract===item.contract));
  const initial=selectedIndex>=0?selectedIndex:sessionQueue.findIndex(item=>supported.some(x=>x.contract===item.contract));
  if(initial>=0){logoIndex=initial;const item=sessionQueue[initial];if(controllerState().contract!==item.contract){drawingTools.setSymbol(item.symbol);if(!hidden())await selectSymbol(item.symbol);}}
  if(!hidden())void controller.repairUniverse({skipActive:true,instruments:activeUniverse});
  startSymbolRotation();sendLogoState();sendTimeframeState();
 }catch(error){
  universeReady=true;console.error("[V13 boot]",error);console.warn("V13 Bitget contract validation or startup failed; cached K-lines remain available.");
  if(!hidden()){startSymbolRotation();}
 }
}
window.V13Kline=Object.freeze({select:selectSymbol,setTimeframe:switchTimeframe,refresh:()=>controller.resyncLatest(),repairSeries:(symbol,tf)=>{const item=INSTRUMENTS.find(x=>x.symbol===symbol);if(!item||!TIMEFRAMES.includes(tf))return Promise.reject(new TypeError("Unsupported V13 repair target"));return controller.repairSeries(item,tf,{forceHistory:true});},exportDiagnostics:()=>controller.exportDiagnostics(),get state(){return controllerState();},get maintenanceState(){return controller?.maintenanceState||null;}});
void boot();
console.info("[VEGAS V13] modular runtime mounted",INSTRUMENTS.length,"instruments",TIMEFRAMES);
