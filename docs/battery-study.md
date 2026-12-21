# Storage and cross-border clearing

These rules apply to both cases of the paired battery study. The regular Germany model shares its auction and its storage, but takes the trade of the country as it is as agreed (rules 7, `src/trade.ts`). The grid, load, plant, weather and dispatch engine are the national model’s own. The study adds 60 GW and 240 GWh at 88% round-trip efficiency, split by state shares of installed wind. The scale comes from the [Fraunhofer IEE study for BSW-Solar, pp. 6 and 15](https://www.solarwirtschaft.de/wp-content/uploads/2026/09/20260914_FraunhoferIEE_BSW-Studie_Final.pdf). Geography, fees, trading rules and December results are model assumptions or outputs.

## Market

The coordinator takes 15-minute steps. Each quarter has one national auction, one redispatch plan and one delivery. This is a rolling simulation. The real day-ahead auction handles many [quarter-hour delivery periods](https://www.epexspot.com/sites/default/files/download_center_files/SDAC%20PR%20-%2015-Minute%20MTU%20in%20SDAC%20-%20implemented.pdf) together. The model omits linked block orders, reserve contracts, individual traders and full European flow-based coupling.

A border offers its scheduled imports at the German reference price. A one-euro move above the reference increases imports by its rating divided by its annual mean price and the depth multiplier. Each curve saturates at the physical border rating in either direction. Missing future hours repeat the previous day where possible. Without a known exchange, the curve crosses zero at the foreign price. Both cases use the identical rule. The default multiplier is 1, an assumption. Set GRID_BORDER_DEPTH to 0.5 or 2 to test the response. Grid redispatch may use up to 15% of each rating within remaining headroom. The reported German price is the price at which storage, domestic supply, demand and border offers balance. A failed clearing at a price limit stops the run.

## Storage

Existing batteries, new batteries and pumped storage have separate power, capacity, efficiency and energy by state. The engine’s pooled store is disabled for both offers and delivery. A saved state retains the separate inventories. A legacy state supplies only a total, so the first split uses equal fill percentages within the state. New batteries inherit zero energy.

Each hour the model builds a day of indicative national supply curves from plant offers, weather, load and border schedules. The approximation holds current fuel inputs and the regional temperature used by the offer function. For each future period, 24 volume increments in each direction estimate how the fleet itself changes prices. Each technology values the expected cost of buying or selling that share of aggregate power. A backward dynamic programme allocates each internal MWh to its highest-value future use. The terminal value is the median projected selling price net of costs and conversion. Negative future prices are floored at zero in the continuation calculation to avoid crediting a simultaneous loss cycle. The current auction can clear at negative prices.

Hourly forecasts are split at the rolling quarter boundary. Each quarter the actual inventory limits orders submitted for the next 15 minutes. Square-root conversion losses apply on each leg. Pumped hydro uses 75% round trip. Batteries retain their own efficiencies. Variable costs per grid MWh and leg average €2.50 for batteries and €1 for pumps, split over four cost bands from 62.5% to 137.5% of the mean. These are assumptions. The engine’s €1/MWh interpolation allows partial acceptance. State fleets can still move together, especially identical units facing the same national price.

Accepted storage volumes are binding. The physical generation stack covers residual need after storage injection and grid redispatch. Generation and borders supply grid adjustments. Local mismatches enter balancing, including the return of excess imports when generation has reached zero. National net imports also include the Luxembourg adjustment. Quarterly grid plans are sampled in the last quarter of every second displayed hour. Line statistics use mean signed flow for the sampled hour, after redispatch, before map rounding. The study counts each non-transformer AC line above 70% once across 36 samples.

## Reproduce

With the matching local engine and cached weather, schedules, tuning and initial state, run

```powershell
node --experimental-strip-types --no-warnings src/run-battery-study.ts cache/battery-study
```

For the December comparison set GRID_STUDY_SNAPSHOT to the absolute path of the original solver snapshot and append --frozen-r5 to the command. That option loads the 18 December inventory only and replays the full warm-up and all 72 hours with current code. Choose a separate output directory. The regular publisher uses the new cache key. The study does not write to the publisher.

The runner repeats the zero-addition case and checks schedules, state energy, storage limits and losses, border caps, delivery, load shedding, curtailment and quarter-to-hour aggregation. Its study.json includes battery, pumped and added-only series at each state and the national quarter-hour ledger. Both map files carry independent modelled storage traces. Ending inventories carry value and may differ. A short winter window cannot establish annual savings.
