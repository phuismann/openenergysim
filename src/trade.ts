/**
 * German single-zone clearing. Accepted domestic injections and net imports must sum to zero
 * before redispatch. Exchanges and energy use engine units throughout.
 *
 * Three ways to trade, by who asks:
 *
 * 1. The country as it is. What it trades was agreed on the exchange the day before, and is published. The plants and
 *    stores deliver that and the load, the cheapest first. The price is the exchange's: the one that all of them and the
 *    neighbours find, each at its own published price.
 * 2. Another version of it (versions.ts). Nobody agreed any trade with that one. Its neighbours trade as with the country
 *    as it is, and more or less as its price moves away from that country's in the same quarter hour. A version that
 *    changes nothing trades the same.
 * 3. The battery study (run-battery-study.ts). Both of its cases answer to Germany's published price.
 */
import { orders, award, type Order, type Period, type Unit } from './storage.ts';
import type { Engine } from './engine.ts';
import { BORDERS, type Hourly, type Measured } from './measured.ts';
import { DAY, H, hourOf2025 } from './time.ts';

/** The price moves between these, as on the exchange the engine stands for, EUR/MWh. */
const LOWEST = -500;
const HIGHEST = 3000;
/** The engine spreads each block of an offer over this much, EUR/MWh, so that there is a price to find in it. */
const BLOCK = 1;
/** Assumption: a price move of one annual mean border price moves one border
 * rating. Test half and double this depth when interpreting a short study. */
export const DEPTH = 1;
/** The same for the price that the exchange finds beside the neighbours' own: all of Europe stands behind each of them. */
const EXCHANGE_DEPTH = 0.125;
/** EUR/MWh that the plants of the country as it is may cost more or less than the exchange's price before the agreed trade gives way. */
const STRAY = 100;
/** The share of a border that the control rooms may trade back for a full line. The operators did so with 5 TWh in 2025. */
const FOR_LINES = 0.15;
/** What a state takes or gives at each price: `base` under all of its blocks, and each block's MW more from its price on. */
export interface Offer {
  base: number;
  /** ascending */
  prices: ArrayLike<number>;
  mw: ArrayLike<number>;
}

export interface Neighbour {
  /** MW into Germany, as agreed */
  agreed: number;
  price: number;
  /** MW its border carries */
  cap: number;
  /** EUR/MWh its price rises with each MW it sells */
  rise: number;
  /** EUR/MWh the price may be off its own before it trades more or less than agreed */
  slack?: number;
}

/**
 * What the country as it is paid in a quarter hour, EUR/MWh: the exchange's price, and what its own plants cost to deliver
 * what was agreed. `trade`: what each neighbour sold it, which is the agreed trade but for the hours that it gave way.
 */
export interface Paid { price: number; last: number; trade: number[] }
/** By the engine's minute at the start of each quarter hour. */
export type Today = Map<number, Paid>;

const gives = (o: Offer, price: number): number => {
  let mw = o.base;
  for (let i = 0; i < o.prices.length; i++) {
    const part = (price - o.prices[i]) / BLOCK + 0.5;
    if (part <= 0) break;
    mw += o.mw[i] * Math.min(1, part);
  }
  return mw;
};


const clamp=(v:number,cap:number)=>Math.max(-cap,Math.min(cap,v));
/** How far a price is off a neighbour's own, past what it lets pass. */
const past=(off:number,slack=0)=>Math.sign(off)*Math.max(0,Math.abs(off)-slack);
export const sells=(n:Neighbour,price:number)=>clamp(clamp(n.agreed,n.cap)+past(price-n.price,n.slack)/n.rise,n.cap);

/** The price at which what is sold meets what is bought: `gap` rises with it. At the limits where they do not meet. */
function meet(gap:(price:number)=>number):number {
  let lo=LOWEST, hi=HIGHEST;
  for(let i=0;i<50;i++){
    const p=(lo+hi)/2;
    if(gap(p)>0) hi=p; else lo=p;
  }
  return (lo+hi)/2;
}

/** The price that plants, loads, stores and neighbours find together, without anyone being bound to deliver by it. */
export const exchange=(states:Offer[],neighbours:Neighbour[],storage:Order[][]=[]):number=>
  meet(p=>states.reduce((a,s)=>a+gives(s,p),0)+storage.reduce((a,list)=>a+list.reduce((v,o)=>v+award(o,p),0),0)+neighbours.reduce((a,n)=>a+sells(n,p),0));

/** `mayRunShort`: another version of the country can lack plants for its load, which the country as it is never does.
 * The price then stands at its limit, and the states that draw power share what is missing by how much they draw:
 * each covers its part by balancing, or sheds load. Without it a short country is an error of the model. */
export function settle(states:Offer[], neighbours:Neighbour[], storage:Order[][]=states.map(()=>[]), mayRunShort=false) {
  const net=(i:number,p:number)=>gives(states[i],p)+storage[i].reduce((v,o)=>v+award(o,p),0);
  const gap=(p:number)=>states.reduce((a,_,i)=>a+net(i,p),0)+neighbours.reduce((a,n)=>a+sells(n,p),0);
  if(neighbours.some(n=>!(n.rise>0) || !(n.cap>=0) || ![n.price,n.agreed,n.cap,n.rise].every(Number.isFinite)))
    throw Error('Invalid border curve');
  const missing=Math.max(0,-gap(HIGHEST)), short=missing>1e-7;
  if(gap(LOWEST)>1e-7 || (short && !mayRunShort)) throw Error('Unbalanced auction at price limit: '+gap(LOWEST)+' / '+gap(HIGHEST));
  const price=short?HIGHEST:meet(gap), sent=states.map((_,i)=>net(i,price)), trade=neighbours.map(n=>sells(n,price));
  const drawn=sent.reduce((a,mw)=>a+Math.max(0,-mw),0);
  const lacks=sent.map(mw=>short && drawn>0?Math.min(1,missing/drawn)*Math.max(0,-mw):0);
  lacks.forEach((mw,i)=>{sent[i]+=mw;});
  const residual=[...sent,...trade].reduce((a,v)=>a+v,0);
  if(!Number.isFinite(residual) || Math.abs(residual)>1e-7) throw Error('Market imbalance '+residual);
  for(const list of storage) for(const o of list) o.unit.charge=o.unit.discharge=0;
  for(const list of storage) for(const o of list) {
    const mw=award(o,price);
    if(o.buy)o.unit.charge-=mw;
    else o.unit.discharge+=mw;
  }
  return {price,sent,trade,residual,lacks};
}

/** MW into Germany from each of the engine's markets, by the hour of its year; NaN where nothing is known. */
export type Agreed = Map<string, Float64Array>;

/** A country with two price zones has one figure: shared by what the lines and cables to each carry, GW. */
const ZONES: Record<string, number> = { DK1: 3.5, DK2: 1 };

/**
 * What was agreed, laid on the engine's hours. An hour not known yet repeats the day before, as the neighbours'
 * prices do: what is agreed for a day comes out in the evening before it.
 */
export function agreedTrade(E: Engine, m: Pick<Measured, 'borders'>, shift: number, from: number, to: number): Agreed {
  const out: Agreed = new Map();
  for (const [id, { market }] of Object.entries(BORDERS)) {
    const known = [...(m.borders[id] ?? [])].sort((a, b) => a[0] - b[0]);
    if (!known.length) continue;
    const laid = E.campaignHoursOf(known.map(([h]) => h - shift), known.map(([, mw]) => mw)) as Float64Array;
    const until = Math.min(laid.length, Math.ceil(hourOf2025(to, shift)) + 2);
    for (let h = Math.max(24, Math.floor(hourOf2025(from, shift))); h < until; h++) if (!Number.isFinite(laid[h])) laid[h] = laid[h - 24];
    const all = market.reduce((a, z) => a + (ZONES[z] ?? 1), 0);
    for (const z of market) out.set(z, laid.map((mw) => (mw * (ZONES[z] ?? 1)) / all));
  }
  return out;
}

/** The same for one series by the hour, such as what Luxembourg takes: the last one known at that time of the day. */
export function lastKnown(s: Hourly, at: number): number {
  for (let h = at; h > at - 8 * DAY; h -= 24 * H) if (s.has(h)) return s.get(h)!;
  return 0;
}


/** A rolling 24-hour price outlook, starting after the delivery quarter.
 * Hourly inputs are kept as multi-quarter periods for efficient optimisation. */
export function outlook(hour:number, minute:number, price:(h:number)=>Omit<Period,'hours'>):Period[] {
  const out:Period[]=[];
  let left=1440, at=hour*60+minute+15;
  while(left>0){
    const length=Math.min(left,60-at%60);
    out.push({...price(Math.floor(at/60)),hours:length/60});
    left-=length; at+=length;
  }
  return out;
}

/** Estimate the next day's residual supply curves using the same generating
 * fleet, weather and border constraints as delivery. Forecast volumes never
 * enter the physical ledger. Each of 24 tranches represents an equal share of fleet power. */
export function forecast(states:Offer[],neighbours:Neighbour[],power:number) {
  const events=new Map<number,number>();
  const add=(price:number,slope:number)=>events.set(price,(events.get(price)??0)+slope);
  let balance=0;
  for(const s of states){
    balance+=s.base;
    for(let i=0;i<s.prices.length;i++){
      add(s.prices[i]-.5,s.mw[i]);add(s.prices[i]+.5,-s.mw[i]);
    }
  }
  for(const n of neighbours){
    const origin=clamp(n.agreed,n.cap), slack=n.slack??0;
    balance-=n.cap;
    add(n.price-slack+(-n.cap-origin)*n.rise,1/n.rise);
    if(slack){
      add(n.price-slack,-1/n.rise);
      add(n.price+slack,1/n.rise);
    }
    add(n.price+slack+(n.cap-origin)*n.rise,-1/n.rise);
  }
  let rate=0,prev=0;
  const stack=[...events].sort((a,b)=>a[0]-b[0]).map(([p,increment])=>{
    balance+=rate*(p-prev);
    prev=p;rate+=increment;
    return {p,balance,rate};
  });
  const price=(q:number)=>{
    let lo=0,hi=stack.length;
    while(lo<hi){
      const mid=(lo+hi)>>1;
      if(stack[mid].balance>q)hi=mid;else lo=mid+1;
    }
    if(!lo)return LOWEST;
    if(lo===stack.length)return HIGHEST;
    const a=stack[lo-1];
    return Math.max(LOWEST,Math.min(HIGHEST,a.p+(q-a.balance)/a.rate));
  };
  const volumes=Array.from({length:24},(_,i)=>power*(i+.5)/24);
  return {price:price(0),buy:volumes.map(q=>price(q)),sell:volumes.map(q=>price(-q))};
}

export interface Trading {
  /** Germany's published price by the hour, for the study: both of its cases answer to it */
  hub?: (hour: number) => number;
  /** the country as it is writes down what it paid, */
  keep?: Today;
  /** and another version of it reads that */
  today?: Today;
  depth?: number;
  mayRunShort?: boolean;
}

export function nationalMarket(co:Engine,scale:number,agreed:Agreed,{hub,keep,today,depth=DEPTH,mayRunShort=false}:Trading={}):void {
  const market = co.market;
  const { net, neighbourDefs: abroad, branches } = market;
  const states: number = market.regionCount;
  const cap: number[] = abroad.map((_: unknown, i: number) => market.borderCapMW(states + i));
  // A neighbour behind cables alone: what it trades is what they carry.
  const cables = abroad.map((_: unknown, i: number) => {
    const own = branches.flatMap((b: Engine, k: number) => (b.a === states + i || b.b === states + i ? [{ k, cap: b.capMW, way: b.a === states + i ? 1 : -1, cable: b.kind === 'hvdc' }] : [])) as { k: number; cap: number; way: number; cable: boolean }[];
    return own.every((b) => b.cable) ? own : [];
  });
  // Inside the country no line limits what is sold, so none limits what a state in need draws from the others either.
  for (const b of branches) if (b.a < states && b.b < states) b.capMW *= 10;

  let latest:Neighbour[]=[];
  let at=-1;
  const forecasts=new Map<number,ReturnType<typeof forecast>>();
  net.clear=(bids:Engine[])=>{
    const hour=Math.floor(co.clock/60);
    const paid=today?.get(co.clock);
    // `at`: the price that the agreed trade belongs to. Where nothing is known of a border it trades at its own price.
    const abroadAt=(h:number,at:number|null,far=depth,slack=0):Neighbour[]=>abroad.map((n:Engine,i:number)=>{
      const scheduled=agreed.get(n.id)?.[h];
      const known=scheduled!==undefined && Number.isFinite(scheduled);
      return {agreed:known?scheduled!*scale:0, price:known && at!==null?at:market.neighbourPrice(n,h*60),
              cap:cap[i],rise:far*n.basePrice/Math.max(1e-6,cap[i]),slack:known?slack:0};
    });
    const free=(h:number)=>abroadAt(h,null,EXCHANGE_DEPTH);
    /**
     * The neighbours of an hour to come, for what the stores expect. The same for the country as it is and for its other
     * versions: a store that expected something else would run otherwise in a version that changes nothing.
     */
    const ahead=(h:number,states:Offer[]):Neighbour[]=>hub?abroadAt(h,hub(h)):abroadAt(h,exchange(states,free(h)),depth,STRAY);
    // Refresh once per hour, then re-optimise from each realised inventory.
    if(hour!==at){
      at=hour;
      forecasts.clear();
      const power=co.regions.reduce((a:number,r:Engine)=>a+r.engine.storage.reduce((v:number,s:Unit)=>v+s.power,0),0);
      for(let h=hour;h<=hour+24;h++){
        const slot=h>=8760?h-24:h;
        const future=co.regions.map(({engine}:Engine)=>engine.offer(slot*60+15,15));
        forecasts.set(h,forecast(future,ahead(slot,future),power));
      }
    }
    const coming=outlook(hour,co.clock%60,h=>forecasts.get(h)!);
    const storage:Order[][]=co.regions.map(({engine}:Engine)=>engine.storage.flatMap((s:Unit)=>{
      s.charge=s.discharge=0;
      return orders(s,coming,0.25);
    }));
    const offers=bids.slice(0,states).map(b=>b.curve);
    // Each at its own published price: what a control room pays for trading back, too.
    const own=free(hour);
    const found=hub || paid?null:exchange(offers,own,storage);
    const neighbours=hub?abroadAt(hour,hub(hour)):paid?abroadAt(hour,paid.last).map((n,i)=>({...n,agreed:paid.trade[i],price:paid.last})):abroadAt(hour,found,depth,STRAY);
    const {price,sent,trade,residual,lacks}=settle(offers,neighbours,storage,mayRunShort);
    if(found!==null) keep?.set(co.clock,{price:found,last:price,trade});
    const published=found??(paid?Math.max(LOWEST,Math.min(HIGHEST,paid.price+price-paid.last)):price);
    latest=neighbours;
    co.clearing={price:published,residual,trade,cap,awards:sent.map((mw,i)=>mw-lacks[i]-gives(offers[i],price))};
    // An old redispatch may be infeasible after a new award.
    co.planTick=0;
    const flow = new Float64Array(branches.length);
    cables.forEach((own: { k: number; cap: number; way: number }[], i: number) => own.forEach((b) => (flow[b.k] = (b.way * trade[i] * b.cap) / cap[i])));
    return {
      np: Float64Array.from([...sent, ...trade]),
      price: Float64Array.from([...sent.map(() => published), ...neighbours.map((n, i) => (hub ? n.price : own[i].price))]),
      flow,
      shadow: new Float64Array(branches.length),
      iterations: 1,
      overload: 0,
      imbalance: 0,
    };
  };
  const control = co.redispatcher;
  const plan = control.plan.bind(control);
  const ids=new Map<string,number>(abroad.map((n:Engine,i:number)=>[n.id,i]));
  // Only some neighbours take part, each one way and up to so many MW (gridrules.ts).
  co.borderLimits=(levers:Engine[])=>{
    const only=(globalThis as Engine).__rd?.borders as Record<string,{up:number;down:number}>|undefined;
    for(const l of levers){
      const i=ids.get(l.key);
      if(i===undefined)continue;
      const n=latest[i], mw=co.clearing.trade[i];
      l.up=Math.max(0,Math.min(only?only[l.key]?.up??0:FOR_LINES*n.cap,n.cap-mw));
      l.down=Math.max(0,Math.min(only?only[l.key]?.down??0:FOR_LINES*n.cap,n.cap+mw));
    }
  };
  control.plan=(levers:Engine[],...rest:unknown[])=>{ co.borderLimits(levers); return plan(levers,...rest); };
}
