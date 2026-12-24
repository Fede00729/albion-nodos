# albion-nodos

[![Tests](https://github.com/Fede00729/albion-nodos/actions/workflows/tests.yml/badge.svg)](https://github.com/Fede00729/albion-nodos/actions/workflows/tests.yml)

A smart notebook for gathering in Albion Online: you log by hand what you see, and the tool
estimates respawn times, hot zones, which nodes are back and the best route for the time you
have. It does not read the game in any way.

Try the page right now, in demo mode: `cd web && python -m http.server 8000` and open `http://localhost:8000`.
The page is in Spanish; everything else is in English.

## Structure

| Folder | What is in it |
|---|---|
| `src/` | model, logging, analysis, routes, simulator and validation (Python) |
| `web/` | the shared page |
| `supabase/` | tables and security rules of the shared database |
| `tests/`, `scripts/` | tests and utilities |
| `private/` | your databases and notes; it is created automatically and never pushed |

## Quick start

```bash
uv venv && source .venv/bin/activate    # or: python3 -m venv .venv
uv pip install -r requirements-dev.txt  # or: pip install -r requirements-dev.txt
python -m pytest                        # all tests green
python src/simulator.py compare --seed 1   # simulated experiment: route vs random
```

Practice with generated data without touching your real database:

```bash
python src/simulator.py populate --days 7 --db sim.db
ALBION_DB=sim.db python src/analysis.py
ALBION_DB=sim.db python src/routes.py yellow-1 60 --round-trip
ALBION_DB=sim.db python src/validate.py
```

## Real use

```bash
python src/record.py zone "Bridgewatch Hinterlands" 6 red
python src/record.py connection "Bridgewatch Hinterlands" "Sunfire Steppe" 4
python src/record.py session start free --zone "Bridgewatch Hinterlands"
python src/record.py obs "Bridgewatch Hinterlands" bridge-1 harvested --resource wood --tier 6 --enc 2
python src/record.py obs "Bridgewatch Hinterlands" bridge-1 empty --ago 3
python src/record.py session end --silver 180000

python src/analysis.py                 # respawn, hot zones, ready nodes, mammoths, hunts
python src/routes.py "Bridgewatch Hinterlands" 60
python src/experiment.py draw          # which strategy to use in the next session
```

### Mammoths (circuit to get the calf)

```bash
python src/record.py session start hunt_free --zone "<home zone>"
python src/record.py mammoth "<zone>" lake-1 killed --minutes 3
python src/record.py mammoth "<zone>" lake-1 killed --calf     # it dropped!
python src/record.py mammoth "<zone>" ruins-2 absent
python src/routes.py "<home zone>" 90 --mode hunt              # circuit to repeat
python src/analysis.py mammoths                                # calf rate and estimated hours
python src/simulator.py hunt --seed 1                          # test in the simulated world
```

The zone names above are examples: use the ones you see on your map.
