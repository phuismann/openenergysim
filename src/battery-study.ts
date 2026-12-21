/** Measure the same national auction with independent battery and hydro inventories. */
import {store,type Unit} from './storage.ts';
import type { Engine } from './engine.ts';
import { SECURE } from './lines.ts';
import type { Line } from './types.ts';

export interface Addition { mw: number; hours: number; efficiency: number }

export function allocation(ids: string[], weights: Record<string,number>, mw: number): Record<string,number> {
  const values = ids.map(id=>weights[id]);
  const sum = values.reduce((a,b)=>a+b,0);
  if (!Number.isFinite(mw) || mw<0 || new Set(ids).size!==ids.length || !(sum>0) ||
      !values.every(v=>Number.isFinite(v) && v>=0)) throw Error('Invalid siting weights');
  return Object.fromEntries(ids.map(id=>[id,mw*weights[id]/sum]));
}

/** AC line observations above the model's 70% operating target. The optional
 * half point tolerance matches the published versions metric. Never use bytes
 * from the map for this count. They round loads to multiples of 1.25%. */
export function congested(flow: Float64Array, lines: Line[], tolerance=0): number[] {
  if (flow.length!==lines.length) throw Error('Wrong flow vector');
  const over:number[]=[];
  for (const [i,l] of lines.entries()) {
    if (l.hvdc || l.transformer) continue;
    if (!Number.isFinite(flow[i]) || !(l.mva>0)) throw Error('Invalid AC line reading');
    if (Math.abs(flow[i])*100 > (SECURE+tolerance)*l.mva) over.push(i);
  }
  return over;
}

function trace(mw:number,mwh:number,initial:number) {
  return {mw,mwh,initial,stored:[initial],charge:[] as number[],discharge:[] as number[]};
}
type Trace=ReturnType<typeof trace>;
const total=(units:Unit[],field:keyof Omit<Unit,'kind'>)=>units.reduce((a,s)=>a+s[field],0);
const series=(units:Unit[],real:number)=>trace(total(units,'power')*real,total(units,'energy')*real,total(units,'soc')*real);
function record(t:Trace,units:Unit[],real:number,h:number){
  const pos=total(units,'soc')*real;
  if(h<0){t.stored[0]=pos;return;}
  t.stored[h+1]=pos;
  t.charge[h]=(t.charge[h]??0)+total(units,'charge')*real/4;
  t.discharge[h]=(t.discharge[h]??0)+total(units,'discharge')*real/4;
}

export function batteryWatch(add: Addition, weights: Record<string,number>, vreOf: Engine) {
  const states:(Trace & {id:string;addMW:number;battery:Trace;pumped:Trace;added:Trace;cutWind:number[];cutSun:number[]})[]=[];
  const samples:number[]=[];
  const previous=new Map<Unit,number>();
  const quarters:{chargingStates:number;dischargingStates:number;hour:number;price:number;exchange:number;balancing:number;batteryIn:number;batteryOut:number;pumpedIn:number;pumpedOut:number;cut:number;shed:number}[]=[];
  let maxError=0,maxPowerExcess=0,maxScheduleError=0,maxAuctionError=0,maxBorderExcess=0,maxStateError=0;
  let shed=0;
  const prepare=(co:Engine,real:number)=>{
    const where=add.mw?allocation(co.regions.map((r:Engine)=>r.def.id),weights,add.mw):{};
    for(const r of co.regions){
      const id=r.def.id, mw=where[id]??0;
      if(r.k!==1)throw Error('Study expects unscaled national states');
      const units:Unit[]=r.engine.storage;
      units.push(store('added',mw/real,mw*add.hours/real,add.efficiency));
      units.forEach(s=>previous.set(s,s.soc));
      states.push({...series(units,real),id,addMW:mw,
        battery:series(units.filter(u=>u.kind!=='pumped'),real),
        pumped:series(units.filter(u=>u.kind==='pumped'),real),
        added:series(units.filter(u=>u.kind==='added'),real),cutWind:[],cutSun:[]});
    }
  };
  const afterStep=(co:Engine,real:number,h:number)=>{
    if(h>=0)samples[h]=(samples[h]??0)+1;
    const c=co.clearing;
    maxAuctionError=Math.max(maxAuctionError,Math.abs(c.residual)*real);
    let exchange=0;
    c.trade.forEach((v:number,i:number)=>{
      const flow=v+co.redispatch[states.length+i];
      exchange+=flow*real;
      maxBorderExcess=Math.max(maxBorderExcess,(Math.max(Math.abs(v),Math.abs(flow))-c.cap[i])*real);
    });
    const row={chargingStates:0,dischargingStates:0,hour:h,price:c.price,exchange,balancing:0,batteryIn:0,batteryOut:0,pumpedIn:0,pumpedOut:0,cut:0,shed:0};
    co.regions.forEach((r:Engine,i:number)=>{
      const s=states[i],a=r.last,m=r.engine, units:Unit[]=m.storage;
      if(units.some(u=>u.kind!=='pumped' && u.charge*real>.001))row.chargingStates++;
      if(units.some(u=>u.kind!=='pumped' && u.discharge*real>.001))row.dischargingStates++;
      for(const u of units) {
        const eta=Math.sqrt(u.eff);
        const end=previous.get(u)!+(u.charge*eta-u.discharge/eta)/4;
        maxError=Math.max(maxError,Math.abs(end-u.soc)*real);
        maxPowerExcess=Math.max(maxPowerExcess,(Math.max(u.charge,u.discharge)-u.power)*real);
        previous.set(u,u.soc);
        if(u.kind==='pumped'){row.pumpedIn+=u.charge*real;row.pumpedOut+=u.discharge*real;}
        else {row.batteryIn+=u.charge*real;row.batteryOut+=u.discharge*real;}
      }
      maxScheduleError=Math.max(maxScheduleError,Math.abs(c.awards[i]-a.discharging+a.charging)*real);
      maxStateError=Math.max(maxStateError,Math.abs(a.supply+a.shed-a.np-a.demand-a.losses-a.charging)*real);
      row.balancing+=a.drawn*real;
      row.shed+=a.shed*real;
      row.cut+=a.curtailed*real;
      record(s,units,real,h);
      record(s.battery,units.filter(u=>u.kind!=='pumped'),real,h);
      record(s.pumped,units.filter(u=>u.kind==='pumped'),real,h);
      record(s.added,units.filter(u=>u.kind==='added'),real,h);
      if(h<0)return;
      const v=vreOf(m.units,m,m.weather,m.clock);
      const cutW=(v.onshore+v.offshore-(a.byFuel.wind??0))*real;
      const cutS=(v.pv+v.rooftop-(a.byFuel.solar??0))*real;
      if(Math.min(cutW,cutS)<-1e-5 || Math.abs(cutW+cutS-a.curtailed*real)>1e-5)throw Error('Renewable mismatch '+s.id);
      s.cutWind[h]=(s.cutWind[h]??0)+Math.max(0,cutW)/4;
      s.cutSun[h]=(s.cutSun[h]??0)+Math.max(0,cutS)/4;
    });
    shed+=row.shed/4;
    if(h>=0)quarters.push(row);
  };
  const storage=()=>states.map(({id,battery,pumped})=>({id,battery,pumped}));
  return {prepare,afterStep,states,samples,quarters,storage,audit:()=>({maxError,maxPowerExcess,maxScheduleError,maxAuctionError,maxBorderExcess,maxStateError,shed})};
}
