// Computes with web/model.js the same things tests/test_js_parity.py computes in Python.
import { readFileSync } from "node:fs";
import * as M from "../web/model.js";

const d = JSON.parse(readFileSync(process.argv[2], "utf8"));
const now = new Date(d.now);
if (d.catalog) d.catalog.maps = new Map(Object.entries(d.catalog.maps));
const rows = M.enrich(d).filter((r) => new Date(r.ts) < now);
const res = M.summarizeRespawn(M.respawnIntervals(rows));
const windows = {};
for (const [rec, tier] of d.groups) windows[`${rec}|${tier}`] = M.estimate(res, rec, tier);
const pmax = Object.fromEntries(M.pMaxByColor(rows, res));
const network = M.graph(d.zones, d.connections);
const ctx = new M.Context(d, now);
const probs = {};
for (const [zone, ns] of ctx.nodes) for (const n of ctx.details(zone)) probs[n.id] = n.p;
const plan = M.planRoute(ctx, network, d.start, 60, { roundTrip: true });
const ctxc = new M.Context(d, now, M.DEFAULT_METHOD, "hunt");
const circuits = Object.fromEntries(d.zones.map((z) => [z.name, M.circuit(ctxc, network, z.name, 90)]));
const kills = rows.filter((r) => r.resource === "mammoth" && r.state === "harvested");
console.log(JSON.stringify({
  windows, pmax, probs, weights: Object.fromEntries([...ctx.nodes.values()].flat().map((n) => [n.id, n.w])),
  plan: { value: plan.value, min: plan.min, zones: plan.stops.map((p) => p[0]) },
  circuits, mammoths: M.MAMMOTHS,
  rate: M.calfRate(kills.length, kills.reduce((s, r) => s + (r.calf || 0), 0)),
}));
