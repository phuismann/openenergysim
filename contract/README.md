# The two published files, contract 1

`src/types.ts` (`RunFile`, `GridFile`) is the exact shape. Both files carry `contract: 1` and
`kind`. A change that breaks a reader raises `contract`; a reader refuses a number it does not know.
New fields may be added without raising it.

**run.json**, new with every run

- `from` (UTC) and `hours`: every list holds one value an hour from there.
- `series`: `load, wind, solar, lignite, coal, gas, biomass, hydro, net, price`, each with `model`,
  `measured` (null where not known yet) and `score` over the hours both hold. MW; `price` in EUR/MWh;
  `net` is net imports, so exports are negative.
- `borders`: the same by neighbour, MW into Germany.
- `states`: MW each state sends out, simulated only.
- `sky`: the wind at 100 m and the cloud the run was made under, as base64 bytes (`SkyFrames` in
  `src/types.ts`). The wind is the model's input, so it carries the tuned wind factor.
- `tuning`: the two values set on the day before, and from which hours. Null if there were too few.
- `gridVersion`: the `version` of the grid file it ran on. A reader loads `grid.json` again when it changes.

**grid.json**, new when the data changes

- `stations`, `lines`, `plants` with the corrections applied; `corrected` lists the corrections on each.
  A line's `path` is flat: lon, lat, lon, lat.
- `windPlaces`: every place with wind turbines, as `[name, lon, lat, MW, turbines, hub height m, rotor m,
  1 at sea]`. 0 where a height or rotor is not known. For drawing: the simulation has its own turbines.
- `editable`: what may be corrected and in which range.
- `suggestUrl`: an https address that takes `?title=` and `&body=`, such as a repository's
  `/issues/new`. Null while there is none. Set in `config/publish.json`.

Serve both with `access-control-allow-origin: *` and a short cache time.
