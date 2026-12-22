"""The model's 380/220 kV couplers against the map: real ones with their rating, the rest open. And the lines beside each phase shifter."""
import json, sys, math, re, collections
P = sys.argv[1]; sys.stdout.reconfigure(encoding='utf-8')
S = {s['id']: (s['properties'], s['geometry']['coordinates']) for s in json.load(open(P + '/model3/data/grid/stations.geojson', encoding='utf-8'))['features']}
F = json.load(open(P + '/model3/data/grid/lines.geojson', encoding='utf-8'))['features']
T = json.load(open(P + '/osm/trafo.json', encoding='utf-8')); O = json.load(open(P + '/osm/power.json', encoding='utf-8'))
km = lambda a, b: math.hypot((a[0] - b[0]) * 70, (a[1] - b[1]) * 111)
def vs(t):
    o = set()
    for k, x in t.items():
        if k.startswith('voltage'):
            for y in x.split(';'):
                if y.strip().isdigit(): o.add(380 if 360000 <= int(y) <= 420000 else 220 if 200000 <= int(y) <= 250000 else 1)
    return o
def mva(t):
    m = re.search(r'([\d.,]+)\s*(MVA|GVA|VA)?', t.get('rating', '') or ''); 
    if not m: return None
    v = float(m[1].replace(',', '.')); v = v * 1000 if m[2] == 'GVA' else v / 1e6 if m[2] == 'VA' else v
    return v if 100 <= v <= 1500 else None
cp = [f for f in F if f['properties']['transformer']]
real = collections.defaultdict(list); loose = collections.Counter()
for t in T:
    if t['tags'].get('power') != 'transformer' or not t['at'] or t['odd']: continue
    d, c = min((km(t['at'], S[c['properties']['from']][1]), c['id']) for c in cp)
    if d < 2.5:
        v = vs(t['tags'])
        if {380, 220} <= v: real[c].append(mva(t['tags']))
        elif len(v) < 2: loose[c] += 1
out, kinds = {}, collections.defaultdict(list)
for c in cp:
    a = S[c['properties']['from']][1]; near = [vs(s['tags']) for s in O['substations'] if s.get('at') and km(s['at'], a) < 2.5]
    both = any({380, 220} <= v for v in near); apart = any(380 in v for v in near) and any(220 in v for v in near)
    if real[c['id']]: r = [x or 600 for x in real[c['id']]]; out[c['id']] = [len(r), sum(r)]; k = 'on the map'
    elif both or (apart and loose[c['id']]): out[c['id']] = [1, 600]; k = 'station with both voltages'
    else: out[c['id']] = [0, 0]; k = 'open'
    kinds[k].append(c['id'])
print({k: len(v) for k, v in kinds.items()}, 'ratings', collections.Counter(x for v in real.values() for x in v).most_common(8))
json.dump(out, open(P + '/osm/couplers.json', 'w'))
for n, p in {'Krempermarsch': (9.502, 53.848), 'Hamburg Ost': (10.161, 53.5545), 'Karben': (8.808, 50.2035), 'Oberzier': (6.461, 50.871), 'Gronau': (7.034, 52.201), 'Diele': (7.314, 53.126), 'Vierraden': (14.265, 53.098), 'Röhrsdorf': (12.816, 50.858)}.items():
    print(n)
    for i, (q, c) in S.items():
        if km(c, p) < 3:
            for f in F:
                r = f['properties']
                if i in (r['from'], r['to']): o = r['to'] if r['from'] == i else r['from']; print('   ', f['id'], r['kv'], str(r['circuits']) + 'c', r['km'], 'km', 'T' if r['transformer'] else '', i, q.get('name') or 'junction', '->', S[o][0].get('name') or 'junction', S[o][0]['district'], [round(x, 2) for x in S[o][1]], 'abroad' if S[o][0].get('abroad') else '')
