# How to contribute

The most useful thing you can give is a correct value with a public source. You need no code for it.

## Correct a value

**On the map.** Open the [map](https://www.powerstate-game.com/live/germany), click a plant, a substation or a
line, and press "Suggest a correction". Enter the value, the reason and the source. An issue opens here
with the JSON text below in it. Press "Create" to send it. You need a GitHub account.

**In the Energy Data Model.** For many values at once, or from your own tools.
[energydatamodel.json](https://github.com/phuismann/openenergysim/releases/download/results/energydatamodel.json) holds the
whole grid and all plants in the open [Energy Data Model](https://www.energydatamodel.org/). Change it with the
model's Python library, or by hand, and send the changed file:

```python
import json
import energydatamodel as edm
import energydatamodel.battery, energydatamodel.grid, energydatamodel.hydro, energydatamodel.solar, energydatamodel.wind

network = edm.grid.Network.from_json(json.load(open("energydatamodel.json", encoding="utf-8")))

def every(element):
    yield element
    for member in getattr(element, "members", []):
        yield from every(member)

line = next(e for e in every(network) if e.extra.get("ref") == "L0216")
line.capacity = 3580                           # MVA, all circuits together
line.extra["reason"] = "The line was upgraded"
line.extra["source"] = "https://..."

json.dump(network.to_json(), open("changed.json", "w", encoding="utf-8"), ensure_ascii=False)
```

Attach the changed file to an issue. Or run `npm run import -- changed.json` yourself: it writes one correction
for each element that differs, and refuses a value without a reason and a source (`--dry` only shows them). Then
open a pull request with the files it wrote.

| What | Class | Value that can be corrected |
|---|---|---|
| Line, direct current line | `Line`, `Link` | `capacity`, `extra.circuits`, `extra.length_km`, `extra.reactance_pu` |
| Station | `JunctionPoint` | `name` |
| Wind at sea, solar, hydro | `WindFarm`, `PVSystem`, `HydroPowerPlant` | `capacity`, `name` |
| Battery | `Battery` | `max_discharge`, `name` |
| Gas, coal, lignite, oil, waste, biomass | `NodeAsset` | `extra.capacity_mw`, `name` |

The model has no class for a plant that burns something, so those are a `NodeAsset`. New elements cannot be
brought in yet. The wind farms on land are read from the register whole and cannot be changed here.

**As a file.** Add one file to `data/corrections/`, named after the date and the subject, for example
`2027-01-10-power-datteln.json`, and open a pull request. Later dates win over earlier ones:

```json
{
  "target": "P0001",
  "set": { "mw": 1052 },
  "reason": "The register shows another net power",
  "source": "https://...",
  "by": "your name, if you want it shown",
  "date": "2027-01-10"
}
```

The ids are on the map and in `data/`. The base files in `data/grid` and `data/plants` are never
edited by hand, so each change keeps its reason and its source.

| Target | Fields |
|---|---|
| `P0001` a plant | `mw` net power, `name` |
| `L0001` a line | `mva` rating of all circuits together, `circuits`, `km`, `xpu` reactance on 100 MVA |
| `S0001` a substation | `name` |

A corrected `circuits` needs its `mva` and `xpu` too. A line that runs at another voltage now takes `kv`, `from` and
`to` together, because it joins other parts of the two substations: both stations must have that voltage.

## Propose a version of Germany

The model can run another Germany beside the one that exists. If you have an idea, open an issue and describe it in
your own words. If you know the numbers, add the file yourself.

A version is one file in `data/versions/`. Its name is the id, for example `without-coal.json`:

| Field | What it holds |
|---|---|
| `name` | up to 40 letters, in English (`en`) and German (`de`) |
| `about` | what is different, and what is not, up to 300 letters each |
| `sources` | public pages with the numbers, such as a law or a plan. Empty for a thought of your own |
| `by`, `date` | your name if you want it shown, and the day |
| `set` | MW that stand in the whole country, in place of what stands there today: `solar`, `wind_onshore`, `wind_offshore`, `lignite`, `coal`, `gas`, `battery` |
| `lines` | direct current lines that are added: `name`, `from` and `to` (380 kV substations in `data/grid/stations.geojson`), `mw`, `kv`, `cable`, `km`, and a rough `path` for the map |

Change one thing at a time, so that it is clear what made the difference. `npm run validate` checks the file. If you need
something that a version cannot change yet, open an issue.

## Where the right values are

- **Plants:** the [Marktstammdatenregister](https://www.marktstammdatenregister.de/MaStR). It shows
  gross and net power: use net.
- **Lines and substations:** [Open Infrastructure Map](https://openinframap.org/), which draws
  OpenStreetMap, and the network operators' own public pages.
- **A wrong route or a missing line:** correct it in [OpenStreetMap](https://www.openstreetmap.org/).
  It reaches this project when the grid is imported again, not with the next run.

Use only sources that anyone can open. Do not send values from a map or database whose licence
does not allow it, and no internal documents of a network operator.

## What helps most

`npm run run` ends with a table of the model against the measured hours, and the page's guide names
the source that is least often on target. Start with the largest plants of that source. Not every
error is in the data: the rules of the model cause some of it.

Check the lines too. The model curtails wind and solar power where a line would be too full, so a line listed with too few
circuits or at the wrong voltage makes it curtail for no reason. The [curtailment view](https://www.powerstate-game.com/live/germany?view=held)
numbers the lines that are the reason at each hour. Click one and compare its circuits and its voltage with the sources above.

## What happens to a suggestion

1. `npm run validate` checks that the target exists, that the value is in its range, and that a
   reason and a source are there. On a pull request this runs by itself.
2. A maintainer opens the source and compares the value.
3. `npm run check -- <file>` runs the same days with and without the correction. The result is a hint, not a
   verdict: a true value can make the totals worse where it uncovers another error.
4. Once merged, the next run uses it. The map marks what was corrected, with the reason and the date.

## Change the code

Read [README.md](README.md) first. If you work with an AI agent, give it [AGENTS.md](AGENTS.md). The code
is under the MIT licence, and so is what you add to it. Before a pull request: `npm run typecheck`, `npm test` and
`npm run validate`. The engine is not public yet, so you can run these three but not the
simulation. A change to the published files must keep to [contract/README.md](contract/README.md).

## Licences

The data keeps the terms of its sources: [data/LICENSE.md](data/LICENSE.md). A correction is published under those
of the part it belongs to. Send only what you may give under them.
