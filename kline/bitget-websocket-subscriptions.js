const URL_PUBLIC="wss://ws.bitget.com/v2/ws/public";
const INTERVALS=Object.freeze({"15m":"15m","30m":"30m","1H":"1H","4H":"4H","D":"1D"});
export function createBitgetWebSocketSubscriptions({instruments,tickerInstruments=instruments,onCandle,onTicker=()=>{},onResync=()=>{},onState=()=>{},isHidden=()=>false,tickerStaleMs=45000,tickerWatchIntervalMs=15000}={}){
 if(!Array.isArray(instruments)||!Array.isArray(tickerInstruments)||typeof onCandle!=="function")throw new TypeError("Bitget WS requires instruments, tickerInstruments and onCandle");
 let socket=null,destroyed=false,suspended=false,generation=0,attempts=0,pingTimer=null,pongTimer=null,reconnectTimer=null,rotationTimer=null,ackTimer=null,tickerWatchTimer=null,expected=new Set(),acknowledged=new Set(),lastPush=new Map(),ackResyncGeneration=0;
 const tickerLastSeen=new Map(),tickerRetryAt=new Map(),tickerRetryCount=new Map(),tickerRetryTimers=new Map();
 const clear=()=>{
  clearInterval(pingTimer);clearTimeout(pongTimer);clearTimeout(reconnectTimer);clearTimeout(rotationTimer);clearTimeout(ackTimer);clearInterval(tickerWatchTimer);
  pingTimer=pongTimer=reconnectTimer=rotationTimer=ackTimer=tickerWatchTimer=null;
  for(const timer of tickerRetryTimers.values())clearTimeout(timer);
  tickerRetryTimers.clear();
 };
 const emit=(status,extra={})=>{try{onState({status,...extra})}catch(error){console.warn("[Bitget WS]",error)}};
 function send(op,args){if(socket?.readyState!==WebSocket.OPEN)return false;try{socket.send(JSON.stringify({op,args}));return true}catch(error){emit("socket-send-error",{op,error:String(error)});return false}}
 function retryTicker(contract,reason){
  if(destroyed||suspended||isHidden()||socket?.readyState!==WebSocket.OPEN)return;
  const now=Date.now(),nextAllowed=tickerRetryAt.get(contract)||0;
  if(now<nextAllowed)return;
  const count=(tickerRetryCount.get(contract)||0)+1;
  tickerRetryCount.set(contract,count);
  tickerRetryAt.set(contract,now+Math.min(120000,15000* Math.min(count,8)));
  const arg={instType:"USDT-FUTURES",channel:"ticker",instId:contract};
  emit("ticker-stale",{contract,reason,retry:count});
  send("unsubscribe",[arg]);
  const old=tickerRetryTimers.get(contract);if(old)clearTimeout(old);
  const id=generation;
  const timer=setTimeout(()=>{
   tickerRetryTimers.delete(contract);
   if(id!==generation||destroyed||suspended||isHidden())return;
   if(send("subscribe",[arg]))emit("ticker-resubscribe",{contract,retry:count});
  },500);
  tickerRetryTimers.set(contract,timer);
 }
 function checkTickerHealth(){
  if(destroyed||suspended||isHidden()||socket?.readyState!==WebSocket.OPEN)return;
  const now=Date.now();
  for(const item of tickerInstruments){
   const last=tickerLastSeen.get(item.contract)||now;
   if(now-last>=tickerStaleMs)retryTicker(item.contract,"no-ticker-update");
  }
 }
 function planReconnect(reason){if(destroyed||suspended||isHidden()||reconnectTimer)return;const wait=Math.min(30000,1000*2**Math.min(attempts++,5));emit("reconnect-scheduled",{reason,wait});reconnectTimer=setTimeout(()=>{reconnectTimer=null;connect();},wait)}
 function connect(){
  if(destroyed||suspended||isHidden())return;clear();const id=++generation;acknowledged.clear();expected.clear();tickerLastSeen.clear();tickerRetryAt.clear();tickerRetryCount.clear();
  try{socket=new WebSocket(URL_PUBLIC)}catch(error){emit("socket-constructor-failed",{error:String(error)});planReconnect("constructor");return}
  socket.onopen=()=>{
   if(id!==generation)return;attempts=0;
   const args=[];
   for(const item of tickerInstruments)args.push({instType:"USDT-FUTURES",channel:"ticker",instId:item.contract});
   for(const item of instruments)for(const [tf,interval] of Object.entries(INTERVALS))args.push({instType:"USDT-FUTURES",channel:"candle"+interval,instId:item.contract});
   for(const arg of args)expected.add([arg.instType,arg.channel,arg.instId].join("|"));
   for(let i=0;i<args.length;i+=40)socket.send(JSON.stringify({op:"subscribe",args:args.slice(i,i+40)}));
   const openedAt=Date.now();for(const item of tickerInstruments)tickerLastSeen.set(item.contract,openedAt);
   emit("subscribing",{expected:expected.size});
   ackTimer=setTimeout(()=>{
    ackTimer=null;
    if(acknowledged.size!==expected.size){
     const missing=[...expected].filter(key=>!acknowledged.has(key));
     emit("subscription-ack-timeout",{acknowledged:acknowledged.size,expected:expected.size,missing:missing.length});
     const missingCandles=missing.some(key=>key.split("|")[1]?.startsWith("candle"));
     if(missingCandles){emit("candle-subscription-recovery",{reason:"ack-timeout",missing:missing.length});socket?.close(4002,"candle subscription ack timeout");}
     else for(const key of missing){const [type,channel,contract]=key.split("|");if(type==="USDT-FUTURES"&&channel==="ticker")retryTicker(contract,"ticker-ack-timeout")}
    }
   },12000);
   tickerWatchTimer=setInterval(checkTickerHealth,tickerWatchIntervalMs);
   pingTimer=setInterval(()=>{if(socket?.readyState!==WebSocket.OPEN)return;try{socket.send("ping");clearTimeout(pongTimer);pongTimer=setTimeout(()=>socket?.close(4000,"pong timeout"),12000)}catch(error){socket?.close()}},30000);
   rotationTimer=setTimeout(()=>socket?.close(4001,"planned reconnect"),23*3600000);
  };
  socket.onmessage=event=>{
   if(id!==generation)return;
   if(event.data==="pong"){clearTimeout(pongTimer);pongTimer=null;return}
   if(event.data==="ping"){socket?.send("pong");return}
   let message;try{message=JSON.parse(event.data)}catch{return}
   if(message.event==="subscribe"){
    const arg=message.arg||{},key=[arg.instType,arg.channel,arg.instId].join("|");
    if(expected.has(key))acknowledged.add(key);
    if(arg.channel==="ticker")emit("ticker-subscription-acknowledged",{contract:arg.instId});
    if(acknowledged.size===expected.size){clearTimeout(ackTimer);ackTimer=null;emit("subscription-acknowledged",{count:acknowledged.size});if(ackResyncGeneration!==id){ackResyncGeneration=id;onResync("subscriptions-acknowledged");}}
    return;
   }
   if(message.event==="error"){
    emit("subscription-error",{code:message.code,message:message.msg,arg:message.arg});
    if(String(message.arg?.channel||"").startsWith("candle")){emit("candle-subscription-recovery",{reason:"subscription-error",arg:message.arg});socket?.close(4002,"candle subscription error");}
    else if(message.arg?.channel==="ticker"&&message.arg?.instId)retryTicker(message.arg.instId,"ticker-subscription-error");
    return;
   }
   const arg=message.arg||{},channel=String(arg.channel||"");
   if(!Array.isArray(message.data))return;
   const instrument=(channel==="ticker"?tickerInstruments:instruments).find(item=>item.contract===arg.instId);if(!instrument)return;
   const pushTime=Number(message.ts)||Date.now(),action=message.action||"update";
   if(channel==="ticker"){
    const series=instrument.contract+"|ticker",previous=lastPush.get(series)||0;if(pushTime<previous)return;
    lastPush.set(series,pushTime);tickerLastSeen.set(instrument.contract,Date.now());
    if(tickerRetryAt.has(instrument.contract)){tickerRetryAt.delete(instrument.contract);tickerRetryCount.delete(instrument.contract);emit("ticker-recovered",{contract:instrument.contract})}
    for(const row of message.data)onTicker(instrument.contract,row,{pushTime,action});
    return;
   }
   if(!channel.startsWith("candle"))return;
   const interval=channel.slice(6),tf=interval==="1D"?"D":interval;if(!INTERVALS[tf])return;
   const series=instrument.contract+"|"+tf,previous=lastPush.get(series)||0;if(pushTime<previous)return;
   lastPush.set(series,pushTime);onCandle(instrument.contract,tf,message.data,{pushTime,action});
  };
  socket.onerror=()=>{emit("socket-error");try{socket?.close(4003,"socket error")}catch{planReconnect("socket-error")}};
  socket.onclose=event=>{if(id!==generation)return;clear();emit("socket-closed",{code:event.code,reason:event.reason});if(!suspended&&!isHidden()){onResync("socket-closed");planReconnect("socket-closed")}};
 }
 function start(){if(destroyed||suspended||socket)return;connect()}
 function suspend(){if(destroyed||suspended)return;suspended=true;clear();generation++;const old=socket;socket=null;try{old?.close(1000,"page hidden")}catch{}emit("suspended")}
 function resume(){if(destroyed||!suspended)return;suspended=false;connect();emit("resumed")}
 function destroy(){if(destroyed)return;destroyed=true;clear();generation++;const old=socket;socket=null;try{old?.close(1000,"destroy")}catch{}emit("destroyed")}
 return Object.freeze({start,suspend,resume,destroy,get state(){return Object.freeze({connected:socket?.readyState===WebSocket.OPEN,acknowledged:acknowledged.size,expected:expected.size,suspended,destroyed})}});
}
