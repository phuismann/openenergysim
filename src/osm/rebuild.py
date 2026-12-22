"""The 380/220 kV grid from the map's real circuits: each circuit an edge between its own stations, not through every point where lines meet.
What no circuit describes stays as the model had it. usage: rebuild.py <scratch> <model in> <model out>"""
import json, sys, math, glob, collections, os
from shapely.geometry import LineString, Point, Polygon, MultiPoint
from shapely.strtree import STRtree
P, IN, OUT = sys.argv[1:4]; sys.stdout.reconfigure(encoding='utf-8')
O = json.load(open(P + '/osm/power.json', encoding='utf-8')); X = json.load(open(P + '/osm/extra.json', encoding='utf-8')); B = json.load(open(P + '/osm/build.json', encoding='utf-8')); CP = json.load(open(P + '/osm/couplers.json'))
K = math.cos(math.radians(51)); xy = lambda p: (p[0] * 111.32 * K, p[1] * 111.32); km = lambda a, b: math.hypot(a[0] - b[0], a[1] - b[1])
cls = lambda v: 380 if 360 <= v <= 420 else 220 if 200 <= v <= 250 else 110 if 60 <= v <= 150 else 0
volts = lambda s: [cls(int(float(x) / 1000)) for x in (s or '').replace(',', ';').split(';') if x.strip().replace('.', '').isdigit()]
num = lambda s: int(s) if (s or '').strip().isdigit() else None
NW = {'single': 1, 'double': 2, 'triple': 3, 'quad': 4, '1': 1, '2': 2, '3': 3, '4': 4}
BUNDLE = {380: {4: (2580, 1), 3: (2520, 1.06), 2: (2080, 1.3)}, 220: {4: (2580, .86), 3: (2520, .9), 2: (1290, 1), 1: (840, 1.36)}}
BASE = {380: (2580, 17.0e-5), 220: (1290, 62.2e-5)}  # amperes of a circuit, reactance a km
def bundle(t, kv):
    a = [NW.get(x.strip().lower()) for x in (t.get('wires') or '').split(';')]; v = volts(t.get('voltage'))
    if not a or None in a or not v: return None
    if len(a) == 1: return a[0] if len(set(v)) == 1 else None  # one word for several voltages: whose it is, is not said
    if len(a) == len(v): s = {x for x, y in zip(a, v) if y == kv}; return s.pop() if len(s) == 1 else None
    u = sorted(set(v), reverse=True); return a[u.index(kv)] if len(a) == len(u) and kv in u else None
# the model, with the corrections it already has and the circuits the map confirms
sf = json.load(open(IN + '/data/grid/stations.geojson', encoding='utf-8')); lf = json.load(open(IN + '/data/grid/lines.geojson', encoding='utf-8')); fix = {}
for f in sorted(glob.glob(IN + '/data/corrections/2026*.json')): c = json.load(open(f, encoding='utf-8')); fix.setdefault(c['target'], {}).update(c['set'])
for c in B['change']:
    q = fix.setdefault(c['id'], {}); old = next(f['properties'] for f in lf['features'] if f['id'] == c['id']); n0 = q.get('circuits', old['circuits']); k = c['circuits'] / n0
    q.update(circuits=c['circuits'], mva=round(q.get('mva', old['mva']) * k), xpu=q.get('xpu', old['xpu']) / k)
S = {f['id']: f['properties'] | {'at': xy(f['geometry']['coordinates'])} for f in sf['features']}
L = [f['properties'] | {'id': f['id'], 'line': f['geometry']['coordinates']} | fix.get(f['id'], {}) for f in lf['features']]
AC = [l for l in L if not l['hvdc'] and not l['transformer']]
G = {l['id']: LineString([xy(a) for a in l['line']]) for l in AC}
abroad = [(G[l['id']], l) for l in AC if S[l['from']]['abroad'] or S[l['to']]['abroad']]
# substations: outline, voltages
ring = collections.defaultdict(list)
for r in X['rings']: ring[r['id']] += [xy(a) for a in r['at'] if a]
places = []
for s in O['substations']:
    v = set(volts(s['tags'].get('voltage'))) & {380, 220}; pts = ring.get(s['id']) or ([xy(s['at'])] if s.get('at') else [])
    if any(x in (s['tags'].get('name') or '') for x in ('Kabelüber', 'KÜS', 'Kabelend')) or s['tags'].get('substation') == 'transition': continue  # a line goes underground here: no station
    if v and pts: g = MultiPoint(pts).convex_hull; places.append({'g': g.buffer(.08), 'c': (g.centroid.x, g.centroid.y), 'kv': v, 'name': s['tags'].get('name') or '', 'id': s['id']})
# a circuit's own member outlines: power stations and substations without a voltage
known = {p['id'] for p in places}; member = collections.defaultdict(set)
for r in O['circuits']:
    v = volts(r['tags'].get('voltage'))
    if v and v[0] in (380, 220):
        for i in r['ways']: member[i].add(v[0])
for w in X['ways']:
    if w['tags'].get('power') in ('substation', 'plant', 'generator') and 'w%d' % w['id'] not in known:
        pts = [xy(a) for a in w['at'] if a]
        if len(pts) > 2: g = MultiPoint(pts).convex_hull; places.append({'g': g.buffer(.08), 'c': (g.centroid.x, g.centroid.y), 'kv': set(member[w['id']]), 'name': w['tags'].get('name') or '', 'id': 'w%d' % w['id'], 'plant': w['tags']['power'] != 'substation'})
for q in places:
    if 'Kabelüb' in q['name'] or 'KÜS' in q['name']: q['kv'] = set()
ptree = STRtree([p['g'] for p in places])
low = [(xy(s['at']), s) for s in O['substations'] if s.get('at') and not set(volts(s['tags'].get('voltage'))) & {380, 220} and s['tags'].get('substation') != 'transition' and 'Kabelüb' not in (s['tags'].get('name') or '')]; ltree = STRtree([Point(a) for a, _ in low])
def add_low(p, kv):
    b = min(((km(low[j][0], p), j) for j in ltree.query(Point(p).buffer(.6))), default=(99, None))
    if b[0] > .6: return None
    s = low[b[1]][1]; q = next((i for i, x in enumerate(places) if x['id'] == s['id']), None)
    if q is None: places.append({'g': Point(p).buffer(.5), 'c': tuple(p), 'kv': set(), 'name': s['tags'].get('name') or '', 'id': s['id']}); q = len(places) - 1
    places[q]['kv'].add(kv); return q
def place(p, kv, reach):
    q = Point(p); b = min(((places[j]['g'].distance(q), j) for j in ptree.query(q.buffer(max(reach, .01))) if kv in places[j]['kv']), default=(99, None)); return b[1] if b[0] <= reach else None
own = [(i, s) for i, s in S.items() if not s['abroad'] and not s['junction']]
def model_station(p, kv, reach):
    b = min(((km(s['at'], p), i) for i, s in own if (s['kv'] >= 380) == (kv == 380)), default=(99, None)); return b if b[0] <= reach else (99, None)
# a circuit still lists the parts of its way that were taken down
GONE = {w['id'] for w in X['ways'] if 'power' not in w['tags'] and any(k.endswith(':power') and k[:-6] in ('removed', 'razed', 'demolished', 'abandoned', 'was', 'disused') for k in w['tags'])}
# connections that stand on the map but in none of its circuits: voltage, circuits, the ways of one circuit in order, and the name of a new station at the end
MORE = [
    ('Emden Ost - Emden/Borßum', 220, 2, [1358528224, 1282434797, 49273372, 49260381], None),
    ('Conneforde - Garrel/Ost', 380, 2, [1358664258, 1257345901, 1453529114, 1453928794, 1453928796, 1366193867], 'Garrel/Ost'),
]
W = {w['id']: w for w in O['lines']}
for w in X['ways']:
    if w['tags'].get('power') not in ('substation', 'plant', 'generator', 'planned', 'construction') and w['nodes'][0] != w['nodes'][-1]: W.setdefault(w['id'], w)
# a circuit tagged with six cables stands for two only where the pylons have room for two
on_way = collections.defaultdict(set); MULT = {}
for r in O['circuits']:
    v = volts(r['tags'].get('voltage'))
    if v and v[0]: 
        for i in set(r['ways']): on_way[i].add((r['id'], v[0]))
def pylon(q):
    c, k = num(q.get('circuits')), num(q.get('cables')); return None if c and k and k != 3 * c else c or (k // 3 if k and k % 3 == 0 else None)
for r in O['circuits']:
    if num(r['tags'].get('circuits')) != 2 and num(r['tags'].get('cables')) != 6: continue
    yes = no = 0
    for i in set(r['ways']):
        w = W.get(i); n = pylon(w['tags']) if w and w['tags'].get('voltage') else None
        if n: 
            if n > len(on_way[i]): yes += 1
            else: no += 1
    if yes > no: MULT[r['id']] = 2
print('circuits that stand for two', len(MULT))
FAIL = []; new_at, stations_new, edges, used, skipped = {}, {}, [], collections.defaultdict(set), collections.Counter()
node_of_place = {}
def node(key, kv, pos=None):
    """The model's station for a place of the map, or a new one."""
    if key[0] == 'S': return key[1]
    if key[0] == 'P':
        k = (key[1], kv)
        if k not in node_of_place:
            q = places[key[1]]; d, i = model_station(q['c'], kv, 2.0)
            if i is None:
                i = 'S%04d' % (2000 + len(stations_new)); stations_new[i] = {'name': q['name'], 'kv': kv, 'at': q['c'], 'junction': False}
            node_of_place[k] = i
            if 'hasenschieber' in q['name']: (stations_new.get(i) or S[i])['junction'] = True
        return node_of_place[k]
    if key not in new_at:
        i = 'S%04d' % (2000 + len(stations_new)); stations_new[i] = {'name': '', 'kv': kv, 'at': pos, 'junction': True}; new_at[key] = i
    return new_at[key]
for r in O['circuits']:
    t = r['tags']; v = volts(t.get('voltage'))
    if not v or v[0] not in (380, 220): continue
    kv = v[0]
    if 'in Bau' in (t.get('name') or '') or 'planned' in t or 'construction' in t: skipped['being built'] += 1; continue
    if t.get('frequency') in ('0', '16.7') or 'ltranet' in (t.get('name') or ''): skipped['direct current'] += 1; continue
    mult = MULT.get(r['id'], 1)
    ws = [W[i] for i in dict.fromkeys(r['ways']) if i in W and sum(a is not None for a in W[i]['at']) > 1]
    if not ws: skipped['no ways'] += 1; continue
    ends = {n for w in ws for n in (w['nodes'][0], w['nodes'][-1])}; seg = []; pos = {}
    for w in ws:
        cut = 0
        for i in range(1, len(w['nodes'])):
            if i == len(w['nodes']) - 1 or w['nodes'][i] in ends:
                pts = [xy(a) for a in w['at'][cut:i + 1] if a]
                if len(pts) > 1: seg.append((w['nodes'][cut], w['nodes'][i], pts, w)); pos[w['nodes'][cut]] = pts[0]; pos[w['nodes'][i]] = pts[-1]
                cut = i
    up = {n: n for n in pos}
    def find(a):
        while up[a] != a: up[a] = up[up[a]]; a = up[a]
        return a
    deg = collections.Counter(n for s in seg for n in s[:2]); key = {}
    for n, p in pos.items():
        j = place(p, kv, 0) if deg[n] > 1 else place(p, kv, 1.2)
        if j is not None: key[n] = ('P', j)
    loose = [n for n in pos if deg[n] == 1 and n not in key]
    for i, a in enumerate(loose):
        for b in loose[:i]:
            if km(pos[a], pos[b]) < .6: up[find(a)] = find(b)
    far = {}
    for n in loose:
        if sum(find(m) == find(n) for m in loose) > 1: continue
        d, i = model_station(pos[n], kv, 2.5)
        if i: key[n] = ('S', i); continue
        q_ = Point(pos[n]); near_ = min(((places[j]['g'].distance(q_), j) for j in ptree.query(q_.buffer(.5)) if j < len(places)), default=(99, None))
        if near_[0] < .5 and 'Kabelüb' not in places[near_[1]]['name']: places[near_[1]]['kv'].add(kv); key[n] = ('P', near_[1]); continue
        j = add_low(pos[n], kv)
        if j is not None: key[n] = ('P', j); continue
        j = place(pos[n], kv, 4) if kv == 220 or mult else None
        if j is not None and len(loose) <= 3: key[n] = ('P', j); continue
        q = Point(pos[n]); b = min(((g.distance(q), k) for k, (g, l) in enumerate(abroad) if (l['kv'] >= 380) == (kv == 380)), default=(99, 0))
        if b[0] < 1.5:
            g, l = abroad[b[1]]; end = l['from'] if S[l['from']]['abroad'] else l['to']; at = g.project(q); rest = at if end == l['from'] else g.length - at
            if rest < .75 * g.length + 5: key[n] = ('S', end); far[n] = rest
    # stations of the same place are one; then the graph is drawn together
    K_ = lambda n: next((key[m] for m in (n,) if m in key), ('n', find(n)))
    E = []
    for a, b, pts, w in seg:
        ka, kb = K_(a), K_(b); ln = LineString(pts).length + far.get(a, 0) + far.get(b, 0)
        if ka != kb: E.append([ka, kb, ln, [(w, LineString(pts).length)], pts])
    total = sum(e[2] for e in E); lost = 0
    while True:
        d = collections.defaultdict(list)
        for e in E: d[e[0]].append(e); d[e[1]].append(e)
        n = next((n for n in d if n[0] == 'n' and len(d[n]) == 1), None)
        if n: lost += d[n][0][2]; E.remove(d[n][0]); continue
        n = next((n for n in d if n[0] == 'n' and len(d[n]) == 2 and d[n][0] is not d[n][1]), None)
        if not n: break
        e, f = d[n]; E.remove(e); E.remove(f)
        p = e[4] if e[1] == n else e[4][::-1]; q = f[4] if f[0] == n else f[4][::-1]; a = e[0] if e[1] == n else e[1]; b = f[1] if f[0] == n else f[0]
        if a != b: E.append([a, b, e[2] + f[2], e[3] + f[3], p + q])
    if not E or lost > .35 * total:
        FAIL.append((round(total or sum(LineString(s[2]).length for s in seg)), kv, t.get('name') or t.get('ref') or '', t.get('from'), t.get('to'), r['id'], [(round(pos[n][0] / 111.32 / K, 2), round(pos[n][1] / 111.32, 2), 'has station' if n in key else 'none') for n in pos if deg[n] == 1][:6]))
        skipped['ends not found'] += 1; skipped['km of these'] += round(sum(LineString(s[2]).length for s in seg)); continue
    for a, b, ln, parts, pts in E:
        A, Z = node(a, kv, None if a[0] != 'n' else pos.get(a[1])), node(b, kv, None if b[0] != 'n' else pos.get(b[1]))
        if A == Z: continue
        x = y = 0; share = collections.Counter(); under = 0; said = NW.get((t.get('wires') or '').strip().lower())
        gone = sum(l for w, l in parts if w['id'] in GONE) > .5 * sum(l for _, l in parts)  # a short gap is a detour that the circuit does not list yet
        if gone: skipped['taken down'] += 1; skipped['km of lines taken down'] += round(ln)
        for w, l in parts:
            u = bundle(w['tags'], kv) or said; c = BUNDLE[kv].get(u) if u else None
            if c: x += l * c[1]; y += l; share[c[0]] += l
            if w['tags'].get('power') == 'cable' or w['tags'].get('location') in ('underground', 'underwater'): under += l
            used[w['id']].add(r['id'])
        edges.append({'from': A, 'to': Z, 'kv': kv, 'n': mult, 'km': max(.1, ln), 'x': (x / y if y else 1), 'amps': min([a for a, l in share.items() if l >= min(1, .5 * y) and l >= .05 * y] or [BASE[kv][0]]), 'sure': y / max(.01, sum(l for _, l in parts)), 'pts': pts, 'cable': under > .5 * ln, 'gone': gone, 'rel': r['id'], 'name': t.get('name') or t.get('ref') or ''})
numbered = edges; edges = [e for e in edges if not e['gone']]
for name, kv, n, ways, new in MORE:
    pts = []
    for i in ways:
        p = [xy(a) for a in W[i]['at'] if a]
        if not pts: q = [xy(a) for a in W[ways[1]]['at'] if a]; p = p if min(km(p[-1], q[0]), km(p[-1], q[-1])) < min(km(p[0], q[0]), km(p[0], q[-1])) else p[::-1]
        elif km(p[-1], pts[-1]) < km(p[0], pts[-1]): p = p[::-1]
        pts += p
    A = model_station(pts[0], kv, 2.0)[1]; Z = None if new else min((km(s['at'], pts[-1]), i) for i, s in own if (s['kv'] >= 380) == (kv == 380) and i != A)[1]
    if new: Z = 'S%04d' % (2000 + len(stations_new)); stations_new[Z] = {'name': new, 'kv': kv, 'at': pts[-1], 'junction': False}
    e = {'from': A, 'to': Z, 'kv': kv, 'n': n, 'km': LineString(pts).length, 'x': 1, 'amps': BASE[kv][0], 'sure': 0, 'pts': pts, 'cable': False, 'gone': False, 'rel': ways[0], 'name': name}
    edges.append(e); numbered.append(e); print('without a circuit on the map:', name, A, Z, round(e['km'], 1), 'km')
circuits_on = {i: sum(1 for _ in v) for i, v in used.items()}
# which of the model's lines are described
by = collections.defaultdict(list)
for i, rs in used.items():
    w = W[i]; p = [xy(a) for a in w['at'] if a]
    for r in rs: by[r].append(LineString(p))
kv_rel = {e['rel']: (e['kv'], e['n']) for e in numbered}
rg, rm = [], []
for r, gs in by.items():
    for g in gs: rg.append(g); rm.append(r)
rt = STRtree(rg); mg = [G[l['id']] for l in AC]; mt = STRtree(mg); keep = []; cover = collections.Counter()
for l in AC:
    kv = 380 if l['kv'] >= 380 else 220; g = G[l['id']]; miss = []
    for q in ([.5] if g.length < .6 else [.12, .3, .5, .7, .88]):
        p = g.interpolate(q, normalized=True); z = p.buffer(.25)
        have = sum(kv_rel[r][1] for r in {rm[j] for j in rt.query(z) if rg[j].distance(p) < .25} if kv_rel[r][0] == kv)
        n = sum(AC[j]['circuits'] for j in mt.query(z) if mg[j].distance(p) < .25 and (AC[j]['kv'] >= 380) == (kv == 380))
        miss.append(max(0, n - have) * l['circuits'] / n)
    left = min(l['circuits'], round(sorted(miss)[len(miss) // 2])); cover['circuit km'] += l['circuits'] * l['km']; cover['left'] += left * l['km']
    if left: keep.append(l | {'circuits': left, 'mva': round(l['mva'] * left / l['circuits']), 'xpu': l['xpu'] * l['circuits'] / left, 'left': True})
# what now ends nowhere goes
ends = lambda E, k: collections.Counter(n for e in E + k for n in (e['from'], e['to']))
hv = [l for l in L if l['hvdc']]; tr = [l | {'mva': CP[l['id']][1], 'xpu': 13 / CP[l['id']][1]} for l in L if l['transformer'] and CP.get(l['id'], [0])[0]]
T = json.load(open(P + '/osm/trafo.json', encoding='utf-8')); nodes = {i: s for i, s in list(S.items()) + list(stations_new.items()) if not s['junction'] and not s.get('abroad')}; busy = {n for e in edges + keep for n in (e['from'], e['to'])}
real = collections.Counter(); lone = 0
for q in T:
    if q['tags'].get('power') != 'transformer' or not q['at'] or q['odd']: continue
    v = {x for k, y in q['tags'].items() if k.startswith('voltage') for x in volts(y)}
    if not {380, 220} <= v: continue
    p = xy(q['at']); pair = []
    for kv in (380, 220): pair.append(min(((km(s['at'], p), i) for i, s in nodes.items() if i in busy and (s['kv'] >= 380) == (kv == 380)), default=(99, None)))
    if max(x[0] for x in pair) < 2.5: real[pair[0][1], pair[1][1]] += 1
    else: lone += 1
guess = [l for l in tr if (l['from'], l['to']) not in real and (l['to'], l['from']) not in real and not any(a in (l['from'], l['to']) or b in (l['from'], l['to']) for a, b in real) and l['mva'] == 600]
print('380/220 transformers placed', sum(real.values()), 'at', len(real), 'stations; without a station', lone, '; from a station with both voltages', len(guess))
tr = [{'id': 'L%04d' % (4000 + i), 'from': b, 'to': a, 'kv': 220, 'circuits': 1, 'mva': 600 * n, 'xpu': 13 / (600 * n), 'km': 0, 'cable': False, 'hvdc': False, 'transformer': True, 'line': [[round(nodes[x]['at'][0] / 111.32 / K, 5), round(nodes[x]['at'][1] / 111.32, 5)] for x in (b, a)]} for i, ((a, b), n) in enumerate(real.items())] + guess
allS = {i: s for i, s in S.items()} | {i: s | {'abroad': '', 'new': True} for i, s in stations_new.items()}
while True:
    d = ends(edges, keep + hv + tr); drop = [l for l in keep if any(d[n] == 1 and allS[n]['junction'] and not allS[n]['abroad'] for n in (l['from'], l['to']))]
    if not drop: break
    ids = {l['id'] for l in drop}; cover['dead ends dropped, km'] += sum(l['km'] * l['circuits'] for l in drop); keep = [l for l in keep if l['id'] not in ids]
# circuits with the same ends, wires and way are one line
grp = collections.defaultdict(list)
for e in numbered:
    a, b = sorted((e['from'], e['to'])); grp[a, b, e['kv'], round(math.log(e['km']) * 8), e['amps'], round(e['x'], 1)].append(e)
out, number = [], 2999
for g in grp.values():
    number += 1; g = [x for x in g if not x['gone']]
    if not g: continue
    e = g[0]; n = sum(x['n'] for x in g); L_ = sum(x['km'] for x in g) / len(g); x = sum(x['x'] for x in g) / len(g)
    out.append({'id': 'L%04d' % number, 'from': e['from'], 'to': e['to'], 'kv': e['kv'], 'circuits': n, 'mva': round(math.sqrt(3) * e['kv'] * e['amps'] * n / 1000), 'xpu': BASE[e['kv']][1] * L_ * x / n, 'km': round(L_, 1), 'cable': e['cable'], 'hvdc': False, 'transformer': False, 'pts': e['pts'], 'name': ' / '.join(dict.fromkeys(x['name'] for x in g if x['name'])), 'rel': [x['rel'] for x in g], 'sure': round(min(x['sure'] for x in g), 2)})
lines = out + keep + hv + tr
used_by = {n for l in lines for n in (l['from'], l['to'])}
for i in [i for i in stations_new if i not in used_by]: del stations_new[i], allS[i]
up = {i: i for i in allS}
def find(a):
    while up[a] != a: up[a] = up[up[a]]; a = up[a]
    return a
for l in lines:
    if not l['hvdc']: up[find(l['from'])] = find(l['to'])
isl = collections.Counter(find(i) for i in allS); main = isl.most_common(1)[0][0]
old = {i: i for i in S}
def f2(a):
    while old[a] != a: old[a] = old[old[a]]; a = old[a]
    return a
for l in L:
    if not l['hvdc']: old[f2(l['from'])] = f2(l['to'])
om = collections.Counter(f2(i) for i in S).most_common(1)[0][0]
cut = [i for i, s in S.items() if not s['junction'] and not s['abroad'] and f2(i) == om and find(i) != main]
# a station that lost its line gets the model's again, led on to the nearest place of the grid
back = 0
for i in cut:
    if any(km(xy(s['at']), S[i]['at']) < 3 for s in O['substations'] if s.get('at') and any(x in (s['tags'].get('name') or '') for x in ('Kabelüber', 'KÜS'))): continue
    ls = [l for l in AC if i in (l['from'], l['to'])]
    if not ls: continue
    l = max(ls, key=lambda l: l['circuits']); far = l['to'] if l['from'] == i else l['from']; kv = 380 if l['kv'] >= 380 else 220
    d, n = min((km(s['at'], S[far]['at']), j) for j, s in allS.items() if find(j) == main and (s['kv'] >= 380) == (kv == 380) and not s['abroad'])
    if d < 25: lines.append(l | {'id': 'L%04d' % (5000 + back), 'from': i, 'to': n, 'km': round(l['km'] + d, 1), 'xpu': l['xpu'] * (l['km'] + d) / max(.1, l['km'])}); up[find(i)] = find(n); back += 1; print('  led back', S[i]['name'], kv, 'to', allS[n]['name'] or n, round(l['km'] + d, 1), 'km')
print('circuits read', len({e['rel'] for e in edges}), 'edges', len(edges), 'lines from them', len(out), 'new stations', sum(not s['junction'] for s in stations_new.values()), 'tees', sum(s['junction'] for s in stations_new.values()), 'skipped', dict(skipped))
print('model circuit km', {k: round(v) for k, v in cover.items()}, 'lines kept', len(keep), 'couplers', len(tr)); print('circuit km now', {k: round(sum(l['km'] * l['circuits'] for l in lines if l['kv'] == k and not l['hvdc'])) for k in (380, 220)}, 'lines', len(lines))
print('stations cut off', len(cut), 'of', len(own), [(i, S[i]['name'], S[i]['kv']) for i in cut][:60]); print('largest pieces', isl.most_common(6))
# the grid that stands in <model out> lends its numbers: a line between the same stations keeps its own
if OUT != '-' and os.path.exists(OUT + '/data/grid/lines.geojson'):
    was = {f['id']: f['properties'] for f in json.load(open(OUT + '/data/grid/lines.geojson', encoding='utf-8'))['features']}; key_ = lambda l: (l['from'], l['to'], l['kv'], l['transformer'])
    for l in lines: l['keeps'] = l['id'] in was and key_(was[l['id']]) == key_(l)
    taken = {l['id'] for l in lines if l['keeps']}; most = max(int(i[1:]) for i in was)
    for l in sorted((l for l in lines if not l['keeps']), key=lambda l: l['id']):
        i = next((i for i, o in was.items() if i not in taken and key_(o) == key_(l)), None)
        if i is None and l['id'] not in was and l['id'] not in taken: i = l['id']
        if i is None: most += 1; i = 'L%04d' % most
        if i != l['id']: print('  number', l['id'], '->', i)
        l['id'] = i; taken.add(i)
pick = lambda *k: [l['id'] for l in out if any(x in l['name'] for x in k)]
kre = next((i for i, s in allS.items() if km(s['at'], xy((9.502, 53.848))) < 1.5 and s['kv'] >= 380), None); ost = next(i for i, s in S.items() if s['name'] == 'Barsbüttel' and s['kv'] == 380)
IDS = {'open': pick('Erdkabel Lübeck - Siems'), 'krempermarsch': [l['id'] for l in out if kre in (l['from'], l['to']) and l['km'] > 30], 'hamburg': [l['id'] for l in pickl if l['km'] > 20] if (pickl := [l for l in out if '961 (A)' in l['name'] or '962 (B)' in l['name']]) else []}
print(IDS); json.dump(IDS, open(P + '/osm/ids.json', 'w'))
json.dump({'out': [{k: v for k, v in l.items() if k != 'pts'} for l in out], 'keep': [{k: v for k, v in l.items() if k != 'line'} for l in keep], 'new': {i: s for i, s in stations_new.items()}, 'cut': cut}, open(P + '/osm/rebuild.json', 'w', encoding='utf-8'), ensure_ascii=False)
if OUT != '-':
    M = json.load(open(IN + '/data/places/municipalities.json', encoding='utf-8'))['rows']; D = {r[0]: r for r in json.load(open(IN + '/data/places/districts.json', encoding='utf-8'))['rows']}; un = lambda p: [round(p[0] / 111.32 / K, 5), round(p[1] / 111.32, 5)]
    def district(p):
        m = min(M, key=lambda m: km(xy((m[2], m[3])), p)); r = D.get(m[0][:5]) or D.get(m[0][:2]); c = r[4]; return c if isinstance(c, str) and ',' not in c else (c.split(',')[0] if isinstance(c, str) else c[0])
    for i, s in stations_new.items(): sf['features'].append({'type': 'Feature', 'id': i, 'geometry': {'type': 'Point', 'coordinates': un(s['at'])}, 'properties': {'name': s['name'][:80], 'kv': s['kv'], 'district': district(s['at']), 'abroad': '', 'junction': s['junction']}})
    for f in sf['features']:
        if f['id'] in S: f['properties']['junction'] = S[f['id']]['junction']
    F = []
    for l in lines:
        c = l['line'] if 'line' in l else [un(p) for p in l['pts'][::max(1, len(l['pts']) // 40)] + [l['pts'][-1]]]
        F.append({'type': 'Feature', 'id': l['id'], 'geometry': {'type': 'LineString', 'coordinates': c}, 'properties': {k: l[k] for k in ('from', 'to', 'kv', 'circuits', 'mva', 'xpu', 'km', 'cable', 'hvdc', 'transformer')}})
    lf['features'] = F
    json.dump(sf, open(OUT + '/data/grid/stations.geojson', 'w', encoding='utf-8'), ensure_ascii=False); json.dump(lf, open(OUT + '/data/grid/lines.geojson', 'w', encoding='utf-8'), ensure_ascii=False)
    print('written', len(sf['features']), 'stations', len(F), 'lines')

if '--fail' in sys.argv:
    for x in sorted(FAIL, reverse=True, key=lambda x: x[0])[:45]: print(*x)
    for i in cut: print('CUT', i, S[i]['name'], S[i]['kv'], [round(v, 2) for v in (S[i]['at'][0] / 111.32 / K, S[i]['at'][1] / 111.32)], [(l['id'], l['circuits'], l['km'], l['from'] if l['to'] == i else l['to']) for l in L if i in (l['from'], l['to'])], 'places within 3 km', [(q['name'], sorted(q['kv'])) for q in places if km(q['c'], S[i]['at']) < 3][:3])
