"""Corrections where two records agree: circuits by the wires on the pylon, and the circuits named along it. Bundles too."""
import json, sys, collections
root = sys.argv[1]; sys.stdout.reconfigure(encoding='utf-8')
O = json.load(open(root + '/osm/power.json', encoding='utf-8')); R = json.load(open(root + '/osm/compare.json', encoding='utf-8'))
cls = lambda v: 380 if 360 <= v <= 420 else 220 if 200 <= v <= 250 else 110 if 60 <= v <= 150 else 0
volts = lambda s: [cls(int(float(x) / 1000)) for x in (s or '').replace(',', ';').split(';') if x.strip().replace('.', '').isdigit()]
num = lambda s: int(s) if (s or '').strip().isdigit() else None
W = {w['id']: w for w in O['lines']}; rel = collections.defaultdict(collections.Counter); names = collections.defaultdict(list)
for r in O['circuits']:
    v = volts(r['tags'].get('voltage'))
    for w in set(r['ways']): rel[w][v[0] if v else 0] += 1; names[w].append((v[0] if v else 0, r['tags'].get('name') or r['tags'].get('ref') or ''))
def pylon(w):
    c, k = num(w['tags'].get('circuits')), num(w['tags'].get('cables'))
    if c and k and k != 3 * c: return None
    return c or (k // 3 if k and k % 3 == 0 else None)
ok, bad = [], collections.Counter()
for x in R:
    if not x['alone']: bad['several lines beside each other'] += 1; continue
    votes = collections.Counter(); why = None
    for mine, y, r, ids in x['all']:
        if len(ids) != 1: votes[None] += 1; continue
        w = W[ids[0][0]]; n = pylon(w); q = rel[w['id']]; v = set(volts(w['tags']['voltage'])) - {0}
        good = n and sum(q.values()) == n and set(q) == v
        votes[q[x['kv']] if good else None] += 1
        if good: why = w
    c, k = votes.most_common(1)[0]
    if c is None or k < max(1, 0.6 * sum(votes.values())): bad['records do not agree or are missing'] += 1; continue
    if c == x['c']: bad['confirmed as it is'] += 1; continue
    ok.append((x, c, why))
print(dict(bad), 'to change', len(ok))
for x, c, w in sorted(ok, key=lambda a: -a[0]['km']):
    print(x['id'], x['kv'], round(x['km'], 1), 'km', x['c'], '->', c, '| way', w['id'], w['tags']['voltage'], 'c' + str(w['tags'].get('circuits')), 'w' + str(w['tags'].get('cables')), 'since', w['tags'].get('start_date'), '|', ' / '.join(n[:45] for v, n in names[w['id']] if v == x['kv']))
json.dump([{'id': x['id'], 'circuits': c, 'way': w['id'], 'names': [n for v, n in names[w['id']] if v == x['kv']]} for x, c, w in ok], open(root + '/osm/accept.json', 'w', encoding='utf-8'), ensure_ascii=False)
for kv in (380, 220):
    t = collections.Counter(); k = collections.Counter()
    for x in R:
        if x['kv'] != kv: continue
        ws = [W[i[0]]['tags'].get('wires') for p in x['all'] for i in p[3]]
        s = collections.Counter(ws).most_common(1); t[s[0][0] if s else 'no way'] += x['km']
    print(kv, 'wires in a bundle, km of model lines', {a: round(b) for a, b in t.most_common(14)})
