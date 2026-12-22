# How data/grid was made

The lines of `data/grid` from L3000 on, and the stations from S2000 on, come from the circuits that OpenStreetMap describes: each circuit is a line between its own stations, not through every point
where lines cross or share a pylon. What no circuit describes stays as PyPSA-Eur's prebuilt network has it.

Run in this order, with the packages `osmium` and `shapely`. `<work>` is a folder that holds `osm/` for the results, and
the grid as it was before in `model3/`:

1. `power.py <germany.osm.pbf> <work>/osm/power.json`: every power line from 110 kV on, circuit and substation
2. `extra.py <work> <germany.osm.pbf>`, `trafo.py <germany.osm.pbf> <work>/osm/trafo.json`: parts without a tag, outlines, transformers
3. `compare.py`, `accept.py`, `build.py <work> <work>/model3`: how many circuits and which wires each line has
4. `couplers.py <work>`: which connections between 380 and 220 kV are real transformers
5. `rebuild.py <work> <work>/model3 <work>/model5`: the new grid

`circuits.py <work>` tells how complete the circuits of the map are. The extract is Geofabrik's, © OpenStreetMap contributors, ODbL 1.0.
