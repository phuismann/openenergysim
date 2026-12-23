import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { allocation, congested } from '../src/battery-study.ts';
import { holds, tuneWeather } from '../src/bench.ts';
import { BRIDGE, easter, keepCalendar, WINTER } from '../src/calendar.ts';
import { correct, FLEET, problemsOf, readBase, seaOf } from '../src/dataset.ts';
import { daysIn, midnight, recordOf, type Kept } from '../src/days.ts';
import { installedByState, landsIn, readDistricts, smallSolar } from '../src/districts.ts';
import { fromEdm, toEdm, type EdmElement } from '../src/edm.ts';
import { turbinesOf } from '../src/engine.ts';
import { inside } from '../src/geo.ts';
import { lineEnds, packLoads, shownLines } from '../src/lines.ts';
import { setLinks } from '../src/links.ts';
import { BORDERS, hourly, score, tradeOf, type Hourly, type Measured } from '../src/measured.ts';
import { placesFiles, readOutlines } from '../src/places.ts';
import { store, deliver, orders } from '../src/storage.ts';
import { dayPrices, PARTS, WIDE } from '../src/plants.ts';
import { calledFor, paysFrom, readyOf } from '../src/ready.ts';
import { joined, pair, ReliefWatch, share } from '../src/relief.ts';
import { regional, regionOf } from '../src/ampacity.ts';
import { countedAt, gridRulesOf } from '../src/gridrules.ts';
import { securePlanner, type Rules } from '../src/secure.ts';
import { DAY, H, hourOf2025, layWindow, YEAR_START } from '../src/time.ts';
import { agreedTrade, exchange, lastKnown, nationalMarket, settle, sells, forecast, outlook, priceIn, tradeIn, type Neighbour, type Offer } from '../src/trade.ts';
import { SERIES, type Correction, type District, type Line, type Plant, type SeriesKey } from '../src/types.ts';
import { plantOf } from '../src/units.ts';
import { problemsOfVersion, readVersions, versionOf } from '../src/versions.ts';
import { mapWind, Sky, windAloft, type ForecastRun, type Three, type WindConfig } from '../src/weather.ts';

const T = (s: string) => Date.parse(s) / 1000;
const base = readBase();
const fix = (x: Partial<Correction>): Correction => ({ id: 't', target: 'L3000', set: { mva: 2000 }, reason: 'r', source: 's', by: '', date: '2026-12-15', ...x });

test('every day to the end of 2030 lies whole inside 2025, on its own weekday, with a week to run in', () => {
  for (let d = T('2026-12-15T00:00Z'); d < T('2031-01-01T00:00Z'); d += DAY) {
    const [from, want] = [d - 2 * DAY, d + 2 * DAY];
    const { shift, to } = layWindow(from, want);
    const at = new Date(d * 1000).toISOString();
    assert.equal(shift % (7 * DAY), 0);
    assert.equal(to, want, `${at} is cut short`);
    assert.ok(hourOf2025(from, shift) >= 7 * 24, `${at} starts too early in 2025`);
    assert.ok(hourOf2025(to, shift) <= 8760 - 24, `${at} ends after 2025`);
  }
});

test('the days off go by the real date, not by the day of 2025 that a day is laid on', () => {
  const own = { weekday0: 2, holidays: [[0, 358, 359]], away: Array.from({ length: 365 }, (_, d) => (d === 357 ? 0.9 : 0)) };
  const state = (id: string) => ({ def: { id }, engine: { calendar: own, loadAt: () => 100 } as { calendar: typeof own; loadAt: (clock: number) => number } });
  const co = { regions: [state('DE-NW'), state('DE-BE')] };
  const shift = 364 * DAY;
  keepCalendar(co, shift);
  const [nw, be] = co.regions.map((r) => r.engine.calendar);
  const day = (s: string) => hourOf2025(T(`${s}T00:00Z`), shift) / 24;
  assert.ok(nw.holidays[0].includes(day('2026-12-25')) && nw.holidays[0].includes(day('2026-12-26')));
  assert.ok(!nw.holidays[0].includes(day('2026-12-24')), 'Christmas Eve lies on 25 December 2025 and is no holiday');
  assert.equal(nw.away[day('2026-12-24')], WINTER['12-24']);
  assert.equal(nw.away[day('2026-12-21')], WINTER['12-21']);
  assert.equal(nw.away[day('2026-12-18')], 0);
  // A Sunday between the years is quieter than others; a working day has its own measure.
  const load = (s: string) => co.regions[0].engine.loadAt(day(s) * 1440 + 720);
  assert.deepEqual(['2026-12-20', '2026-12-25', '2026-12-27', '2026-12-28', '2027-01-03'].map((s) => Math.round(load(s))), [100, 94, 94, 100, 100]);
  // Corpus Christi, 4 June 2026: a holiday in one state, and the Friday after it a bridge there.
  assert.ok(nw.holidays[0].includes(day('2026-06-04')) && !be.holidays[0].includes(day('2026-06-04')));
  assert.deepEqual([nw.away[day('2026-06-05')], be.away[day('2026-06-05')]], [BRIDGE, 0]);
  assert.deepEqual([2025, 2026, 2027, 2038].map((y) => new Date(easter(y) * 1000).toISOString().slice(5, 10)), ['04-20', '04-05', '03-28', '04-25']);
});

test('no working day from 20 December to 6 January lacks its own measure', () => {
  for (let d = T('2026-12-20T00:00Z'); d <= T('2027-01-06T00:00Z'); d += DAY) {
    const date = new Date(d * 1000).toISOString().slice(5, 10);
    if (!['12-25', '12-26', '01-01'].includes(date)) assert.ok(WINTER[date] >= 0.1 && WINTER[date] <= 2, date);
  }
});

test('a correction changes its target only, and the version', () => {
  const d = correct(base, [fix({})]);
  assert.equal(d.lines[0].mva, 2000);
  assert.notEqual(base.lines[0].mva, 2000);
  assert.deepEqual(d.lines.slice(1), base.lines.slice(1));
  assert.notEqual(d.version, base.version);
});

test('biomass follows the month, and the version with it', () => {
  const [july, december] = [readBase(T('2026-07-15T00:00Z')), readBase(T('2026-12-15T00:00Z'))];
  assert.ok(july.biomassMW < december.biomassMW);
  assert.notEqual(july.version, december.version);
});

test('what the plants can do is read before the hours shown, never from them', () => {
  const until = T('2026-12-14T00:00Z');
  const line = (before: number, after: number): Hourly => new Map(Array.from({ length: 10 * 24 }, (_, i) => [until + (i - 8 * 24) * H, i < 8 * 24 ? before + (i % 24) : after]));
  const m = { series: { lignite: line(9000, 99), coal: line(5000, 99999), gas: line(8000, 1), hydro: line(1500, 1), price: line(100, 9999) }, rest: line(5000, 0) } as unknown as Measured;
  assert.deepEqual(readyOf(m, until), { lignite: 9023, coal: 5023, gas: 8023, hydro: 1512, gasLeast: 8000, ligniteLeast: 9001, coalLeast: 5001, lignitePays: 110, coalPays: 110, rest: 5012 });
  assert.equal(readyOf(m, until - 6 * DAY), null, 'two days are too few');
});

test('blocks that went out of service count as gone, those that stood still on a cheap day do not', () => {
  const from = T('2026-12-07T00:00Z');
  const until = from + 7 * DAY;
  const line = (f: (day: number, hour: number) => number): Hourly => new Map(Array.from({ length: 7 * 24 }, (_, i) => [from + i * H, f(Math.floor(i / 24), i % 24)]));
  // Dear by day, cheap by night: all of the plants run by day.
  const price = line((_, h) => (h >= 6 && h < 22 ? 150 : 60));
  const usual = (h: number) => (h >= 6 && h < 22 ? 10000 : 7000);
  assert.equal(calledFor(line((_, h) => usual(h)), price, from, until), 10000);
  // Two gigawatts and a half less since the last morning, at the same price.
  assert.equal(calledFor(line((d, h) => usual(h) - (d === 6 ? 2500 : 0)), price, from, until), 7500);
  // As little on a last day of storm, when the price paid for no more.
  assert.equal(calledFor(line((d, h) => (d === 6 ? 7500 : usual(h))), line((d, h) => (d < 6 && h >= 6 && h < 22 ? 150 : 60)), from, until), 10000);
});

test('the price from which plants run is read from what they made at each price', () => {
  const from = T('2026-12-07T00:00Z');
  const until = from + 7 * DAY;
  const price: Hourly = new Map(Array.from({ length: 7 * 24 }, (_, i) => [from + i * H, 40 + ((i * 37) % 168)]));
  const plants = (pays: number): Hourly => new Map([...price].map(([h, p]) => [h, 4000 + 6000 * PARTS.filter((x) => p >= pays * (1 + WIDE * x)).length / PARTS.length]));
  for (const pays of [80, 120, 140]) assert.equal(paysFrom(plants(pays), price, from, until, 10000, 4000), pays);
  assert.equal(paysFrom(plants(80), price, from, from + DAY, 10000, 4000), null, 'a day is too little');
  assert.equal(paysFrom(plants(80), price, from, until, 4000, 4000), null, 'nothing answers to the price');
});

test('what was built since 2025 stands in the month, and there is less of it before', () => {
  const [then, now] = [readBase(T('2025-07-15T00:00Z')).built, readBase(T('2026-12-15T00:00Z')).built];
  assert.ok(Math.abs(then.solar - 1) < 0.01 && Math.abs(now.solar - 1.22) < 0.01, `${then.solar} ${now.solar}`);
  assert.ok(now.wind_onshore > 1.1 && now.wind_offshore > 1.27);
});

test('one bounded price clears a schedule, including responsive neighbours', () => {
  const abroad:Neighbour[] = [{agreed:4, price:80, cap:8, rise:0.5}];
  const home:Offer={base:-15,prices:[0,80,120],mw:[5,10,5]};
  const a=settle([home],abroad);
  assert.ok(Math.abs(a.price-80)<.5);
  assert.ok(Math.abs(a.trade[0]+a.sent[0])<1e-8);
  assert.equal(sells({...abroad[0],agreed:17},100),8);
  assert.equal(sells(abroad[0],-100),-8);
  assert.deepEqual(settle([home],abroad),a);
  assert.ok(Math.abs(forecast([home],abroad,10).price-a.price)<1e-7);
  assert.throws(()=>settle([{...home,base:-50}],abroad),/Unbalanced auction/);
});

test('the country as it is trades as agreed whatever its plants cost, and a version that changes nothing does too', () => {
  const home: Offer = { base: -15, prices: [0, 80, 120], mw: [5, 10, 5] };
  const own: Neighbour[] = [{ agreed: 2, price: 60, cap: 8, rise: 0.5 }];
  // The exchange finds a price between the neighbour's and what the plants ask for.
  const found = exchange([home], own);
  assert.ok(found > 60 && found < 80, `${found}`);
  const bound = [{ ...own[0], price: found, slack: 100 }];
  const today = settle([home], bound);
  assert.equal(today.trade[0], 2);
  assert.ok(today.price > found, 'the plants that deliver it cost more');
  // The same country, answering to what it paid.
  const again = settle([home], [{ ...own[0], price: today.price }]);
  assert.ok(Math.abs(again.trade[0] - 2) < 1e-6 && Math.abs(again.price - today.price) < 1e-6);
  // With less plant of its own the price goes up and more comes in.
  const less = settle([{ ...home, mw: [5, 6, 5] }], [{ ...own[0], price: today.price }]);
  assert.ok(less.price > today.price && less.trade[0] > 2);
  // Where the plants cannot deliver, the agreed trade gives way before anyone goes without.
  const poor = settle([{ ...home, base: -23 }], bound);
  assert.ok(poor.trade[0] > 2 && poor.price > found + 100 && poor.lacks[0] === 0);
  for (const n of [own, bound]) {
    const curve = forecast([home], n, 6);
    assert.ok(Math.abs(curve.price - settle([home], n).price) < 1e-6);
    assert.ok(curve.buy.every((v, i) => !i || v >= curve.buy[i - 1]));
  }
});

test('a version that lacks power clears at the price limit, and the states that draw share what is missing', () => {
  const abroad:Neighbour[]=[{agreed:4, price:80, cap:8, rise:0.5}];
  const offers:Offer[]=[{base:-30,prices:[50],mw:[10]},{base:-10,prices:[],mw:[]},{base:0,prices:[60],mw:[5]}];
  assert.throws(()=>settle(offers,abroad),/Unbalanced auction/,'the country as it is never lacks power');
  const s=settle(offers,abroad,undefined,true);
  assert.equal(s.price,3000);
  assert.deepEqual(s.trade,[8]);
  // 30 drawn, 13 to be had: 17 missing, two thirds of it in the first state.
  assert.ok(Math.abs(s.sent[0]+26/3)<1e-9 && Math.abs(s.sent[1]+13/3)<1e-9 && s.sent[2]===5);
  assert.ok(Math.abs(s.lacks.reduce((a,v)=>a+v,0)-17)<1e-9 && s.lacks[2]===0 && Math.abs(s.residual)<1e-9);
  // Its stores give all they have first, and nothing changes in an hour with enough.
  const b=store('battery',6,24,.88,24), kept=orders(b,outlook(18,0,()=>({price:100})),.25);
  assert.ok(Math.abs(settle(offers,abroad,[kept,[],[]],true).lacks.reduce((a,v)=>a+v,0)-11)<1e-9);
  assert.ok(Math.abs(b.discharge-6)<1e-9 && b.charge===0);
  const enough:Offer[]=[{base:-15,prices:[0,80,120],mw:[5,10,5]}];
  assert.deepEqual(settle(enough,abroad,undefined,true),settle(enough,abroad));
});

test('inventory sets bids, paid quantities update each fleet exactly once',()=>{
  const b=store('battery',10,30,.88,10), h=store('pumped',10,60,.75,15);
  const ahead=outlook(7,15,()=>({price:110}));
  assert.equal(ahead.reduce((v,p)=>v+p.hours,0),24);
  const bids=orders(b,ahead,.25);
  assert.ok(new Set(bids.filter(x=>x.buy).map(o=>o.price)).size>=4);
  const cap=store('added',10,40,.88,39.9);
  const room=orders(cap,ahead,.25).filter(x=>x.buy).reduce((a,b)=>a+b.mw,0);
  assert.ok(Math.abs(room-.1/(Math.sqrt(.88)*.25))<1e-7);
  const load:Offer={base:4,prices:[],mw:[]};
  const solved=settle([load],[],[bids]);
  assert.ok(Math.abs(b.charge-4)<1e-6 && b.discharge===0);
  assert.ok(Math.abs(solved.residual)<1e-8);
  deliver(b,.25);
  assert.ok(Math.abs(b.soc-10-Math.sqrt(.88))<1e-7);
  assert.equal(h.soc,15);
  const short=settle([{...load,base:-2}],[],[orders(b,ahead,.25)]);
  assert.ok(short.price>solved.price);
  assert.ok(Math.abs(b.discharge-2)<1e-7 && b.charge===0);
  assert.throws(()=>deliver({...h,charge:1,discharge:1},.25));
  assert.throws(()=>deliver({...h,discharge:11},.25));
});

test('future scarcity raises bids, future cheap energy lowers them',()=>{
  const s=store('battery',1,4,.88,2);
  const willing=(p:number)=>Math.max(...orders(s,outlook(3,0,()=>({price:p})),.25).filter(o=>o.buy).map(o=>o.price));
  assert.ok(willing(200)>willing(50));
  const curve=forecast([{base:-20,prices:[5,90,150],mw:[10,15,25]}],[],20);
  assert.ok(curve.sell.every((v,i)=>v<=curve.price && (!i||v<=curve.sell[i-1])));
  assert.ok(curve.buy.every((v,i)=>v>=curve.price && (!i||v>=curve.buy[i-1])));
});

test('a nought of the source is a gap, but a cable may stand still', () => {
  const hours = [0, 1, 2].map((i) => T('2026-12-16T21:00Z') + i * H);
  const file = (gw: Record<string, number[]>) => ({ unix_seconds: hours, countries: [...Object.values(BORDERS).map((b) => b.country), 'Luxembourg'].map((name) => ({ name, data: gw[name] ?? [-1, -1, 0] })) });
  const cross = file({ Switzerland: [0, 0.004, 0], Sweden: [0.4, 0, 0], Poland: [-0.7, -0.6, -0.3] });
  const { by, lacks } = tradeOf(cross, file({ Switzerland: [-1.5, -1.4, -1.3], Austria: [-9, -9, -9] }));
  assert.deepEqual([...by.Switzerland.values()], [-1500, -1400, -1300], 'what flowed, where nothing is told');
  assert.deepEqual([...by.Austria.values()], [-1000, -1000, -9000], 'told hours stay as they are');
  assert.deepEqual([...by.Sweden.values()], [400, 0], 'the cable stood still, then nothing is told yet');
  assert.deepEqual([...by.Poland.values()], [-700, -600, -300]);
  assert.deepEqual([lacks(hours[0]), lacks(hours[1])].map(Math.round), [-1500, -1404]);
  const alone = tradeOf(cross, null).by;
  assert.equal(alone.Switzerland.size, 0);
  assert.deepEqual([...alone.Austria.keys()], hours.slice(0, 2), 'the next day is not there before it is told');
});

test('what was agreed is laid on the hours of the engine, and Denmark is two zones', () => {
  const [from, shift] = [T('2026-12-15T00:00Z'), 364 * DAY];
  // The engine's year by whole hours: enough to see what is laid where.
  const E = { campaignHoursOf: (at: number[], mw: number[]) => { const out = new Float64Array(8760).fill(NaN); at.forEach((t, i) => (out[hourOf2025(t, 0)] = mw[i])); return out; } };
  const DK: Hourly = new Map(Array.from({ length: 30 }, (_, i) => [from + i * H, 900 + i]));
  const laid = agreedTrade(E, { borders: { DK }, prices: { DK1: new Map([[from, 80]]) } }, shift);
  const at = (zone: string, h: number) => laid.get(zone)!.mw[hourOf2025(from, shift) + h];
  assert.deepEqual([at('DK1', 0) + at('DK2', 0), at('DK1', 29) + at('DK2', 29)].map(Math.round), [900, 929]);
  assert.ok(Number.isNaN(at('DK1', 30)), 'nothing is agreed yet');
  assert.ok(at('DK1', 0) > 3 * at('DK2', 0) && laid.get('DK1')!.gw > 3 * laid.get('DK2')!.gw);
  assert.deepEqual([0, 1].map((h) => laid.get('DK1')!.price[hourOf2025(from, shift) + h]), [80, NaN]);
  assert.equal(laid.get('DK2')!.price.length, 0);
  assert.equal(laid.has('FR'), false);
  assert.equal(lastKnown(DK, from + 2 * DAY + 3 * H), 927);
  assert.equal(lastKnown(DK, from - H), 0);
});

test('an hour that nothing is known for yet takes the trade and the price of the day before, moved with the residual load', () => {
  const day = (v: number) => Float64Array.from({ length: 72 }, (_, h) => (h < 24 ? v + h : NaN));
  const [a, b] = [{ mw: day(1000), gw: 0.1, cap: 4000 }, { mw: day(-500), gw: 0.3, cap: 3000 }];
  const more = (by: number) => () => by;
  const never = () => { throw new Error('nobody asks for the weather of an hour that was agreed'); };
  assert.deepEqual(tradeIn(5, [a, b], never), [1005, -495]);
  assert.deepEqual(tradeIn(29, [a, b], more(0)), [1005, -495], 'the same load, wind and sun: the same trade');
  assert.deepEqual(tradeIn(53, [a, b], more(-5000)).map(Math.round), [505, -1995], 'of the last day known, two days before');
  assert.deepEqual(tradeIn(29, [a, { cap: 700 }], more(-5000)).map(Math.round), [505, NaN], 'a border of which nothing is known has its own price');
  assert.deepEqual(tradeIn(29, [a, b], more(-20_000)).map(Math.round), [-995, -3000], 'no more than a border carries');
  // A storm after a calm day: 60 GW more wind. All borders together sold no more than 17.8 GW in any hour of 2025.
  const wide = [1, 2, 3].map((i) => ({ mw: day(1000 * i), gw: 0.14, cap: 9000 }));
  const storm = tradeIn(29, wide, more(-60_000));
  assert.ok(Math.abs(storm.reduce((x, y) => x + y, 0) + 17_800) < 1, `${storm}`);
  assert.ok(storm.every((mw, i) => mw > -9000 && mw < 1000 * i), 'each gives way in part');
  const paid = { price: day(100), eur: 2 };
  assert.equal(priceIn(5, paid, 105, never), 105);
  assert.equal(priceIn(29, paid, 105, more(-20_000)), 65, '20 GW more wind at 2 EUR each');
  assert.equal(priceIn(29, paid, 105, more(-60_000)), 0, 'wind alone does not take a price below nought');
  assert.equal(priceIn(29, paid, -30, more(-60_000)), -30, 'where it was below, it stays');
  assert.equal(priceIn(29, {}, 80, never), 80, 'a neighbour without prices keeps its own');
});

test('wind that found no buyer stays at home, whatever the published price', () => {
  // 10 GW of wind over a load of 4, on a day that is agreed to bring in 3 more: 9 are left over.
  const offer: Offer = { base: -4, prices: [0], mw: [10] };
  const given: { mw: number; price: number }[] = [];
  const engine = { storage: [], clock: 0, offer: () => offer, schedule: (mw: number, price: number) => given.push({ mw, price }) };
  const market = { regionCount: 1, neighbourDefs: [{ id: 'FR', basePrice: 80 }], branches: [{ a: 0, b: 1, capMW: 10, kind: 'ac' }], borderCapMW: () => 10, neighbourPrice: () => 90, net: {} as { clear: (bids: object[]) => void } };
  const co = { clock: 0, market, regions: [{ engine }], redispatcher: { plan() {} }, clearing: { price: 0, trade: [0] } };
  const agreed = new Map([['FR', { mw: new Float64Array(8760).fill(3), price: [], gw: 0, eur: 0 }]]);
  nationalMarket(co, 1, agreed, { vreOf: null });
  const told = () => {
    market.net.clear([{ curve: offer }]);
    engine.schedule(0, co.clearing.price);
    return given.at(-1)!.price;
  };
  assert.ok(told() < 0, 'under the bid of the wind: the state sends none of it out');
  assert.ok(co.clearing.price > 50 && co.clearing.trade[0] === 3, 'though the neighbours would pay for it');
  // With a load that takes all of the wind, what the forecast missed may leave.
  offer.base = -40;
  offer.prices = [0, 60];
  offer.mw = [10, 40];
  assert.ok(told() > 0);
});

test('stores fill in the cheap hours of their own day and run in the dear ones', () => {
  const price = (h: number) => (h % 24 < 12 ? 60 : 160);
  assert.deepEqual(dayPrices(price, 12), { cheap: 60, dear: 160 });
  const flat = dayPrices(() => 100, 12);
  assert.ok(flat.dear > 125, 'a day without a gap pays for nothing');
});

test('a day runs from midnight to midnight in Germany, and the clocks change its length', () => {
  assert.equal(midnight('2026-12-15'), T('2026-12-14T23:00Z'));
  assert.equal(midnight('2027-07-01'), T('2027-06-30T22:00Z'));
  const days = (since: string, until: string) => daysIn(T(since), T(until)).map((d) => [d.date, d.hours]);
  assert.deepEqual(days('2026-10-24T00:00Z', '2026-10-27T00:00Z'), [['2026-10-25', 25], ['2026-10-26', 24]]);
  assert.deepEqual(days('2027-03-27T12:00Z', '2027-03-29T22:00Z'), [['2027-03-28', 23], ['2027-03-29', 24]]);
});

test('a finished day is put together from two days UTC, and waits for its last hour', () => {
  const [day] = daysIn(T('2026-12-14T23:00Z'), T('2026-12-15T23:00Z'));
  const hours = Array.from({ length: 24 }, (_, i) => day.from + i * H);
  const flat = (mw: Record<string, number>) => Object.fromEntries(SERIES.map((k) => [k, mw[k] ?? 0])) as Record<SeriesKey, number>;
  const [real, model] = [flat({ load: 50_000, net: -10_000, lignite: 10_000, gas: 5000, price: 80.26 }), flat({ load: 52_000, net: -8000, lignite: 9000, gas: 5000, price: 90 })];
  const measured = (known: number[]) => ({ series: Object.fromEntries(SERIES.map((k) => [k, new Map(known.map((h) => [h, real[k]]))])) as Record<SeriesKey, Hourly>, borders: { DK: new Map(known.map((h): [number, number] => [h, -1000])) } });
  const kept = (d: number): Kept => ({
    gridVersion: d === T('2026-12-15T00:00Z') ? 'new' : 'old',
    series: Object.fromEntries(SERIES.map((k) => [k, new Array(24).fill(model[k])])) as Kept['series'],
    borders: { DK: new Array(24).fill(-900) },
    held: { Nordfriesland: new Array(24).fill(d === T('2026-12-15T00:00Z') ? 100 : 1000), Aurich: new Array(24).fill(10) },
  });
  const night = T('2026-12-16T01:00Z');
  const r = recordOf(day, measured(hours), kept, night)!;
  assert.deepEqual([r.date, r.from, r.hours, r.gridVersion], ['2026-12-15', '2026-12-14T23:00:00Z', 24, 'new']);
  assert.deepEqual([r.series.load.score!.hours, r.series.load.score!.mae, r.series.price.measured[0]], [24, 2000, 80.3]);
  assert.deepEqual(r.borders, { DK: [-24_000, -21_600] });
  assert.deepEqual([r.held[0], r.held[1], r.heldMost], [1010, 110, [['Nordfriesland', 3300], ['Aurich', 240]]]);
  const grams = (lignite: number) => Math.round((lignite * 1119 + 5000 * 394) / 60_000);
  assert.deepEqual([r.co2.measured, r.co2.model, r.co2.hourly.length, r.co2.hourly[7]], [grams(10_000), grams(9000), 24, grams(10_000)]);

  const alone = recordOf(day, measured(hours), () => null, night)!;
  assert.deepEqual([alone.gridVersion, alone.series.load.score, alone.series.load.model[5], alone.held[5], alone.borders.DK[1], alone.co2.model], [null, null, null, null, null, null]);
  assert.equal(recordOf(day, measured(hours.slice(0, -1)), kept, night), null, 'the last hour is not there yet');
  assert.equal(recordOf(day, measured(hours.slice(0, -1)), kept, night + DAY)!.series.load.measured[23], null, 'a day later nobody will send it');
  assert.equal(recordOf(day, measured(hours.slice(0, 12)), kept, night + DAY), null);
});

test('every municipality has people, plant of a likely size, and its middle inside its outline', () => {
  const [table, outlines] = placesFiles(fileURLToPath(new URL('..', import.meta.url)), '')!;
  const sum = (i: number) => table.rows.reduce((a, r) => a + (r[i] as number), 0);
  assert.ok(table.rows.length > 10_000 && table.rows.length < 11_500, `${table.rows.length}`);
  assert.ok(sum(4) > 82e6 && sum(4) < 86e6, `${sum(4)} people`);
  assert.ok(sum(6) > 95_000 && sum(6) < 160_000, `${sum(6)} MW of solar`);
  assert.ok(sum(7) > 60_000 && sum(7) < 100_000, `${sum(7)} MW of wind`);
  assert.equal(new Set(table.rows.map((r) => r[0])).size, table.rows.length);
  const shapes = [...readOutlines(outlines)];
  assert.equal(shapes.length, table.rows.length);
  let outside = 0;
  shapes.forEach((rings, i) => {
    const [, name, lon, lat] = table.rows[i];
    assert.ok(rings.length, name);
    if (!rings.some((r) => inside([r], lon, lat))) outside++;
  });
  assert.ok(outside < 100, `${outside} middles outside`);
});

test('every plant has its district, and what stands in the states adds up to the country', () => {
  const root = fileURLToPath(new URL('..', import.meta.url));
  const districts = readDistricts(root);
  assert.equal(districts.rows.length, 400);
  const codes = districts.rows.flatMap((d) => d[4]);
  assert.equal(new Set(codes).size, codes.length, 'a code belongs to one district');
  const of = (name: string) => districts.rows[districts.plants[base.plants.find((p) => p.name === name)!.id]][1];
  assert.deepEqual([of('Grosskraftwerk Mannheim'), of('Boxberg')], ['Mannheim', 'Görlitz']);
  const at = base.windPlaces.findIndex((p) => p[0] === 'Reußenköge');
  assert.equal(districts.rows[districts.windPlaces[at]][1], 'Nordfriesland');
  const states = Object.values(installedByState(root, base));
  const sum = (k: 'wind' | 'solar' | 'gas' | 'lignite') => states.reduce((a, s) => a + (s[k] ?? 0), 0);
  assert.equal(states.length, 16);
  assert.ok(Math.abs(sum('gas') - base.installed.gas) < 20 && Math.abs(sum('lignite') - base.installed.lignite) < 20);
  assert.ok(sum('wind') > 70_000 && sum('solar') > 95_000);
  const parks = base.plants.filter((p) => p.fuel === 'solar').map((p): [number, number] => [districts.plants[p.id], p.mw]);
  const roofs = smallSolar(root, districts.rows, parks).reduce((a, v) => a + v, 0);
  assert.ok(Math.abs(roofs + parks.reduce((a, p) => a + p[1], 0) - sum('solar')) < sum('solar') * 0.01, 'roofs and parks together are all solar');
  assert.deepEqual([landsIn({ lon: 13.2, lat: 55 }), landsIn({ lon: 7.7, lat: 54.5 }), landsIn({ lon: 6.3, lat: 54.4 })], ['DE-MV', 'DE-SH', 'DE-NI']);
});

test('nobody makes less and more in one plan: what only goes through a place is written from end to end', () => {
  const net = (list: { from: string; to: string; mw: number }[]) => {
    const sum: Record<string, number> = {};
    for (const { from, to, mw } of list) {
      sum[from] = (sum[from] ?? 0) - mw;
      sum[to] = (sum[to] ?? 0) + mw;
    }
    return Object.fromEntries(Object.entries(sum).filter(([, mw]) => Math.abs(mw) > 1e-6).sort(([a], [b]) => a.localeCompare(b)).map(([k, mw]) => [k, Math.round(mw * 1e6) / 1e6]));
  };
  // A farm makes less for a plant, which makes less for two others: the plant keeps 100 of 1,000 MW.
  const chain = [{ from: 'farm', to: 'plant', mw: 1000 }, { from: 'plant', to: 'south', mw: 600 }, { from: 'plant', to: 'border', mw: 300 }];
  assert.deepEqual(joined(chain), [{ from: 'farm', to: 'south', mw: 600 }, { from: 'farm', to: 'border', mw: 300 }, { from: 'farm', to: 'plant', mw: 100 }]);
  assert.deepEqual(joined([{ from: 'a', to: 'b', mw: 5 }, { from: 'b', to: 'a', mw: 5 }]), [], 'there and back is nothing');
  // Any number of rounds: everybody ends with what they had, and on one side only.
  let seed = 7;
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  for (let round = 0; round < 50; round++) {
    const list = Array.from({ length: 30 }, () => ({ from: `p${Math.floor(random() * 9)}`, to: `p${Math.floor(random() * 9)}`, mw: Math.ceil(random() * 100) }));
    const out = joined(list);
    assert.deepEqual(net(out), net(list));
    const less = new Set(out.map((s) => s.from));
    assert.ok(out.every((s) => s.mw > 0 && !less.has(s.to)), 'on one side only');
  }
});

test('what a state holds back is shared out whole: first as the lines ask, the rest by what is left', () => {
  const close = (a: number[], b: number[]) => a.forEach((v, i) => assert.ok(Math.abs(v - b[i]) < 1e-9, `${a} against ${b}`));
  close(share(100, [60, 0, 40], [200, 50, 80]), [60, 0, 40]);
  close(share(50, [60, 0, 40], [200, 50, 80]), [30, 0, 20]);
  close(share(130, [60, 0, 0], [100, 60, 0]), [88, 42, 0]);
  close(share(0, [0, 0], [0, 0]), [0, 0]);
  assert.throws(() => share(10, [0, 0], [0, 0]), /Cannot curtail/);
});

test('a stale plan never assigns more wind or sun than is available now', () => {
  // The cut shrank. The first district ran out, the second has an unfilled request.
  assert.deepEqual(share(50, [90, 60, 0], [10, 90, 100]), [10, 40, 0]);
  // The cut grew. Use remaining headroom without assigning power to a dark district.
  assert.deepEqual(share(90, [50, 0, 0, 0], [10, 60, 40, 0]), [10, 48, 32, 0]);
  assert.deepEqual(share(20, [80, 20], [30, 70]), [16, 4]);
  assert.deepEqual(share(12, [12, 0], [0, 12]), [0, 12]);
  // The cut comes from subtracting two much larger supply readings.
  assert.equal(share(3.729281673039253, [3.7292816730390324, 0], [2400, 400])[1], 0);
  assert.throws(() => share(12, [12, 0], [2, 9]), /Cannot curtail/);
  assert.throws(() => share(1e-12, [0], [0]), /Cannot curtail/);
  assert.throws(() => share(1, [1], [NaN]), /Invalid/);
  for (const a of [0, 1, 13, 30]) for (const b of [0, 5, 15, 50]) {
    for (const held of [0, 0.1, 8, 22, 30]) {
      const capacity = [0, 10, 20];
      const cuts = share(held, [20, a, b], capacity);
      assert.ok(cuts.every((v, i) => v >= 0 && v <= capacity[i]));
      assert.ok(Math.abs(cuts.reduce((x, v) => x + v, 0) - held) < 1e-9);
    }
  }
});

test('district shares use pre-dispatch potential over the full hour, including uncurtailed quarters', () => {
  const co = {
    redispatcher: { plan() {}, column() {} },
    zones: { vreShares: () => ({ ids: ['W', 'S'], wind: [1, 0], pv: [0, 1] }) },
    regions: [{ def: { id: 'state' }, k: 1, engine: {}, last: { curtailed: 10 } }],
  };
  const districts: District[] = [['W', 'Wind', 0, 0, ['W']], ['S', 'Sun', 0, 0, ['S']]];
  const watch = new ReliefWatch(co, 1, [], districts, () => ({ onshore: 10, offshore: 0, pv: 0, rooftop: 0 }));
  watch.step(0); // Nothing was generated. There was still wind, and no sun.
  co.regions[0].last.curtailed = 0;
  for (let quarter = 1; quarter < 4; quarter++) watch.step(0);
  const out = watch.pack(1, []);
  assert.equal(out.places[out.held[0][0]][0], 'W');
  assert.deepEqual(out.held[0].slice(1), [2.5, 25]);
  co.regions[0].last.curtailed = 0.25;
  watch.step(1);
  assert.deepEqual(watch.pack(2, []).held[1].slice(1), [0.25, 2.5]);
});

test('a two-hour request follows the changing wind every quarter, including a complete drop', () => {
  const co = {
    redispatcher: {
      plan(_levers: unknown[], _flows: Float64Array, _limit: (id: number) => number) {
        return { delta: Float64Array.of(-12, 0) };
      },
      column() {},
      lines: [],
    },
    zones: { vreShares: () => ({ ids: ['W', 'S'], wind: [1, 0], pv: [0, 1] }) },
    regions: [{ def: { id: 'state' }, k: 1, engine: {}, last: { curtailed: 12 } }],
  };
  const districts: District[] = [['W', 'Wind', 0, 0, ['W']], ['S', 'Sun', 0, 0, ['S']]];
  let wind = 12;
  const watch = new ReliefWatch(co, 1, [], districts, () => ({ onshore: wind, offshore: 0, pv: 12, rooftop: 0 }));
  co.redispatcher.plan([{ key: 'wind:W' }, { key: 'wind:S' }], new Float64Array(), () => 1);
  for (const next of [12, 8, 4, 0]) {
    wind = next;
    watch.step(0);
  }
  // 6 MW on average in each. All the wind and half the available solar.
  const out = watch.pack(1, []);
  assert.deepEqual(out.held[0], [0, 6, 100, 1, 6, 50]);
});

test('two legacy codes for Wartburgkreis contribute to one potential, even if only one cuts', () => {
  const co = {
    redispatcher: {
      plan(_levers: unknown[], _flows: Float64Array, _limit: (id: number) => number) {
        return { delta: Float64Array.of(-9, 0) };
      },
      column() {},
      lines: [],
    },
    zones: { vreShares: () => ({ ids: ['DEG0P', 'DEG0N'], wind: [0.8, 0.2], pv: [0, 1] }) },
    regions: [{ def: { id: 'DE-TH' }, k: 1, engine: {}, last: { curtailed: 9 } }],
  };
  const root = fileURLToPath(new URL('..', import.meta.url));
  const districts = readDistricts(root).rows;
  const watch = new ReliefWatch(co, 1, [], districts, () => ({ onshore: 20, offshore: 0, pv: 20, rooftop: 0 }));
  co.redispatcher.plan([{ key: 'wind:DEG0P' }, { key: 'wind:DEG0N' }], new Float64Array(), () => 1);
  watch.step(0);
  const out = watch.pack(1, []);
  assert.equal(out.places.length, 1);
  assert.equal(out.places[0][0], 'DEG0R');
  assert.deepEqual(out.held, [[0, 9, 22.5]]);
});

test('who steps in for whom follows from the sums and the pairs that were tried', () => {
  const at = (list: { from: number; to: number; mw: number }[], from: number, to: number) => Math.round(list.find((p) => p.from === from && p.to === to)?.mw ?? 0);
  // 0 and 1 make 100 and 50 less, 2 and 3 make 120 and 30 more; 1 was only tried with 2.
  const one = pair([-100, -50, 120, 30], [[0, 2], [1, 2], [0, 3]]);
  assert.deepEqual([at(one, 0, 2), at(one, 0, 3), at(one, 1, 2)], [70, 30, 50]);
  // A pair that was tried and not made: the lever did not change.
  assert.deepEqual(pair([-10, 0, 10], [[1, 2], [0, 2]]).map((p) => [p.from, p.to]), [[0, 2]]);
  assert.deepEqual(pair([0, 0], []), []);
});

test('the load curve is whole and of the country', () => {
  const s = JSON.parse(readFileSync(new URL('../config/load-2025.json', import.meta.url), 'utf8'));
  for (const k of ['working', 'saturday', 'sunday']) {
    assert.equal(s[k].length, 12 * 96);
    assert.ok(s[k].every((v: number) => v > 30000 && v < 90000), k);
  }
});

test('the line loads keep their line, their way and their size', () => {
  const shown = shownLines(base.lines);
  const mw = Float64Array.from(base.lines, (l, i) => (i % 2 ? -0.7 : 0.35) * l.mva);
  mw[shown[0]] = 9 * base.lines[shown[0]].mva;
  const packed = packLoads([new Float64Array(base.lines.length), mw], base.lines);
  const bytes = new Int8Array(new Uint8Array(Buffer.from(packed.load, 'base64')).buffer);
  assert.equal(bytes.length, 2 * shown.length);
  assert.ok(bytes.subarray(0, shown.length).every((v) => v === 0));
  shown.slice(1).forEach((i, k) => assert.equal(bytes[shown.length + k + 1] * packed.step, i % 2 ? -70 : 35));
  assert.equal(bytes[shown.length], 127, 'an impossible flow stays a byte');
  assert.throws(() => packLoads([new Float64Array(base.lines.length).fill(NaN)], base.lines));
});

test('every line but a few is named after what it leads to', () => {
  const ends = lineEnds(base);
  const shown = shownLines(base.lines).map((i) => base.lines[i]);
  const bare = shown.filter((l) => ends.get(l.id)!.ends.some((n, k) => !n && !ends.get(l.id)!.abroad?.[k]));
  // Some end at a junction nothing else meets.
  assert.ok(bare.length < shown.length * 0.04, `${bare.length} without a name`);
  const abroad = new Set(base.stations.filter((s) => s.abroad).map((s) => s.id));
  for (const l of shown) if (abroad.has(l.from)) assert.match(ends.get(l.id)!.abroad![0], /^[A-Z]{2}$/);
});

test('the dataset goes out in the Energy Data Model and a change comes back as a correction', () => {
  const file = JSON.parse(JSON.stringify(toEdm(base))) as EdmElement;
  const say = { reason: 'r', source: 's', date: '2026-12-15' };
  assert.deepEqual(fromEdm(file, base, say), { corrections: [], added: 0 });
  const all: EdmElement[] = [];
  const walk = (e: EdmElement): void => void (all.push(e), e.members?.forEach(walk));
  walk(file);
  assert.equal(new Set(all.map((e) => e.id)).size, all.length, 'every id is its own');
  const of = (ref: string) => all.find((e) => e.extra?.ref === ref)!;
  const gas = base.plants.find((p) => p.fuel === 'gas')!;
  const sun = base.plants.find((p) => p.fuel === 'solar')!;
  of('L3001').capacity = 3580;
  of('L3001').extra!.circuits = 3;
  of(gas.id).extra!.capacity_mw = 123;
  of(sun.id).capacity = 45;
  of(sun.id).extra!.reason = 'own';
  of('S0001').name = 'Elsewhere';
  file.members![1].members!.push({ __type__: 'NodeAsset', id: 'x', name: 'new' });
  const { corrections, added } = fromEdm(file, base, say);
  assert.equal(added, 1);
  assert.deepEqual(Object.fromEntries(corrections.map((c) => [c.target, c.set])), { L3001: { mva: 3580, circuits: 3 }, S0001: { name: 'Elsewhere' }, [gas.id]: { mw: 123 }, [sun.id]: { mw: 45 } });
  assert.equal(corrections.find((c) => c.target === sun.id)!.reason, 'own');
  for (const c of corrections) assert.deepEqual(problemsOf(c, base), []);
});

test('a unit finds its plant by place, source, letter and room', () => {
  const p = (id: string, name: string, fuel: string, mw: number): Plant => ({ id, name, fuel, mw, lon: 10.7, lat: 50.5, state: 'DE-TH' });
  const plants = [p('A', 'PSW Goldisthal PSS A', 'pumped', 263), p('B', 'PSW Goldisthal PSS B', 'pumped', 263), p('G', 'Neurath G', 'lignite', 1060), p('X', 'Somewhere', 'lignite', 900)];
  const site = { name: 'Pumpspeicherkraftwerk Goldisthal', city: 'Goldisthal', coordinates: [50.5, 10.7] as [number, number] };
  const unit = (name: string, resource: string, power: number) => plantOf(site, { name, resource, power }, plants, new Map())?.id;
  assert.equal(unit('Block B', 'Pumpspeicher', 263), 'B');
  assert.equal(unit('Neurath G', 'Braunkohle', 1060), 'G');
  assert.equal(unit('Block 1', 'Erdgas', 400), undefined);
  assert.equal(plantOf({ ...site, coordinates: [51.5, 10.7] }, { name: 'Block B', resource: 'Pumpspeicher', power: 263 }, plants, new Map()), null);
  assert.equal(unit('Somewhere 1', 'Braunkohle', 450), 'X');
  assert.equal(plantOf(site, { name: 'Somewhere 2', resource: 'Braunkohle', power: 450 }, plants, new Map([['X', 900]])), null, 'a full plant takes no more');
});

test('a line at another voltage joins the stations of that voltage', () => {
  const set = { kv: 380, from: 'S0575', to: 'S0528', circuits: 2, mva: 3396, xpu: 0.0004 };
  const d = correct(base, [fix({ target: 'L3002', set })]);
  const l = d.lines.find((x) => x.id === 'L3002')!;
  assert.deepEqual([l.kv, l.from, l.to], [380, 'S0575', 'S0528']);
  for (const part of [{ kv: 380 }, { from: 'S0575', to: 'S0528' }, { ...set, to: 'S0007' }, { ...set, to: 'S0575' }, { ...set, kv: 220 }]) assert.ok(problemsOf(fix({ target: 'L3002', set: part as Correction['set'] }), base).length, JSON.stringify(part));
});

test('wrong corrections are refused', () => {
  assert.deepEqual(problemsOf(fix({}), base), []);
  for (const x of [{ target: 'L9999' }, { target: 'X1' }, { set: {} }, { set: { mva: -5 } }, { set: { mva: '2000' } }, { set: { from: 'S0003' } }, { set: { constructor: 1 } }, { reason: ' ' }, { source: '' }, { date: 'today' }, { set: { circuits: 1.5 } }])
    assert.ok(problemsOf(fix(x as Partial<Correction>), base).length, JSON.stringify(x));
  assert.throws(() => correct(base, [fix({ target: 'L9999' })]));
});

test('an hour with missing quarters is left out', () => {
  const at = [0, 900, 1800, 2700, 3600, 4500].map((s) => s + T('2026-12-15T00:00Z'));
  assert.deepEqual([...hourly(at, [1, 2, 3, 4, 5, 6])], [[T('2026-12-15T00:00Z'), 2.5]]);
  assert.equal(hourly(at, [1, null, 3, 4, 5, 6]).size, 0);
});

test('a score counts only hours both sides hold', () => {
  const s = score(new Map([[0, 10], [H, 20], [2 * H, 30]]), new Map([[0, 12], [H, 18]]))!;
  assert.deepEqual([s.hours, s.bias, s.mae], [2, 0, 2]);
  assert.equal(score(new Map([[0, 1]]), new Map()), null);
});

test('the wind map keeps order past both its ends', () => {
  const m = { obs: [1, 2, 3, 4, 5, 6], era: [2, 4, 5, 7, 9, 10] };
  const v = [0, 0.5, 1, 1.5, 3.2, 6, 9, 20].map((x) => mapWind(m, x));
  assert.equal(v[0], 0);
  for (let i = 1; i < v.length; i++) assert.ok(v[i] > v[i - 1]);
});

test('the wind at 100 m is brought down at noon more than at night, and a still hour in a windy night is no calm', () => {
  const { daily, stations } = JSON.parse(readFileSync(new URL('../config/wind.json', import.meta.url), 'utf8')) as WindConfig;
  assert.equal(daily.shares.length, daily.means.length);
  for (const place of daily.shares) {
    assert.equal(place.length, 12);
    for (const month of place) {
      assert.equal(month.length, 12);
      for (const three of month) {
        const sum = three.reduce((x, y) => x + y, 0);
        assert.ok(three.length === 3 && three.every((x) => x > -0.5 && x < 1.5) && sum > 0.5 && sum < 1.5);
      }
    }
  }
  assert.ok(stations.every((x) => x.mean > 0.5 && x.mean < 14));
  const at = (time: string, wind: Three, mean = 3) => windAloft(daily, T(time), wind, mean);
  const same = (v: number): Three => [v, v, v];
  assert.ok(at('2026-12-15T12:00Z', same(8)) < at('2026-12-15T02:00Z', same(8)) - 0.4);
  assert.ok(at('2026-07-15T12:00Z', same(8)) < at('2026-12-15T12:00Z', same(8)));
  assert.ok(at('2026-12-15T12:00Z', same(10), 7) > at('2026-12-15T12:00Z', same(10), 2.5) + 0.5, 'at sea the wind hardly knows the hour');
  assert.ok(at('2026-12-15T02:00Z', [1, 6, 6]) > 3 * at('2026-12-15T02:00Z', [1, 1, 1]));
  // Between two hours of the table and between two kinds of places, and never under nought.
  const place = (x: number) => Array.from({ length: 12 }, () => Array.from({ length: 12 }, (_, i): Three => (i === 0 ? [x, 0, 0] : [0, x, 2 * x])));
  const plain = { means: [3, 7], shares: [place(1), place(2)] };
  assert.equal(windAloft(plain, T('2026-01-01T00:00Z'), [5, 0, 0], 3), 5);
  assert.equal(windAloft(plain, T('2026-01-01T01:00Z'), [5, 1, 2], 3), 5);
  assert.equal(windAloft(plain, T('2026-01-01T04:00Z'), [5, 1, 2], 9), 10);
  assert.equal(windAloft(plain, T('2026-01-01T23:00Z'), [4, 1, 1], 3), 3.5);
  assert.equal(windAloft(plain, T('2026-01-01T00:00Z'), [5, 0, 0], 5), 7.5);
  assert.equal(windAloft(plain, T('2026-01-01T00:00Z'), [-1, 0, 0], 5), 0);
});

/** Two days of a field of four cells a degree apart. The usual wind is 8 m/s in the west and 4 in the east. */
function smallField() {
  const cells = 4;
  const wind = () => new Int8Array(24 * cells);
  const slow = () => new Uint8Array(16 * cells);
  return {
    north: 51, west: 9, step: 1, rows: 2, cols: 2, cells, windStep: 2, slowStep: 3,
    u: wind(), v: wind(), temp: new Int8Array(16 * cells), cloud: slow(), sun: new Uint8Array(48 * cells), rain: slow(),
    yearMean: () => Float32Array.from([8, 4, 8, 4]),
    spot: (lon: number, lat: number) => ({ i: [Math.round(51 - lat) * 2 + Math.round(lon - 9)], w: [1] }),
  };
}

test('a place takes from the stations how windy it is, and a station without a record is not heard beside one with it', () => {
  const as = { obs: [1, 2, 3, 4, 5, 6], era: [1, 2, 3, 4, 5, 6] };
  const shares = [0, 1].map(() => Array.from({ length: 12 }, () => Array.from({ length: 12 }, (): Three => [0.5, 0.25, 0.25])));
  const known = { id: 'known', lon: 9, lat: 51, mean: 5, wind: as };
  const cfg: WindConfig = { stations: [known, { id: 'other', lon: 10, lat: 51, mean: 5 }], pooled: as, daily: { means: [3, 7], shares } };
  const run = (from: number, hours: number, winds: Record<string, number>): ForecastRun => {
    const every = (v: number) => new Array<number>(hours).fill(v);
    return { issue: '', from: YEAR_START + from * 3600, stations: Object.entries(winds).map(([id, v]) => ({ id, ff: every(v), dd: every(270), temp: every(0), cloud: every(0), sun: every(0), rain: every(0) })) };
  };
  const field = smallField();
  const sky = new Sky(field as never, cfg);
  const at = (hour: number) => Array.from({ length: 4 }, (_, c) => Math.hypot(field.u[(hour / 2) * 4 + c], field.v[(hour / 2) * 4 + c]) / 2);
  sky.lay([run(0, 48, { known: 4, other: 20 })], 0, 1);
  assert.deepEqual(at(24), [4, 2, 4, 2]);
  sky.lay([run(0, 48, { known: 4, other: 20 })], 0, 1.5);
  assert.deepEqual(at(24), [6, 3, 6, 3]);
  // Alone it is heard, and its wind too goes by what is usual where it stands.
  sky.lay([run(0, 48, { other: 4 })], 0, 1);
  assert.deepEqual(at(24), [8, 4, 8, 4]);
  // The day around the first hours of a run reaches back into the one before it: 6 hours of 8 m/s and 7 of 2.
  sky.lay([run(0, 48, { known: 8 }), run(24, 24, { known: 2 })], 0, 1);
  assert.deepEqual([at(22)[0], at(24)[0], at(46)[0]], [8, 2.5, 2]);
  // Without a run the field is the engine's own again.
  sky.lay([], 0, 1);
  assert.deepEqual(at(24), [0, 0, 0, 0]);
});

test('a week whose days all ask for the same wind is taken at its word, one that is torn between them only in part', () => {
  const week = (by: number[]) => holds(by.map((x, i) => ({ real: (400 + 50 * i) * x, model: 400 + 50 * i })));
  assert.equal(week([1.2]), 0.5);
  assert.ok(week([1.2, 1.2, 1.2, 1.2, 1.2, 1.2, 1.2]) > 0.999);
  assert.ok(week([1.25, 1.1, 1.2, 1.15, 1.2, 1.1, 1.25]) > 0.9);
  const torn = week([1.7, 0.7, 1.5, 0.9, 1.8, 0.7, 1.6]);
  assert.ok(torn > 0.2 && torn < 0.6, `${torn}`);
});

test('the wind factor is the one that meets what was measured', () => {
  let c = { runs: [], shift: 0, windFactor: 1, sunFactor: 1, gas: null };
  const flat = (hours: number, v: number) => new Map(Array.from({ length: hours }, (_, i) => [i * 3600, v]));
  const asked = (hours: number, ahead?: boolean) => {
    const bench = { set: (x: typeof c) => void (c = x), run: () => ({ series: { wind: flat(hours, 10_000 * c.windFactor), solar: flat(hours, 500) } }) };
    return tuneWeather(bench as never, '', c = { ...c, windFactor: 1 }, { series: { wind: flat(hours, 12_000), solar: flat(hours, 1000) } } as never, 0, hours * 3600, ahead);
  };
  const near = (a: number, b: number) => assert.ok(Math.abs(a - b) < 0.006, `${a}, not ${b}`);
  assert.equal(asked(19), null);
  near(asked(168)!.windFactor, 1.2);
  near(asked(24)!.windFactor, 1.1);
  near(asked(24, false)!.windFactor, 1.2);
  assert.ok(asked(24)!.sunFactor < 1.12 && asked(24, false)!.sunFactor > 1.8, 'a dark day is no measure of the sun for the days after it');
});

test('in a storm the turbines on land are never all at full power, and in little wind some make more', () => {
  const row = (kind: string, rated: number) => [0, 0, 1, 1, 1, 100, 0.5, rated, 0, kind];
  const engine = [row('onshore', 10.2), row('offshore', 10.8), row('pv', 0)];
  const country = turbinesOf(engine);
  const made = (rows: unknown[][], wind: number) => rows.filter((w) => w[9] === 'onshore').reduce((a, w) => a + (w[5] as number) * Math.min(1, (wind / (w[7] as number)) ** 3), 0);
  // The most of any hour of 2025 was 73 % of what stood on land, and 76.5 % with what was held back for the grid.
  assert.ok(made(country, 20) > 77 && made(country, 20) < 85, `${made(country, 20)} %`);
  assert.ok(made(country, 10) < 0.75 * made(engine, 10));
  assert.ok(made(country, 5) > made(engine, 5));
  assert.deepEqual(country.slice(-2), engine.slice(-2), 'the farms at sea and the sun are left as they are');
});

test('a hole in a ring is outside', () => {
  const rings = [[0, 0, 10, 0, 10, 10, 0, 10, 0, 0], [4, 4, 6, 4, 6, 6, 4, 6, 4, 4]];
  assert.ok(inside(rings, 2, 2));
  assert.ok(!inside(rings, 5, 5));
});

test('a link takes power off the line that gets full, and no more than it is built for', () => {
  // Two ways from north to south: a line with 900 of 1,000 MW, another nearly empty, and a link beside them that takes half from each.
  const felt = [Float64Array.of(-0.5, -0.5)];
  const [mw] = setLinks([900, 100], [1000, 1000], felt, [2000]);
  assert.ok(Math.abs(900 - 0.5 * mw - 600) < 25, `${mw} MW`);
  assert.deepEqual(setLinks([3000, 100], [1000, 1000], felt, [500]), [500]);
  assert.ok(Math.abs(setLinks([300, 100], [1000, 1000], felt, [2000])[0]) < 1e-9, 'it stands still while there is room');
  assert.ok(setLinks([-900, -100], [1000, 1000], felt, [2000])[0] < 0, 'it carries the other way too');
});


test('a version changes one thing and leaves the country as it is', () => {
  const all = readVersions();
  assert.ok(all.length >= 4);
  for (const v of all) assert.deepEqual(problemsOfVersion(v, base), [], v.id);
  const lines = versionOf(base, all.find((v) => v.lines && !v.set)!);
  assert.deepEqual(lines.lines.slice(0, base.lines.length), base.lines);
  assert.ok(lines.lines.slice(base.lines.length).every((l) => l.hvdc && /^N\d{4}$/.test(l.id)));
  assert.notEqual(lines.version, base.version);
  const calm = versionOf(base, { ...all[0], lines: undefined, set: { wind_onshore: FLEET.wind_onshore, coal: 0 } });
  assert.equal(calm.built.wind_onshore, 1);
  assert.equal(calm.built.solar, base.built.solar);
  assert.deepEqual(calm.scale, { coal: 0 });
  assert.equal('scale' in base, false, 'the country as it is keeps its version');
});

test('new four-hour batteries do not multiply existing storage or gift energy', () => {
  const weights = allocation(['a','b','c'], {a:1,b:2,c:0}, 60000);
  assert.deepEqual(weights, {a:20000,b:40000,c:0});
  assert.throws(()=>allocation(['a','b'], {a:1}, 60000));
  assert.throws(()=>allocation(['a'], {a:0}, 60000));
  const s=store('added',weights.a,weights.a*4,.88);
  assert.equal(s.soc,0);
  assert.equal(s.energy,80000);
  assert.throws(()=>store('battery',5,50,1.5));
  assert.throws(()=>store('battery',5,50,.88,51));
});

test('AC loading uses absolute unrounded flow and excludes transformers and HVDC', () => {
  const line = {...base.lines[0], transformer:false, hvdc:false, mva:100};
  const lines=[line,line,{...line,hvdc:true},{...line,transformer:true},line];
  const flow = Float64Array.of(70,-70.2,98,98,72);
  assert.deepEqual(congested(flow,lines),[1,4]);
  assert.deepEqual(congested(flow,lines,.5),[4]);
  assert.throws(()=>congested(flow.slice(1),lines));
});

test('a wrong version is refused', () => {
  const [good] = readVersions().filter((v) => v.lines && !v.set);
  const wrong = (x: object) => problemsOfVersion({ ...good, ...x }, base).length;
  assert.equal(wrong({}), 0);
  assert.ok(wrong({ id: 'With Spaces' }) && wrong({ name: { en: 'x' } }) && wrong({ sources: ['http://a'] }) && wrong({ lines: undefined }));
  assert.ok(wrong({ set: { nuclear: 1 } }) && wrong({ set: { solar: -1 } }) && wrong({ set: { solar: '9' } }));
  const [line] = good.lines!;
  assert.ok(wrong({ lines: [{ ...line, to: 'S9999' }] }) && wrong({ lines: [{ ...line, mw: 1e6 }] }) && wrong({ lines: [{ ...line, path: [[9, 50], [10, 51]] }] }));
});

/** Three places, each joined to the other two by one line of the same kind. A fourth line, a cable from abroad, ends at the first place. */
function triangle(kv = 380) {
  const lines = [[0, 1], [0, 2], [1, 2]].map(([a, b]) => ({ a, b, kv, circuits: 1, mva: 100, transformer: false }));
  // MW on each line for a MW from a place to the last one.
  const rows = [[1 / 3, -1 / 3, 0], [2 / 3, 1 / 3, 0], [1 / 3, 2 / 3, 0]].map((r) => Float64Array.from(r));
  const grid = {
    lines: [...lines, { a: 0, b: 0, kv: 380, circuits: 1, mva: 100, transformer: false }],
    topology: () => ({ ac: [0, 1, 2], edgeW: [1, 1, 1], star: [0, 1, 2] }),
    lineRow: (k: number) => rows[k],
    sensitivity: (at: { node: number; w: number }[]) => Float64Array.from([0, 1, 2, 3], (k) => (k < 3 ? at.reduce((a, x) => a + x.w * rows[k][x.node], 0) : 0)),
  };
  const lever = (key: string, node: number, up: number, down: number, priceUp = 60, priceDown = 0) => ({ key, weights: () => [{ node, w: 1 }], up, down, priceUp, priceDown });
  return { grid, levers: [lever('wind:A', 0, 0, 200), lever('firm:B', 1, 200, 0)] };
}
const RULES_OF = (most: number, gives: Rules['gives'] = null): Rules => ({ most: () => most, held: [], gives });

test('wind is held back until the grid stands without any one line, and no further', () => {
  const { grid, levers } = triangle();
  // 200 MW from A to B: 133 straight on, 67 by way of C. Without the straight line all of it goes by way of C, which carries 150.
  const flow = Float64Array.from([400 / 3, 200 / 3, -200 / 3, 0]);
  const plan = securePlanner(grid, RULES_OF(150))(levers, flow);
  assert.ok(Math.abs(plan.delta[0] + 50) < 0.5 && Math.abs(plan.delta[1] - 50) < 0.5, `${plan.delta}`);
  assert.ok(Math.abs(flow[0] - 100) < 0.5 && Math.abs(flow[1] - 50) < 0.5);
  assert.deepEqual(plan.swaps.map((s) => [s.from, s.to, Math.round(s.mw)]), [[0, 1, 50]]);
  assert.ok(plan.starts.every(({ full }) => Math.abs(full - 200 / 150) < 1e-6) && plan.starts.length === 3);
  const calm = securePlanner(grid, RULES_OF(200))(levers, Float64Array.from([400 / 3, 200 / 3, -200 / 3, 0]));
  assert.ok(calm.delta.every((v) => v === 0) && !calm.starts.length);
});

test('the file says which lines a cut is for, how full a failure would make them and what helps', () => {
  const { grid, levers } = triangle();
  const co = { redispatcher: { plan: securePlanner(grid, RULES_OF(150)), column() {}, lines: [] }, zones: { vreShares: () => ({ ids: ['A'], wind: [1], pv: [0] }) }, regions: [] };
  const districts: District[] = [['A', 'Here', 0, 0, ['A']], ['B', 'There', 1, 1, ['B']]];
  const watch = new ReliefWatch(co, 1, grid.lines as unknown as Line[], districts, () => ({ onshore: 200, offshore: 0, pv: 0, rooftop: 0 }));
  co.redispatcher.plan(levers, Float64Array.from([400 / 3, 200 / 3, -200 / 3, 0]));
  watch.step(0);
  const [{ lines, swaps }] = watch.pack(1, [0, 1, 2]).plans;
  assert.equal(swaps.length, 1);
  assert.deepEqual(lines.map((l) => [l.line, l.without, l.failing]), [[0, 133, 133], [1, 67, 133], [2, 67, 133]]);
  // In the failure all of it goes one way: the 50 MW moved from one end to the other are 50 less on the line.
  for (const l of lines) assert.ok(Math.abs(l.by.reduce((a, b) => a + b[3], 0) - 50) <= 1, JSON.stringify(l.by));
});

test('a cable that gives way by itself saves wind, and only on the lines it is known for', () => {
  const held = (gives: Rules['gives']) => {
    const { grid, levers } = triangle();
    return -securePlanner(grid, RULES_OF(150, gives))(levers, Float64Array.from([400 / 3, 200 / 3, -200 / 3, -60])).delta[0];
  };
  const none = held(null);
  const all = held({ cable: 3, lines: [0, 1, 2] });
  assert.ok(all < none - 5 && all >= 0, `${none} ${all}`);
  assert.ok(Math.abs(held({ cable: 3, lines: [] }) - none) < 1e-9);
});

test('in cold wind a line carries more than on a hot still day, never less than its rating', () => {
  assert.equal(regional(1, 38), 1);
  assert.ok(regional(1, 30) === 1 && regional(7, 2) === 1.5 && regional(4.5, 12) === 1.35);
  for (let t = -10; t < 40; t += 5) for (let w = 0; w < 8; w++) assert.ok(regional(w, t) >= 1 && regional(w + 1, t) >= regional(w, t) && regional(w, t) >= regional(w, t + 5));
  assert.deepEqual([[9.9, 54.3], [13.4, 53.6], [7, 51.5], [13, 51.8], [8.4, 49.5], [9.2, 48.6], [11.6, 48.1]].map(([lon, lat]) => regionOf(lon, lat)), [1, 2, 3, 4, 5, 7, 9]);
});

test('wind held back counts at the price of its year, which begins in October', () => {
  assert.deepEqual(['2025-09-30', '2025-10-01', '2026-09-30', '2026-12-22', '2029-01-01'].map((d) => countedAt(T(`${d}T12:00Z`))), [325.8, 942.8, 942.8, 798.6, 798.6]);
});

test('a farm at sea feeds in at its substation, and one that is being built by what stands of it', () => {
  const farms = [{ name: 'old', mw: 400, station: 'S0539' }, { name: 'new', mw: 900, station: 'S0539', from: '2026-01-01', full: '2026-04-11' }, { name: 'later', mw: 500, station: 'S2168', from: '2026-06-01', full: '2026-09-01' }];
  const at = (day: string) => seaOf(farms, base.stations, T(`${day}T00:00Z`));
  assert.deepEqual(at('2025-07-01'), [{ district: 'DE942', station: 'S0539', mw: 400 }]);
  assert.deepEqual(at('2026-02-20'), [{ district: 'DE942', station: 'S0539', mw: 850 }], 'half of its hundred days');
  assert.deepEqual(at('2026-12-15'), [{ district: 'DE942', station: 'S0539', mw: 1300 }, { district: 'DE948', station: 'S2168', mw: 500 }]);
  assert.throws(() => seaOf([{ name: 'x', mw: 1, station: 'S9999' }], base.stations, 0), /S9999/);
});

test('Emden hangs on its two circuits of 380 kV: the 220 kV line that they replaced is gone', () => {
  const near = new Set(base.stations.filter((s) => s.district === 'DE942').map((s) => s.id));
  assert.deepEqual([...near].sort(), ['S0539', 'S0568', 'S0569']);
  const out = base.lines.filter((l) => near.has(l.from) !== near.has(l.to));
  assert.deepEqual(out.map((l) => [l.kv, l.circuits]), [[380, 2]]);
  assert.ok(base.lines.some((l) => l.transformer && near.has(l.from) && near.has(l.to)), 'both voltages meet there');
});

test('the places that the rules of the grid name are in the data', () => {
  const { sea, spots } = gridRulesOf(base);
  assert.equal(Object.keys(sea).length, base.sea.length);
  // Each cable lands in the district that its farms are counted in, but for Nordergründe: counted in Friesland, joined in Wilhelmshaven.
  for (const [district, { node }] of Object.entries(sea)) assert.equal(base.stations[node].district, district === 'DE94A' ? 'DE945' : district);
  for (const id of ['L3383', 'L1215', 'L3739', 'L3031', 'L0238', 'L3747']) assert.ok(base.lines.some((l) => l.id === id), id);
  for (const kinds of Object.values(spots)) for (const nodes of Object.values(kinds)) assert.ok(Math.abs(nodes.reduce((a, x) => a + x.w, 0) - 1) < 1e-9);
});
