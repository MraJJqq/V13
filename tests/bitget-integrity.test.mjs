import test from "node:test";
import { readFile } from "node:fs/promises";
import assert from "node:assert/strict";
import {normalizeBitgetCandle,findBitgetCandleGaps,expectedBitgetCandleStart,alignBitgetCandleBoundary,countMisalignedBitgetCandles,checkBitgetSeriesIntegrity,getClosedBitgetCandles,buildBitgetEmaArrays} from "../kline/bitget-kline-controller.js";
const hour=3600;
test("normalizer converts Bitget millisecond timestamps and validates OHLC",()=>{
 const row=normalizeBitgetCandle(["1766052000000","100","110","90","105","12","1200"]);
 assert.equal(row.t,1766052000);assert.equal(row.o,100);assert.equal(row.c,105);
 assert.equal(normalizeBitgetCandle(["1766052000000","100","95","90","105","12","1200"]),null);
});
test("internal gap detector identifies missing native candles",()=>{
 const rows=[{t:100000,o:1,h:1,l:1,c:1,v:0,q:0},{t:100000+hour*3,o:1,h:1,l:1,c:1,v:0,q:0}];
 assert.deepEqual(findBitgetCandleGaps(rows,"1H"),[{from:103600,to:107200,count:2}]);
});
test("6H and daily expected boundaries follow UTC+8 native sessions",()=>{
 const now=Date.UTC(2026,11,18,10,30);
 const six=expectedBitgetCandleStart("6H",now),daily=expectedBitgetCandleStart("D",now);
 assert.equal((six+8*3600)%21600,0);
 assert.equal((daily+8*3600)%86400,0);
 assert.equal(alignBitgetCandleBoundary(now,"6H")/1000,six+21600);
 assert.equal(alignBitgetCandleBoundary(now,"D")/1000,daily+86400);
});
test("native interval timestamps must align to the correct session boundary",()=>{
 const now=Date.UTC(2026,11,18,10,30),six=expectedBitgetCandleStart("6H",now);
 assert.equal(countMisalignedBitgetCandles([{t:six,o:1,h:1,l:1,c:1,v:0,q:0}],"6H"),0);
 assert.equal(countMisalignedBitgetCandles([{t:six+1,o:1,h:1,l:1,c:1,v:0,q:0}],"6H"),1);
});
test("latest closed candle check rejects stale series",()=>{
 const now=Date.UTC(2026,11,18,10,30),expected=expectedBitgetCandleStart("1H",now);
 const row={t:expected,o:1,h:2,l:1,c:2,v:1,q:1};
 assert.equal(checkBitgetSeriesIntegrity([row],"1H",now).ok,true);
 assert.equal(checkBitgetSeriesIntegrity([{...row,t:expected-hour}],"1H",now).ok,false);
});
test("unfinished candle is excluded from EMA input but carries the last closed EMA for display",()=>{
 const base=Date.UTC(2026,0,1,0)/1000,now=(base+699*hour+1800)*1000;
 const rows=Array.from({length:700},(_,i)=>({t:base+i*hour,o:100+i,h:101+i,l:99+i,c:100+i,v:1,q:1}));
 const closed=getClosedBitgetCandles(rows,"1H",now);
 assert.equal(closed.length,699);
 const result=buildBitgetEmaArrays(rows,"1H",now);
 assert.equal(result.closed.length,699);
 assert.equal(result.values["676"].length,700);
 assert.ok(Number.isFinite(result.values["676"][675]));
 assert.equal(result.values["676"][699],result.values["676"][698]);
 assert.deepEqual(result.timestamps,rows.map(row=>row.t));
});

test("EMA cache display is independent of exchange history-boundary proof", async () => {
 const source=await readFile(new URL("../kline/bitget-kline-controller.js",import.meta.url),"utf8");
 const apply=source.match(/async function applyView\([\s\S]*?\n \}/);
 assert.ok(apply,"applyView must exist");
 assert.match(apply[0],/displayCacheReady=rows\.length>0&&gaps\(rows,tf\)\.length===0/);
 assert.match(apply[0],/displayClosed\.length>=Math\.min\(\.\.\.EMA_DEFS\.map/);
 assert.match(apply[0],/cached\.signature===emaSourceSignature\(displayClosed\)/);
 assert.match(apply[0],/cached\.closedCount===displayClosed\.length/);
 assert.match(apply[0],/if\(cacheMatches\)/);
 assert.match(apply[0],/else if\(displayCacheReady\)/,
  "EMA cache rebuild must depend on local cache readiness, not latest-tail verification");
 assert.match(apply[0],/view\.setVegasEmaCandles\(rows,cached\.values\)/);
 assert.match(apply[0],/previousActiveKey===key/,
  "stale EMA values may be preserved only for the same selected series");
 assert.match(apply[0],/Boolean\(verified&&meta\?\.historyBoundaryReached\)/,
  "history proof remains separate from local EMA display eligibility");
});

test("selection commits cached K-lines and EMA without awaiting full backfill", async () => {
 const source=await readFile(new URL("../kline/bitget-kline-controller.js",import.meta.url),"utf8");
 const select=source.match(/async function select\([\s\S]*?\n \}/);
 assert.ok(select,"select must exist");
 assert.match(select[0],/await applyView\(cached/);
 assert.match(select[0],/void repairSeries\(instrument,tf\)/);
 assert.doesNotMatch(select[0],/await repairSeries\(instrument,tf\)/);
});

test("timeframe-only switch skips full K-line fade while symbol switch retains it", async () => {
 const source=await readFile(new URL("../modules/v12-runtime.js",import.meta.url),"utf8");
 const transition=source.match(/function beginTransition\(target\)\{[\s\S]*?\n\}/);
 assert.ok(transition,"beginTransition must exist");
 assert.match(transition[0],/if\(!symbolChanged&&timeframeChanged\)/);
 assert.match(transition[0],/controller\.select\(item\.symbol,item\.contract,timeframe\)/);
 assert.match(transition[0],/app\.classList\.add\("is-symbol-transitioning"\)/);
});

test("K-line and EMA are committed together after the paired EMA cache read", async () => {
 const source=await readFile(new URL("../kline/bitget-kline-controller.js",import.meta.url),"utf8");
 const apply=source.match(/async function applyView\([\s\S]*?\n \}/);
 assert.ok(apply,"applyView must exist");
 const cacheRead=apply[0].indexOf("await readEma(key)");
 const candleCommit=apply[0].indexOf("view.setCandles(rows)");
 const emaCommit=apply[0].indexOf("view.setVegasEmaCandles(rows,");
 assert.ok(cacheRead>=0&&candleCommit>cacheRead&&emaCommit>candleCommit,
  "the new K-line snapshot must not paint before its matching EMA cache is ready");
});

test("EMA arrays retain exact candle timestamp alignment",()=>{
 const base=Date.UTC(2026,0,1,0)/1000,now=(base+699*hour+1800)*1000;
 const rows=Array.from({length:700},(_,i)=>({t:base+i*hour,o:100+i,h:101+i,l:99+i,c:100+i,v:1,q:1}));
 const result=buildBitgetEmaArrays(rows,"1H",now);
 assert.deepEqual(result.timestamps,rows.map(row=>row.t));
 for(const values of Object.values(result.values))assert.equal(values.length,rows.length);
});
