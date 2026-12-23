/**
 * German single-zone clearing. Accepted domestic injections and net imports must sum to zero
 * before redispatch. Exchanges and energy use engine units throughout.
 *
 * Three ways to trade, by who asks:
 *
 * 1. The country as it is. What it trades was agreed on the exchange the day before, and is published. The plants and
 *    stores deliver that and the load, the cheapest first. The price is the exchange's: the one that all of them and the
 *    neighbours find, each at its own published price. For an hour that has no price or no agreed trade yet, those of the
 *    day before are moved with the residual load (`FOLLOWS`).
 * 2. Another version of it (versions.ts). Nobody agreed any trade with that one. Its neighbours trade as with the country
 *    as it is, and more or less as its price moves away from that country's in the same quarter hour. A version that
 *    changes nothing trades the same.
 * 3. The battery study (run-battery-study.ts). Both of its cases answer to Germany's published price.
 */
import { orders, award, type Order, type Period, type Unit } from './storage.ts';
import type { Engine } from './engine.ts';
import { BORDERS, type Hourly, type Measured } from './measured.ts';
import { DAY, H } from './time.ts';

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
/**
 * How a neighbour follows the residual load, Germany's load less its wind and sun: for each GW that it lies higher than the
 * day before at that time, the GW that the neighbour sells more and the EUR/MWh that its price is higher. Least squares over
 * the hours of 2025 (Energy-Charts; day-ahead prices of the zones). Read from one half of the year and tried on the other,
 * the net trade came out 2.2 GW off in the mean and not 4.2, as with the day before's alone, and 3.2 GW and not 10.0 in the
 * hours whose residual load had moved by more than 20 GW. The Dutch price came out 18 EUR off and not 23, the Danish 21 and not 29.
 */
const FOLLOWS: Record<string, { gw: number; eur: number }> = {
  DK: { gw: 0.057, eur: 2.7 },
  PL: { gw: 0.029, eur: 1.5 },
  CZ: { gw: 0.044, eur: 1.9 },
  AT: { gw: 0.059, eur: 1.7 },
  CH: { gw: 0.056, eur: 1.2 },
  FR: { gw: 0.048, eur: 1 },
  BE: { gw: 0.029, eur: 1.9 },
  NL: { gw: 0.069, eur: 2.1 },
  NO: { gw: 0.028, eur: 1.2 },
  SE: { gw: 0.006, eur: 2 },
};
/** The most that Germany sold and bought in an hour of 2025, MW, over all these borders. */
const MOST = { out: 17_800, in: 16_600 };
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

/**
 * What is known of each of the engine's markets by the hour of its year, NaN where nothing is yet: `mw` into Germany, as
 * agreed, and its price. `gw`, `eur`: its part of `FOLLOWS`.
 */
export interface Known { mw: ArrayLike<number>; price: ArrayLike<number>; gw: number; eur: number }
export type Agreed = Map<string, Known>;

/** A country with two price zones has one figure: shared by what the lines and cables to each carry, GW. */
const ZONES: Record<string, number> = { DK1: 3.5, DK2: 1 };

/** What was agreed and the prices, laid on the engine's hours. The prices of a day come out at noon of the day before it, the trade in the evening. */
export function agreedTrade(E: Engine, m: Pick<Measured, 'borders' | 'prices'>, shift: number): Agreed {
  const out: Agreed = new Map();
  const lay = (s: Hourly | undefined): Float64Array => {
    const known = [...(s ?? [])].sort((a, b) => a[0] - b[0]);
    return known.length ? E.campaignHoursOf(known.map(([h]) => h - shift), known.map(([, v]) => v)) : new Float64Array();
  };
  for (const [id, { market }] of Object.entries(BORDERS)) {
    if (!m.borders[id]?.size) continue;
    const laid = lay(m.borders[id]);
    const all = market.reduce((a, z) => a + (ZONES[z] ?? 1), 0);
    for (const z of market) {
      const part = (ZONES[z] ?? 1) / all;
      out.set(z, { mw: laid.map((mw) => mw * part), price: lay(m.prices[z]), gw: FOLLOWS[id].gw * part, eur: FOLLOWS[id].eur });
    }
  }
  return out;
}

/** The last hour up to `h` at its time of the day that a series knows, or a negative one. */
function lastOf(s: ArrayLike<number> | undefined, h: number): number {
  let at = h;
  while (at >= 0 && !Number.isFinite(s?.[at])) at -= 24;
  return at;
}

/**
 * MW that each neighbour sells in hour `h`: what was agreed, or, where nothing is yet, the trade of the last day known at
 * that time, moved with the residual load since then. NaN for a border of which nothing is known.
 * `more`: MW that the residual load of `h` lies over that of an earlier hour. `cap`: MW that the border carries.
 */
export function tradeIn(h: number, borders: (Partial<Known> & { cap: number })[], more: (since: number) => number): number[] {
  const last = borders.map((b) => lastOf(b.mw, h));
  const was = borders.map((b, i) => (last[i] < 0 ? NaN : clamp(b.mw![last[i]], b.cap)));
  if (last.every((at) => at === h || at < 0)) return was;
  const moved = borders.map((b, i) => (last[i] < 0 || last[i] === h ? was[i] : clamp(was[i] + b.gw! * more(last[i]), b.cap)));
  // All borders together never sold or bought as much in an hour as each of them could.
  const [before, after] = [was, moved].map((all) => all.reduce((a, mw) => a + (mw || 0), 0));
  const part = after === before ? 0 : Math.max(0, Math.min(1, (Math.max(-MOST.out, Math.min(MOST.in, after)) - before) / (after - before)));
  return was.map((mw, i) => mw + part * (moved[i] - mw));
}

/** The same for a neighbour's price: EUR/MWh in hour `h`, where `was` is its last one known at that time. The wind alone takes no price below nought. */
export function priceIn(h: number, b: Partial<Known>, was: number, more: (since: number) => number): number {
  const last = lastOf(b.price, h);
  return last < 0 || last === h ? was : Math.max(Math.min(was, 0), was + (b.eur! * more(last)) / 1000);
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

/** By the engine's hour: MW that each neighbour sells, NaN where nothing is known of it, and its own price. */
export type Expected = Map<number, { mw: number[]; price: number[] }>;

export interface Trading {
  /** Germany's published price by the hour, for the study: both of its cases answer to it */
  hub?: (hour: number) => number;
  /** the country as it is writes down what it paid, */
  keep?: Today;
  /** and another version of it reads that */
  today?: Today;
  /** What `tradeIn` and `priceIn` said for each hour: the country as it is fills it, and its other versions trade by it too. */
  expected?: Expected;
  /** the engine's own reading of a state's wind and sun at any minute */
  vreOf: Engine;
  depth?: number;
  /** the neighbours that trade back for full lines, and how far; by default all of them, by a part of their border */
  back?: Record<string,{up:number;down:number}>;
  mayRunShort?: boolean;
}

export function nationalMarket(co:Engine,scale:number,agreed:Agreed,{hub,keep,today,back,vreOf,expected=new Map(),depth=DEPTH,mayRunShort=false}:Trading):void {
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

  /** MW that the country's load lies over its wind and sun in the middle of an hour, as its own forecast has them. */
  const residualLoad=(h:number)=>co.regions.reduce((a:number,{engine}:Engine)=>{
    const v=vreOf(engine.units,engine,engine.weather,engine.clock,h*60+30);
    return a+engine.loadAt(h*60+30)-v.pv-v.onshore-v.offshore-v.rooftop;
  },0)/scale;
  const borders=abroad.map((n:Engine,i:number)=>({...agreed.get(n.id),cap:cap[i]/scale}));
  const abroadIn=(h:number)=>{
    let e=expected.get(h);
    if(!e){
      const more=(since:number)=>residualLoad(h)-residualLoad(since);
      e={mw:tradeIn(h,borders,more),price:abroad.map((n:Engine,i:number)=>priceIn(h,borders[i],market.neighbourPrice(n,h*60),more))};
      expected.set(h,e);
    }
    return e;
  };
  // A state sends out wind and sun past its schedule where the hour's price is at or over their bid: what its forecast
  // missed. What found no buyer in this auction is not that, and stays at home. So the price that a state sends by is the
  // one that the auction settled at, under which a block was taken whole, and not the published one.
  let whole=0;
  for(const {engine} of co.regions){
    const schedule=engine.schedule.bind(engine);
    engine.schedule=(mw:number,_published:number,...rest:unknown[])=>schedule(mw,whole,...rest);
  }

  let latest:Neighbour[]=[];
  let at=-1;
  const forecasts=new Map<number,ReturnType<typeof forecast>>();
  net.clear=(bids:Engine[])=>{
    const hour=Math.floor(co.clock/60);
    const paid=today?.get(co.clock);
    // `at`: the price that the agreed trade belongs to. Where nothing is known of a border it trades at its own price.
    const abroadAt=(h:number,at:number|null,far=depth,slack=0):Neighbour[]=>{
      const {mw,price}=abroadIn(h);
      return abroad.map((n:Engine,i:number)=>{
        const known=Number.isFinite(mw[i]);
        return {agreed:known?mw[i]*scale:0, price:known && at!==null?at:price[i],
                cap:cap[i],rise:far*n.basePrice/Math.max(1e-6,cap[i]),slack:known?slack:0};
      });
    };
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
    whole=price-BLOCK/2;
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
  co.borderLimits=(levers:Engine[])=>{
    for(const l of levers){
      const i=ids.get(l.key);
      if(i===undefined)continue;
      const n=latest[i], mw=co.clearing.trade[i];
      l.up=Math.max(0,Math.min(back?back[l.key]?.up??0:FOR_LINES*n.cap,n.cap-mw));
      l.down=Math.max(0,Math.min(back?back[l.key]?.down??0:FOR_LINES*n.cap,n.cap+mw));
    }
  };
  control.plan=(levers:Engine[],...rest:unknown[])=>{ co.borderLimits(levers); return plan(levers,...rest); };
}
