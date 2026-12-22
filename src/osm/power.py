"""Every power line of 110 kV and up, every circuit relation and every substation in the local OpenStreetMap extract (read only)."""
import json, sys, time, osmium
from osmium import osm
src, out = sys.argv[1], sys.argv[2]
t0 = time.time()
def kv(s):
    v = []
    for x in (s or '').replace(',', ';').split(';'):
        try: v.append(int(float(x.strip()) / 1000))
        except ValueError: pass
    return v
ways, rels, subs = [], [], []
for o in osmium.FileProcessor(src, osm.WAY | osm.RELATION).with_filter(osmium.filter.KeyFilter('power', 'route')):
    t = dict(o.tags)
    p, v = t.get('power') or t.get('disused:power'), kv(t.get('voltage'))
    if o.is_relation():
        if (p in ('circuit', 'line') or t.get('route') == 'power') and (not v or max(v) >= 110):
            rels.append({'id': o.id, 'tags': t, 'ways': [m.ref for m in o.members if m.type == 'w']})
        elif p == 'substation': subs.append({'id': 'r%d' % o.id, 'tags': t, 'ways': [m.ref for m in o.members if m.type == 'w']})
    elif p in ('line', 'cable') and v and max(v) >= 110: ways.append({'id': o.id, 'tags': t, 'nodes': [n.ref for n in o.nodes]})
    elif p == 'substation' and v and max(v) >= 110: subs.append({'id': 'w%d' % o.id, 'tags': t, 'nodes': [n.ref for n in o.nodes][:1]})
print(len(ways), 'lines', len(rels), 'circuits', len(subs), 'substations', round(time.time() - t0), 's', flush=True)
need = {n for w in ways for n in w['nodes']} | {n for s in subs for n in s.get('nodes', [])}
at = {}
for n in osmium.FileProcessor(src, osm.NODE).with_filter(osmium.filter.IdFilter(need)): at[n.id] = [round(n.lon, 5), round(n.lat, 5)]
for w in ways: w['at'] = [at.get(n) for n in w['nodes']]
for s in subs: s['at'] = at.get((s.get('nodes') or [0])[0])
json.dump({'lines': ways, 'circuits': rels, 'substations': subs, 'stamp': str(osmium.io.Reader(src).header().get('osmosis_replication_timestamp'))}, open(out, 'w', encoding='utf-8'))
print('done', round(time.time() - t0), 's', len(at), 'points of', len(need))
