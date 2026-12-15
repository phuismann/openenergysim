# Germany grid model

Germany's transmission grid and power plants as open data that anyone can correct, run on
Powerstate's engine and compared hour by hour with what was measured.

This project makes the data. The Powerstate site only draws it: it reads the files in `out/`, described in
[contract/README.md](contract/README.md). The grid and the plants are there in the open
[Energy Data Model](https://www.energydatamodel.org/) too.

## Set up

```
npm install
npm run engine -- --src=<a Powerstate checkout that has src/largescale>
npm run run
npm run serve
```

`npm run engine` bundles the engine into `engine/dist`. The engine is private and git-ignored.
The first run takes about seven minutes, because the price source allows two calls a minute. Later runs take
seconds. `npm run serve` gives the page on this computer its files at `http://localhost:4180`.

## Commands

| Command | What it does |
|---|---|
| `npm run run` | Fetch, simulate, compare, write `out/`. Start it every 15 minutes. `-- --offline` uses the cache. |
| `npm run import -- <file> --reason="..." --source="..."` | Take a changed `energydatamodel.json` back in, as corrections. |
| `npm run publish` | Run and upload the files that changed to the public store. `publish/task.ps1` starts it every 15 minutes on Windows; the log is `cache/publish.log`. |
| `npm run check -- <file>` | Run the same days with and without one correction and print both errors. |
| `npm run lines` | Set the model's line loads beside the regulator's list of overloaded lines. |
| `npm run validate` | Check `data/` without the engine or the network. |
| `npm test` / `npm run typecheck` | Tests and types. |
| `npm run calibrate` | Choose the forecast stations again and fit their wind (`config/wind.json`). |
| `npm run loadshape` | Read the load curve of 2025 again (`config/load-2025.json`). |
| `python src/wind-places.py <export.zip>` | Read every wind turbine of the register again (`data/plants/wind-places.json`). |
| `python src/municipalities.py <export.zip> <DE_VG250.gpkg> <Auszug_GV.xlsx>` | Read every municipality again: people, plant, outline (`data/places`). |
| `npm run seed` | How `data/` was first made. Not needed again. |

## Correct something

The full guide, with where to find the right values: [CONTRIBUTING.md](CONTRIBUTING.md).

Add one file to `data/corrections/`, for example `2027-01-10-rating-moers.json`:

```json
{
  "target": "L0001",
  "set": { "mva": 1790 },
  "reason": "The line was upgraded in 2025",
  "source": "https://...",
  "by": "your name",
  "date": "2027-01-10"
}
```

| Target | What can be corrected |
|---|---|
| `L0001` a line | `mva`, `circuits`, `km`, `xpu` |
| `S0001` a substation | `name` |
| `P0001` a plant | `mw`, `name` |

`mva` is the rating of all circuits together, so a corrected `circuits` needs its `mva` and `xpu` too.
The base files are never edited by hand, so each correction keeps its reason and its source.
`npm run check` says whether the totals come closer. That is a hint, not a verdict: a true
correction can make the totals worse where it uncovers another error.

## How a run works

1. Fetch DWD's point forecasts (330 stations) and lay them over the engine's 2025 weather.
2. Fetch measured power, border trade and day-ahead prices from Energy-Charts.
3. Hold the biomass plants to what they make in that month of the year
   (`data/plants/biomass-months.json`). Their fuel is the limit, not their installed power.
4. Bring the load to Germany's measured curve of 2025 (`config/load-2025.json`), and set from the
   seven days before the first hour shown what the plants can really do (`src/ready.ts`): the most
   lignite, hard coal and gas made, the least gas made (its heat is wanted at any price), and the
   supply the engine has no source for, about 6 GW.
5. Set two values on the day before the first hour shown: a wind factor and a gas price. The hours
   shown are never used for it.
6. Simulate yesterday to tomorrow in steps of 15 minutes and write the hours.

The weather of past hours is the newest forecast run that covers them, not a measurement.

## What it is not

- **Not every unit by itself.** The engine runs 16 state fleets on the real 220/380 kV grid. A
  corrected plant moves its state's fleet of that fuel.
- **Not a measurement of single lines.** How full a line is comes from the model's load flow alone: measured
  loads of single lines are not public. The pattern can be checked against the lines the operators found
  overloaded most often (`npm run lines`). A single short line can be wrong, and some are: a district's
  power enters at all its substations, not at the real one.
- Plants at sea, oil plants and "other" are on the map but not in the simulation.

## Sources and licences

| Data | Source | Licence |
|---|---|---|
| `data/grid` | © OpenStreetMap contributors, through PyPSA-Eur's prebuilt network v0.7 | ODbL 1.0 |
| `data/plants` | Marktstammdatenregister, © Bundesnetzagentur | dl-de/by-2-0 |
| `data/places` | Marktstammdatenregister, © Bundesnetzagentur; VG250, © BKG (2025), changed; Gemeindeverzeichnis, © Statistisches Bundesamt | dl-de/by-2-0 |
| Forecasts | Deutscher Wetterdienst | free with credit |
| `data/plants/biomass-months.json`, `config/load-2025.json` | Energy-Charts | CC BY 4.0 |
| Units of the plants and their real output | Bundesnetzagentur, SMARD.de | CC BY 4.0 |
| `data/official/overloaded-2023-q4.json` | Bundesnetzagentur, Quartalsbericht Netzengpassmanagement Q4 2023; places by this project | named with credit |
| Measured values | Energy-Charts; prices Bundesnetzagentur, SMARD.de | CC BY 4.0 |

`data/grid` and everything derived from it stays under ODbL 1.0. The code has no licence yet.
