# How to contribute

The most useful thing you can give is a correct value with a public source. You need no code for it.

## Correct a value

**On the map.** Open the grid model page, select a plant, a substation or a line, and select
"Suggest a correction". Enter the value, the reason and the source. The page makes the JSON text
below for you. Once this project has a public address (`config/publish.json`), the page opens an
issue there with the text in it. Until then it copies the text.

**As a file.** Add one file to `data/corrections/`, named after the date and the subject, for example
`2027-01-power-datteln.json`, and open a pull request:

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

A corrected `circuits` needs its `mva` and `xpu` too.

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

## What happens to a suggestion

1. `npm run validate` checks that the target exists, that the value is in its range, and that a
   reason and a source are there. On a pull request this runs by itself.
2. A maintainer opens the source and compares the value.
3. `npm run check -- <file>` runs the same days with and without the correction. The result is a hint, not a
   verdict: a true value can make the totals worse where it uncovers another error.
4. Once merged, the next run uses it. The map marks what was corrected, with the reason and the date.

## Change the code

Read [README.md](README.md) first. Before a pull request: `npm run typecheck`, `npm test` and
`npm run validate`. The engine is private, so without it you can run these three but not the
simulation. A change to the two published files must keep to [contract/README.md](contract/README.md).

## Licences

A correction to the grid is published under ODbL 1.0 with the rest of `data/grid`. A correction to a
plant is published with the plants. Send only what you may give under these terms.
