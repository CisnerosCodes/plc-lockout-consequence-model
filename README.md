# PLC Lockout Consequence Model

Model, data set and interactive map for the paper:

> A. Cisneros and J. Yang, "Evaluating the Impact of PLC Lockout Cyberattacks against Regional Small and Mid-Sized Water Utilities using a Monte Carlo Consequence Analysis," manuscript prepared for IEEE SysCon 2027.

The model estimates what a coordinated attack that locks operators out of internet-reachable programmable logic controllers (PLCs), like the one reported in July 2026, would cost the community water systems of a region, and how much a three-phase hardening path would reduce that cost. It is applied to the 271 community water systems serving up to 100,000 people in the 13-county Alamo Area of Texas, and checked against 966 Minnesota systems.

## Contents

| Path | What it is |
|---|---|
| `model/model.js` | The Monte Carlo consequence model (one dependency-free file; runs in Node.js and in a browser). |
| `model/run_mc.js` | Main regional run, sensitivity analysis and intensity sweep. Writes `results.json`. |
| `model/run_small.js` | The same analysis restricted to small systems (10,000 people or fewer). Writes `results_small.json`. |
| `model/run_mn.js` | Out-of-region check on Minnesota systems. `TOWER=1` gives the elevated-storage variant. Writes `results_mn.json` / `results_mn_tower.json`. |
| `model/results*.json` | The results reported in the paper. |
| `data/systems.json` | The 286 Alamo Area community water systems (271 in scope, `scope: 1`) with the inputs the model uses. |
| `data/build_systems.py` | The cleaning and imputation rules used to build `systems.json`. The raw input file is not included because it names each system (see Data). |
| `data/mn_systems_r0..r9.json` | Minnesota systems with Texas storage and demand profiles drawn by size class, 10 replicates (identifiers are synthetic). |
| `data/build_mn_systems.py`, `data/mn_sdwis_compact.txt` | Script and Minnesota inventory (population, connections, source, owner, wholesaler flag) that rebuild those files exactly: `cd data && python3 build_mn_systems.py`. |
| `data/cohort_summary.json`, `data/mn_cohort_summary.json` | Cohort summaries. |
| `data/region.geojson`, `data/context.geojson` | County outlines for the map. |
| `map/alamo-lockout-simulator.html` | Interactive map. Open it in a browser; it runs the model and replays any simulated attack side by side with and without the hardening path. |

## Running

Requires Node.js 18 or later; no packages are needed.

```
cd model
node run_mc.js 20000 5000   # 20,000 attacks; 5,000 per sensitivity case (about 20 s)
node run_small.js
node run_mn.js
TOWER=1 node run_mn.js
```

All runs use the seed 20261110 and common random numbers, so results reproduce exactly.

## Data

System inventory: U.S. EPA Safe Drinking Water Information System (Envirofacts), retrieved November 2026. Storage, demand and source counts: Texas Commission on Environmental Quality Drinking Water Viewer, retrieved November 2026. Cleaning rules (unit slips, imputation) are in `data/build_systems.py` and Section IV of the paper; imputed values are flagged in the `imp` field.

To avoid pointing at individual utilities, the published data omit system names, EPA identifiers and exact locations. Each system keeps its county and a randomized map position within that county. The model draws exposure at random in every simulated attack; nothing in this repository says that any real system is exposed or vulnerable.

## Notes

- The model contains no attack technique; it describes consequences and defenses.
- Parameters, sources and assumptions are listed in Table I of the paper and in the `DEFAULTS` block of `model/model.js`.
- Generative AI (Claude, Anthropic) was used under the authors' direction to assist with implementation; the authors reviewed the code and are responsible for it.

## License

MIT License; see `LICENSE`. Copyright (c) 2026 Adrian Cisneros and Jeong Yang.
