# The published files, contract 1

`src/types.ts` (`RunFile`, `GridFile`, `UnitsFile`) is the exact shape. These three carry `contract: 1`
and `kind`. A change that breaks a reader raises `contract`; a reader refuses a number it does not know.
New fields may be added without raising it.

**run.json**, new with every run

- `from` (UTC) and `hours`: every list holds one value an hour from there.
- `series`: `load, wind, solar, lignite, coal, gas, biomass, hydro, net, price`, each with `model`,
  `measured` (null where not known yet) and `score` over the hours both hold. MW; `price` in EUR/MWh;
  `net` is net imports, so exports are negative.
- `borders`: the same by neighbour, MW into Germany.
- `states`: MW each state sends out (`net`) and needs (`load`, without the losses of the grid), simulated only.
- `lines`: how full each line is, as base64 bytes (`LineLoads` in `src/types.ts`): a signed byte for each
  line of `grid.json` in its order, frame after frame, `everyHours` apart. A byte times `step` is percent of
  the line's rating; positive runs from the line's `from` to its `to`. `secure` is the percent an alternating
  current line is held to. Simulated only, and never to be shown as measured.
- `sky`: the wind at 100 m and the cloud the run was made under, as base64 bytes (`SkyFrames` in
  `src/types.ts`). The wind is the model's input, so it carries the tuned wind factor.
- `tuning`: the two values set on the day before, and from which hours. Null if there were too few.
- `gridVersion`: the `version` of the grid file it ran on. A reader loads `grid.json` again when it changes.

**grid.json**, new when the data changes

- `stations`, `lines`, `plants` with the corrections applied; `corrected` lists the corrections on each.
  A line's `path` is flat: lon, lat, lon, lat.
- `windPlaces`: every place with wind turbines, as `[name, lon, lat, MW, turbines, hub height m, rotor m,
  1 at sea]`. 0 where a height or rotor is not known. For drawing: the simulation has its own turbines.
- A line's `ends` are the names of what it leads to, its `name` the two together. `abroad` holds the
  country's code for an end outside Germany.
- `editable`: what may be corrected and in which range.
- `suggestUrl`: an https address that takes `?title=` and `&body=`, such as a repository's
  `/issues/new`. Null while there is none. Set in `config/publish.json`.

**units.json**, new about once a day

- `plants`: by the plant's id in `grid.json`, its `company` and its `units` as the regulator lists them: name, MW,
  the year it went into service, `running`, `reserve` or `paused`, and whether it gives heat.
- A unit's `out` is measured MW, one value an hour from `from`. Only units of 100 MW and more have it. The
  operators publish it about five days late, so the newest hours are never of today.
- `model`: what the model made by source in the days up to the run file's first hour, so that a page can lay
  it beside `out`. A day it did not run is null.

**municipalities.json** and **outlines.json**, new when the data changes

- `rows`: every municipality, largest first, as `columns` names it: official key, name, middle, people, km², MW of
  solar, wind, biomass, hydro and batteries in service, wind turbines. The first two digits of the key are the state.
- `outlines.json` holds their outlines in the same order, as base64 (`OutlinesFile` in `src/types.ts`, read by
  `readOutlines` in `src/places.ts`). They are coarse: within about 400 m. For a map close up only.
- There is no figure of what a single municipality uses or makes. A page can share a state's `load` by people, and a
  source by MW and weather, and must call that an estimate. Show the credits: both licences ask for it.

**energydatamodel.json**, new when the data changes

- The grid, the plants and the wind farms in the Energy Data Model (energydatamodel.org, 0.12): one `Network`,
  read with `energydatamodel.grid.Network.from_json`. `extra.ref` is the id in `grid.json`.

Serve them with `access-control-allow-origin: *` and a short cache time.
