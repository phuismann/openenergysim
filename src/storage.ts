/** Physical storage and opportunity-cost bids. All quantities use engine MW/MWh.
 * A site represents one technology and vintage in one state. */
import type { Engine } from './engine.ts';

export type Kind = 'battery' | 'pumped' | 'added';
export interface Unit {
  kind: Kind; power: number; energy: number; eff: number; soc: number;
  charge: number; discharge: number;
}
export interface Order { price: number; mw: number; buy: boolean; unit: Unit }
interface Slice { size: number; value: number }
export interface Period { price: number; hours: number; buy?:number[]; sell?:number[] }

// Assumptions in EUR per MWh at each grid-facing leg. They cover variable
// operation and cycling, independently of physical conversion losses.
export const FEE = { battery: 2.5, added: 2.5, pumped: 1 };

// Four incremental rates represent a mix of cycling costs within a fleet.
// At full power their mean equals the published per-leg assumption.
const rate=(fee:number,fraction:number)=>fee*(0.5+(Math.min(3,Math.floor(fraction*4))+0.5)/4);

export function store(kind: Kind, power: number, energy: number, eff: number, soc = 0): Unit {
  if (![power,energy,eff,soc].every(Number.isFinite) || power<0 || energy<0 ||
      !(eff>0 && eff<=1) || soc<0 || soc>energy+1e-8) throw Error('Invalid '+kind+' storage');
  return { kind, power, energy, eff, soc: Math.min(soc,energy), charge:0, discharge:0 };
}

/** Dynamic programme over internal MWh. The continuation value is concave
 * and piecewise linear. To allocate another stored MWh, choose between
 * displacing a future purchase, carrying it forward and selling it. Merge
 * those slopes in descending order, remove the negative domain (the charge
 * limit), then truncate at energy capacity. Avoid crediting loss-making loops
 * in negative forecast hours. Real negative prices can still clear purchases. */
export function orders(s: Unit, future: Period[], hours: number): Order[] {
  if (!s.energy || !s.power) return [];
  const eta=Math.sqrt(s.eff), fee=FEE[s.kind];
  const prices=future.map(p=>Math.max(0,p.price)).sort((a,b)=>a-b);
  if (!prices.length || !prices.every(Number.isFinite) || !(hours>0)) throw Error('Missing storage outlook');
  let curve: Slice[]=[{size:s.energy,value:Math.max(0,prices[Math.floor(prices.length/2)]-fee)*eta}];
  for (let i=future.length-1;i>=0;i--) {
    const slot=future[i], mwHours=s.power*slot.hours;
    const into=mwHours*eta;
    // Divide the future market depth proportionally across the fleets.
    // Extra purchases meet successively dearer offers, extra sales cheaper ones.
    const buy=slot.buy??[slot.price],sell=slot.sell??[slot.price];
    buy.forEach((p,j)=>curve.push({size:into/buy.length,value:(Math.max(0,p)+rate(fee,(j+.5)/buy.length))/eta}));
    sell.forEach((p,j)=>curve.push({size:mwHours/(eta*sell.length),value:(Math.max(0,p)-rate(fee,(j+.5)/sell.length))*eta}));
    curve.sort((a,b)=>b.value-a.value);
    const next: Slice[]=[];
    let skip=into,left=s.energy;
    for(const segment of curve){
      const size=Math.min(left,segment.size-skip);
      skip=Math.max(0,skip-segment.size);
      if(size<=1e-12) continue;
      const tail=next.at(-1);
      if(tail && tail.value===segment.value) tail.size+=size;
      else next.push({size,value:segment.value});
      left-=size;
      if(left<=1e-12) break;
    }
    curve=next;
  }
  const bids: Order[]=[];
  let lo=0;
  for(const {size,value} of curve){
    const hi=lo+size;
    const incoming=Math.min(hi,s.soc+s.power*hours*eta)-Math.max(lo,s.soc);
    const outgoing=Math.min(hi,s.soc)-Math.max(lo,s.soc-s.power*hours/eta);
    if(incoming>1e-10)bids.push({unit:s,mw:incoming/(hours*eta),price:value*eta-fee,buy:true});
    if(outgoing>1e-10)bids.push({unit:s,mw:outgoing*eta/hours,price:value/eta+fee,buy:false});
    lo=hi;
  }
  const result:Order[]=[];
  for(const buy of [true,false]){
    let used=0;
    for(const bid of bids.filter(o=>o.buy===buy).sort((a,b)=>buy?b.price-a.price:a.price-b.price)){
      const until=Math.min(s.power,used+bid.mw);
      for(let j=0;j<4;j++){
        const mw=Math.min(until,s.power*(j+1)/4)-Math.max(used,s.power*j/4);
        const feeDelta=rate(fee,(j+.5)/4)-fee;
        if(mw>1e-10)result.push({...bid,mw,price:bid.price+(buy?-feeDelta:feeDelta)});
      }
      used=until;
    }
  }
  return result;
}

/** All blocks at a given price clear pro rata in the market's €1 band. */
export function award(bid: Order, price: number): number {
  const part=Math.max(0,Math.min(1,(bid.buy?bid.price-price:price-bid.price)+0.5));
  return (bid.buy?-1:1)*bid.mw*part;
}

export function deliver(unit: Unit, hours: number): void {
  const {charge,discharge,power,energy,soc}=unit;
  const eta=Math.sqrt(unit.eff);
  const end=soc+(charge*eta-discharge/eta)*hours;
  if(!Number.isFinite(end) || Math.min(charge,discharge)<0 || Math.min(charge,discharge)>1e-8 ||
     Math.max(charge,discharge)>power+1e-7 || end< -1e-7 || end>energy+1e-7) throw Error('Infeasible '+unit.kind+' award');
  unit.soc=Math.min(energy,Math.max(0,end));
}

/** The engine carries a single legacy state-of-charge field. Store the two
 * real inventories alongside it. Older archived starts have only total MWh,
 * so initialise both at the same fill fraction. New capacity starts empty. */
export function attachStorage(co:Engine, models:Engine[], saved:Engine): void {
  for (const r of co.regions) {
    const k=r.engine;
    const m=models.find(x=>x.id===r.def.id);
    const original=k.units.store;
    const fill=original.energy>0?original.soc/original.energy:0;
    const kept=saved?.states.find((x:Engine)=>x.id===r.def.id)?.model?.storage;
    const units:Unit[]=k.storage=[];
    for(const kind of ['battery','pumped'] as const) {
      const [mwh,mw,eff]=m.fleets[kind];
      units.push(store(kind,mw,mwh,eff,kept?.[kind]??fill*mwh));
    }
    // The old local price trigger must neither bid nor dispatch a second time.
    k.units.store={energy:0,power:0,eff:1,soc:0};
    const serialize=k.serialize.bind(k);
    k.serialize=()=>({...serialize(),soc:units.reduce((a,s)=>a+s.soc,0),
      storage:Object.fromEntries(units.map(s=>[s.kind,s.soc]))});
    const step=k.step.bind(k);
    const offer=k.offer.bind(k);
    // Reduced dispatch samples load and weather at the end of each step.
    k.offer=(clock:number,minutes:number)=>offer(clock+minutes/2,minutes);
    k.step=(minutes:number)=>{
      let charge=0,discharge=0,energy=0;
      for(const s of units) {
        deliver(s,minutes/60);
        charge+=s.charge; discharge+=s.discharge; energy+=s.soc;
      }
      const net=discharge-charge;
      // 'mw' is scheduled imports after redispatch. Provide the committed
      // storage injection to the merit order, then restore external flow.
      const schedule=k.mw;
      k.mw+=net;
      const rep=step(minutes);
      k.mw=schedule;
      rep.np+=net;
      rep.supply+=discharge;
      rep.charging=charge; rep.discharging=discharge; rep.storedMWh=energy;
      if(discharge>0) rep.byFuel.storage=discharge;
      // A downward redispatch can bring more power into a state than its
      // actual load after all local generators have stopped. Return that
      // excess to balancing instead of silently consuming it.
      const excess=schedule+net-rep.demand-rep.losses;
      if(excess>1e-9){
        rep.drawn-=excess;
        rep.np+=excess;
      }
      const error=rep.supply+rep.shed-rep.np-rep.demand-rep.losses-charge;
      if(!Number.isFinite(error)||Math.abs(error)>1e-7)throw Error('Regional energy mismatch '+r.def.id+' '+error);
      return rep;
    };
  }
}
