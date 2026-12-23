"""Generate web/demo.json (sample data for the page) with the simulator.
Zones and numbers are MADE UP. Usage: python scripts/generate_demo.py"""
import datetime as dt
import json
import pathlib
import sys

ROOT = pathlib.Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "src"))

import model as m  # noqa: E402
import routes  # noqa: E402
import simulator as sim  # noqa: E402

NAMES = {  # fantasy names, so they are not mistaken for real zones (in Spanish, like the page)
    "yellow-1": "Valle Ámbar", "yellow-2": "Colinas Doradas", "yellow-3": "Prado Sereno",
    "yellow-4": "Bosque Claro", "red-1": "Estepa Roja", "red-2": "Cañón Bermejo",
    "red-3": "Llanura del Lobo", "red-4": "Paso Ceniza", "black-1": "Tundra Negra",
    "black-2": "Pantano Hondo", "black-3": "Cumbres Grises", "black-4": "Estepa del Mamut",
}


def main(output=ROOT / "web" / "demo.json"):
    tmp = ROOT / "demo_tmp.db"
    world = sim.World(5)
    con = sim.new_db(tmp)
    world.build(con)
    sim.populate(con, world, 2, 3, strategy="measurement")
    network = routes.graph(con)
    base = next(z for z, *_ in world.zones if any(nd.is_mammoth for nd in world.by_zone[z]))
    for h in (3, 10, 18):
        world.session(con, "hunt_free", base, sim.START + dt.timedelta(days=2, hours=h), 60, network=network)
    players = ["demo@ejemplo.com", "amigo@ejemplo.com"]
    n = lambda z: NAMES.get(z, z)
    data = {
        "zones": [dict(name=n(r["name"]), tier=r["tier"], color=r["color"], position=i)
                  for i, r in enumerate(con.execute("SELECT * FROM zones ORDER BY rowid"))],
        "connections": [dict(zone_a=n(r["zone_a"]), zone_b=n(r["zone_b"]), minutes=round(r["minutes"], 1))
                       for r in con.execute("SELECT * FROM connections")],
        "nodes": [dict(id=r["id"], zone=n(r["zone"]), label=r["label"], resource=r["resource"], tier=r["tier"])
                  for r in con.execute("SELECT * FROM nodes ORDER BY id")],
        "obs": [dict(id=r["id"], node_id=r["node_id"], ts=r["ts"], state=r["state"],
                     enchantment=r["enchantment"], calf=r["calf"], minutes=None,
                     player=players[(m.parse_ts(r["ts"]).hour // 6) % 2])  # two "players" by time of day
                for r in con.execute("SELECT * FROM observations ORDER BY id")],
        "sessions": [],
    }
    con.close()
    tmp.unlink()
    output.write_text(json.dumps(data, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    print(f"{output}: {len(data['nodes'])} nodes, {len(data['obs'])} observations")


if __name__ == "__main__":
    main()
