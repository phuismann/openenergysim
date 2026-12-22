"""Circuits per corridor: the model's lines against OpenStreetMap, at five points along each line."""
import json, sys, math, collections
from shapely.geometry import LineString, Point
from shapely.strtree import STRtree
root, model = sys.argv[1], sys.argv[2]
O = json.load(open(root + '/osm/power.json', encoding='utf-8')); print('stamp', O['stamp'])
K = math.cos(math.radians(51)); xy = lambda p: (p[0] * 111.32 * K, p[1] * 111.32)
cls = lambda v: 380 if 360 <= v <= 420 else 220 if 200 <= v <= 250 else 110 if v == 110 else 0
num = lambda s: int(s) if (s or '').strip().isdigit() else None
rel = collections.defaultdict(lambda: collections.Counter())
for r in O['circuits']:
    v = [cls(int(float(x) / 1000)) for x in r['tags'].get('voltage', '').split(';') if x.strip().replace('.', '').isdigit()]
    if v and v[0]:
        for w in r['ways']: rel[w][v[0]] += 1
def circuits(w):
    t = w['tags']; V = [cls(int(float(x) / 1000)) for x in t['voltage'].replace(',', ';').split(';') if x.strip().replace('.', '').isdigit()]
    n = num(t.get('circuits')) or ((num(t.get('cables')) or 0) // 3) or None
    c = collections.Counter(V)
    if n and len(V) == 1: c = collections.Counter({V[0]: n})
    elif n and n > len(V) and len(set(V)) == 1: c = collections.Counter({V[0]: n})
    return c, bool(n and len(V) not in (1, n) and len(set(V)) > 1)
G, W = [], []
for w in O['lines']:
    p = [xy(a) for a in w['at'] if a]
    if len(p) > 1 and w['tags'].get('power') == 'line':
        c, vague = circuits(w)
        if c[380] or c[220]: G.append(LineString(p)); W.append((w, c, vague))
tree = STRtree(G)
F = json.load(open(model + '/data/grid/lines.geojson', encoding='utf-8'))['features']
fix = {}
import glob
for f in sorted(glob.glob(model + '/data/corrections/*.json')):
    c = json.load(open(f, encoding='utf-8')); fix.setdefault(c['target'], {}).update(c['set'])
M = [dict(f['properties'], id=f['id'], **{}) | fix.get(f['id'], {}) for f in F]
ML = [LineString([xy(a) for a in f['geometry']['coordinates']]) for f in F]
over = [i for i, m in enumerate(M) if not (m['cable'] or m['hvdc'] or m['transformer'])]
mt = STRtree([ML[i] for i in over])
def heading(g, d): a, b = g.interpolate(max(0, d - .3)), g.interpolate(min(g.length, d + .3)); return math.atan2(b.y - a.y, b.x - a.x)
def along(a, b): x = abs(a - b) % math.pi; return min(x, math.pi - x) < 0.6
R = 0.45; rows = []
for i in over:
    m, g = M[i], ML[i]
    if g.length < 1: qs = [.5]
    else: qs = [.15, .3, .5, .7, .85]
    see = []
    for q in qs:
        d = q * g.length; p = g.interpolate(d); h = heading(g, d); mine = theirs = tr = 0; ids = []
        for j in mt.query(p.buffer(R)):
            k = over[j]
            if ML[k].distance(p) < R and M[k]['kv'] == m['kv'] and along(h, heading(ML[k], ML[k].project(p))): mine += M[k]['circuits']
        seen = set()
        for j in tree.query(p.buffer(R)):
            if G[j].distance(p) < R and along(h, heading(G[j], G[j].project(p))) and W[j][1][m['kv']]:
                w = W[j][0]; name = tuple(sorted([w['tags'].get('ref', ''), w['tags'].get('name', '')]))
                # one line is drawn as many ways: count the nearest of those that follow each other
                s = G[j].project(p)
                if 0 < s < G[j].length: theirs += W[j][1][m['kv']]; tr += rel[w['id']][m['kv']]; ids.append((w['id'], w['tags'].get('voltage'), w['tags'].get('circuits'), w['tags'].get('cables'), w['tags'].get('name') or w['tags'].get('ref')))
        see.append((mine, theirs, tr, ids))
    a = sorted(s[1] for s in see); b = sorted(s[2] for s in see); c = sorted(s[0] for s in see)
    rows.append({'pts': [(x[0], x[1], x[2]) for x in see], 'all': see, 'alone': all(x[0] == m['circuits'] for x in see), 'id': m['id'], 'kv': m['kv'], 'c': m['circuits'], 'km': m['km'], 'mine': c[len(c) // 2], 'ways': a[len(a) // 2], 'rels': b[len(b) // 2], 'ids': see[len(see) // 2][3]})
json.dump(rows, open(root + '/osm/compare.json', 'w', encoding='utf-8'))
sys.stdout.reconfigure(encoding='utf-8')

wayof = {w['id']: w for w in O['lines']}
def total(w):  # circuits on the pylon by its own tags
    t = w['tags']; return num(t.get('circuits')) or ((num(t.get('cables')) or 0) // 3)
prop = []
for x in rows:
    if x['kv'] not in (380, 220): continue
    rels = [p[2] for p in x['pts']]; ways = [p[1] for p in x['pts']]
    n = len(rels); r = max(set(rels), key=rels.count); y = max(set(ways), key=ways.count)
    agree = rels.count(r) >= max(1, n - 1) and r > 0
    if agree and x['alone'] and r != x['c']: prop.append((x, r, y, ways.count(y)))
print(len(prop), 'single corridors where the circuits along the line say otherwise')
for x, r, y, k in sorted(prop, key=lambda a: -a[0]['km']):
    i = x['ids'][:3]; print(x['id'], x['kv'], round(x['km'], 1), 'km model', x['c'], 'circuits say', r, 'way tags', y, f'({k}/{len(x["pts"])})', '|', '; '.join(f"{a[1]} c{a[2]} w{a[3]} {str(a[4])[:40]}" for a in i))
