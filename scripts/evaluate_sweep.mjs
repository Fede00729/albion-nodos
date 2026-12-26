// Does the route inside a map (web/sweep.js) find more than other ways of going around? It scatters
// nodes at random in the places where the game allows them, rides each path and counts what it finds.
// Usage: node scripts/evaluate_sweep.mjs [maps] [worlds per map] [goal: best, top, enchanted or rare]
import { readFileSync } from "node:fs";
import { decode } from "../web/mapview.js";
import * as S from "../web/sweep.js";

const [maps, worlds] = [Number(process.argv[2] ?? 24), Number(process.argv[3] ?? 40)];
const web = new URL("../web/", import.meta.url), read = (f) => JSON.parse(readFileSync(new URL(f, web)));
let seed = 1;
const rand = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
const pick = (list) => list[Math.floor(rand() * list.length)];

/** One possible state of the map: where the wanted nodes are right now. chance(resource, tier): of being there. */
function scatter(map, chance) {
  const nodes = [];
  for (const [resource, levels] of Object.entries(map.counts)) for (const [quality, counts] of Object.entries(levels)) {
    const spots = map.spots.filter((s) => s.resource === resource && s.quality === quality);
    counts.forEach((n, i) => { const tier = map.tiers[resource][quality][i], p = chance(resource, tier);
      for (let k = 0; p && k < n; k++) if (rand() < p) nodes.push({ ...pick(spots), tier }); });
  }
  return nodes;
}

/** Rides a path harvesting everything it sees until the time is over. again(position, seconds left, seen): next path, if any. */
function rideAlong(g, path, nodes, { minutes, speed = S.SPEED, view = S.VIEW, again = () => null }) {
  let left = minutes * 60, got = 0;
  const pending = new Set(nodes), step = 10, been = [];
  const look = (x, z) => { been.push([x, z]); for (const n of pending) if (Math.hypot(n.x - x, n.z - z) <= view) {
    left -= S.nodeSeconds(n.tier); if (left < 0) return; pending.delete(n); got++; } };
  look(...path[0]);
  for (let tries = 0; path && left > 0 && tries < 6; tries++) {
    for (let i = 1; i < path.length && left > 0; i++) {
      const [ax, az] = path[i - 1], [bx, bz] = path[i], d = Math.hypot(bx - ax, bz - az), n = Math.max(1, Math.round(d / step));
      for (let k = 1; k <= n && left > 0; k++) {
        const x = ax + (bx - ax) * k / n, z = az + (bz - az) * k / n;
        left -= d / n * (g.open[S.cellAt(g, x, z)] ? S.DETOUR : S.ROUGH) / speed;
        if (left > 0) look(x, z);
      }
    }
    path = left > 60 ? again(path.at(-1), left, been) : null;
  }
  return got;
}

const others = {
  "wander at random": (map, g, start) => [start, ...Array.from({ length: 40 }, () => { const s = pick(map.spots); return [s.x, s.z]; })],
  "zigzag": (map, g, start) => {
    const [x0, z0, x1, z1] = map.bounds, rows = [];
    for (let z = z0 + 60, k = 0; z < z1 - 30; z += 60, k++) rows.push(...(k % 2 ? [[x1 - 60, z], [x0 + 60, z]] : [[x0 + 60, z], [x1 - 60, z]]));
    return [start, ...(start[1] > (z0 + z1) / 2 ? rows.reverse() : rows)];
  },
  "nearest dense place": (map, g, start, f) => { // what a player who looks at the drawing would do
    const cells = [...f.value.keys()].filter((c) => f.value[c] > 0).sort((a, b) => f.value[b] - f.value[a]).slice(0, Math.ceil(g.open.length * 0.12));
    const left = cells.map((c) => [g.x0 + (c % g.nx + 0.5) * 20, g.z0 + (Math.floor(c / g.nx) + 0.5) * 20]), path = [start];
    while (left.length) { const [x, z] = path.at(-1); left.sort((a, b) => Math.hypot(a[0] - x, a[1] - z) - Math.hypot(b[0] - x, b[1] - z)); path.push(left.shift()); }
    return path;
  },
};

const drawn = read("maps.json").filter((m) => m.id && m.tier >= 6 && m.color === "black");
// what you are after: the two best tiers of the map, only the best, only enchanted nodes, or one creature that can be anywhere
const goals = {
  best: (info) => (r, tier) => (tier >= info.tier - 1 ? S.presence(r, tier) : 0),
  top: (info) => (r, tier) => (tier >= info.tier ? S.presence(r, tier) : 0),
  rare: () => null,
  enchanted: (info) => (r, tier) => (tier >= info.tier - 1 ? S.presence(r, tier) * 0.15 : 0),
};
const situations = { "as assumed": {}, "slower (8 m/s)": { speed: 8 }, "you see less (20 m)": { view: 20 }, "you see more (45 m)": { view: 45 },
  "half the nodes": { fewer: 0.5 }, "double the nodes": { fewer: 2 } };
const mean = (a) => a.reduce((x, y) => x + y, 0) / a.length;
let slowest = 0;
for (const [goal, chanceOf] of Object.entries(goals).filter(([g]) => !process.argv[4] || g === process.argv[4])) {
  const results = {}, promised = [];
  for (let m = 0; m < maps; m++) {
    const info = pick(drawn), map = decode(read(`maps/${info.id}.json`)), g = S.gridOf(map), s = pick(map.spots), start = [s.x, s.z];
    const chance = chanceOf(info), minutes = chance ? [10, 20, 30][m % 3] : [5, 10, 15][m % 3];
    const f = !chance ? S.fieldOf(map, g, () => null, { even: 1 }) : S.fieldOf(map, g, (r, tier) => (chance(r, tier) ? { value: 1, p: chance(r, tier), seconds: S.nodeSeconds(tier) } : null));
    const t0 = performance.now(), plan = S.planSweep(g, f, { start, minutes, worth: chance ? S.WORTH : 0 });
    slowest = Math.max(slowest, performance.now() - t0); promised.push(chance ? plan.found : plan.share);
    const again = (at, left, been) => { const rest = S.planSweep(g, S.without(f, g, been), { start: at, minutes: left / 60, worth: chance ? S.WORTH : 0 }); return rest.path.length > 1 ? rest.path : null; };
    const paths = { planned: plan.path };
    for (const [name, make] of Object.entries(others)) paths[name] = make(map, g, start, f);
    for (let w = 0; w < worlds; w++) for (const [situation, how] of Object.entries(situations)) {
      const nodes = !chance ? [{ ...pick(map.spots), tier: 0 }] : scatter(map, (r, tier) => Math.min(1, chance(r, tier) * (how.fewer ?? 1)));
      for (const [name, path] of Object.entries(paths))
        ((results[situation] ??= {})[name] ??= Array(maps).fill(0))[m] += rideAlong(g, path, nodes, { minutes, ...how, ...(name === "planned" ? { again } : {}) }) / worlds;
    }
  }
  console.log(`\n${goal.toUpperCase()}: promised ${mean(promised).toFixed(2)} nodes per trip, found ${mean(results["as assumed"].planned).toFixed(2)}`);
  for (const [situation, r] of Object.entries(results)) console.log(`  ${situation.padEnd(20)} planned ${mean(r.planned).toFixed(2).padStart(5)} | ` + Object.keys(others).map((name) =>
    `${name} ${mean(r[name]).toFixed(2)} (${((mean(r.planned) / mean(r[name]) - 1) * 100).toFixed(0)}%, wins ${r.planned.filter((x, i) => x > r[name][i]).length}/${maps})`).join(" | "));
}
console.log(`\n${maps} maps x ${worlds} worlds per goal; slowest plan ${slowest.toFixed(0)} ms`);
