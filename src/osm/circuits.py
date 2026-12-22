"""How complete are the circuits of the map? Each 380 and 220 kV circuit as the chain of its ways, its loose ends and the stations there."""
import json, sys, math, collections
P = sys.argv[1]; sys.stdout.reconfigure(encoding='utf-8')
O = json.load(open(P + '/osm/power.json', encoding='utf-8')); W = {w['id']: w for w in O['lines']}
km = lambda a, b: math.hypot((a[0] - b[0]) * 111.32 * math.cos(math.radians((a[1] + b[1]) / 2)), (a[1] - b[1]) * 111.32)
cls = lambda s: next((380 if 360 <= int(x) // 1000 <= 420 else 220 if 200 <= int(x) // 1000 <= 250 else 0 for x in (s or '').replace(',', ';').split(';') if x.strip().isdigit()), 0)
sub = [(s['at'], s['tags'].get('name') or '', s['tags'].get('voltage', ''), s['id']) for s in O['substations'] if s.get('at') and ('380' in s['tags'].get('voltage', '') or '220' in s['tags'].get('voltage', ''))]
length = lambda w: sum(km(a, b) for a, b in zip([x for x in w['at'] if x], [x for x in w['at'] if x][1:]))
def mva(w): return length(w)
tot = collections.Counter(); ckm = collections.Counter(); ends = collections.Counter(); C = []; miss = collections.Counter()
for r in O['circuits']:
    kv = cls(r['tags'].get('voltage'))
    if not kv: continue
    ws = [W[i] for i in set(r['ways']) if i in W]; gone = len(set(r['ways'])) - len(ws); miss[kv] += gone
    d = collections.Counter()
    for w in ws: d[w['nodes'][0]] += 1; d[w['nodes'][-1]] += 1
    pos = {}
    for w in ws: pos[w['nodes'][0]] = w['at'][0]; pos[w['nodes'][-1]] = w['at'][-1]
    loose = [pos[n] for n, c in d.items() if c == 1 and pos[n]]
    at = [min(((km(p, s[0]), s[1], s[3]) for s in sub), default=(99, '', '')) for p in loose]
    L = sum(length(w) for w in ws); tot[kv] += 1; ckm[kv] += L; ends[kv, len(loose)] += 1
    C.append({'id': r['id'], 'kv': kv, 'km': round(L, 1), 'ends': loose, 'at': at, 'tags': {k: v for k, v in r['tags'].items() if k in ('name', 'ref', 'from', 'to', 'operator', 'circuits')}, 'ways': [w['id'] for w in ws]})
print('circuits', dict(tot), 'circuit km', {k: round(v) for k, v in ckm.items()}, 'ways not among the lines', dict(miss))
print('loose ends of a circuit', sorted(ends.items(), key=lambda x: -x[1])[:14])
near = [a[0] for c in C for a in c['at']]; print('distance from a loose end to the nearest station, km: under 0.5', sum(x < .5 for x in near), 'under 1', sum(x < 1 for x in near), 'of', len(near))
# what of the pylons' circuits is described by a circuit
for kv in (380, 220):
    have = need = 0
    rel = collections.Counter(i for c in C if c['kv'] == kv for i in c['ways'])
    for w in O['lines']:
        t = w['tags']; v = [x for x in t['voltage'].replace(',', ';').split(';')]; k = [cls(x) for x in v]
        if kv not in k: continue
        n = int(t['circuits']) if t.get('circuits', '').isdigit() else int(t['cables']) // 3 if t.get('cables', '').isdigit() else 1
        q = n if len(set(k)) == 1 else max(k.count(kv), rel[w['id']], 1)
        L = length(w); need += q * L; have += min(q, rel[w['id']]) * L
    print(kv, 'circuit km by the pylons', round(need), 'of which described', round(have), f'{100 * have / need:.0f} %')
json.dump(C, open(P + '/osm/circuits.json', 'w', encoding='utf-8'), ensure_ascii=False)
