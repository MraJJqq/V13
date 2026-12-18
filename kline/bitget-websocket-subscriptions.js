const URL_PUBLIC="wss://ws.bitget.com/v2/ws/public";
const INTERVALS=Object.freeze({"1H":"1H","4H":"4H","6H":"6H","D":"1D"});
export function createBitgetWebSocketSubscriptions({instruments,onCandle,onTicker=()=>{},onResync=()=>{},onState=()=>{},isHidden=()=>false}={}){
 if(!Array.isArray(instruments)||typeof onCandle!=="function")throw new TypeError("Bitget WS requires instruments and onCandle");
 let socket=null,destroyed=false,suspended=false,generation=0,attempts=0,pingTimer=null,pongTimer=null,reconnectTimer=null,rotationTimer=null,ackTimer=null,expected=new Set(),acknowledged=new Set(),lastPush=new Map();
 const clear=()=>{clearInterval(pingTimer);clearTimeout(pongTimer);clearTimeout(reconnectTimer);clearTimeout(rotationTimer);clearTimeout(ackTimer);pingTimer=pongTimer=reconnectTimer=rotationTimer=ackTimer=null;};
 const emit=(status,extra={})=>{try{onState({status,...extra})}catch(error){console.warn("[V12 Bitget WS]",error)}};
 function planReconnect(reason){if(destroyed||suspended||isHidden()||reconnectTimer)return;const wait=Math.min(30000,1000*2**Math.min(attempts++,5));emit("reconnect-scheduled",{reason,wait});reconnectTimer=setTimeout(()=>{reconnectTimer=null;connect();},wait);}
 function connect(){
  if(destroyed||suspended||isHidden())return;clear();const id=++generation;acknowledged.clear();expected.clear();
  try{socket=new WebSocket(URL_PUBLIC)}catch(error){emit("socket-constructor-failed",{error:String(error)});planReconnect("constructor");return;}
  socket.onopen=()=>{
   if(id!==generation)return;attempts=0;
   const args=[];for(const item of instruments){args.push({instType:"USDT-FUTURES",channel:"ticker",instId:item.contract});for(const [tf,interval] of Object.entries(INTERVALS))args.push({instType:"USDT-FUTURES",channel:"candle"+interval,instId:item.contract});}
   for(const arg of args)expected.add([arg.instType,arg.channel,arg.instId].join("|"));
   for(let i=0;i<args.length;i+=40)socket.send(JSON.stringify({op:"subscribe",args:args.slice(i,i+40)}));
   emit("subscribing",{expected:expected.size});
   ackTimer=setTimeout(()=>{ackTimer=null;if(acknowledged.size!==expected.size){emit("subscription-ack-timeout",{acknowledged:acknowledged.size,expected:expected.size,missing:expected.size-acknowledged.size});}},12000);
   pingTimer=setInterval(()=>{if(socket?.readyState!==WebSocket.OPEN)return;try{socket.send("ping");clearTimeout(pongTimer);pongTimer=setTimeout(()=>socket?.close(4000,"pong timeout"),12000);}catch(error){socket?.close();}},30000);
   rotationTimer=setTimeout(()=>socket?.close(4001,"planned reconnect"),23*3600000);
  };
  socket.onmessage=event=>{
   if(id!==generation)return;if(event.data==="pong"){clearTimeout(pongTimer);pongTimer=null;return;}if(event.data==="ping"){socket?.send("pong");return;}
   let message;try{message=JSON.parse(event.data)}catch{return;}
   if(message.event==="subscribe"){const arg=message.arg||{},key=[arg.instType,arg.channel,arg.instId].join("|");if(expected.has(key))acknowledged.add(key);if(acknowledged.size===expected.size){clearTimeout(ackTimer);ackTimer=null;emit("subscription-acknowledged",{count:acknowledged.size});}return;}
   if(message.event==="error"){emit("subscription-error",{code:message.code,message:message.msg,arg:message.arg});return;}
   const arg=message.arg||{},channel=String(arg.channel||"");
   if(!Array.isArray(message.data))return;
   const instrument=instruments.find(item=>item.contract===arg.instId);if(!instrument)return;
   const pushTime=Number(message.ts)||Date.now(),action=message.action||"update";
   if(channel==="ticker"){
    const series=instrument.contract+"|ticker",previous=lastPush.get(series)||0;if(pushTime<previous)return;lastPush.set(series,pushTime);
    for(const row of message.data)onTicker(instrument.contract,row,{pushTime,action});
    return;
   }
   if(!channel.startsWith("candle"))return;
   const interval=channel.slice(6),tf=interval==="1D"?"D":interval;if(!INTERVALS[tf])return;
   const series=instrument.contract+"|"+tf,previous=lastPush.get(series)||0;if(pushTime<previous)return;lastPush.set(series,pushTime);
   onCandle(instrument.contract,tf,message.data,{pushTime,action});
  };
  socket.onerror=()=>{emit("socket-error");try{socket?.close(4003,"socket error")}catch{planReconnect("socket-error")}};
  socket.onclose=event=>{if(id!==generation)return;clear();emit("socket-closed",{code:event.code,reason:event.reason});if(!suspended&&!isHidden()){onResync("socket-closed");planReconnect("socket-closed");}};
 }
 function start(){if(destroyed||suspended||socket)return;connect();}
 function suspend(){if(destroyed||suspended)return;suspended=true;clear();generation++;const old=socket;socket=null;try{old?.close(1000,"page hidden")}catch{}emit("suspended");}
 function resume(){if(destroyed||!suspended)return;suspended=false;connect();emit("resumed");}
 function destroy(){if(destroyed)return;destroyed=true;clear();generation++;const old=socket;socket=null;try{old?.close(1000,"destroy")}catch{}emit("destroyed");}
 return Object.freeze({start,suspend,resume,destroy,get state(){return Object.freeze({connected:socket?.readyState===WebSocket.OPEN,acknowledged:acknowledged.size,expected:expected.size,suspended,destroyed});}});
}
