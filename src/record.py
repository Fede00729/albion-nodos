"""Log zones, connections, nodes and hunts from the terminal.

Examples:
  python src/record.py zone "Bridgewatch Hinterlands" 6 red
  python src/record.py connection "Bridgewatch Hinterlands" "Sunfire Steppe" 4
  python src/record.py obs "Bridgewatch Hinterlands" north-lake harvested --resource wood --tier 6 --enc 2
  python src/record.py obs "Bridgewatch Hinterlands" north-lake empty --ago 5
  python src/record.py mammoth "<zone>" lake-1 killed --minutes 4        # you killed it, no calf
  python src/record.py mammoth "<zone>" lake-1 killed --calf             # it dropped a calf!
  python src/record.py mammoth "<zone>" lake-1 absent                    # it was not there
  python src/record.py mammoth "<zone>" lake-1 alive --note "outplayed"  # there, but you did not kill it
  python src/record.py hunt "<zone>" bear 6 killed --hides 40 --gear "bow"   # other creatures
  python src/record.py session start route --zone "Bridgewatch Hinterlands"
  python src/record.py session end --silver 250000
  python src/record.py recent
  python src/record.py undo        # delete the last logged observation
"""
import argparse
import datetime as dt
import sys

from db import COLORS, STATES, STRATEGIES, RESOURCES, HUNT_RESULTS, connect
from model import MAMMOTHS


def ts_utc(minutes_ago=0):
    t = dt.datetime.now(dt.timezone.utc) - dt.timedelta(minutes=minutes_ago)
    return t.isoformat(timespec="seconds")


def ensure_zone(con, name):
    if not con.execute("SELECT 1 FROM zones WHERE name = ?", (name,)).fetchone():
        con.execute("INSERT INTO zones (name) VALUES (?)", (name,))
        print(f"(Zone '{name}' created without tier or color; complete it with the 'zone' command)")


def cmd_zone(con, a):
    con.execute(
        "INSERT INTO zones (name, tier, color) VALUES (?, ?, ?) "
        "ON CONFLICT(name) DO UPDATE SET tier = excluded.tier, color = excluded.color",
        (a.name, a.tier, a.color),
    )
    print(f"Zone saved: {a.name} (T{a.tier}, {a.color})")


def cmd_connection(con, a):
    if a.zone_a == a.zone_b:
        sys.exit("A zone cannot connect to itself.")
    ensure_zone(con, a.zone_a)
    ensure_zone(con, a.zone_b)
    for x, y in ((a.zone_a, a.zone_b), (a.zone_b, a.zone_a)):  # the map is two-way
        con.execute(
            "INSERT INTO connections (zone_a, zone_b, minutes) VALUES (?, ?, ?) "
            "ON CONFLICT(zone_a, zone_b) DO UPDATE SET minutes = excluded.minutes",
            (x, y, a.minutes),
        )
    print(f"Connection: {a.zone_a} <-> {a.zone_b} ({a.minutes:g} min)")


def get_node(con, a):
    row = con.execute(
        "SELECT id FROM nodes WHERE zone = ? AND label = ?", (a.zone, a.label)
    ).fetchone()
    if row:
        return row["id"]
    if not (a.resource and a.tier):
        sys.exit(f"Node '{a.label}' is new: pass --resource and --tier the first time.")
    ensure_zone(con, a.zone)
    cur = con.execute(
        "INSERT INTO nodes (zone, label, resource, tier, x, y) VALUES (?, ?, ?, ?, ?, ?)",
        (a.zone, a.label, a.resource, a.tier, a.x, a.y),
    )
    print(f"New node: {a.zone} / {a.label} ({a.resource} T{a.tier})")
    return cur.lastrowid


def cmd_obs(con, a):
    node_id = get_node(con, a)
    enc = None if a.state == "empty" else a.enc
    con.execute(
        "INSERT INTO observations (node_id, ts, state, enchantment, note) VALUES (?, ?, ?, ?, ?)",
        (node_id, ts_utc(a.ago), a.state, enc, a.note),
    )
    extra = f" .{enc}" if enc else ""
    print(f"Logged: {a.label} -> {a.state}{extra}")


MAMMOTH_STATE = {"killed": "harvested", "alive": "full", "absent": "empty"}


def cmd_mammoth(con, a):
    """Spot where a mammoth appears. Stored as a node with resource 'mammoth'."""
    row = con.execute("SELECT id, resource FROM nodes WHERE zone = ? AND label = ?",
                       (a.zone, a.spot)).fetchone()
    if row and row["resource"] != "mammoth":
        sys.exit(f"'{a.spot}' already exists in {a.zone} as a {row['resource']} node: use another nickname.")
    if row:
        node_id = row["id"]
    else:
        ensure_zone(con, a.zone)
        node_id = con.execute(
            "INSERT INTO nodes (zone, label, resource, tier, kind) VALUES (?, ?, 'mammoth', ?, ?)",
            (a.zone, a.spot, MAMMOTHS[a.kind][0], a.kind)).lastrowid
        print(f"New mammoth spot: {a.zone} / {a.spot} ({a.kind}, T{MAMMOTHS[a.kind][0]})")
    if a.calf and a.state != "killed":
        sys.exit("--calf only makes sense with 'killed'.")
    state = MAMMOTH_STATE[a.state]
    con.execute(
        "INSERT INTO observations (node_id, ts, state, enchantment, calf, minutes, note) "
        "VALUES (?, ?, ?, ?, ?, ?, ?)",
        (node_id, ts_utc(a.ago), state, None if state == "empty" else a.enc,
         (1 if a.calf else 0) if state == "harvested" else None, a.minutes, a.note))
    extra = "  CALF!" if a.calf else ""
    print(f"Logged: mammoth {a.spot} -> {a.state}{extra}")


def cmd_hunt(con, a):
    ensure_zone(con, a.zone)
    con.execute(
        """INSERT INTO hunts (zone, creature, tier, enchantment, ts, result,
                                 minutes, hides, gear, note)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
        (a.zone, a.creature, a.tier, a.enc, ts_utc(a.ago), a.result,
         a.minutes, a.hides, a.gear, a.note),
    )
    print(f"Hunt logged: {a.creature} T{a.tier}.{a.enc} in {a.zone} -> {a.result}")


def cmd_session(con, a):
    open_session = con.execute("SELECT id, strategy FROM sessions WHERE ended_at IS NULL "
                          "ORDER BY id DESC LIMIT 1").fetchone()
    if a.action == "start":
        if not a.strategy:
            sys.exit("Choose the strategy: " + ", ".join(STRATEGIES))
        if open_session:
            sys.exit(f"There is already an open session (#{open_session['id']}). Close it with 'session end'.")
        con.execute("INSERT INTO sessions (started_at, strategy, start_zone, note) VALUES (?, ?, ?, ?)",
                    (ts_utc(a.ago), a.strategy, a.zone, a.note))
        print(f"Session started: {a.strategy}")
    else:
        if not open_session:
            sys.exit("There is no open session.")
        con.execute("UPDATE sessions SET ended_at = ?, silver = ?, note = COALESCE(?, note) WHERE id = ?",
                    (ts_utc(a.ago), a.silver, a.note, open_session["id"]))
        print(f"Session #{open_session['id']} ({open_session['strategy']}) closed.")


def cmd_recent(con, a):
    rows = con.execute(
        """SELECT o.ts, n.zone, n.label, n.resource, n.tier, o.state, o.enchantment
           FROM observations o JOIN nodes n ON n.id = o.node_id
           ORDER BY o.ts DESC, o.id DESC LIMIT ?""",
        (a.n,),
    ).fetchall()
    for f in rows:
        enc = f".{f['enchantment']}" if f["enchantment"] else ""
        print(f"{f['ts'][:16]}  {f['zone']:<28} {f['label']:<18} "
              f"{f['resource']} T{f['tier']}{enc:<3}  {f['state']}")


def cmd_undo(con, a):
    f = con.execute("SELECT id FROM observations ORDER BY id DESC LIMIT 1").fetchone()
    if not f:
        print("Nothing to undo.")
        return
    con.execute("DELETE FROM observations WHERE id = ?", (f["id"],))
    print(f"Deleted observation #{f['id']}.")


def parser():
    p = argparse.ArgumentParser(description="Albion Online node log")
    sub = p.add_subparsers(dest="cmd", required=True)

    z = sub.add_parser("zone", help="create or update a zone")
    z.add_argument("name")
    z.add_argument("tier", type=int)
    z.add_argument("color", choices=COLORS)

    c = sub.add_parser("connection", help="two neighboring zones and the minutes to cross")
    c.add_argument("zone_a")
    c.add_argument("zone_b")
    c.add_argument("minutes", type=float)

    o = sub.add_parser("obs", help="log an observation of a node")
    o.add_argument("zone")
    o.add_argument("label", help="node nickname, e.g. north-lake")
    o.add_argument("state", choices=STATES)
    o.add_argument("--resource", choices=RESOURCES, help="only the first time you log the node")
    o.add_argument("--tier", type=int, help="only the first time you log the node")
    o.add_argument("--enc", type=int, default=0, choices=range(4), help="enchantment 0-3 (.4 are timed events, not nodes: do not log them)")
    o.add_argument("--ago", type=float, default=0, help="minutes ago (if you log late)")
    o.add_argument("--x", type=float)
    o.add_argument("--y", type=float)
    o.add_argument("--note")

    k = sub.add_parser("hunt", help="log a hunt or sighting of a creature without a fixed spot")
    k.add_argument("zone")
    k.add_argument("creature")
    k.add_argument("tier", type=int)
    k.add_argument("result", choices=HUNT_RESULTS)
    k.add_argument("--enc", type=int, default=0, choices=range(4))
    k.add_argument("--minutes", type=float)
    k.add_argument("--hides", type=int)
    k.add_argument("--gear")
    k.add_argument("--ago", type=float, default=0)
    k.add_argument("--note")

    s = sub.add_parser("session", help="mark the start or end of a play session")
    s.add_argument("action", choices=("start", "end"))
    s.add_argument("strategy", nargs="?", choices=STRATEGIES)
    s.add_argument("--zone")
    s.add_argument("--silver", type=int)
    s.add_argument("--ago", type=float, default=0)
    s.add_argument("--note")

    mm = sub.add_parser("mammoth", help="log a mammoth spot: killed, alive or absent")
    mm.add_argument("zone")
    mm.add_argument("spot", help="nickname of the place where it appears, e.g. lake-1")
    mm.add_argument("state", choices=tuple(MAMMOTH_STATE))
    mm.add_argument("--calf", action="store_true", help="it dropped a calf")
    mm.add_argument("--minutes", type=float, help="fight length")
    mm.add_argument("--kind", choices=tuple(MAMMOTHS), default="common", help="only the first time: common and "
                    "ancient are T8; aspect (Old White's Aspect) and guardian (Old White) are T6")
    mm.add_argument("--enc", type=int, default=0, choices=range(4))
    mm.add_argument("--ago", type=float, default=0)
    mm.add_argument("--note")

    u = sub.add_parser("recent", help="show the latest observations")
    u.add_argument("-n", type=int, default=15)

    sub.add_parser("undo", help="delete the last observation")
    return p


def main(argv=None):
    a = parser().parse_args(argv)
    con = connect()
    {"zone": cmd_zone, "connection": cmd_connection, "obs": cmd_obs, "hunt": cmd_hunt, "mammoth": cmd_mammoth,
     "session": cmd_session, "recent": cmd_recent, "undo": cmd_undo}[a.cmd](con, a)
    con.commit()


if __name__ == "__main__":
    main()
