"""Every municipality in Germany: people and own plant in data/places/municipalities.json, the outlines
in data/places/outlines.bin, in the same order.

    python src/municipalities.py <Gesamtdatenexport_....zip> <DE_VG250.gpkg> <..._Auszug_GV.xlsx>

What stands in a municipality is read from the register's full export, unit by unit (six million solar
units among them, a few minutes on many cores). The outline is the mapping agency's, made coarser
together with its neighbours', so that two of them still share one border. Needs geopandas (with
shapely 2.1) and openpyxl. Run it again when newer sources are there.

(c) Bundesnetzagentur, Marktstammdatenregister, dl-de/by-2-0; (c) BKG, VG250, dl-de/by-2-0;
(c) Statistisches Bundesamt, Gemeindeverzeichnis, dl-de/by-2-0.
"""

import collections
import json
import re
import sys
import zipfile
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path

IN_SERVICE = '35'
AT_SEA = '889'
BATTERY = '524'
PLACES = Path(__file__).resolve().parent.parent / 'data' / 'places'
# How far an outline may stray from the official one, metres; and the steps its points are kept in, degrees.
COARSE = 400
STEP = 0.002

# In each kind of file: the record, and the column its power goes to.
KINDS = {
    'EinheitenSolar': ('EinheitSolar', 'pv'),
    'EinheitenWind': ('EinheitWind', 'wind'),
    'EinheitenBiomasse': ('EinheitBiomasse', 'bio'),
    'EinheitenWasser': ('EinheitWasser', 'hydro'),
    'EinheitenStromSpeicher': ('EinheitStromSpeicher', 'battery'),
}
COLUMNS = ['pv', 'wind', 'bio', 'hydro', 'battery']


def read(job):
    """Net kW by municipality in one file of the export, and how many turbines."""
    path, name, record, kind = job
    want = {t: re.compile(f'<{t}>([^<]*)</{t}>') for t in ('Gemeindeschluessel', 'EinheitBetriebsstatus', 'Nettonennleistung', 'WindAnLandOderAufSee', 'Technologie')}
    kw, count, lost = collections.Counter(), collections.Counter(), 0.0
    with zipfile.ZipFile(path) as z, z.open(name) as f:
        text = f.read().decode('utf-16')
    end = f'</{record}>'
    at = 0
    while (stop := text.find(end, at)) >= 0:
        part = text[at:stop]
        at = stop + len(end)
        get = lambda tag: (m.group(1) if (m := want[tag].search(part)) else '')
        if get('EinheitBetriebsstatus') != IN_SERVICE:
            continue
        power = float(get('Nettonennleistung') or 0)
        if kind == 'wind' and get('WindAnLandOderAufSee') == AT_SEA:
            continue
        if kind == 'battery' and get('Technologie') != BATTERY:
            continue
        key = get('Gemeindeschluessel')
        if not key:
            lost += power
            continue
        kw[key] += power
        if kind == 'wind' and power >= 100:
            count[key] += 1
    return kind, kw, count, lost


def varints(values):
    out = bytearray()
    for v in values:
        u = (v << 1) ^ (v >> 63)
        while u > 127:
            out.append(u & 127 | 128)
            u >>= 7
        out.append(u)
    return bytes(out)


def outline(geometry):
    """How many rings, then for each its number of points and the points, in whole steps of `STEP` degrees:
    the first as it is, each next as its step from the one before. All as zigzag varints."""
    rings = []
    for part in sorted(getattr(geometry, 'geoms', [geometry]), key=lambda p: -p.area):
        points = [(round(x / STEP), round(y / STEP)) for x, y in part.exterior.coords[:-1]]
        kept = [p for i, p in enumerate(points) if p != points[i - 1]]
        if len(kept) < 3:
            continue
        flat, last = [], (0, 0)
        for p in kept:
            flat += [p[0] - last[0], p[1] - last[1]]
            last = p
        rings.append([len(kept), *flat])
        # Islands and far pieces: the largest few say enough.
        if len(rings) == 4:
            break
    return varints([len(rings), *(v for r in rings for v in r)])


def main():
    import geopandas
    import openpyxl
    import shapely

    export, vg250, directory = map(Path, sys.argv[1:4])
    with zipfile.ZipFile(export) as z:
        jobs = [(str(export), n, *KINDS[m.group(1)]) for n in z.namelist() if (m := re.match(r'(\w+?)(_\d+)?\.xml$', n)) and m.group(1) in KINDS]
    kw = {k: collections.Counter() for k in COLUMNS}
    turbines, lost = collections.Counter(), collections.Counter()
    with ProcessPoolExecutor(6) as pool:
        for kind, part, count, without in pool.map(read, jobs):
            kw[kind].update(part)
            turbines.update(count)
            lost[kind] += without

    people = {}
    for r in openpyxl.load_workbook(directory, read_only=True).worksheets[1].iter_rows(values_only=True):
        if str(r[0]) == '60':
            people[f'{r[2]}{r[3]}{r[4]}{r[6]}'] = int(r[9] or 0)

    land = geopandas.read_file(vg250, layer='vg250_gem', columns=['AGS', 'GEN', 'BEZ', 'GF'])
    land = land[land.GF == 4].dissolve('AGS', aggfunc='first').reset_index()
    land['km2'] = land.area / 1e6
    land['middle'] = land.representative_point().to_crs(4326)
    land['geometry'] = shapely.coverage_simplify(land.geometry.values, COARSE)
    shapes = land.set_geometry('geometry').to_crs(4326)

    rows, unknown, shape = [], collections.Counter(), {}
    known = set(land.AGS)
    for k in COLUMNS:
        for key, v in kw[k].items():
            if key not in known:
                unknown[k] += v
    for i, r in shapes.iterrows():
        n = people.get(r.AGS, 0)
        if not n:
            continue  # forest and training grounds that belong to no municipality
        mw = [round(kw[k][r.AGS] / 1000, 1) for k in COLUMNS]
        rows.append([r.AGS, r.GEN, round(r.middle.x, 3), round(r.middle.y, 3), n, round(r.km2, 1), *mw, turbines[r.AGS]])
        shape[r.AGS] = outline(r.geometry)
    rows.sort(key=lambda r: -r[4])

    date = re.search(r'(\d{4})(\d{2})(\d{2})', export.name).groups()
    head = {
        'licence': 'dl-de/by-2-0',
        'credit': [f'Marktstammdatenregister, © Bundesnetzagentur, export of {"-".join(date)}', '© BKG (2025), VG250, changed', '© Statistisches Bundesamt, Gemeindeverzeichnis, 31 December 2024'],
        'columns': ['key', 'name', 'lon', 'lat', 'people', 'km2', *[f'{k} mw' for k in COLUMNS], 'wind turbines'],
        'step': STEP,
    }
    PLACES.mkdir(parents=True, exist_ok=True)
    (PLACES / 'outlines.bin').write_bytes(b''.join(shape[r[0]] for r in rows))
    table = PLACES / 'municipalities.json'
    table.write_text(json.dumps(head, ensure_ascii=False)[:-1] + ',"rows":[\n' + ',\n'.join(json.dumps(r, ensure_ascii=False, separators=(',', ':')) for r in rows) + '\n]}\n', encoding='utf-8', newline='\n')

    print(len(rows), 'municipalities,', sum(r[4] for r in rows), 'people,', table.stat().st_size, 'bytes, outlines', (PLACES / 'outlines.bin').stat().st_size, 'bytes')
    for j, k in enumerate(COLUMNS):
        print(f'{k}: {sum(r[6 + j] for r in rows) / 1000:.2f} GW; in no municipality of today {unknown[k] / 1e6:.3f} GW, without a key {lost[k] / 1e6:.3f} GW')
    print('turbines', sum(r[11] for r in rows), '| without people in the directory:', len(known) - len(rows))


if __name__ == '__main__':
    main()
