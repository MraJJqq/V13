const BUILD_RELEASE="v13-bitget-20261218-01";
const BASE_URL=new URL("./",import.meta.url),RELOAD_KEY="vegas-v13-update-reload:";
let checking=false,pendingRelease="",reloadWatch=0,reloading=false;
function tryReloadWhenIdle(){
 if(!pendingRelease||reloading||document.visibilityState==="hidden")return;
 let state=null;try{state=window.V13Kline?.maintenanceState||null}catch{}
 if(!state||state.known!==true||state.backfillRunning||state.backfillRetryPending||state.maintenanceRunning||state.maintenancePending||state.backfillPaused||state.maintenanceSuspended||state.destroyed)return;
 const latest=pendingRelease;try{sessionStorage.setItem(RELOAD_KEY+latest,"1")}catch{}pendingRelease="";reloading=true;if(reloadWatch)clearInterval(reloadWatch);reloadWatch=0;location.reload();
}
function deferReloadUntilIdle(latest){if(pendingRelease&&pendingRelease!==latest)return;pendingRelease=latest;tryReloadWhenIdle();if(!reloading&&!reloadWatch)reloadWatch=setInterval(tryReloadWhenIdle,1000);}
async function checkRelease(){try{const url=new URL("version.json",BASE_URL);url.searchParams.set("check",String(Date.now()));const response=await fetch(url,{cache:"no-store",headers:{Accept:"application/json"}});if(!response.ok)return;const data=await response.json(),latest=typeof data?.version==="string"?data.version:"";if(!latest||latest===BUILD_RELEASE)return;let already=false;try{already=sessionStorage.getItem(RELOAD_KEY+latest)==="1"}catch{}if(!already)deferReloadUntilIdle(latest);}catch(error){console.warn("[VEGAS V13 update] release check deferred",error);}}
async function registerWorker(){if(!("serviceWorker"in navigator))return;try{const url=new URL("service-worker.js",BASE_URL);const registration=await navigator.serviceWorker.register(url,{scope:BASE_URL.pathname,updateViaCache:"none"});await registration.update();}catch(error){console.warn("[VEGAS V13 update] service worker unavailable",error);}}
async function refreshCheck(){if(checking||document.visibilityState==="hidden")return;checking=true;try{await registerWorker();await checkRelease();tryReloadWhenIdle();}finally{checking=false;}}
void refreshCheck();
document.addEventListener("visibilitychange",()=>{if(document.visibilityState==="visible"){void refreshCheck();tryReloadWhenIdle();}});
window.addEventListener("pageshow",()=>{void refreshCheck();tryReloadWhenIdle();});
