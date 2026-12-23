"""Every report runs from the terminal, not only through its functions."""
import os
import subprocess
import sys

import pytest

import simulator as sim
from conftest import ROOT

pytestmark = pytest.mark.slow


@pytest.fixture(scope="module")
def sim_db(tmp_path_factory):
    path = tmp_path_factory.mktemp("commands") / "sim.db"
    world = sim.World(0)
    con = sim.new_db(path)
    world.build(con)
    sim.populate(con, world, 3, 3, strategy="measurement")
    con.close()
    return path


@pytest.mark.parametrize("command, expected", [
    ("analysis.py", "Respawn times"),
    ("analysis.py zones --method interval", "Hot zones"),
    ("analysis.py ready", "Empty nodes"),
    ("analysis.py mammoths", "Mammoths"),
    ("analysis.py hunt", "Hunts"),
    ("routes.py yellow-1 60 --round-trip", "Route from yellow-1"),
    ("routes.py yellow-1 90 --mode hunt", "Mammoth circuit from yellow-1"),
    ("validate.py --since 2026-01-02", "Method: robust"),
    ("experiment.py draw --mode hunt", "Next session"),
    ("experiment.py result", "route vs free"),
])
def test_command_runs(sim_db, command, expected):
    script, *args = command.split()
    r = subprocess.run([sys.executable, str(ROOT / "src" / script), *args], capture_output=True, text=True,
                       env=dict(os.environ, ALBION_DB=str(sim_db)))
    assert r.returncode == 0, r.stderr
    assert expected in r.stdout
