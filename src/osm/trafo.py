"""Every transformer and phase shifter in the local OpenStreetMap extract with its voltages and place (read only)."""
import json, sys, time, osmium
from osmium import osm
src, out = sys.argv[1], sys.argv[2]; t0 = time.time(); got = []
key = ('Phasenschieber', 'phasenschieber', 'Querregel', 'Schrägregel', 'phase')
for o in osmium.FileProcessor(src).with_filter(osmium.filter.EntityFilter(osm.NODE | osm.WAY | osm.RELATION)).with_filter(osmium.filter.KeyFilter('power')):
    t = dict(o.tags); p = t.get('power')
    odd = any(k in (t.get('name', '') + t.get('description', '') + t.get('transformer', '') + t.get('note', '')) for k in key)
    if odd or (p == 'transformer' and any(v in t.get('voltage', '') + t.get('voltage:primary', '') + t.get('voltage:secondary', '') + t.get('voltage:high', '') for v in ('380000', '400000', '220000'))):
        got.append({'type': 'n' if o.is_node() else 'w' if o.is_way() else 'r', 'id': o.id, 'tags': t, 'at': [round(o.lon, 5), round(o.lat, 5)] if o.is_node() else None, 'node': o.nodes[0].ref if o.is_way() else None, 'odd': odd})
need = {g['node'] for g in got if g['node']}
at = {n.id: [round(n.lon, 5), round(n.lat, 5)] for n in osmium.FileProcessor(src, osm.NODE).with_filter(osmium.filter.IdFilter(need))}
for g in got: g['at'] = g['at'] or at.get(g['node'])
json.dump(got, open(out, 'w', encoding='utf-8'), ensure_ascii=False)
sys.stdout.reconfigure(encoding='utf-8'); print(len(got), 'found', round(time.time() - t0), 's')
for g in got:
    if g['odd']: print(g['type'], g['id'], g['at'], {k: v for k, v in g['tags'].items() if k in ('name', 'power', 'transformer', 'voltage', 'voltage:primary', 'voltage:secondary', 'operator', 'rating', 'start_date', 'description', 'substation')})
