# The published files, contract 1

`src/types.ts` (`RunFile`, `VersionsFile`, `DaysFile`, `GridFile`, `UnitsFile`, `MunicipalitiesFile`, `OutlinesFile`) is the
exact shape. All but `energydatamodel.json` carry `contract: 1` and `kind`. A change that breaks a reader raises `contract`; a reader refuses a number it does not know.
New fields may be added without raising it.

**run.json**, new with every run

- `from` (UTC) and `hours`: every list holds one value an hour from there.
- `series`: `load, wind, solar, lignite, coal, gas, biomass, hydro, net, price`, each with `model`,
  `measured` (null where not known yet) and `score` over the hours both hold. MW; `price` in EUR/MWh;
  `net` is net imports, so exports are negative.
- `borders` contains MW into Germany. From `rules` 7 on it is what was agreed on the exchange, for the country as it is.
  Under `rules` 6 it moved with the price around that. In another version of the country (`versions.json`) it
  moves as that version's price moves away from the price of the country as it is.
  The reported border flows include grid redispatch. National net imports also include residual balancing and
  the Luxembourg adjustment. Missing future schedules repeat the preceding day where available.
- `storage` is optional in contract 1. Each row has a state `id` and separate `battery` and `pumped` traces.
  `mw` and `mwh` are installed power and energy, `initial` is MWh before warm-up. `charge` and `discharge`
  are gross hourly mean grid MW. `stored` holds MWh at each hour boundary, including the final one.
  All values are simulated. Older runs without these fields cannot supply this breakdown.
- `states`: MW each state sends out (`net`), needs (`load`, without the losses of the grid) and makes of each source
  (`made`), simulated only. `installed` is the MW of each source that stands there, the farms at sea with the state
  they feed. A plant's share of its state's `made` is an estimate, and a page must call it one.
- `lines`: how full each line is, as base64 bytes (`LineLoads` in `src/types.ts`): a signed byte for each
  line of `grid.json` in its order, frame after frame, `everyHours` apart. A byte times `step` is percent of
  the line's rating; positive runs from the line's `from` to its `to`. `secure` is the percent an alternating
  current line is held to. Simulated only, and never to be shown as measured.
- `relief`: what the model does so that no line is too full (`Relief` in `src/types.ts`). Simulated only.
  - `places`: the districts and states that the lists below count in, as `[NUTS 3 code or state, name, lon, lat]`.
  - `held`: curtailment. For each hour three numbers a place, the largest first: its place in `places`, MW of wind and
    sun held back there, and percent of what they could make. The model limits each quarter-hour cut to the district's
    available output and shares any remainder within its state. MW are hourly averages and sum to the model's total cut.
    Percentages use the full hour's potential, including quarters without cuts. Both values can be fractional.
  - `plans`: one every `everyHours`, sampled in the last quarter of that hour. `lines` are those that would be over `secure`
    without the plan, how full they would be, and who takes most off them. From `rules` 9 on they are those that would be over
    what they may carry if one circuit of the grid failed: `failing` is how full the worst failure would make each, in percent of
    what it may carry in the weather of the hour, `without` is the load before any failure, in percent of its rating, and what
    is taken off a line is taken off it in that failure. `swaps` says who makes less and who makes
    as many MW more in its place: `held` (wind and sun), `plants` or `border` (trade with a neighbour). From `rules` 9 on
    nobody is on both sides in one plan. `moved` and `borders` are the sums by place and by neighbour.
  - The grid has 220 and 380 kV only, so a bottleneck in a smaller line is not in it.
- `sky`: the wind at 100 m, the cloud, the rain and the sunlight the run was made under, as base64 bytes (`SkyFrames` in
  `src/types.ts`). The wind is the model's input, so it carries the tuned wind factor. The sunlight is the forecast's own.
- `tuning`: the values set on the days before, and from which hours: the wind and the sun factor on up to a week, the gas
  price on the last day. Null if there were too few.
- `gridVersion`: the `version` of the grid file it ran on. A reader loads `grid.json` again when it changes.
- `versions`: other versions of Germany that were run beside it: name, description, sources and what they changed. Their
  runs are in `versions.json`. Absent where there are none.

**versions.json**, new once an hour

- `versions`: one entry for each file in `data/versions`, over the same hours (`from`, `hours`) as the run file and on the
  same weather and load. Nothing in it is measured.
- `series` and `borders`: `model` is the version, `today` the country as it is, both simulated in the same minute. Show
  `today` as today's model, never as a measurement.
- `today`: the `lines` and the `relief` of the country as it is, from that same run, in the shapes below. Take these to
  show what a version changes: the run file may be newer.
- `figures`: `[today, version]` over all hours: GWh curtailed (`held`), mean price in EUR/MWh, renewable share of the load
  in percent (`green`), g of CO2 for each kWh made in Germany (imports are not in it), GWh of net imports, and how many
  lines are over their limit at a time (`over`). `heldToday` is MW curtailed today, hour by hour.
- `added`: the lines that the version adds, in the shape of the grid file's. `lines` holds first the lines of `grid.json`
  in their order and then these.
- `states`, `lines` and `relief` are as in the run file. `relief` is shorter: the largest swaps and the fullest lines only.
- A reader shows a version only where its `from` and `gridVersion` are those of the run file.

**days.json**, new once a day, and while the operators still correct their figures of the last week

- `days`: the last 31 finished days, the newest last. A day runs from midnight to midnight in Germany: `date`, its first
  hour `from` (UTC) and its `hours`, 23 or 25 when the clocks change. It comes out between one and two at night, once its
  last hour is measured.
- `series`: as in `run.json`, with `model`, `measured` and `score` over the day. The model's hours are its last word on
  them: run on the day after, tuned on the day before. Where `gridVersion` is null the model did not run on that day, and
  its values are null. The first day it ran is 14 December 2026.
- `borders`: MWh into Germany over the day by neighbour, measured and model.
- `held`: MW the model curtailed, hour by hour, and `heldMost`: the three places with the most of it, in MWh.
- `co2`: g for each kWh made in Germany, over the day (`measured`, `model`) and `hourly` as measured. Only lignite, hard coal
  and gas count, at 1,119, 860 and 394 g a kWh (Umweltbundesamt, Climate Change 16/2026, table 4).
- `frequency`: the lowest and the highest second of the day in Hz, measured in Freiburg, and when. Null where it is not known.

**grid.json**, new when the data changes

- `stations`, `lines`, `plants` with the corrections applied; `corrected` lists the corrections on each.
  A line's `path` is flat: lon, lat, lon, lat.
- `windPlaces`: every place with wind turbines, as `[name, lon, lat, MW, turbines, hub height m, rotor m,
  1 at sea, district]`. 0 where a height or rotor is not known. For drawing: the simulation has its own turbines.
- `districts`: `[NUTS 3 code, name, lon, lat, official key, MW of solar on roofs and in small parks]`. A plant's
  `district` and the last value of a wind place count in this list, -1 at sea. The official key is the first five
  digits of the keys in `municipalities.json`. A farm at sea has `feeds` instead: the state it sends its power to.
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
