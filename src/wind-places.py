"""Germany's wind turbines by place, from the register's full export: data/plants/wind-places.json.

    python src/wind-places.py <Gesamtdatenexport_....zip>

One entry for each municipality with turbines on land, and one for each wind farm at sea. Needs
nothing but Python. Run it again when a newer export is there.
(c) Bundesnetzagentur, Marktstammdatenregister, dl-de/by-2-0.
"""

import collections
import json
import re
import sys
import xml.etree.ElementTree as ET
import zipfile
from pathlib import Path

IN_SERVICE = '35'
AT_SEA = '889'
ZIP = Path(sys.argv[1])
OUT = Path(__file__).resolve().parent.parent / 'data' / 'plants' / 'wind-places.json'


def number(s):
    try:
        return float(s)
    except (TypeError, ValueError):
        return 0.0


places = collections.defaultdict(list)
left_out = 0
with zipfile.ZipFile(ZIP) as z:
    for name in sorted(n for n in z.namelist() if re.match(r'EinheitenWind(_\d+)?\.xml$', n)):
        with z.open(name) as f:
            for _, e in ET.iterparse(f):
                if e.tag != 'EinheitWind':
                    continue
                u = {c.tag: (c.text or '').strip() for c in e}
                e.clear()
                kw = number(u.get('Nettonennleistung'))
                # Under 100 kW stand the small ones beside houses and farms.
                if u.get('EinheitBetriebsstatus') != IN_SERVICE or kw < 100:
                    continue
                sea = u.get('WindAnLandOderAufSee') == AT_SEA
                lon, lat = number(u.get('Laengengrad')), number(u.get('Breitengrad'))
                key = (u.get('NameWindpark') or u.get('NameStromerzeugungseinheit')) if sea else u.get('Gemeindeschluessel')
                if not key or not (5 < lon < 16 and 47 < lat < 56):
                    left_out += 1
                    continue
                places[(sea, key)].append((u.get('Gemeinde') or key, kw / 1000, lon, lat, number(u.get('Nabenhoehe')), number(u.get('Rotordurchmesser')), (u.get('Inbetriebnahmedatum') or '')[:4]))


def mean(rows, i):
    known = [r[i] for r in rows if r[i] > 0]
    return round(sum(known) / len(known)) if known else 0


out = []
for (sea, key), rows in places.items():
    mw = sum(r[1] for r in rows)
    lon = sum(r[1] * r[2] for r in rows) / mw
    lat = sum(r[1] * r[3] for r in rows) / mw
    title = key if sea else re.sub(r',.*$', '', rows[0][0])
    out.append([title, round(lon, 3), round(lat, 3), round(mw, 1), len(rows), mean(rows, 4), mean(rows, 5), int(sea)])
out.sort(key=lambda p: -p[3])
date = re.search(r'(\d{4})(\d{2})(\d{2})', ZIP.name)
head = {
    'licence': 'dl-de/by-2-0',
    'credit': 'Marktstammdatenregister, © Bundesnetzagentur, export of ' + '-'.join(date.groups()),
    'columns': ['name', 'lon', 'lat', 'mw', 'turbines', 'hub height m', 'rotor m', 'at sea'],
}
OUT.write_text(json.dumps(head, ensure_ascii=False)[:-1] + ',"places":[\n' + ',\n'.join(json.dumps(p, ensure_ascii=False, separators=(',', ':')) for p in out) + '\n]}\n', encoding='utf-8', newline='\n')
land = [p for p in out if not p[7]]
sea = [p for p in out if p[7]]
for what, ps in (('land', land), ('sea', sea)):
    print(what, len(ps), 'places', sum(p[4] for p in ps), 'turbines', round(sum(p[3] for p in ps)), 'MW', ps[:3])
print('left out, without a place:', left_out, '|', OUT.stat().st_size, 'bytes')
