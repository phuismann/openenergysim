/** Offline matched battery runs. Use an existing run, its saved state, and
 * the corresponding cached market and forecast inputs. Writes only the chosen
 * study folder, never the map publisher's files. */
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { batteryWatch, congested } from './battery-study.ts';
import { Bench } from './bench.ts';
import { correct, readBase, readCorrections } from './dataset.ts';
import { installedByState, readDistricts } from './districts.ts';
import { ROOT, engineVersion, loadEngine, RULES } from './engine.ts';
import { LINES_EVERY, packLoads, shownLines } from './lines.ts';
import { measured, type Hourly } from './measured.ts';
import { readyOf } from './ready.ts';
import { DAY, H, iso, layWindow } from './time.ts';
import { SOURCES, type RunFile } from './types.ts';
import type { ForecastRun } from './weather.ts';

const dir=resolve(process.argv.slice(2).find(arg=>!arg.startsWith('--'))??join(ROOT,'cache','battery-study'));
if(dir===join(ROOT,'out')) throw Error('Use a separate study folder');
const read=(f:string)=>JSON.parse(readFileSync(join(ROOT,f),'utf8'));
const ref:RunFile=read('out/run.json');
if(process.argv.includes('--frozen-r5') && !process.argv.slice(2).some(a=>!a.startsWith('--'))) throw Error('Choose a separate output directory for an archived run');
const from=Date.parse(ref.from)/1000, begin=from-DAY, hours=ref.hours;
const {shift,to}=layWindow(begin,from+hours*H);
const base=readBase(from), data=correct(base,readCorrections());
assert.equal(data.version,ref.gridVersion);
assert.equal(engineVersion(),ref.engine);
// The pre-revision study is a frozen experiment. Import its exact initial
// inventory once, without reusing any archived trades or dispatch.
const priorStart=join(ROOT,'cache','states',engineVersion().replace('+','-')+'_r5_'+data.version+'_'+shift/DAY+'_'+iso(begin).slice(0,10)+'.json');
assert.ok(ref.tuning,'Missing prior tuning');
const runs:ForecastRun[]=readdirSync(join(ROOT,'cache/mosmix')).sort()
 .filter(n=>/^\d{10}\.json$/.test(n) && n.slice(0,10)<=ref.forecastRun)
 .map(n=>read('cache/mosmix/'+n));
assert.equal(runs.at(-1)?.issue,ref.forecastRun);
const m=await measured(from-7*DAY,true);
const ready=readyOf(m,from);
const {windFactor,sunFactor,gasEurPerMWh:gas}=ref.tuning;
const conditions={shift,runs,windFactor,sunFactor,gas};
const bench=await Bench.open(), E=await loadEngine();
const state=process.argv.includes('--frozen-r5')?readFileSync(priorStart,'utf8'):bench.stateAt(begin,shift,data.version);
bench.answersToHub=true;
bench.borderDepth=Number(process.env.GRID_BORDER_DEPTH??1);
assert.ok(Number.isFinite(bench.borderDepth)&&bench.borderDepth>0);
const installed=installedByState(ROOT,data), districts=readDistricts(ROOT).rows;
const lines=data.lines, shown=shownLines(lines);
const sum=(values:number[])=>values.reduce((a,b)=>a+b,0);
const series=(s:Hourly)=>Array.from({length:hours},(_,h)=>s.get(from+h*H)!);
const round=(x:number)=>Math.round(x*1e5)/1e5;
const add={mw:60000,hours:4,efficiency:.88};
const pumpedMW=sum(data.plants.filter(p=>p.fuel==='pumped' && p.state).map(p=>p.mw));
function run(mw:number, siting:'wind'|'solar', version:boolean){
  bench.use(data,base,ready,version);
  bench.setMarkets(m,shift,begin,to);
  bench.set(conditions);
  const weights=Object.fromEntries(Object.entries(installed).map(([id,f])=>[id,f[siting]??0]));
  const watch=batteryWatch({...add,mw},weights,E.vreOf);
  const sim=bench.run(state,shift,from,to,{lines,districts,prepare:watch.prepare,afterStep:watch.afterStep});
  assert.deepEqual(watch.samples,Array(hours).fill(4));
  const banks=watch.states;
  const total=(key:'stored'|'charge'|'discharge'|'cutSun'|'cutWind')=>banks[0][key].map((_,h)=>sum(banks.map(s=>s[key][h])));
  const relief=sim.relief!.pack(hours,shown);
  const cut=relief.held.map(row=>sum(row.filter((_,k)=>k%3===1)));
  const price=series(sim.series.price),wind=series(sim.series.wind),solar=series(sim.series.solar);
  const cutWind=total('cutWind'),cutSun=total('cutSun'),stored=total('stored'),charge=total('charge'),discharge=total('discharge');
  const over=sim.flows.map(f=>congested(f,lines).map(i=>shown.indexOf(i)));
  const tolerant=sim.flows.map(f=>congested(f,lines,.5).length);
  assert.equal(over.length,hours/LINES_EVERY);
  assert.ok(cut.every((x,h)=>Math.abs(x-cutWind[h]-cutSun[h])<1e-4));
  const stats={mw:sum(banks.map(s=>s.mw)),mwh:sum(banks.map(s=>s.mwh)),initial:sum(banks.map(s=>s.initial)),
    start:stored[0],end:stored.at(-1),charge:sum(charge),discharge:sum(discharge),
    price:sum(price)/hours,low:Math.min(...price),high:Math.max(...price),
    over:sum(over.map(v=>v.length)),tolerant:sum(tolerant),distinct:new Set(over.flat()).size,
    cut:sum(cut),cutWind:sum(cutWind),cutSun:sum(cutSun),wind:sum(wind),solar:sum(solar),
    net:sum(series(sim.series.net)),...watch.audit()};
  const pair=(s:Hourly)=>({model:series(s),measured:Array(hours).fill(null),score:null});
  const model=Object.fromEntries(Object.entries(sim.series).map(([k,s])=>[k,pair(s)]));
  const states=Object.entries(sim.states).map(([id,s])=>({id,net:series(s.net),load:series(s.load),installed:installed[id],made:Object.fromEntries(SOURCES.map(k=>[k,series(s.made[k])]))}));
  const map={...ref,storage:watch.storage(),rules:RULES,scenario:{addedMW:mw,siting,rules:RULES},series:model,states,borders:Object.fromEntries(Object.entries(sim.borders).map(([id,s])=>[id,pair(s)])),
    lines:packLoads(sim.flows,lines),relief,sky:bench.skyFrames(from,hours,shift),versions:undefined};
  console.log(siting,mw,version, JSON.stringify(stats,(_,v)=>typeof v==='number'?round(v):v));
  return {map,stats,quarters:watch.quarters,over,price,cut,cutWind,cutSun,charge,discharge,stored,wind,solar,banks};
}
const today=run(0,'wind',false);
const batteryMW=today.stats.mw-pumpedMW;
const zero=run(0,'wind',true);
const extra=run(add.mw,'wind',true);

const diff=(a:number[],b:number[])=>Math.max(...a.map((x,i)=>Math.abs(x-b[i])));
const check={price:diff(today.price,zero.price),cut:diff(today.cut,zero.cut),storage:diff(today.stored,zero.stored),sameFlow:today.map.lines.load===zero.map.lines.load,
 priceVsArchive:diff(today.price,ref.series.price.model as number[]),sameMap:today.map.gridVersion===extra.map.gridVersion && today.map.gridVersion===read('out/grid.json').version,archiveMatches:today.map.lines.load===ref.lines.load};
console.log('Reference checks',check);
assert.ok(check.price<1e-5 && check.cut<1e-4 && check.storage<1e-4 && check.sameFlow);
assert.ok(check.sameMap);
for (const result of [today,extra]) {
  assert.ok(result.stats.maxError<.0001 && result.stats.maxPowerExcess<.0001,'Storage limit or energy drift');
  assert.ok(result.price.every(Number.isFinite));
  const stats=result.stats;
  assert.ok(Math.max(stats.maxBorderExcess,stats.maxAuctionError,stats.maxStateError,stats.maxScheduleError,stats.shed)<.0001,'Market delivery, border limit or state imbalance');
  assert.equal(result.quarters.length,4*hours);
  for(let i=0;i<hours;i++){
    const q=result.quarters.slice(i*4,i*4+4);
    assert.ok(Math.abs(sum(q.map(x=>x.price))/4-result.price[i])<.0001);
    assert.ok(Math.abs(sum(q.map(x=>x.cut))/4-result.cut[i])<.0001);
    assert.ok(Math.abs(sum(q.map(x=>x.batteryIn+x.pumpedIn))/4-result.charge[i])<.0001);
    assert.ok(Math.abs(sum(q.map(x=>x.batteryOut+x.pumpedOut))/4-result.discharge[i])<.0001);
  }
}
for (const next of [extra]){
 assert.ok(Math.abs(next.stats.mw-today.stats.mw-add.mw)<1e-6);
 assert.ok(Math.abs(next.stats.mwh-today.stats.mwh-add.mw*add.hours)<1e-6);
 assert.equal(next.stats.initial,today.stats.initial);
 assert.equal(next.banks.reduce((a,x)=>a+x.added.initial,0),0);
}
const write=(name:string,body:unknown)=>writeFileSync(join(dir,name+'.json'),JSON.stringify(body,(_,v)=>typeof v==='number'?round(v):v));
mkdirSync(dir,{recursive:true});
const save=({map,...rest}:typeof today)=>rest;
write('study',{generatedAt:ref.generatedAt,from:ref.from,begin:iso(begin),hours,measuredUntil:ref.measuredUntil,engine:ref.engine,grid:ref.gridVersion,forecast:ref.forecastRun,check,batteryMW,pumpedMW,
 lineCount:lines.filter(l=>!l.hvdc&&!l.transformer).length,interval:LINES_EVERY,add,today:save(today),extra:save(extra),rules:RULES,depth:bench.borderDepth,intervalMinutes:15,repeated:zero!==today});
write('today',today.map);
write('extra',extra.map);
write('grid',read('out/grid.json'));
