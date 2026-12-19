import { createLifecycleScope } from "../shared/lifecycle.js?v=v9-local-kline-20261123-1";
const lifecycle=createLifecycleScope();
const CATALOG=globalThis.V13_INSTRUMENT_CATALOG;
if(!Array.isArray(CATALOG)||CATALOG.length<1)throw new Error("V13 instrument catalog unavailable");
const LOGOS=Object.freeze(Object.fromEntries(CATALOG.map(item=>[item.symbol,[item.logo,item.logoGroup]])));
const ROOT="../../assets/logos/";
const TIMEFRAME_MS=Object.freeze({"15m":900000,"30m":1800000,"1H":3600000,"4H":14400000,"D":86400000});
let intervalMs=TIMEFRAME_MS["4H"];
const brand=document.getElementById("logo-brand"),image=document.getElementById("logo-image"),label=document.getElementById("logo-symbol"),countdown=document.getElementById("logo-countdown");
let current="",pending=null,transitioning=false,clockTimer=null,logoRequest=0;
const preparedLogos=new Map();
function apply(symbol){
 const entry=LOGOS[symbol];
 if(!entry){image.hidden=true;image.removeAttribute("src");label.textContent="";current=symbol||"";return;}
 const request=++logoRequest;
 const src=ROOT+entry[1]+"/"+entry[0]+".svg";
 image.hidden=true;
 const preload=new Image();
 preload.onload=()=>{
  if(request!==logoRequest)return;
  image.src=src;image.alt=symbol;image.hidden=false;
  label.textContent=symbol;current=symbol;renderCountdown();
  brand.style.opacity="1";
 };
 preload.onerror=()=>{
  if(request!==logoRequest)return;
  image.hidden=true;label.textContent="";current=symbol;
  renderCountdown();
 };
 preload.src=src;
}
function prepareSymbol(symbol,requestId){
 // Fade the outgoing Logo with the K-line while the next asset loads.
 brand.style.opacity="0";
 const entry=LOGOS[symbol];
 if(!entry||!Number.isInteger(requestId))return;
 const src=ROOT+entry[1]+"/"+entry[0]+".svg";
 const preload=new Image();
 const prepared={symbol,src,preload,ready:false,failed:false};
 preparedLogos.set(requestId,prepared);
 preload.onload=()=>{prepared.ready=true;window.parent.postMessage({type:"VEGAS_LOGO_READY",requestId,ready:true},location.origin);};
 preload.onerror=()=>{prepared.failed=true;window.parent.postMessage({type:"VEGAS_LOGO_READY",requestId,ready:false},location.origin);};
 preload.src=src;
}
function commitPrepared(requestId){
 const prepared=preparedLogos.get(requestId);
 if(!prepared)return;
 preparedLogos.delete(requestId);
 ++logoRequest;pending=null;transitioning=false;
 if(prepared.ready){image.src=prepared.src;image.alt=prepared.symbol;image.hidden=false;label.textContent=prepared.symbol;current=prepared.symbol;renderCountdown();brand.style.opacity="1";}
 else{
  // A failed preload must not make the hidden Logo the committed final state.
  current=prepared.symbol;image.hidden=true;image.removeAttribute("src");apply(prepared.symbol);
 }
 for(const [id] of preparedLogos){if(id<requestId)preparedLogos.delete(id);}
}
function setSymbol(symbol){
 if(typeof symbol!=="string"||!symbol)return;
 if(transitioning){pending=symbol;return;}
 if(symbol===current){brand.style.opacity="1";return;}
 if(!current){apply(symbol);return;}
 pending=symbol;transitioning=true;brand.style.opacity="0";
 lifecycle.timeout(()=>{
  const next=pending;pending=null;
  if(next)apply(next);
  else brand.style.opacity="1";
  lifecycle.timeout(()=>{
   transitioning=false;
   const queued=pending;pending=null;
   if(queued&&queued!==current)setSymbol(queued);
  },1500);
 },1500);
}
function renderCountdown(){
 // Date.now() reads the device's system clock (iPhone when opened on iPhone).
 const now=Date.now();
 if(!current){countdown.hidden=true;return;}
 // Daily candles/countdown follow Beijing time: 00:00 to the next 00:00 (UTC+8).
 const BEIJING_OFFSET_MS=8*60*60*1000;
 const nextClose=intervalMs===TIMEFRAME_MS.D
  ? (Math.floor((now+BEIJING_OFFSET_MS)/intervalMs)+1)*intervalMs-BEIJING_OFFSET_MS
  : (Math.floor(now/intervalMs)+1)*intervalMs;
 const remainingMinutes=Math.max(0,Math.ceil((nextClose-now)/60000));
 const hours=Math.floor(remainingMinutes/60),minutes=remainingMinutes%60;
 countdown.textContent=[hours,minutes].map(v=>String(v).padStart(2,"0")).join(":");
 countdown.hidden=false;
}
function scheduleClock(){
 if(clockTimer!==null)window.clearTimeout(clockTimer);
 const now=Date.now();
 const delay=Math.max(50,60000-(now%60000)+25);
 clockTimer=window.setTimeout(()=>{
  clockTimer=null;
  renderCountdown();
  if(document.visibilityState!=="hidden")scheduleClock();
 },delay);
}
function startClock(){if(clockTimer!==null)return;renderCountdown();scheduleClock();}
function stopClock(){if(clockTimer!==null)window.clearTimeout(clockTimer);clockTimer=null;}
function setTimeframe(value){
 const next=TIMEFRAME_MS[value];
 if(!next)return;
 intervalMs=next;
 countdown.setAttribute("aria-label","当前"+value+"K线剩余时间");
 renderCountdown();
}
lifecycle.listen(window,"message",event=>{
 if(event.origin!==location.origin||event.source!==window.parent)return;
 const data=event.data;
 if(!data||typeof data!=="object")return;
 if(data.type==="VEGAS_LOGO_PREPARE"&&typeof data.symbol==="string")prepareSymbol(data.symbol,data.requestId);
 if(data.type==="VEGAS_LOGO_COMMIT"&&Number.isInteger(data.requestId))commitPrepared(data.requestId);
 if(data.type==="VEGAS_LOGO_SET_SYMBOL"&&typeof data.symbol==="string"&&Object.hasOwn(LOGOS,data.symbol))setSymbol(data.symbol);
 if(data.type==="VEGAS_LOGO_SET_TIMEFRAME"&&typeof data.timeframe==="string"&&Object.hasOwn(TIMEFRAME_MS,data.timeframe))setTimeframe(data.timeframe);
});
lifecycle.listen(document,"visibilitychange",()=>{
 if(document.visibilityState==="hidden")stopClock();
 else startClock();
});
lifecycle.listen(window,"pageshow",()=>{if(document.visibilityState!=="hidden")startClock();});
lifecycle.listen(window,"pagehide",event=>{if(event?.persisted===false){stopClock();lifecycle.destroy();}});
brand.style.opacity="0";
startClock();
