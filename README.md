# Open Energy Sim

> [!WARNING]
> ## Under heavy development
>
> This project started in December 2026 and changes a lot. Data, code and file formats can still change, and some of
> the results are wrong. Check a number before you rely on it.
>
> **You are welcome to join, and so is your AI agent.** Point it to [AGENTS.md](AGENTS.md), which has the rules, the
> checks and a few good first tasks. Please read what it wrote before you open a pull request.

A model of Germany's power system that we build together. Its data is open and anyone can correct it: every 220 and
380 kV line, the power plants, the wind turbines, and what each municipality has of its own. A simulation runs on it
every 15 minutes, from yesterday to tomorrow, and is set beside what was really measured. It also works out how full each
line is, and [where wind and solar power is curtailed](#curtailment) because a line is full.

Because it is a model and not only data, it can also show [a Germany that does not exist](#show-another-germany): with
the planned north-south lines, with the wind and solar power of 2030, or without coal.

**[See it run](https://www.powerstate-game.com/live/germany)** ·
**[How it works](https://www.powerstate-game.com/live/germany/how-it-works)** ·
[auf Deutsch](https://www.powerstate-game.com/de/live/deutschland)

## Goals

- Rapid development of an open German energy system model, for experimentation, discussion and a little bit of fun.
- The simulation engine is to be made public later as well.

## Curtailment

On a windy night the turbines in the north can make more power than the lines to the south can carry. Some of them then
have to make less, and plants in other places make more. The model works this out for every hour from yesterday to tomorrow
and for each district. The map has [a view for it](https://www.powerstate-game.com/live/germany?view=held): where power is
curtailed, which lines are the reason, and who steps in.

[![Map of Germany with the curtailed wind and solar power as a heat map, strongest on the North Sea coast, beside lists of the districts, the full lines and the plants that step in](docs/curtailment.jpg)](https://www.powerstate-game.com/live/germany?view=held)

*Simulated, 16 December 2026 at 3:00: 7.58 GW curtailed, 22% of what wind and sun could make. Pink to white is curtailed,
teal makes more instead, and the numbers mark lines that would be too full.*

The figures are in the [newest results](#what-is-here): `relief` in `run.json` has every hour and district, `held` in
`days.json` has the finished days. All of it comes from the model, and [not all curtailment](#what-it-is-not) is in it. If a
line has a wrong value, the model can curtail for no reason, so [checking those lines](AGENTS.md#good-first-tasks) helps a lot.

The map also shows [the grid alone](https://www.powerstate-game.com/live/germany?view=lines), the
[wind](https://www.powerstate-game.com/live/germany?view=wind) and the
[sunlight](https://www.powerstate-game.com/live/germany?view=sun), the trade at each border, and a summary of every finished
day with how near the model was.

## Correct something

A correct value with a public source is the most useful thing you can give. You need no code for it.

- **On the [map](https://www.powerstate-game.com/live/germany):** click a plant, a line or a substation and press
  "Suggest a correction". An issue opens here with your value in it.
- **Many values at once:** change the whole model with Python, in the open
  [Energy Data Model](https://www.energydatamodel.org/) format.
- **As a file:** add one to [data/corrections](data/corrections) and open a pull request.

[CONTRIBUTING.md](CONTRIBUTING.md) says how, and where the right values are. For AI agents there is
[AGENTS.md](AGENTS.md).

## Show another Germany

What if the new lines were there? What if there was no coal? A version of Germany is one small file in
[data/versions](data/versions): what is different, in megawatts or in lines, and a sentence about it. Once it is merged,
the model runs it every hour beside the country as it is, and the map shows both.

[![The same map with the wind and solar power of 2030 on today's grid: far more is curtailed, in all of northern Germany](docs/version-2030.jpg)](https://www.powerstate-game.com/live/germany?version=targets-2030&view=held)

*The same hour with the wind and solar power that German law sets as the target for 2030, on today's grid and with today's
load: 21.67 GW curtailed instead of 7.58. Simulated.*

A version looks like this:

```json
{
  "name": { "en": "Without coal", "de": "Ohne Kohle" },
  "about": { "en": "Without lignite and hard coal plants. Everything else as today.", "de": "..." },
  "sources": [],
  "by": "your name, if you want it shown",
  "date": "2026-12-17",
  "set": { "lignite": 0, "coal": 0 }
}
```

An idea is enough: [open an issue](https://github.com/phuismann/openenergysim/issues/new?template=version.md) and say
what you want to see. [CONTRIBUTING.md](CONTRIBUTING.md#propose-a-version-of-germany) has what a version can change.

## What is here

| Folder | What is in it |
|---|---|
| `data/grid` | 971 substations and junctions, 1,073 lines, cables and transformers (GeoJSON) |
| `data/plants` | 1,422 plants and stores, every place with wind turbines, biomass by month, and where each wind farm at sea lands and since when (`sea.json`) |
| `data/places` | 10,752 municipalities: people, solar, wind, biomass, hydro and batteries, and their outlines. The 400 districts |
| `data/corrections` | What was corrected, each with its reason and its source |
| `data/versions` | Other versions of Germany that run beside the country as it is |
| `data/official` | The lines the operators found overloaded most often, to check the line loads against |
| `src` | Everything around the simulation: weather, measured values, comparison, export, checks |
| `contract` | The files that come out of it, for anyone who wants to build on them |

The [newest results](https://github.com/phuismann/openenergysim/releases/tag/results) are release files, copied a few
times a day: the [run](https://github.com/phuismann/openenergysim/releases/download/results/run.json),
the [finished days](https://github.com/phuismann/openenergysim/releases/download/results/days.json),
the [other versions of Germany](https://github.com/phuismann/openenergysim/releases/download/results/versions.json),
the [grid](https://github.com/phuismann/openenergysim/releases/download/results/grid.json),
the [plant units](https://github.com/phuismann/openenergysim/releases/download/results/units.json),
the [municipalities](https://github.com/phuismann/openenergysim/releases/download/results/municipalities.json),
their [outlines](https://github.com/phuismann/openenergysim/releases/download/results/outlines.json)
and the [Energy Data Model](https://github.com/phuismann/openenergysim/releases/download/results/energydatamodel.json).
[contract/README.md](contract/README.md) describes them. An API to get, correct and add data is planned.

## The engine is not here yet

The simulation runs on the engine of [Powerstate](https://www.powerstate-game.com), an energy tycoon game. That
engine is still private and is to be made public later. Until then you can use and correct all of the data, check
your changes and work on everything in `src`, but not make a run yourself:

```
npm install
npm run validate      # is the data whole, and every correction in its range?
npm test
npm run typecheck
```

A pull request is checked the same way. Once a correction is merged, the next run uses it, and the map marks it
with its reason.

## How a run works

1. Fetch DWD's point forecasts (330 stations) and lay them over the engine's 2025 weather. Their wind is given at 10 m.
   It is brought to 100 m for each station, and for the month and the hour, because the two are close by day and far
   apart by night, and from the day around the hour and the nearest other stations, because a still hour on the ground
   is not always a calm above (`config/wind.json`). It is read at the 39 stations with a wind record of their own, and
   at another only where none of them is near.
2. Fetch measured power, border trade and day-ahead prices from Energy-Charts.
3. Bring the engine's plants of 2025 to today (`src/engine.ts`): wind and sun by what was built since, the turbines on
   land to what they made in 2025 at the same wind (in a storm no more than four fifths of their power is there at once),
   the sun to what reaches the public grid, each state's farms at sea to those that feed in there by now
   (`data/plants/sea.json`), biomass to what it makes in that month of the year
   (`data/plants/biomass-months.json`), and the pumped storage of the register added.
4. Bring the load to Germany's measured curve of 2025 (`config/load-2025.json`), with the holidays and the days around
   Christmas and New Year at their real date (`src/calendar.ts`). Set from the
   seven days before the first hour shown what the plants can really do (`src/ready.ts`): the most lignite and hard coal
   of the newest hours that paid for all of it, so that a block out of service counts as gone, and the price from which
   they ran; the mean of hydro; the most and the least gas, and the least lignite and hard coal (a block does not stop
   for one cheap night, and heat is wanted at any price); and the supply the engine has no source for, about 5 GW.
5. Set three values on the days before the first hour shown: a factor for the wind and one for the sun on up to a
   week, and a gas price on the last day, read under the wind and the sun that day had. The more alike the days
   of the week were, the more of the wind's factor is taken: what a single day is off by has mostly faded two days later.
   The hours shown are never used for it.
6. Clear one German price for generation, battery and pumped-hydro orders and trade every
   quarter-hour (`src/trade.ts`). What crosses each border was agreed on the exchange the day before, and the
   country's own plants and stores make the rest. Each storage fleet bids the opportunity cost of energy over a rolling day
   (`src/storage.ts`). The accepted volumes change its own inventory at delivery.
7. Simulate yesterday to tomorrow in steps of 15 minutes and write the hours.
8. Write down what was done for full lines (`src/relief.ts`). Every quarter-hour the engine compares the market's plan
   with the lines. The grid must stand if any one circuit fails (`src/secure.ts`), and a line carries what the weather of
   the hour allows (`src/ampacity.ts`). Where that would not hold, wind and sun before the line are curtailed or a plant
   makes less, and another place makes more. The facts about single places are in `src/gridrules.ts`.
9. Put each finished day together (`src/days.ts`): what was measured, and what the model had made of it. That is the
   record of how well it does, day after day.
10. Once an hour, run each version of Germany on the same inputs (`src/versions.ts`). Nobody agreed any
    trade with a version: its neighbours trade as with the country as it is, and more or less as its price moves away
    from that country's. New direct current lines are set so
    that the other lines stay clear of their limits (`src/links.ts`).

The weather of past hours is the newest forecast run that covers them, not a measurement.

## What it is not

- **Not a forecast of the trade.** What crosses the borders follows from the weather and the plants of all of Europe,
  which are not in it, so it is taken as agreed. Hours without a price or an agreed trade yet take those of the day
  before, moved with the load less wind and sun as they moved in 2025. In another version of Germany each border answers
  to the price, up to its rating. The battery study has [assumptions of its own](docs/battery-study.md).
- **Not every unit by itself.** The engine runs 16 state fleets on the real 220/380 kV grid. A
  corrected plant moves its state's fleet of that fuel.
- **Not a measurement of single lines.** How full a line is comes from the model's load flow alone: measured
  loads of single lines are not public. The pattern can be checked against the lines the operators found
  overloaded most often (`npm run lines`). A single short line can be wrong, and some are: a district's
  power enters at all its substations, not at the real one.
- **Not a plan for a version of Germany.** A version changes one thing for three days of today's weather. It has no costs
  of building it, no new load, and no answer from the rest of Europe but the price at the border.
- **Not all curtailment.** The grid has 220 and 380 kV only. What is held back for a smaller line is not in it, and one
  wrong line can hold back wind for no reason. The regulator's
  [quarterly reports](https://www.bundesnetzagentur.de/DE/Fachthemen/ElektrizitaetundGas/Versorgungssicherheit/Netzengpassmanagement/start.html)
  have the real sums.
- **Not a measurement of single municipalities.** What one needs is shared from its state's load by people, so a
  town with heavy industry comes out too low.
- Plants at sea, oil plants and "other" are on the map, but a change to them does not change the simulation. The farms
  at sea that it runs with are in `data/plants/sea.json`.

## Commands

| Command | What it does |
|---|---|
| `npm run validate` | Check `data/` without the engine or the network. |
| `npm test` / `npm run typecheck` | Tests and types. |
| `npm run import -- <file> --reason="..." --source="..."` | Take a changed `energydatamodel.json` back in, as corrections. |
| `python src/wind-places.py <export.zip>` | Read every wind turbine of the register again (`data/plants/wind-places.json`). |
| `python src/municipalities.py <export.zip> <DE_VG250.gpkg> <Auszug_GV.xlsx>` | Read every municipality again: people, plant, outline (`data/places`). |
| `python src/districts.py <vg250.zip>` | Read the districts again, and which of them each plant lies in (`data/places/districts.json`). Needed after a new `data/plants`. |

These need the engine:

| Command | What it does |
|---|---|
| `npm run engine -- --src=<a Powerstate checkout that has src/largescale/gridrules.ts>` | Bundle the engine into `engine/dist`, which is git-ignored. |
| `npm run run` | Fetch, simulate, compare, write `out/`. The first run takes about seven minutes, because the price source allows two calls a minute. Later ones take seconds. `-- --offline` uses the cache, `-- --back=31` fills in the last 31 days of `days.json` with what was measured. |
| `npm run serve` | Give the page on this computer its files at `http://localhost:4180`. |
| `npm run check -- <file>` | Run the same days with and without one correction and print both errors. |
| `npm run lines` | Set the model's line loads beside the regulator's list of overloaded lines. |
| `npm run publish` | Run and upload the files that changed. `publish/task.ps1` starts it every 15 minutes on Windows. |
| `npm run calibrate` | Choose the forecast stations again and fit their wind (`config/wind.json`). |
| `npm run loadshape` | Read the load curve of 2025 again (`config/load-2025.json`). |
| `npm run seed` | How `data/` was first made. Not needed again. |

## Licences

The code is under the [MIT licence](LICENSE). The data keeps the terms of its sources, which
[data/LICENSE.md](data/LICENSE.md) lists: the grid is under ODbL 1.0, because it comes from OpenStreetMap, and the
rest asks for credit.
