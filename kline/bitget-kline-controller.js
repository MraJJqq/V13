import { EMA_DEFS, calculateVegasEma, emaSourceSignature, advanceEmaValue, seedEmaValue } from "./ema-engine.js";

const API="https://api.bitget.com";
const PRODUCT="USDT-FUTURES";
const WS_INTERVALS=Object.freeze({"15m":"15m","30m":"30m","1H":"1H","4H":"4H","D":"1D"});
const TF=Object.freeze({"15m":900,"30m":1800,"1H":3600,"4H":14400,"D":86400});
const LABELS=Object.freeze(Object.keys(TF));
const PAGE=200,WINDOW=90*86400000,MAX_PAGES=1000,EMA_BUILD_VERSION=3;
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const REST_CONCURRENCY=3;
let restActive=0,restHistoryActive=0,restSequence=0;
const restQueue=[],restInFlight=new Map(),seriesWriteQueues=new Map();
function pumpRestQueue(){
 while(restActive<REST_CONCURRENCY&&restQueue.length){
  restQueue.sort((a,b)=>a.priority-b.priority||a.sequence-b.sequence);
  const index=restQueue.findIndex(task=>task.priority===0||restHistoryActive<REST_CONCURRENCY-1);
  if(index<0)break;
  const task=restQueue.splice(index,1)[0];restActive++;if(task.priority>0)restHistoryActive++;
  Promise.resolve().then(task.run).then(task.resolve,task.reject).finally(()=>{restActive--;if(task.priority>0)restHistoryActive--;if(task.dedupeKey&&restInFlight.get(task.dedupeKey)===task.promise)restInFlight.delete(task.dedupeKey);pumpRestQueue();});
 }
}
function scheduleRestRequest(dedupeKey,priority,run){
 const existing=restInFlight.get(dedupeKey);if(existing)return existing;
 let resolve,reject;const promise=new Promise((yes,no)=>{resolve=yes;reject=no});
 const task={dedupeKey,priority:priority==="latest"?0:priority==="recovery"?0:20,sequence:restSequence++,run,resolve,reject,promise};
 restInFlight.set(dedupeKey,promise);restQueue.push(task);pumpRestQueue();return promise;
}
async function acquireIndexedDbLease(key){
 const d=await db(),owner=(globalThis.crypto?.randomUUID?.()||String(Date.now())+"-"+Math.random()),leaseKey="vegas-v13-bitget-series:"+key,ttl=30000;
 for(let attempt=0;attempt<80;attempt++){
  const acquired=await new Promise((resolve,reject)=>{
   const tx=d.transaction("leases","readwrite"),store=tx.objectStore("leases"),get=store.get(leaseKey);let ok=false;
   get.onsuccess=()=>{const lease=get.result,now=Date.now();if(!lease||lease.expiresAt<=now||lease.owner===owner){store.put({key:leaseKey,owner,expiresAt:now+ttl});ok=true;}};
   tx.oncomplete=()=>resolve(ok);tx.onerror=()=>reject(tx.error);tx.onabort=()=>reject(tx.error||new Error("IndexedDB lease transaction aborted"));
  });
  if(acquired)return async()=>new Promise((resolve,reject)=>{
   const tx=d.transaction("leases","readwrite"),store=tx.objectStore("leases"),get=store.get(leaseKey);
   get.onsuccess=()=>{if(get.result?.owner===owner)store.delete(leaseKey);};
   tx.oncomplete=resolve;tx.onerror=()=>reject(tx.error);
  });
  await delay(100+Math.floor(Math.random()*100));
 }
 throw new Error("Timed out waiting for IndexedDB series write lease: "+key);
}
async function withSeriesWriteLock(key,work){
 const previous=seriesWriteQueues.get(key)||Promise.resolve();let release;
 const gate=new Promise(resolve=>{release=resolve});
 const tail=previous.catch(()=>{}).then(()=>gate);seriesWriteQueues.set(key,tail);
 await previous.catch(()=>{});
 let releaseLease=null;
 try{
  const locks=globalThis.navigator?.locks;
  if(locks?.request)return await locks.request("vegas-v13-bitget-series:"+key,{mode:"exclusive"},work);
  releaseLease=await acquireIndexedDbLease(key);
  return await work();
 }finally{
  try{await releaseLease?.()}finally{release();if(seriesWriteQueues.get(key)===tail)seriesWriteQueues.delete(key)}
 }
}
const seriesKey=(contract,tf)=>"bitget-usdt:"+contract+":"+tf;
function align(ms,tf){const step=TF[tf]*1000,offset=tf==="D"?28800000:0;return Math.floor((ms+offset)/step)*step-offset;}
function normalize(raw){
 let t,o,h,l,c,v,q;
 if(Array.isArray(raw))[t,o,h,l,c,v,q]=raw;
 else if(raw&&typeof raw==="object"){t=raw.ts??raw.start??raw.timestamp;o=raw.open;h=raw.high;l=raw.low;c=raw.close;v=raw.volume;q=raw.turnover;}
 t=Number(t);if(t>1e12)t=Math.floor(t/1000);
 const row={t:Math.trunc(t),o:+o,h:+h,l:+l,c:+c,v:+(v??0),q:+(q??0)};
 if(!Number.isSafeInteger(row.t)||row.t<=0||![row.o,row.h,row.l,row.c,row.v,row.q].every(Number.isFinite)||row.o<=0||row.h<Math.max(row.o,row.c,row.l)||row.l>Math.min(row.o,row.c,row.h))return null;
 return row;
}
function merge(...sets){const map=new Map();for(const rows of sets)for(const row of rows||[])if(row)map.set(row.t,row);return [...map.values()].sort((a,b)=>a.t-b.t);}
function gaps(rows,tf){const step=TF[tf],out=[];for(let i=1;i<rows.length;i++){const count=Math.round((rows[i].t-rows[i-1].t)/step)-1;if(count>0)out.push({from:rows[i-1].t+step,to:rows[i].t-step,count});}return out;}
function aligned(rows,tf){const offset=tf==="D"?28800:0;return rows.filter(row=>(row.t+offset)%TF[tf]!==0).length;}
function expected(tf,now){const step=TF[tf],offset=tf==="D"?28800:0;return Math.floor((Math.floor(now/1000)+offset)/step)*step-offset-step;}
function closedRows(rows,tf,now){return rows.filter(row=>row.t+TF[tf]<=now/1000);}
function emaArrays(rows,tf,now){
 const closed=closedRows(rows,tf,now),calculated=calculateVegasEma(closed),closedByTime=new Map(closed.map((row,index)=>[row.t,index])),out={};
 for(const def of EMA_DEFS){
  const values=new Array(rows.length).fill(null),source=calculated.get(def.period);let carried=null;
  for(let i=0;i<rows.length;i++){
   const closedIndex=closedByTime.get(rows[i].t);
   if(closedIndex!==undefined){const value=source?.[closedIndex];carried=Number.isFinite(value)&&value>0?value:null;values[i]=carried;}
   else if(rows[i].t>0)values[i]=carried;
  }
  out[String(def.period)]=values;
 }
 return {closed,values:out,signature:emaSourceSignature(closed),timestamps:rows.map(row=>row.t)};
}
function incrementalEmaArrays(previousRows,rows,tf,now,previousValues){
 const closed=closedRows(rows,tf,now),lastClosed=closed.at(-1),closedIndex=lastClosed?rows.findIndex(row=>row.t===lastClosed.t):-1;
 if(!Array.isArray(previousRows)||!previousRows.length||!previousValues||closedIndex!==previousRows.length-1||rows.length!==previousRows.length+1)return emaArrays(rows,tf,now);
 const priorIndex=previousRows.length-2,out={};
 for(const def of EMA_DEFS){
  const source=previousValues[String(def.period)];
  if(!Array.isArray(source)||source.length!==previousRows.length)return emaArrays(rows,tf,now);
  const values=source.slice();values.length=rows.length;
  let value=null;
  if(closed.length>=def.period){
   if(closed.length===def.period)value=seedEmaValue(closed,def.period);
   else{
    const previous=source[priorIndex];
    if(!Number.isFinite(previous)||previous<=0)return emaArrays(rows,tf,now);
    value=advanceEmaValue(lastClosed.c,previous,def.period);
   }
  }
  values[closedIndex]=Number.isFinite(value)&&value>0?value:null;
  for(let i=closedIndex+1;i<rows.length;i++)values[i]=values[closedIndex];
  out[String(def.period)]=values;
 }
 return {closed,values:out,signature:emaSourceSignature(closed),timestamps:rows.map(row=>row.t)};
}
function integrity(rows,tf,now){
 const missing=gaps(rows,tf),misaligned=aligned(rows,tf),closed=closedRows(rows,tf,now),last=closed.at(-1)?.t??null,exp=expected(tf,now),lag=last===null?Infinity:Math.floor((exp-last)/TF[tf]);
 return {ok:rows.length>0&&missing.length===0&&misaligned===0&&lag===0,gaps:missing,misaligned,latest:last,expected:exp,lag,count:rows.length,closedCount:closed.length};
}
export function createBitgetKlineController({view,instruments,isHidden=()=>false,onState=()=>{}}={}){
 if(!view||!Array.isArray(instruments)||!instruments.length)throw new TypeError("Bitget controller requires a K-line view and instrument catalog");
 let dbPromise=null,serverOffset=0,lastServerSyncAt=0,lastServerSyncAttemptAt=0,initialized=false,destroyed=false,selectionToken=0,current={symbol:"",contract:"",timeframe:"4H"},activeRows=[],activeMeta=null,activeVerified=false,activeKey="";
 const repairing=new Map(),lastBySeries=new Map(),emaBuildVersion=new Map(),ingestQueues=new Map(),retryTimers=new Map(),retryAttempts=new Map();
 const hotSeriesCache=new Map(),hotMetaCache=new Map(),HOT_SERIES_LIMIT=8;
 let universeRepairPromise=null,universeRepairAgain=null;
 const diagnostics={restRequests:0,wsCandles:0,repairs:0,repairFailures:0,historyPages:0};
 function touchCache(cache,key,value){cache.delete(key);cache.set(key,value);while(cache.size>HOT_SERIES_LIMIT)cache.delete(cache.keys().next().value)}
 function getHotSeries(key){if(!hotSeriesCache.has(key))return null;const value=hotSeriesCache.get(key);touchCache(hotSeriesCache,key,value);return value}
 function setHotSeries(key,rows){if(Array.isArray(rows))touchCache(hotSeriesCache,key,rows)}
 function getHotMeta(key){if(!hotMetaCache.has(key))return undefined;const value=hotMetaCache.get(key);touchCache(hotMetaCache,key,value);return value}
 const hotCacheChannel=typeof BroadcastChannel!=="undefined"?new BroadcastChannel("vegas-v13-bitget-cache-v1"):null;
 if(hotCacheChannel)hotCacheChannel.onmessage=event=>{const key=event.data?.key;if(typeof key==="string"){hotSeriesCache.delete(key);hotMetaCache.delete(key);hotEmaCache.delete(key)}};
 function invalidateHotCaches(key){hotSeriesCache.delete(key);hotMetaCache.delete(key);try{hotCacheChannel?.postMessage({key})}catch(_){}}
 const emit=(status,extra={})=>{try{onState({status,...extra})}catch(error){console.warn("[V13 Bitget state]",error)}};
 const db=()=>{if(dbPromise)return dbPromise;dbPromise=new Promise((resolve,reject)=>{const request=indexedDB.open("vegas-v13-bitget-cache",4);request.onupgradeneeded=()=>{const d=request.result;if(!d.objectStoreNames.contains("candles")){const s=d.createObjectStore("candles",{keyPath:["key","t"]});s.createIndex("series","key",{unique:false});}if(!d.objectStoreNames.contains("meta"))d.createObjectStore("meta",{keyPath:"key"});if(!d.objectStoreNames.contains("ema"))d.createObjectStore("ema",{keyPath:"key"});if(!d.objectStoreNames.contains("maintenance"))d.createObjectStore("maintenance",{keyPath:"key"});if(!d.objectStoreNames.contains("leases"))d.createObjectStore("leases",{keyPath:"key"});};request.onsuccess=()=>resolve(request.result);request.onerror=()=>reject(request.error);});return dbPromise;};
 async function request(path,params={},signal,priority="history",key="global"){
  const url=new URL(API+path);for(const [name,value] of Object.entries(params))if(value!==undefined&&value!==null)url.searchParams.set(name,String(value));
  const dedupeKey=String(key)+"|"+url.href;
  return scheduleRestRequest(dedupeKey,priority,async()=>{
   let lastError;
   for(let attempt=0;attempt<5;attempt++){
    const aborter=new AbortController(),timeout=setTimeout(()=>aborter.abort(new Error("Bitget REST request timeout after 15000ms")),15000);
    const forwardAbort=()=>aborter.abort(signal.reason||new Error("Bitget REST request aborted"));
    if(signal?.aborted)forwardAbort();else signal?.addEventListener("abort",forwardAbort,{once:true});
    try{
     diagnostics.restRequests++;
     const response=await fetch(url,{cache:"no-store",signal:aborter.signal,headers:{Accept:"application/json"}});
     if(!response.ok){
      const error=new Error("Bitget HTTP "+response.status);error.status=response.status;
      if(!(response.status===408||response.status===429||response.status>=500)||attempt===4)throw error;
      const retryAfter=response.headers.get("Retry-After");
      const wait=retryAfter?(Number.isFinite(Number(retryAfter))?Number(retryAfter)*1000:Math.max(0,Date.parse(retryAfter)-Date.now())):Math.min(15000,800*2**attempt);
      await delay(Math.min(30000,Math.max(250,wait)));continue;
     }
     const json=await response.json();
     if(json.code!=="00000"||!Array.isArray(json.data))throw new Error("Bitget API "+(json.code||"invalid")+" "+(json.msg||""));
     return json.data;
    }catch(error){
     lastError=error;
     if(signal?.aborted||attempt===4||(error?.status&&error.status!==408&&error.status!==429&&error.status<500))throw error;
     await delay(Math.min(12000,500*2**attempt));
    }finally{clearTimeout(timeout);signal?.removeEventListener("abort",forwardAbort);}
   }
   throw lastError||new Error("Bitget REST request failed");
  });
 }
 async function retry(fn,attempts=4){let error;for(let i=0;i<attempts;i++){try{return await fn();}catch(e){error=e;if(i===attempts-1)break;await delay(Math.min(8000,500*2**i));}}throw error;}
 async function syncServerTime(){lastServerSyncAttemptAt=Date.now();const before=Date.now(),response=await fetch(API+"/api/v2/public/time",{cache:"no-store"});if(!response.ok)throw new Error("Bitget server time HTTP "+response.status);const json=await response.json(),time=Number(json.data?.serverTime??json.data?.server_time),after=Date.now();if(!Number.isFinite(time))throw new Error("Bitget server time invalid");serverOffset=time-(before+after)/2;lastServerSyncAt=after;return serverOffset;}
 async function refreshServerTimeIfStale(){const now=Date.now();if(now-lastServerSyncAt>30*60*1000&&now-lastServerSyncAttemptAt>5*60*1000)await retry(syncServerTime);}
 async function readSeries(key){
  const hot=getHotSeries(key);if(hot)return hot;
  const d=await db();return new Promise((resolve,reject)=>{const r=d.transaction("candles","readonly").objectStore("candles").index("series").getAll(IDBKeyRange.only(key));r.onsuccess=()=>{const rows=r.result.map(({t,o,h,l,c,v,q})=>({t,o,h,l,c,v,q})).sort((a,b)=>a.t-b.t);setHotSeries(key,rows);resolve(rows)};r.onerror=()=>reject(r.error);});
 }
 async function readMeta(key){
  const hot=getHotMeta(key);if(hot!==undefined)return hot;
  const d=await db();return new Promise((resolve,reject)=>{const r=d.transaction("meta","readonly").objectStore("meta").get(key);r.onsuccess=()=>{const value=r.result||null;touchCache(hotMetaCache,key,value);resolve(value)};r.onerror=()=>reject(r.error);});
 }
 async function writeRows(key,rows,source,sourceTime=Date.now()+serverOffset){
  if(!rows.length)return [];
  return withSeriesWriteLock(key,async()=>{
   const d=await db();
   return new Promise((resolve,reject)=>{const tx=d.transaction(["candles","meta"],"readwrite"),store=tx.objectStore("candles"),accepted=[];
    for(const row of rows){const get=store.get([key,row.t]);get.onsuccess=()=>{const old=get.result;if(!old||Number(old.sourceTime||0)<=sourceTime){const written={...row,sourceTime};store.put({...written,key,source,sourceTime,updatedAt:Date.now()});accepted.push(written);}};}
    const meta=tx.objectStore("meta"),getMeta=meta.get(key);getMeta.onsuccess=()=>meta.put({...getMeta.result,key,updatedAt:Date.now(),lastSource:source,lastWriteCount:rows.length});
    tx.oncomplete=()=>{invalidateHotCaches(key);resolve(accepted)};tx.onerror=()=>reject(tx.error);tx.onabort=()=>reject(tx.error||new Error("IndexedDB candle write aborted"));
   });
  });
 }
 async function writeMeta(key,value){return withSeriesWriteLock(key,async()=>{const d=await db();return new Promise((resolve,reject)=>{const tx=d.transaction("meta","readwrite"),store=tx.objectStore("meta"),request=store.get(key);request.onsuccess=()=>store.put({...request.result,...value,key});tx.oncomplete=()=>{hotMetaCache.delete(key);try{hotCacheChannel?.postMessage({key})}catch(_){}resolve()};tx.onerror=()=>reject(tx.error);});});}
 async function markIncomplete(key){await writeMeta(key,{complete:false,integrityPending:true,checkedAt:Date.now()});}
 async function putMaintenanceTask(instrument,tf,attempt,nextAt){
  const d=await db();return new Promise((resolve,reject)=>{const tx=d.transaction("maintenance","readwrite");tx.objectStore("maintenance").put({key:seriesKey(instrument.contract,tf),contract:instrument.contract,timeframe:tf,attempt,nextAt,updatedAt:Date.now()});tx.oncomplete=resolve;tx.onerror=()=>reject(tx.error);});
 }
 async function deleteMaintenanceTask(key){
  const d=await db();return new Promise((resolve,reject)=>{const tx=d.transaction("maintenance","readwrite");tx.objectStore("maintenance").delete(key);tx.oncomplete=resolve;tx.onerror=()=>reject(tx.error);});
 }
 async function readMaintenanceTasks(){
  const d=await db();return new Promise((resolve,reject)=>{const r=d.transaction("maintenance","readonly").objectStore("maintenance").getAll();r.onsuccess=()=>resolve(r.result||[]);r.onerror=()=>reject(r.error);});
 }
 function scheduleRepairRetry(instrument,tf){
  const key=seriesKey(instrument.contract,tf);if(destroyed)return;
  const attempt=(retryAttempts.get(key)||0)+1;retryAttempts.set(key,attempt);
  const wait=Math.min(15*60*1000,15000*2**Math.min(attempt-1,6)),nextAt=Date.now()+wait;
  void putMaintenanceTask(instrument,tf,attempt,nextAt).catch(error=>emit("maintenance-task-write-failed",{symbol:instrument.symbol,timeframe:tf,error:String(error)}));
  if(isHidden()){emit("repair-retry-persisted",{symbol:instrument.symbol,timeframe:tf,attempt,nextAt});return;}
  if(retryTimers.has(key))return;
  const timer=setTimeout(()=>{retryTimers.delete(key);if(destroyed||isHidden())return;void repairSeries(instrument,tf).catch(()=>{});},wait);
  retryTimers.set(key,timer);emit("repair-retry-scheduled",{symbol:instrument.symbol,timeframe:tf,attempt,wait});
 }
 async function readEma(key){const d=await db();return new Promise((resolve,reject)=>{const r=d.transaction("ema","readonly").objectStore("ema").get(key);r.onsuccess=()=>resolve(r.result||null);r.onerror=()=>reject(r.error);});}
 async function writeEma(key,signature,values,closedCount,timestamps){
  return withSeriesWriteLock(key,async()=>{
   const tf=key.slice(key.lastIndexOf(":")+1),latestRows=getHotSeries(key)||await readSeries(key),now=Date.now()+serverOffset;
   if(latestRows&&(latestRows.length!==timestamps.length||latestRows.some((row,index)=>row.t!==timestamps[index])||signature!==emaSourceSignature(closedRows(latestRows,tf,now))))return false;
   const d=await db();return new Promise((resolve,reject)=>{const tx=d.transaction("ema","readwrite");tx.objectStore("ema").put({key,signature,values,closedCount,timestamps,emaBuildVersion:EMA_BUILD_VERSION,updatedAt:Date.now()});tx.oncomplete=()=>resolve(true);tx.onerror=()=>reject(tx.error);});
  });
 }
 const hotEmaCache=new Map();
 function getHotEma(key,rows){
  const entry=hotEmaCache.get(key);
  if(!entry||entry.rows!==rows){if(entry)hotEmaCache.delete(key);return null}
  hotEmaCache.delete(key);hotEmaCache.set(key,entry);return entry.values;
 }
 function getHotEmaForRollover(key,rows,tf,now=Date.now()+serverOffset){
  const entry=hotEmaCache.get(key);
  if(!entry||entry.rows!==rows||rows.length<2||
     entry.signature!==emaSourceSignature(closedRows(rows.slice(0,-1),tf,now))){if(entry)hotEmaCache.delete(key);return null}
  hotEmaCache.delete(key);hotEmaCache.set(key,entry);return entry.values;
 }
 function setHotEma(key,rows,values,tf,now=Date.now()+serverOffset){
  hotEmaCache.delete(key);
  hotEmaCache.set(key,{rows,signature:emaSourceSignature(closedRows(rows,tf,now)),values});
  while(hotEmaCache.size>8)hotEmaCache.delete(hotEmaCache.keys().next().value);
 }
 function emaCacheMatches(cached,rows,tf,now){
  const closed=closedRows(rows,tf,now),cachedValues=cached?.values||{},requiredLength=rows.length;
  const valuesLengthMismatch=Object.values(cachedValues).some(values=>!Array.isArray(values)||values.length!==requiredLength);
  const missingPeriods=EMA_DEFS.some(def=>!Array.isArray(cachedValues[String(def.period)]));
  const timestampMismatch=!Array.isArray(cached?.timestamps)||cached.timestamps.length!==rows.length||cached.timestamps.some((timestamp,index)=>timestamp!==rows[index].t);
  return rows.length>0&&gaps(rows,tf).length===0&&closed.length>=Math.min(...EMA_DEFS.map(def=>def.period))&&
   cached?.emaBuildVersion===EMA_BUILD_VERSION&&cached.signature===emaSourceSignature(closed)&&cached.closedCount===closed.length&&
   cached.values&&!valuesLengthMismatch&&!missingPeriods&&!timestampMismatch;
 }
 async function prepareEmaDisplay(key,rows,tf,token,revision,symbol,contract,cachedPayload=undefined){
  const matches=()=>!destroyed&&token===selectionToken&&emaBuildVersion.get(key)===revision&&
   current.symbol===symbol&&current.contract===contract&&current.timeframe===tf;
  const currentRows=()=>activeKey===key&&Array.isArray(activeRows)?activeRows:rows;
  let targetRows=currentRows(),now=Date.now()+serverOffset;
  // Match the backup repository: an unchanged hot K-line array owns its EMA array.
  // This O(1) identity check must run before any full-history integrity/signature scan.
  let values=getHotEma(key,targetRows);
  if(values){if(matches())view.setVegasEmaCandles(targetRows,values);return}
  const displayReady=targetRows.length>0&&gaps(targetRows,tf).length===0&&closedRows(targetRows,tf,now).length>=Math.min(...EMA_DEFS.map(def=>def.period));
  if(!displayReady)return;
  const cached=cachedPayload===undefined?await readEma(key).catch(()=>null):cachedPayload;
  if(!matches())return;
  targetRows=currentRows();now=Date.now()+serverOffset;
  if(emaCacheMatches(cached,targetRows,tf,now)){
   values=cached.values;setHotEma(key,targetRows,values,tf,now);
   if(matches())view.setVegasEmaCandles(targetRows,values);
   return;
  }
  const computed=emaArrays(targetRows,tf,now);
  if(!matches())return;
  await writeEma(key,computed.signature,computed.values,computed.closed.length,computed.timestamps);
  if(!matches())return;
  targetRows=currentRows();now=Date.now()+serverOffset;
  if(computed.timestamps.length!==targetRows.length||computed.timestamps.some((timestamp,index)=>timestamp!==targetRows[index].t)||
     computed.signature!==emaSourceSignature(closedRows(targetRows,tf,now)))return;
  setHotEma(key,targetRows,computed.values,tf,now);
  view.setVegasEmaCandles(targetRows,computed.values);
  emit("ema-cache-background-ready",{symbol,timeframe:tf,count:targetRows.length,source:"rebuilt"});
 }
 async function applyView(rows,meta,verified,token=selectionToken,symbol=current.symbol,contract=current.contract,tf=current.timeframe,cachedEmaValues=null,deferEma=false){
  const matches=()=>token===selectionToken&&current.symbol===symbol&&current.contract===contract&&current.timeframe===tf;
  if(!matches())return false;
  const key=seriesKey(contract,tf),previousActiveKey=activeKey;
  activeKey=key;activeRows=rows;activeMeta=meta;activeVerified=verified;
  setHotSeries(key,rows);if(meta)touchCache(hotMetaCache,key,meta);
  const revision=(emaBuildVersion.get(key)||0)+1;
  emaBuildVersion.set(key,revision);
  // Commit a matched cached K-line + EMA snapshot together. Cold/missing EMA repair
  // remains background work and never delays the cached K-line display.
  view.setCandles(rows);
  if(cachedEmaValues&&typeof cachedEmaValues==="object"&&matches()){
   setHotEma(key,rows,cachedEmaValues,tf,Date.now()+serverOffset);
   view.setVegasEmaCandles(rows,cachedEmaValues);
   emit("ema-cache-display-ready",{symbol,timeframe:tf,count:rows.length,source:"selection-cache",synchronized:true});
  }else{
   if(previousActiveKey!==key)view.setVegasEmaCandles([],{},false);
   else view.setVegasEmaCandles(rows,null,true);
   if(!deferEma)void prepareEmaDisplay(key,rows,tf,token,revision,symbol,contract).catch(error=>emit("ema-cache-background-failed",{symbol,timeframe:tf,error:String(error)}));
  }
  const closedCount=Number.isFinite(meta?.closedCount)?meta.closedCount:0;
  view.setHistoryStatus(symbol,closedCount,Boolean(verified&&meta?.historyBoundaryReached),verified&&meta?.historyBoundaryReached?(closedCount>=676?"ready":"exchange-history-exhausted"):"incomplete",null,tf);
  return true;
 }
 async function fetchLatest(contract,tf){return (await request("/api/v2/mix/market/candles",{symbol:contract,productType:PRODUCT,granularity:WS_INTERVALS[tf],limit:1000,kLineType:"market"},undefined,"latest",seriesKey(contract,tf))).map(normalize).filter(Boolean).sort((a,b)=>a.t-b.t);}
 async function fetchHistory(contract,tf,start,end){
  return (await request("/api/v2/mix/market/history-candles",{symbol:contract,productType:PRODUCT,granularity:WS_INTERVALS[tf],limit:PAGE,kLineType:"market",startTime:align(start,tf),endTime:align(end,tf)},undefined,"history",seriesKey(contract,tf))).map(normalize).filter(Boolean).sort((a,b)=>a.t-b.t);
 }
 async function repairSeries(instrument,tf,{forceHistory=false}={}){
  if(destroyed)throw new Error("controller destroyed");const key=seriesKey(instrument.contract,tf);
  if(repairing.has(key))return repairing.get(key);
  const job=(async()=>{
   const requestSelectionToken=selectionToken;await refreshServerTimeIfStale();const requestStartedAt=Date.now()+serverOffset;diagnostics.repairs++;
   let rows=await readSeries(key),meta=await readMeta(key);
   const latest=await retry(()=>fetchLatest(instrument.contract,tf));
   rows=merge(rows,latest);if(latest.length){await writeRows(key,latest,"rest-latest",requestStartedAt);rows=await readSeries(key);lastBySeries.set(key,rows.at(-1)?.t??0);}
   // Keep the cached snapshot on screen while REST repair runs; publish one repaired
   // snapshot at completion instead of rebuilding EMA during the intermediate stage.
   let pageCount=0,historyBoundaryReached=meta?.historyBoundaryReached===true&&!forceHistory;
   let cursor=rows[0]?.t??Math.floor((Date.now()+serverOffset)/1000);
   if(!historyBoundaryReached){
    while(cursor>0&&pageCount<MAX_PAGES&&!isHidden()&&!destroyed){
     const start=Math.max(0,cursor*1000-WINDOW),page=await retry(()=>fetchHistory(instrument.contract,tf,start,cursor*1000));
     pageCount++;diagnostics.historyPages++;
     if(!page.length){historyBoundaryReached=true;break;}
     const older=page.filter(row=>row.t<cursor);
     if(!older.length){throw new Error("Bitget 历史分页游标没有向前推进");}
     rows=merge(rows,older);cursor=older[0].t;
     if(start===0&&page.length<PAGE){historyBoundaryReached=true;break;}
     await delay(80);
    }
    if(cursor<=0)historyBoundaryReached=true;
    if(pageCount>=MAX_PAGES&&!historyBoundaryReached)throw new Error("历史分页达到安全上限，未确认最早边界");
   }
   const missing=gaps(rows,tf);
   for(const gap of missing){
    let end=(gap.to+TF[tf])*1000,lower=gap.from*1000-TF[tf]*1000,attempt=0;
    while(end>lower&&attempt++<MAX_PAGES&&!isHidden()&&!destroyed){
     const page=await retry(()=>fetchHistory(instrument.contract,tf,Math.max(lower,end-WINDOW),end));
     if(!page.length)break;
     const older=page.filter(row=>row.t*1000<end);
     if(!older.length)break;
     rows=merge(rows,older);const next=older[0].t*1000;if(next>=end)break;end=next;
    }
   }
   await writeRows(key,rows,"rest-repair",requestStartedAt);
   rows=await readSeries(key);lastBySeries.set(key,rows.at(-1)?.t??0);
   const result=integrity(rows,tf,Date.now()+serverOffset);
   const complete=result.ok&&historyBoundaryReached;
   const closed=closedRows(rows,tf,Date.now()+serverOffset);
   await writeMeta(key,{complete,historyBoundaryReached,historyBarsAvailable:rows.length,closedCount:closed.length,emaReady:closed.length>=676,checkedAt:Date.now(),gapCount:result.gaps.length,misalignedCount:result.misaligned,latest:result.latest,expected:result.expected,lag:result.lag,pages:pageCount,integrityPending:false});
   if(!complete)throw new Error("完整性未通过：gap="+result.gaps.length+" misaligned="+result.misaligned+" lag="+result.lag+" pages="+pageCount+" historyBoundary="+historyBoundaryReached);
   const retryTimer=retryTimers.get(key);if(retryTimer){clearTimeout(retryTimer);retryTimers.delete(key);}retryAttempts.delete(key);await deleteMaintenanceTask(key);
   if(current.symbol===instrument.symbol&&current.contract===instrument.contract&&current.timeframe===tf){await applyView(rows,await readMeta(key),true,requestSelectionToken,instrument.symbol,instrument.contract,tf);emit("series-complete",{symbol:instrument.symbol,timeframe:tf,count:rows.length,historyBoundaryReached});}
   return rows;
  })().catch(error=>{diagnostics.repairFailures++;emit("repair-failed",{symbol:instrument.symbol,timeframe:tf,error:String(error)});scheduleRepairRetry(instrument,tf);throw error;}).finally(()=>repairing.delete(key));
  repairing.set(key,job);return job;
 }
 async function select(symbol,contract,tf){
  if(!LABELS.includes(tf))return false;const instrument=instruments.find(item=>item.symbol===symbol&&item.contract===contract);if(!instrument)return false;
  const token=++selectionToken;current={symbol,contract,timeframe:tf};const key=seriesKey(contract,tf);
  try{
   // Start persistent K-line and EMA reads together; only K-line controls first paint.
   const hot=getHotSeries(key);
   const hotEma=hot?getHotEma(key,hot):null;
   const seriesPromise=hot?Promise.resolve(hot):readSeries(key);
   const emaPromise=hotEma?Promise.resolve(null):readEma(key).catch(error=>{emit("ema-cache-read-failed",{symbol,timeframe:tf,error:String(error)});return null;});
   const metaPromise=readMeta(key).catch(()=>null);
   const cached=await seriesPromise;
   if(token!==selectionToken)return false;
   const verifiedMeta=null;
   if(hotEma)await applyView(cached,verifiedMeta,false,token,symbol,contract,tf,hotEma);
   else await applyView(cached,verifiedMeta,false,token,symbol,contract,tf,null,true);
   emit("cache-shown",{symbol,timeframe:tf,count:cached.length,verified:false,source:hot?"memory":"indexeddb",emaSynchronized:Array.isArray(hotEma)});
   // Metadata and EMA hydrate after K-line first paint; EMA reuses the parallel read.
   void metaPromise.then(meta=>{
    if(token!==selectionToken||current.symbol!==symbol||current.contract!==contract||current.timeframe!==tf)return;
    const verified=Boolean(meta?.historyBoundaryReached&&meta?.complete===true);
    const closedCount=Number.isFinite(meta?.closedCount)?meta.closedCount:0;
    view.setHistoryStatus(symbol,closedCount,Boolean(verified&&meta?.historyBoundaryReached),verified&&meta?.historyBoundaryReached?(closedCount>=676?"ready":"exchange-history-exhausted"):"incomplete",null,tf);
    activeMeta=meta;activeVerified=verified;
   });
   if(!hotEma){
    void emaPromise.then(payload=>{
     if(token!==selectionToken||current.symbol!==symbol||current.contract!==contract||current.timeframe!==tf)return;
     const now=Date.now()+serverOffset;
     if(payload&&emaCacheMatches(payload,cached,tf,now)){
      setHotEma(key,cached,payload.values,tf,now);
      view.setVegasEmaCandles(cached,payload.values);
      emit("ema-cache-display-ready",{symbol,timeframe:tf,count:cached.length,source:"selection-cache",synchronized:true});
     }else{
      const revision=emaBuildVersion.get(key)||0;
      void prepareEmaDisplay(key,cached,tf,token,revision,symbol,contract,payload).catch(error=>emit("ema-cache-background-failed",{symbol,timeframe:tf,error:String(error)}));
     }
    });
   }
   void repairSeries(instrument,tf).catch(error=>{if(token===selectionToken)emit("selection-repair-pending",{symbol,timeframe:tf,error:String(error)});});
   return true;
  }catch(error){
   if(token===selectionToken){
    const [rows,meta]=await Promise.all([readSeries(key).catch(()=>[]),readMeta(key).catch(()=>null)]);
    const quick=integrity(rows,tf,Date.now()+serverOffset),cachedVerified=Boolean(meta?.historyBoundaryReached&&quick.ok);
    await applyView(rows,meta,cachedVerified,token,symbol,contract,tf);
    emit("selection-failed",{symbol,timeframe:tf,error:String(error)});
   }
   return false;
  }
 }
 async function ingestRealtimeNow(contract,tf,incoming,streamMeta={}){
  if(destroyed||!LABELS.includes(tf)||!Array.isArray(incoming)||!incoming.length)return;
  const instrument=instruments.find(item=>item.contract===contract);if(!instrument)return;
  const key=seriesKey(contract,tf);let rows=incoming.map(normalize).filter(Boolean).sort((a,b)=>a.t-b.t);if(!rows.length)return;
  diagnostics.wsCandles+=rows.length;
  let last=lastBySeries.get(key);
  if(last===undefined){const cached=await readSeries(key);last=cached.at(-1)?.t??0;lastBySeries.set(key,last);}
  rows=rows.filter(row=>!last||row.t>=last);if(!rows.length)return;let gap=false;for(const row of rows){if(last&&row.t>last+TF[tf])gap=true;if(row.t>last)last=row.t;}
  const sourceTime=Number(streamMeta.pushTime)||Date.now()+serverOffset;
  lastBySeries.set(key,last);
  const activeToken=selectionToken;
  if(current.symbol===instrument.symbol&&current.contract===contract&&current.timeframe===tf){
   const merged=merge(activeRows,rows);
   if(activeToken===selectionToken&&current.symbol===instrument.symbol&&current.contract===contract&&current.timeframe===tf){
    const previousRows=activeRows,previousLatest=previousRows.at(-1)?.t??0,latest=merged.at(-1)?.t??0;
    const candleRolled=latest>previousLatest;
    const previousEma=candleRolled?getHotEmaForRollover(key,previousRows,tf,Date.now()+serverOffset):null;
    activeKey=key;activeRows=merged;setHotSeries(key,merged);
    if(candleRolled)emaBuildVersion.set(key,(emaBuildVersion.get(key)||0)+1);
    // Paint the exchange update before local persistence or background repair.
    view.setCandles(merged);
    if(candleRolled){
     const now=Date.now()+serverOffset,computed=previousEma?incrementalEmaArrays(previousRows,merged,tf,now,previousEma):emaArrays(merged,tf,now);
     setHotEma(key,merged,computed.values,tf,now);
     view.setVegasEmaCandles(merged,computed.values);
     void writeEma(key,computed.signature,computed.values,computed.closed.length,computed.timestamps).catch(error=>emit("realtime-ema-cache-write-failed",{symbol:instrument.symbol,timeframe:tf,error:String(error)}));
    }else{
     view.setVegasEmaCandles(merged,null,true);
    }
   }
  }
  // Persist asynchronously so IndexedDB latency cannot hold up the live chart or
  // serialize subsequent WebSocket messages behind a storage transaction.
  const persistence=writeRows(key,rows,"websocket",sourceTime).then(()=>{if(activeKey===key)setHotSeries(key,activeRows)}).catch(async error=>{
   await markIncomplete(key).catch(()=>{});
   emit("realtime-cache-write-failed",{symbol:instrument.symbol,timeframe:tf,error:String(error)});
   try{await repairSeries(instrument,tf);}catch(repairError){emit("realtime-cache-write-repair-failed",{symbol:instrument.symbol,timeframe:tf,error:String(repairError)});}
  });
  if(gap){
   await markIncomplete(key);
   emit("realtime-gap",{symbol:instrument.symbol,timeframe:tf});
   void persistence.then(()=>repairSeries(instrument,tf)).then(()=>emit("realtime-gap-repaired",{symbol:instrument.symbol,timeframe:tf})).catch(error=>emit("realtime-gap-repair-failed",{symbol:instrument.symbol,timeframe:tf,error:String(error)}));
  }
 }
 function ingestRealtime(contract,tf,incoming,streamMeta={}){
  if(destroyed||!LABELS.includes(tf)||!Array.isArray(incoming)||!incoming.length)return Promise.resolve();
  const key=seriesKey(contract,tf),previous=ingestQueues.get(key)||Promise.resolve();
  const job=previous.catch(()=>{}).then(()=>ingestRealtimeNow(contract,tf,incoming,streamMeta));
  ingestQueues.set(key,job);
  return job.finally(()=>{if(ingestQueues.get(key)===job)ingestQueues.delete(key);});
 }
 async function resyncLatest(){const item=instruments.find(x=>x.symbol===current.symbol);if(item&&current.timeframe)return repairSeries(item,current.timeframe);}
 function repairUniverse(options={skipActive:true,instruments}){
  if(universeRepairPromise){if(options.skipActive===false)universeRepairAgain=options;return universeRepairPromise;}
  const job=(async()=>{let next=options;do{
   const targets=next.instruments||instruments;let queueIndex=0;
   // Persist the complete maintenance backlog before starting the sequential
   // repair pass, so page suspension cannot silently drop unvisited series.
   for(const item of targets)for(const tf of LABELS){
    if(next.skipActive!==false&&item.symbol===current.symbol&&tf===current.timeframe)continue;
    await putMaintenanceTask(item,tf,0,Date.now()+queueIndex++*250);
   }
   for(const item of targets){for(const tf of LABELS){if(destroyed||isHidden())return;if(next.skipActive!==false&&item.symbol===current.symbol&&tf===current.timeframe)continue;try{await repairSeries(item,tf);}catch(error){console.warn("[V13 Bitget background repair]",item.symbol,tf,error);}await delay(120);}}
   next=universeRepairAgain;universeRepairAgain=null;
  }while(next&&!destroyed&&!isHidden());})().finally(()=>{if(universeRepairPromise===job)universeRepairPromise=null;});
  universeRepairPromise=job;return job;
 }
 async function exportDiagnostics(){const entries=[];for(const item of instruments)for(const tf of LABELS){const key=seriesKey(item.contract,tf),[rows,meta]=await Promise.all([readSeries(key),readMeta(key)]);entries.push({symbol:item.symbol,contract:item.contract,timeframe:tf,count:rows.length,integrity:integrity(rows,tf,Date.now()+serverOffset),meta});}return {source:"Bitget USDT-FUTURES",serverOffset,diagnostics,series:entries};}
 async function resumePendingRepairs(){
  const tasks=await readMaintenanceTasks().catch(error=>{emit("maintenance-task-read-failed",{error:String(error)});return [];});
  for(const task of tasks){
   const instrument=instruments.find(item=>item.contract===task.contract);
   if(!instrument||!LABELS.includes(task.timeframe))continue;
   retryAttempts.set(task.key,Math.max(0,Number(task.attempt)||0));
   if(isHidden()||destroyed)continue;
   if(retryTimers.has(task.key))continue;
   const wait=Math.max(0,Math.min(15*60*1000,(Number(task.nextAt)||Date.now())-Date.now()));
   const timer=setTimeout(()=>{retryTimers.delete(task.key);if(!destroyed&&!isHidden())void repairSeries(instrument,task.timeframe).catch(()=>{});},wait);
   retryTimers.set(task.key,timer);
  }
  return tasks.length;
 }
 async function initialize(){try{await syncServerTime();initialized=true;const pending=await resumePendingRepairs();emit("maintenance-restored",{pending});return true;}catch(error){initialized=true;emit("server-time-unavailable",{error:String(error)});return false;}}
 function destroy(){destroyed=true;selectionToken++;for(const timer of retryTimers.values())clearTimeout(timer);retryTimers.clear();for(const job of repairing.values())void job.catch(()=>{});hotCacheChannel?.close();hotSeriesCache.clear();hotMetaCache.clear();hotEmaCache.clear();}
 return Object.freeze({initialize,select,ingestRealtime,resyncLatest,resumeMaintenance:resumePendingRepairs,repairUniverse,repairSeries,exportDiagnostics,destroy,get state(){return Object.freeze({...current,serverOffset,rows:activeRows.length,verified:activeVerified});},get serverOffset(){return serverOffset;},get maintenanceState(){const running=repairing.size>0||ingestQueues.size>0||Boolean(universeRepairPromise);return Object.freeze({known:true,backfillRunning:!initialized||running,backfillRetryPending:retryTimers.size>0,maintenanceRunning:running,maintenancePending:retryTimers.size>0,maintenanceSuspended:isHidden(),destroyed});}});
}
export { LABELS as BITGET_TIMEFRAMES, WS_INTERVALS as BITGET_WS_INTERVALS, TF as BITGET_TIMEFRAME_SECONDS, seriesKey as bitgetSeriesKey, normalize as normalizeBitgetCandle, gaps as findBitgetCandleGaps, aligned as countMisalignedBitgetCandles, expected as expectedBitgetCandleStart, align as alignBitgetCandleBoundary, integrity as checkBitgetSeriesIntegrity, closedRows as getClosedBitgetCandles, emaArrays as buildBitgetEmaArrays };
