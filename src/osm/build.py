"""The model's lines against the pylons they hang on: each point of a line goes to the nearest way of its voltage; the model's circuits on a way must add up to what its wires and its named circuits both say. Wires per bundle beside it."""
import json, sys, math, glob, collections
from shapely.geometry import LineString
from shapely.strtree import STRtree
root, model = sys.argv[1], sys.argv[2]; sys.stdout.reconfigure(encoding='utf-8')
O = json.load(open(root + '/osm/power.json', encoding='utf-8')); K = math.cos(math.radians(51)); xy = lambda p: (p[0] * 111.32 * K, p[1] * 111.32)
cls = lambda v: 380 if 360 <= v <= 420 else 220 if 200 <= v <= 250 else 110 if 60 <= v <= 150 else 0
volts = lambda s: [cls(int(float(x) / 1000)) for x in (s or '').replace(',', ';').split(';') if x.strip().replace('.', '').isdigit()]
num = lambda s: int(s) if (s or '').strip().isdigit() else None
rel = collections.defaultdict(collections.Counter); names = collections.defaultdict(list)
for r in O['circuits']:
    v = volts(r['tags'].get('voltage'))
    for w in set(r['ways']): rel[w][v[0] if v else 0] += 1; names[w].append((v[0] if v else 0, r['tags'].get('name') or r['tags'].get('ref') or ''))
def pylon(t):
    c, k = num(t.get('circuits')), num(t.get('cables'))
    if c and k and k != 3 * c: return None
    return c or (k // 3 if k and k % 3 == 0 else None)
def both(w):
    n, q, v = pylon(w['tags']), rel[w['id']], set(volts(w['tags']['voltage'])) - {0}
    return q if n and sum(q.values()) == n and set(q) == v else None
NW = {'single': 1, 'double': 2, 'triple': 3, 'quad': 4, '1': 1, '2': 2, '3': 3, '4': 4}
def bundle(t, kv):
    a = [NW.get(x.strip().lower()) for x in (t.get('wires') or '').split(';')]; v = volts(t['voltage'])
    if not a or None in a: return None
    if len(a) == 1: return a[0] if len(set(v)) == 1 or kv == max(v) else None
    if len(a) == len(v): s = {x for x, y in zip(a, v) if y == kv}; return s.pop() if len(s) == 1 else None
    u = sorted(set(v), reverse=True)
    return a[u.index(kv)] if len(a) == len(u) and kv in u else None
G, W = [], []
for w in O['lines']:
    p = [xy(a) for a in w['at'] if a]
    if len(p) > 1 and w['tags'].get('power') == 'line' and {380, 220} & set(volts(w['tags']['voltage'])): G.append(LineString(p)); W.append(w)
tree = STRtree(G)
F = json.load(open(model + '/data/grid/lines.geojson', encoding='utf-8'))['features']; fix = {}
for f in sorted(glob.glob(model + '/data/corrections/2026-12-15*.json')): c = json.load(open(f, encoding='utf-8')); fix.setdefault(c['target'], {}).update(c['set'])
M = [f['properties'] | {'id': f['id']} | fix.get(f['id'], {}) for f in F]; L = [LineString([xy(a) for a in f['geometry']['coordinates']]) for f in F]
on, at = collections.defaultdict(dict), {}
for i, m in enumerate(M):
    if m['cable'] or m['hvdc'] or m['transformer']: continue
    g = L[i]; seen = []
    for q in ([.5] if g.length < 1 else [.1, .2, .3, .4, .5, .6, .7, .8, .9]):
        p = g.interpolate(q, normalized=True); best = min(((G[j].distance(p), j) for j in tree.query(p.buffer(.4)) if m['kv'] in volts(W[j]['tags']['voltage'])), default=(9, -1))
        if best[0] < .4: seen.append(W[best[1]]['id']); on[W[best[1]]['id']][m['id']] = m['circuits']
        else: seen.append(None)
    at[m['id']] = seen
w_of = {w['id']: w for w in W}; kv = {m['id']: m['kv'] for m in M}; by = {m['id']: m for m in M}
votes = collections.defaultdict(list)
for w, ls in on.items():
    q = both(w_of[w])
    for k in (380, 220):
        g = {i: c for i, c in ls.items() if kv[i] == k}
        if g: 
            for i in g: votes[i].append((w, None if q is None else (q[k], sum(g.values()), tuple(sorted(g)))))
change, open_, sure = [], [], 0
for i, seen in at.items():
    v = dict(votes.get(i, [])); got = collections.Counter(v.get(w) for w in seen if w); 
    if not got: continue
    top, n = got.most_common(1)[0]
    if top is None or n < .6 * len(seen): continue
    q, mine, group = top
    if q == mine: sure += 1
    elif len(group) == 1: change.append((i, q, next(w for w in seen if w and v.get(w) == top)))
    else: open_.append((i, q, mine, group, next(w for w in seen if w and v.get(w) == top)))
print('lines confirmed', sure, 'to change', len(change), 'shared pylons that do not add up', len({o[3] for o in open_}))
old = {x['id'] for x in json.load(open(root + '/osm/accept.json', encoding='utf-8'))}
for i, q, w in sorted(change, key=lambda a: -by[a[0]]['km']):
    m = by[i]; t = w_of[w]['tags']; print(' ', i, '' if i in old else 'NEW', m['kv'], m['km'], 'km', m['circuits'], '->', q, t['voltage'], 'c', t.get('circuits'), 'w', t.get('cables'), 'since', t.get('start_date'), '|', ' / '.join(n[:40] for v, n in names[w] if v == m['kv']))
print('not found again', old - {c[0] for c in change})
for g in {o[3]: o for o in open_}.values(): t = w_of[g[4]]['tags']; print('  shared', g[3], 'circuits', [by[i]['circuits'] for i in g[3]], 'model', g[2], 'really', g[1], [by[i]['km'] for i in g[3]], t['voltage'], t.get('circuits'), t.get('cables'), '|', ' / '.join(n[:36] for v, n in names[g[4]] if v == by[g[0]]['kv']))
wires = {}
for i, seen in at.items():
    b = collections.Counter(bundle(w_of[w]['tags'], kv[i]) for w in seen if w); b.pop(None, None)
    if b and b.most_common(1)[0][1] >= .5 * len(seen): wires[i] = b.most_common(1)[0][0]
print('bundles known for', len(wires), 'of', len(at)); 
for k in (380, 220): c = collections.Counter(); [c.update({wires.get(i): round(by[i]['km'])}) for i in at if kv[i] == k]; print(k, 'km by wires', dict(c))
json.dump({'change': [{'id': i, 'circuits': q, 'way': w, 'names': [n for v, n in names[w] if v == by[i]['kv']]} for i, q, w in change], 'wires': wires}, open(root + '/osm/build.json', 'w', encoding='utf-8'), ensure_ascii=False)
