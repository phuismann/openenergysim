"""The parts of the 380/220 kV circuits that carry no line tag, and the outlines of the substations (read only)."""
import json, sys, time, osmium
from osmium import osm
P, src = sys.argv[1:3]; t0 = time.time()
O = json.load(open(P + '/osm/power.json', encoding='utf-8')); have = {w['id'] for w in O['lines']}
hv = lambda s: any(x.strip().isdigit() and 200 <= int(x) // 1000 <= 420 for x in (s or '').replace(',', ';').split(';'))
want = {i for r in O['circuits'] if hv(r['tags'].get('voltage')) for i in r['ways']} - have
area = {int(s['id'][1:]): s['id'] for s in O['substations'] if s['id'][0] == 'w' and hv(s['tags'].get('voltage'))}
for s in O['substations']:
    if s['id'][0] == 'r' and hv(s['tags'].get('voltage')):
        for i in s.get('ways', []): area.setdefault(i, s['id'])
ways, rings = [], []
for o in osmium.FileProcessor(src, osm.WAY).with_filter(osmium.filter.IdFilter(want | set(area))):
    n = [x.ref for x in o.nodes]
    if o.id in want: ways.append({'id': o.id, 'tags': dict(o.tags), 'nodes': n})
    if o.id in area: rings.append({'id': area[o.id], 'nodes': n})
need = {n for w in ways + rings for n in w['nodes']}; at = {}
print(len(want), 'missing parts,', len(ways), 'found;', len(rings), 'outlines', round(time.time() - t0), 's', flush=True)
for n in osmium.FileProcessor(src, osm.NODE).with_filter(osmium.filter.IdFilter(need)): at[n.id] = [round(n.lon, 5), round(n.lat, 5)]
for w in ways + rings: w['at'] = [at.get(n) for n in w['nodes']]
json.dump({'ways': ways, 'rings': rings}, open(P + '/osm/extra.json', 'w', encoding='utf-8')); print('done', round(time.time() - t0), 's')
import collections; print(collections.Counter(w['tags'].get('power', 'no tag') for w in ways).most_common(8))
