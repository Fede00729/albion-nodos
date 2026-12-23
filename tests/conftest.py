import datetime as dt
import pathlib
import sys

import pytest

ROOT = pathlib.Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "src"))

from db import connect  # noqa: E402

T0 = dt.datetime(2026, 3, 2, 12, 0, tzinfo=dt.timezone.utc)


@pytest.fixture
def con(tmp_path):
    c = connect(tmp_path / "test.db")
    yield c
    c.close()


def row(node_id, minute, state, enc=None, resource="wood", tier=6, color="red",
         zone="Z", label="n"):
    """In-memory observation with the same shape load_observations returns."""
    return dict(node_id=node_id, zone=zone, label=label, resource=resource, tier=tier,
                color=color, ts=(T0 + dt.timedelta(minutes=minute)).isoformat(),
                state=state, enchantment=enc)


def populate(con, zones, connections=(), nodes=(), obs=()):
    """zones: [(name, tier, color)]; connections: [(a, b, min)];
    nodes: [(zone, label, resource, tier)]; obs: [(label, minute, state, enc)]"""
    con.executemany("INSERT INTO zones VALUES (?, ?, ?)", zones)
    for a, b, w in connections:
        con.execute("INSERT INTO connections VALUES (?, ?, ?)", (a, b, w))
        con.execute("INSERT INTO connections VALUES (?, ?, ?)", (b, a, w))
    ids = {}
    for z, label, rec, tier in nodes:
        ids[label] = con.execute("INSERT INTO nodes (zone, label, resource, tier) VALUES (?, ?, ?, ?)",
                              (z, label, rec, tier)).lastrowid
    for label, minute, state, enc in obs:
        con.execute("INSERT INTO observations (node_id, ts, state, enchantment) VALUES (?, ?, ?, ?)",
                    (ids[label], (T0 + dt.timedelta(minutes=minute)).isoformat(), state, enc))
    con.commit()
    return ids
