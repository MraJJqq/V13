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
test("daily expected boundaries follow UTC+8 native sessions",()=>{
 const now=Date.UTC(2026,11,18,10,30),daily=expectedBitgetCandleStart("D",now);
 assert.equal((daily+8*3600)%86400,0);
 assert.equal(alignBitgetCandleBoundary(now,"D")/1000,daily+86400);
});
test("daily timestamps must align to the UTC+8 session boundary",()=>{
 const now=Date.UTC(2026,11,18,10,30),daily=expectedBitgetCandleStart("D",now);
 assert.equal(countMisalignedBitgetCandles([{t:daily,o:1,h:1,l:1,c:1,v:0,q:0}],"D"),0);
 assert.equal(countMisalignedBitgetCandles([{t:daily+1,o:1,h:1,l:1,c:1,v:0,q:0}],"D"),1);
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
 const prepare=source.match(/async function prepareEmaDisplay\([\s\S]*?\n \}/);
 const apply=source.match(/async function applyView\([\s\S]*?\n \}/);
 assert.ok(prepare,"prepareEmaDisplay must exist");
 assert.ok(apply,"applyView must exist");
 assert.match(prepare[0],/continuous=targetRows\.length>0&&gaps\(targetRows,tf\)\.length===0/);\n assert.match(prepare[0],/emaCacheMatches\(cached,targetRows,tf,now,closed,true\)/);
 assert.match(prepare[0],/closedRows\(targetRows,tf,now\)\.length>=Math\.min/);
 assert.match(prepare[0],/emaCacheMatches\(cached,targetRows,tf,now\)/);
 assert.match(prepare[0],/if\(emaCacheMatches/);
 assert.match(prepare[0],/emaArrays\(targetRows,tf,now\)/,
  "EMA cache rebuild must depend on local cache readiness, not latest-tail verification");
 assert.match(prepare[0],/view\.setVegasEmaCandles\(targetRows,values\)/);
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

test("V13 starts target K-line selection immediately while preserving fade and rollback", async () => {
 const source=await readFile(new URL("../modules/v13-runtime.js",import.meta.url),"utf8");
 const start=source.indexOf("function beginTransition(target){"),end=source.indexOf("\n}",start);
 const body=start>=0&&end>start?source.slice(start,end+2):"";
 assert.ok(body,"beginTransition must exist");
 assert.ok(!body.includes("if(!symbolChanged&&timeframeChanged)"));
 const fadeOut=body.indexOf('app.classList.add("is-symbol-transitioning")');
 const selection=body.indexOf("controller.select(item.symbol,item.contract,next.timeframe)");
 const verification=body.indexOf("selectionApplied===true&&selected.symbol===item.symbol");
 const fadeIn=body.lastIndexOf('app.classList.remove("is-symbol-transitioning")');
 assert.ok(fadeOut>=0&&selection>fadeOut,"target selection starts immediately after transition begins");
 assert.ok(!body.includes("transitionTimer=setTimeout(async()=>{"),"there is no fixed 1.5s wait before K-line selection");
 assert.ok(verification>selection&&fadeIn>verification,"incoming fade starts only after selection verification");
 assert.ok(body.includes("timeframe=previousState.timeframe"));
 assert.ok(body.includes("controller.select(previousItem.symbol,previousItem.contract,timeframe)"));
});
test("cached K-lines paint before EMA verification or rebuild", async () => {
 const source=await readFile(new URL("../kline/bitget-kline-controller.js",import.meta.url),"utf8");
 const apply=source.match(/async function applyView\([\s\S]*?\n \}/);
 assert.ok(apply,"applyView must exist");
 const candleCommit=apply[0].indexOf("view.setCandles(rows)");
 const backgroundPrepare=apply[0].indexOf("prepareEmaDisplay(");
 assert.ok(candleCommit>=0&&backgroundPrepare>candleCommit,
  "cached K-lines must render before background EMA preparation");
 assert.doesNotMatch(apply[0],/await readEma\(key\)/);
});

test("EMA arrays retain exact candle timestamp alignment",()=>{
 const base=Date.UTC(2026,0,1,0)/1000,now=(base+699*hour+1800)*1000;
 const rows=Array.from({length:700},(_,i)=>({t:base+i*hour,o:100+i,h:101+i,l:99+i,c:100+i,v:1,q:1}));
 const result=buildBitgetEmaArrays(rows,"1H",now);
 assert.deepEqual(result.timestamps,rows.map(row=>row.t));
 for(const values of Object.values(result.values))assert.equal(values.length,rows.length);
});
