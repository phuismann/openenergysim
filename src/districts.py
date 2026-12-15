"""Germany's 400 districts, and which of them each plant and each place with wind turbines lies in:
data/places/districts.json.

    python src/districts.py <vg250_....zip or DE_VG250.gpkg>

The simulation holds wind and sun back district by district and calls each by its European code (NUTS 3).
Needs geopandas. Run it again when districts merge, and after data/plants was read anew.
(c) BKG, VG250, dl-de/by-2-0.
"""

import json
import sys
import zipfile
from pathlib import Path

DATA = Path(__file__).resolve().parent.parent / 'data'
OUT = DATA / 'places' / 'districts.json'
# Codes of NUTS 2021 that the edition of 2024 replaced, all in Thuringia: the simulation still uses them.
EARLIER = {'16063': ['DEG0N', 'DEG0P'], '16066': ['DEG0B'], '16054': ['DEG04'], '16070': ['DEG0F'], '16072': ['DEG0H'], '16073': ['DEG0I']}
TOWNS = ('Kreisfreie Stadt', 'Stadtkreis')


def main():
    import geopandas

    source = Path(sys.argv[1])
    if source.suffix == '.zip':
        with zipfile.ZipFile(source) as z:
            inner = next(n for n in z.namelist() if n.upper().endswith('VG250_KRS.SHP'))
        land = geopandas.read_file(f'zip://{source.as_posix()}!{inner}')
    else:
        land = geopandas.read_file(source, layer='vg250_krs')
    land = land[land.GF == 4].dissolve('AGS', aggfunc='first').reset_index().sort_values('AGS').reset_index(drop=True)
    middle = land.representative_point().to_crs(4326)
    often = land.GEN.value_counts()
    rows = []
    for r, at in zip(land.itertuples(), middle):
        # A district that shares its name with a city says that it is the district.
        name = r.GEN if often[r.GEN] == 1 or r.BEZ in TOWNS else f'{r.BEZ} {r.GEN}'
        rows.append([r.AGS, name, round(at.x, 3), round(at.y, 3), [r.NUTS, *EARLIER.get(r.AGS, [])]])

    def lie_in(points):
        """Each point's row, or that of the nearest district where it lies in none: on a river at the border, at the coast."""
        at = geopandas.GeoSeries(geopandas.points_from_xy(*zip(*points)), crs=4326).to_crs(land.crs)
        found = geopandas.sjoin_nearest(geopandas.GeoDataFrame(geometry=at), land[['geometry']], how='left')
        return [int(i) for i in found[~found.index.duplicated()].index_right]

    plants = json.loads((DATA / 'plants' / 'plants.geojson').read_text(encoding='utf-8'))['features']
    plants = [p for p in plants if p['properties']['fuel'] != 'offshore']
    wind = json.loads((DATA / 'plants' / 'wind-places.json').read_text(encoding='utf-8'))['places']
    on_land = iter(lie_in([(p[1], p[2]) for p in wind if not p[7]]))
    head = {
        'licence': 'dl-de/by-2-0',
        'credit': ['© BKG (2025), VG250, changed'],
        'columns': ['key', 'name', 'lon', 'lat', 'NUTS 3 codes'],
        'about': 'plants: the row of each plant on land, by its id. windPlaces: the same for each place in plants/wind-places.json, in its order, -1 at sea.',
        'plants': dict(zip([p['id'] for p in plants], lie_in([p['geometry']['coordinates'] for p in plants]))),
        'windPlaces': [-1 if p[7] else next(on_land) for p in wind],
    }
    OUT.write_text(json.dumps(head, ensure_ascii=False, separators=(',', ':'))[:-1] + ',"rows":[\n' + ',\n'.join(json.dumps(r, ensure_ascii=False, separators=(',', ':')) for r in rows) + '\n]}\n', encoding='utf-8', newline='\n')
    print(len(rows), 'districts,', len(plants), 'plants,', len(wind), 'places with wind turbines,', OUT.stat().st_size, 'bytes')


if __name__ == '__main__':
    main()
