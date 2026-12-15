"""Open the dataset with the Energy Data Model's own library, and write it again unchanged.

    pip install energydatamodel
    python src/edm_check.py out/energydatamodel.json

Also the shortest example of how to work with the file: see `change` below.
"""

import collections
import json
import sys

import energydatamodel as edm
import energydatamodel.battery
import energydatamodel.grid
import energydatamodel.hydro
import energydatamodel.solar
import energydatamodel.wind

path = sys.argv[1]
with open(path, encoding='utf-8') as f:
    told = json.load(f)
network = edm.grid.Network.from_json(told)


def every(element):
    yield element
    for member in getattr(element, 'members', []):
        yield from every(member)


def change(ref, **values):
    """Change an element by this project's id, for example change('L0216', capacity=3580)."""
    element = next(e for e in every(network) if e.extra.get('ref') == ref)
    for key, value in values.items():
        if hasattr(element, key):
            setattr(element, key, value)
        else:
            element.extra[key] = value


print(network.name, network.extra['version'])
for kind, n in collections.Counter(type(e).__name__ for e in every(network)).most_common():
    print(f'{n:6d} {kind}')

again = network.to_json()
same = {e['id'] for e in told['members'][0]['members']} == {e['id'] for e in again['members'][0]['members']}
print('read and written again' if same else 'NOT the same after a round trip')

if len(sys.argv) > 2:
    # python src/edm_check.py out/energydatamodel.json changed.json: an example of a change.
    change('L0216', capacity=3580, reason='An example', source='https://example.org')
    with open(sys.argv[2], 'w', encoding='utf-8') as f:
        json.dump(network.to_json(), f, ensure_ascii=False)
    print('wrote', sys.argv[2])
sys.exit(0 if same else 1)
