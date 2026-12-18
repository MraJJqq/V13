import test from "node:test";
import assert from "node:assert/strict";
import { createBitgetWebSocketSubscriptions } from "../kline/bitget-websocket-subscriptions.js";

class FakeWebSocket {
 static OPEN=1;
 static instances=[];
 constructor(){this.readyState=0;this.sent=[];FakeWebSocket.instances.push(this);setTimeout(()=>{this.readyState=FakeWebSocket.OPEN;this.onopen?.()},0)}
 send(raw){
  if(raw==="ping"||raw==="pong")return;
  const message=JSON.parse(raw);this.sent.push(message);
  if(message.op==="subscribe")for(const arg of message.args)setTimeout(()=>this.onmessage?.({data:JSON.stringify({event:"subscribe",arg})}),0);
 }
 close(code=1000,reason=""){this.readyState=3;this.onclose?.({code,reason})}
 pushTicker(contract){this.onmessage?.({data:JSON.stringify({arg:{instId:contract,channel:"ticker"},ts:Date.now(),data:[{lastPr:"123.45",open24h:"120"}]})})}
}

test("a silent ticker is resubscribed independently and recovers on the next push",async()=>{
 const previous=globalThis.WebSocket;globalThis.WebSocket=FakeWebSocket;FakeWebSocket.instances=[];
 const states=[],quotes=[];
 const manager=createBitgetWebSocketSubscriptions({
  instruments:[{contract:"BTCUSDT"}],onCandle:()=>{},onTicker:(contract,row)=>quotes.push([contract,row.lastPr]),
  onState:state=>states.push(state),tickerStaleMs:35,tickerWatchIntervalMs:10
 });
 try{
  manager.start();
  await new Promise(resolve=>setTimeout(resolve,65));
  const socket=FakeWebSocket.instances[0];
  assert.ok(socket.sent.some(message=>message.op==="unsubscribe"&&message.args[0]?.channel==="ticker"),"only the stale ticker should be unsubscribed");
  assert.ok(states.some(state=>state.status==="ticker-stale"&&state.contract==="BTCUSDT"));
  await new Promise(resolve=>setTimeout(resolve,510));
  assert.ok(socket.sent.some(message=>message.op==="subscribe"&&message.args.length===1&&message.args[0]?.channel==="ticker"),"the ticker should be resubscribed alone");
  socket.pushTicker("BTCUSDT");
  assert.deepEqual(quotes,[["BTCUSDT","123.45"]]);
  assert.ok(states.some(state=>state.status==="ticker-recovered"&&state.contract==="BTCUSDT"));
 }finally{manager.destroy();globalThis.WebSocket=previous}
});
