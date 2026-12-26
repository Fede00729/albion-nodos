"""Local database connection and schema (SQLite, no external dependencies).

Databases live in private/data/, which is never pushed to the repo. The ALBION_DB environment
variable picks another one: a bare name (sim.db) is looked up there; a path (./x.db, /tmp/x.db) is used as is.
"""
import os
import pathlib
import sqlite3
import sys

ROOT = pathlib.Path(__file__).resolve().parents[1]
DATA_DIR = ROOT / "private" / "data"


def resolve_db_path(name):
    """A bare name goes to DATA_DIR, whatever folder the command runs from; a path is respected."""
    return pathlib.Path(name) if "/" in str(name) or os.sep in str(name) else DATA_DIR / name


DB_PATH = resolve_db_path(os.environ.get("ALBION_DB") or "albion.db")

# Mark (PRAGMA application_id) for databases created by import_data.py and simulator.py. Only marked
# databases may be rebuilt from scratch, so one with hand-logged data is never overwritten.
GENERATED_MARK = 0x414C4247

RESOURCES = ("wood", "stone", "ore", "fiber", "hide", "mammoth")
# Kinds of mammoth: only the common one respawns on a schedule; the others turn up at random.
MAMMOTH_KINDS = ("common", "ancient", "aspect", "guardian")
COLORS = ("blue", "yellow", "red", "black", "avalon")
STATES = ("full", "empty", "harvested")
HUNT_RESULTS = ("seen", "killed", "failed", "died", "stolen")
STRATEGIES = ("route", "free", "watch", "hunt_route", "hunt_free")

SCHEMA = f"""
CREATE TABLE IF NOT EXISTS zones (
    name   TEXT PRIMARY KEY,
    tier   INTEGER,
    color  TEXT CHECK (color IN {COLORS})
);

-- Map graph: which zones touch and how many minutes it takes to cross from one to the other
-- (portal to portal, at your pace, mounted). Used to plan routes.
CREATE TABLE IF NOT EXISTS connections (
    zone_a   TEXT NOT NULL REFERENCES zones(name),
    zone_b   TEXT NOT NULL REFERENCES zones(name),
    minutes  REAL NOT NULL CHECK (minutes > 0),
    PRIMARY KEY (zone_a, zone_b)
);

-- A node is a fixed point on the map. Creature spawn spots are nodes too (resource 'mammoth'):
-- there 'harvested' = you killed it, 'full' = it was alive and you did not kill it (or failed),
-- 'empty' = it was not there. Resource and tier never change; enchantment does (it is rolled
-- again on every respawn), so it belongs to the observation.
CREATE TABLE IF NOT EXISTS nodes (
    id        INTEGER PRIMARY KEY,
    zone      TEXT NOT NULL REFERENCES zones(name),
    label     TEXT NOT NULL,          -- your own nickname: "north-lake", "west-gate-2"
    resource  TEXT NOT NULL CHECK (resource IN {RESOURCES}),
    tier      INTEGER NOT NULL,
    x         REAL,                   -- optional: position in the game's map coordinates (y = the game's z)
    y         REAL,
    kind      TEXT CHECK (kind IN {MAMMOTH_KINDS}),  -- mammoths only; NULL = common
    UNIQUE (zone, label)
);

-- full      = you saw it with charges and left it alone
-- harvested = you emptied it (so it was full; this is the exact start of the timer)
-- empty     = you found it without charges
CREATE TABLE IF NOT EXISTS observations (
    id           INTEGER PRIMARY KEY,
    node_id      INTEGER NOT NULL REFERENCES nodes(id),
    ts           TEXT NOT NULL,     -- ISO 8601 in UTC
    state        TEXT NOT NULL CHECK (state IN {STATES}),
    enchantment  INTEGER CHECK (enchantment BETWEEN 0 AND 4),
    calf         INTEGER CHECK (calf IN (0, 1)),   -- creatures only: did it drop a calf?
    minutes      REAL,                             -- creatures only: fight length
    note         TEXT,
    player       TEXT                              -- who logged it (shared page)
);

-- Encounters with creatures that have NO fixed spot (optional; for mammoths use
-- 'record.py mammoth'). They move around, so they are logged by zone and not as a node.
--   seen    = you found it and did not attack
--   killed  = you killed and skinned it
--   failed  = you attacked and had to give up (it healed, you ran out of resources, etc.)
--   died    = you died trying (to the creature or to another player)
--   stolen  = another player took it
CREATE TABLE IF NOT EXISTS hunts (
    id           INTEGER PRIMARY KEY,
    zone         TEXT NOT NULL REFERENCES zones(name),
    creature     TEXT NOT NULL,     -- "mammoth", "bear", ...
    tier         INTEGER NOT NULL,
    enchantment  INTEGER CHECK (enchantment BETWEEN 0 AND 4),
    ts           TEXT NOT NULL,     -- ISO 8601 in UTC
    result       TEXT NOT NULL CHECK (result IN {HUNT_RESULTS}),
    minutes      REAL,              -- fight + skinning time
    hides        INTEGER,           -- units obtained
    gear         TEXT,              -- build or set used, for comparison
    note         TEXT
);

-- Play sessions, needed for the route vs free experiment (experiment.py).
--   route      = you followed routes.py
--   free       = you played as usual (control group)
--   watch      = measurement protocol: back and forth between 2 neighboring zones
--   hunt_route = hunt following 'routes.py --mode hunt'
--   hunt_free  = hunt on your usual path (control)
CREATE TABLE IF NOT EXISTS sessions (
    id          INTEGER PRIMARY KEY,
    started_at  TEXT NOT NULL,
    ended_at    TEXT,
    strategy    TEXT NOT NULL CHECK (strategy IN {STRATEGIES}),
    start_zone  TEXT,
    silver      INTEGER,           -- optional: silver earned (if you sell what you gathered)
    note        TEXT,
    player      TEXT
);

CREATE INDEX IF NOT EXISTS ix_obs_node_ts ON observations (node_id, ts);
CREATE INDEX IF NOT EXISTS ix_hunts_zone_ts ON hunts (zone, ts);
"""


# Columns added after the first version: older databases get them automatically.
NEW_COLUMNS = {
    "observations": {"calf": "INTEGER", "minutes": "REAL", "player": "TEXT"},
    "sessions": {"player": "TEXT"},
    "nodes": {"kind": "TEXT"},
}


def is_generated(path):
    con = sqlite3.connect(path)
    try:
        return con.execute("PRAGMA application_id").fetchone()[0] == GENERATED_MARK
    except sqlite3.DatabaseError:  # the file is not a SQLite database
        return False
    finally:
        con.close()


def recreate(path):
    """New empty database for generated data (imported or simulated). If the file already exists,
    it is replaced only if it was generated too; otherwise stop without touching it."""
    p = resolve_db_path(path)
    if p.exists():
        if not is_generated(p):
            sys.exit(f"Not touching '{p}': it already exists and may hold your own data. "
                     "Pick another name with --db, or move that file if you no longer want it.")
        p.unlink()
    con = connect(p)
    con.execute(f"PRAGMA application_id = {GENERATED_MARK}")
    return con


def connect(path=None):
    path = pathlib.Path(path or DB_PATH)
    if path.parent == DATA_DIR:
        DATA_DIR.mkdir(parents=True, exist_ok=True)  # not shipped with the repo
    con = sqlite3.connect(path)
    con.row_factory = sqlite3.Row
    con.execute("PRAGMA foreign_keys = ON")
    con.executescript(SCHEMA)
    for table, cols in NEW_COLUMNS.items():
        existing = {r["name"] for r in con.execute(f"PRAGMA table_info({table})")}
        for col, type_ in cols.items():
            if col not in existing:
                con.execute(f"ALTER TABLE {table} ADD COLUMN {col} {type_}")
    return con
