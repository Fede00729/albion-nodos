// Which way to go inside a map, and between maps, with nothing logged yet: only with what the game
// files say (where each thing can appear, how many the game hands out, where the exits are).
// Page only, because it needs the drawings; model.js and routes.py plan with what you logged.
// No interface here, so that it can be tested with Node (scripts/evaluate_sweep.mjs).
//
// How it decides:
//   1. The map is split in cells. Each cell is worth what you expect to find in it: the nodes the game
//      hands out, shared among the places where they can appear.
//   2. Riding shows everything within VIEW, so a path is worth the cells it reveals, once each.
//   3. It adds the detour that gives the most per second until the time is over, and then tries many
//      small changes, keeping the ones that improve it. Time = riding + harvesting what you find.

export const SPEED = 12;          // meters per second galloping (5.5 x 2.2, a T5 Swiftclaw, wiki)
export const DETOUR = 1.15;       // real paths go around things
export const ROUGH = 1.6;         // the same through areas without resources (cliffs, water, camps)
export const LOADING = 10;        // seconds to change maps
export const VIEW = 30;           // meters around you in which you notice a node or a mammoth
export const STOP = 10;           // seconds lost to dismount and mount again
export const PORTAL_MINUTES = 90; // life of the way back of the S.A.F.E. Portal
const HARVEST = { 4: 4, 5: 6, 6: 8, 7: 10, 8: 15 };      // seconds per charge (harvestables.xml)
const CHARGES = { 4: 2, 5: 2.5, 6: 2.5, 7: 4, 8: 5 };    // average guess: half of the maximum
// Charges a node gets back per hour with everything quiet: chargeupchance / respawntimeseconds
const REGROWTH = { 4: 19.5, 5: 6.5, 6: 1.02, 7: 0.27, 8: 0.215 };
const QUIET_HOURS = 0.75;         // guess: time since somebody emptied it, already slowed down by the zone's activity
const HERD = 0.5, MOST = 0.9;     // hide comes from animals, which come back whole in 7.5 to 22.5 min; and nothing is sure
export const WORTH = 0.35;         // a detour has to give at least this part of what the route gives per minute; if not, better go to another map
const CELL = 20, STOPS = 120, SHORTLIST = 8, EFFORT = 1.2e6; // how hard it searches (EFFORT: cells looked at, so that a phone can do it)

// Groups of nodes of one material that the in-game minimap marks for 24 hours. The game picks the tier of the
// small ones (10 nodes, all alike) with these weights; the medium ones (40 nodes) mix three. By map tier.
export const SOURCE_HOURS = 24;
export const SMALL_SOURCE = { 5: { 5: 0.83, 4: 0.17 }, 6: { 6: 0.55, 5: 0.28, 4: 0.17 }, 7: { 7: 0.29, 6: 0.63, 5: 0.08 }, 8: { 8: 0.26, 7: 0.26, 6: 0.48 } };
const MEDIUM_SOURCE = { 5: { 5: 20, 4: 12, 3: 8 }, 6: { 6: 20, 5: 13, 4: 7 }, 7: { 7: 12, 6: 19, 5: 9 }, 8: { 8: 6, 7: 11, 6: 23 } };
const SPREAD = { small: 22, medium: 65 };                // meters from its center to the last node

/** How many nodes of each tier a group has: {tier: amount}. Small ones of unknown tier give the average. */
export function sourceNodes(size, mapTier, tier = null) {
  if (size === "medium") return { ...MEDIUM_SOURCE[mapTier] };
  return tier ? { [tier]: 10 } : Object.fromEntries(Object.entries(SMALL_SOURCE[mapTier] ?? {}).map(([t, w]) => [t, 10 * w]));
}

/** Points spread evenly inside a group, to know which part of it a path reveals. */
export function sourcePoints({ x, z, size }) {
  const n = size === "medium" ? 40 : 10;
  return Array.from({ length: n }, (_, i) => { const r = SPREAD[size] * Math.sqrt((i + 0.5) / n), a = i * 2.4; return { x: x + r * Math.cos(a), z: z + r * Math.sin(a) }; });
}

/** Emptying a big group can take longer than the time there is: counts only the nodes that fit in that many seconds. */
export function inTime(nodes, seconds) {
  const work = nodes.reduce((sum, n) => sum + n.p * n.seconds, 0), share = Math.min(1, seconds / (work || 1));
  return nodes.map((n) => ({ ...n, p: n.p * share }));
}

/** The same field, but passing by those points comes before anything else (what they have does not change). */
export function prefer(field, g, points) {
  const value = field.value.slice(), bonus = value.reduce((a, b) => a + b, 0) || 1;
  for (const p of points) value[cellAt(g, p.x, p.z)] += bonus;
  return { ...field, value, plain: field.value };
}

/** Whether a path goes by a point. */
export const passes = (path, { x, z }, reach = VIEW + CELL) => path.some(([bx, bz], i) => {
  const [ax, az] = path[Math.max(0, i - 1)], d = (bx - ax) ** 2 + (bz - az) ** 2;
  const t = d ? Math.max(0, Math.min(1, ((x - ax) * (bx - ax) + (z - az) * (bz - az)) / d)) : 0;
  return Math.hypot(ax + t * (bx - ax) - x, az + t * (bz - az) - z) <= reach;
});

// Harvest time by how many tiers the tool is above the node (harvestables.xml, the same for every material)
const TOOL_SPEED = { "-1": 1.5, 0: 1, 1: 0.7, 2: 0.5, 3: 0.35, 4: 0.25 };

/** Seconds to stop and empty a node. tool: its tier, the same as the node if not given; null if it cannot harvest it. */
export function nodeSeconds(tier, tool = tier) {
  const speed = TOOL_SPEED[Math.min(4, tool - tier)];
  return speed ? STOP + (HARVEST[tier] ?? 3) * (CHARGES[tier] ?? 2) * speed : null;
}

/** Chance that a node nobody logged has something when you go by. T8 ones are usually empty. */
export const presence = (resource, tier) => (resource === "hide" ? HERD : Math.min(MOST, 1 - Math.exp(-(REGROWTH[tier] ?? 20) * QUIET_HOURS)));

/** Cells of a map: which ones you can ride through (there are resource places next to them). */
export function gridOf({ bounds: [x0, z0, x1, z1], spots }) {
  const nx = Math.ceil((x1 - x0) / CELL), nz = Math.ceil((z1 - z0) / CELL);
  const g = { x0, z0, nx, nz, open: new Uint8Array(nx * nz) };
  for (const s of spots) {
    const [i, j] = place(g, s.x, s.z);
    for (let a = Math.max(0, i - 1); a <= Math.min(nx - 1, i + 1); a++)
      for (let b = Math.max(0, j - 1); b <= Math.min(nz - 1, j + 1); b++) g.open[b * nx + a] = 1;
  }
  return g;
}
const clamp = (v, max) => Math.max(0, Math.min(max, v));
const place = (g, x, z) => [clamp(Math.floor((x - g.x0) / CELL), g.nx - 1), clamp(Math.floor((z - g.z0) / CELL), g.nz - 1)];
export const cellAt = (g, x, z) => { const [i, j] = place(g, x, z); return j * g.nx + i; };
const center = (g, c) => [g.x0 + (c % g.nx + 0.5) * CELL, g.z0 + (Math.floor(c / g.nx) + 0.5) * CELL];

/** What is worth looking for: {value, seconds, found} per cell.
 *  worth(resource, tier): {value, p, seconds} of one node (p: chance that it is there), or null to ignore it.
 *  even: value shared among all the open cells, for what can appear anywhere.
 *  known: [{x, z, value, p, seconds}] logged nodes. */
export function fieldOf(map, g, worth, { even = 0, known = [] } = {}) {
  const f = { value: new Float64Array(g.open.length), seconds: new Float64Array(g.open.length), found: new Float64Array(g.open.length) };
  const add = (c, n, w) => { f.value[c] += n * w.p * w.value; f.seconds[c] += n * w.p * w.seconds; f.found[c] += n * w.p; };
  const places = new Map();
  for (const s of map.spots) { const k = `${s.resource}|${s.quality}`; places.set(k, (places.get(k) ?? 0) + 1); }
  for (const s of map.spots) s.tiers.forEach((tier, i) => {
    const w = worth(s.resource, tier);
    if (w) add(cellAt(g, s.x, s.z), Math.min(1, map.counts[s.resource][s.quality][i] / places.get(`${s.resource}|${s.quality}`)), w);
  });
  for (const k of known) add(cellAt(g, k.x, k.z), 1, k);
  const open = g.open.reduce((a, b) => a + b, 0);
  if (even && open) g.open.forEach((o, c) => { if (o) f.value[c] += even / open; });
  return f;
}

/** The same field once you have been at those points: what they revealed is not worth anything any more. */
export function without(field, g, been, view = VIEW) {
  const f = { value: field.value.slice(), seconds: field.seconds.slice(), found: field.found.slice() };
  for (const [x, z] of been) for (let c = 0; c < f.value.length; c++) {
    const [cx, cz] = center(g, c);
    if (Math.hypot(cx - x, cz - z) <= view + CELL / 2) f.value[c] = f.seconds[c] = f.found[c] = 0;
  }
  return f;
}

function random(seed) { // mulberry32: the same map always gives the same route
  return () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

/** Up and down the map in strips as wide as what you see, along each side and starting from each corner. */
function zigzags(g, view) {
  const wide = Math.max(1, Math.round(2 * view / CELL)), out = [];
  for (const across of [false, true]) {
    const [rows, columns] = across ? [g.nx, g.nz] : [g.nz, g.nx], strips = [];
    for (let r = 0; r < rows; r += wide) {
      let low = Infinity, high = -1;
      for (let k = r; k < Math.min(rows, r + wide); k++) for (let c = 0; c < columns; c++) if (g.open[across ? c * g.nx + k : k * g.nx + c]) { low = Math.min(low, c); high = Math.max(high, c); }
      if (high < 0) continue;
      const at = (c) => { const [i, j] = across ? [r + wide / 2, c + 0.5] : [c + 0.5, r + wide / 2]; return [g.x0 + i * CELL, g.z0 + j * CELL]; };
      strips.push([at(low + 1), at(Math.max(low + 1, high - 1))]);
    }
    for (const order of [strips, [...strips].reverse()]) for (const flip of [0, 1])
      out.push(order.flatMap((s, i) => ((i + flip) % 2 ? [s[1], s[0]] : s)));
  }
  return out;
}

/** Best way to go around a map in 'minutes'. start, end: [x, z]; without end, it finishes wherever it is best.
 *  worth: stops before the time is over when what is left gives less than this part of the average (see WORTH).
 *  With 0 it uses all the time, also trying to go up and down the whole map: for what can be anywhere.
 *  Returns {path: [[x, z]...], minutes, meters, value, found, share: part of the value of the map it reveals}. */
export function planSweep(g, field, options) {
  let best = plan(g, field, options);
  // Where there is a lot, emptying everything in sight of a single place takes longer than a short visit, and
  // nothing fits. Then take only a part of what you see: half, a quarter...
  for (let part = 0.5; part > 0.05 && best.minutes < options.minutes * 0.85 && best.share < 0.5; part /= 2) {
    const scaled = plan(g, { ...field, ...Object.fromEntries(["value", "seconds", "found", ...(field.plain ? ["plain"] : [])].map((k) => [k, field[k].map((v) => v * part)])) }, options);
    if (scaled.value <= best.value) continue;
    best = { ...scaled, share: scaled.share * part };
  }
  return best;
}

function plan(g, field, { start, end = null, minutes, view = VIEW, worth = 0 }) {
  const plain = field.plain ?? field.value;
  const budget = minutes * 60, rand = random(7), size = g.open.length;
  const disc = [];
  const r = Math.ceil(view / CELL);
  for (let a = -r; a <= r; a++) for (let b = -r; b <= r; b++) if (Math.hypot(a, b) * CELL <= view) disc.push([a, b]);
  const reveal = (x, z, mark) => {
    const [i, j] = place(g, x, z);
    for (const [a, b] of disc) if (i + a >= 0 && i + a < g.nx && j + b >= 0 && j + b < g.nz) mark((j + b) * g.nx + i + a);
  };

  // where it is worth passing: the best cells, leaving room between them
  const claimed = new Uint8Array(size), around = new Float64Array(size);
  const points = [start, ...(end ? [end] : [])], fixed = points.length;
  for (let c = 0; c < size; c++) if (g.open[c]) reveal(...center(g, c), (k) => { around[c] += field.value[k]; });
  const order = [...around.keys()].filter((c) => around[c] > 0).sort((a, b) => around[b] - around[a] || a - b), discs = [];
  const discOf = ([x, z]) => { const cells = []; reveal(x, z, (k) => { if (field.value[k] > 0) cells.push(k); }); return cells; };
  for (const p of points) discs.push(discOf(p));
  /** Adds places to pass by, skipping the claimed cells. Returns whether there was any. */
  const addPoints = (limit) => {
    const before = points.length;
    for (const c of order) {
      if (points.length >= limit + fixed) break;
      if (claimed[c]) continue;
      points.push(center(g, c)); discs.push(discOf(points.at(-1)));
      reveal(...center(g, c), (k) => { claimed[k] = 1; });
    }
    return points.length > before;
  };
  addPoints(STOPS);

  const legs = new Map();
  /** Riding from one point to another: seconds, meters and the cells it reveals. */
  const leg = (a, b) => {
    const key = a < b ? a * 4096 + b : b * 4096 + a;
    let l = legs.get(key);
    if (!l) {
      const [ax, az] = points[a], [bx, bz] = points[b], d = Math.hypot(ax - bx, az - bz), n = Math.max(1, Math.ceil(d / CELL)), cells = new Set();
      let effort = 0;
      for (let i = 0; i <= n; i++) {
        const x = ax + (bx - ax) * i / n, z = az + (bz - az) * i / n;
        reveal(x, z, (k) => cells.add(k));
        effort += g.open[cellAt(g, x, z)] ? DETOUR : ROUGH;
      }
      const meters = d * effort / (n + 1);
      l = { seconds: meters / SPEED, meters, cells: [...cells].filter((k) => field.value[k] > 0) };
      legs.set(key, l);
    }
    return l;
  };

  const seen = new Uint16Array(size); // how many legs reveal each cell
  let path, riding, harvesting, value, usual, effort = 0; // usual: the value without the preferred places
  const count = (l, step) => {
    effort += l.cells.length;
    for (const k of l.cells) {
      if (step > 0 ? !seen[k]++ : !--seen[k]) { value += step * field.value[k]; usual += step * plain[k]; harvesting += step * field.seconds[k]; }
    }
    riding += step * l.seconds;
  };
  const load = (p) => { seen.fill(0); riding = harvesting = value = usual = 0; path = [...p]; for (let i = 1; i < path.length; i++) count(leg(path[i - 1], path[i]), 1); if (path.length === 1) count(leg(path[0], path[0]), 1); };
  const total = () => riding + harvesting;
  const swap = (from, to, back) => { // replaces the stretch between two positions, keeping it only if it fits
    const [a, b] = [path[from], path[to]];
    const run = (stops, step) => { const all = [a, ...stops, ...(b === undefined ? [] : [b])]; for (let i = 1; i < all.length; i++) count(leg(all[i - 1], all[i]), step); };
    const old = path.slice(from + 1, to);
    run(back, 1); run(old, -1);
    path.splice(from + 1, old.length, ...back);
    return () => { run(old, 1); run(back, -1); path.splice(from + 1, back.length, ...old); };
  };

  /** Adds the detour with the best value per second until nothing else fits. */
  const fill = () => {
    const used = new Set(path);
    for (;;) {
      const options = [];
      for (let c = fixed; c < points.length; c++) { // first a quick look: only what the point itself reveals
        if (used.has(c)) continue;
        let gain = 0, work = 0, extra = Infinity, at = -1;
        for (const k of discs[c]) if (!seen[k]) { gain += field.value[k]; work += field.seconds[k]; }
        if (!gain) continue;
        for (let i = 0; i < path.length - (end ? 1 : 0); i++) {
          const more = path[i + 1] === undefined ? leg(path[i], c).seconds : leg(path[i], c).seconds + leg(c, path[i + 1]).seconds - leg(path[i], path[i + 1]).seconds;
          if (more < extra) { extra = more; at = i; }
        }
        if (total() + extra + work <= budget) options.push([gain / (Math.max(0, extra) + work + 1), at, c, extra]);
      }
      effort += points.length * path.length / 8;
      options.sort((a, b) => b[0] - a[0] || a[2] - b[2]);
      let best = null, bestRate = 0;
      for (const [, i, c, extra] of options.slice(0, SHORTLIST)) { // then the ones that look best, with what the way reveals
        let gain = 0, work = 0;
        for (const l of [leg(path[i], c), ...(path[i + 1] === undefined ? [] : [leg(c, path[i + 1])])]) for (const k of l.cells) if (!seen[k]) { gain += field.value[k]; work += field.seconds[k]; }
        const rate = gain / (Math.max(0, extra) + work + 1);
        if (rate > bestRate && rate >= worth * usual / (total() || 1) && total() + extra + work <= budget) { bestRate = rate; best = [i, c]; }
      }
      if (!best) return;
      swap(best[0], best[0] + 1, [best[1]]); used.add(best[1]);
    }
  };
  /** Straightens the path: reverses stretches while that saves riding without losing value. */
  const straighten = () => {
    for (let improved = true; improved;) {
      improved = false;
      for (let i = 0; i < path.length - 2; i++) for (let j = i + 2; j < path.length + (end ? 0 : 1); j++) {
        const [a, b, c, d] = [path[i], path[i + 1], path[j - 1], path[j]]; effort++;
        if (leg(a, c).seconds + (d === undefined ? 0 : leg(b, d).seconds) >= leg(a, b).seconds + (d === undefined ? 0 : leg(c, d).seconds) - 0.01) continue;
        const before = [value, total()], undo = swap(i, j, path.slice(i + 1, j).reverse());
        if (value >= before[0] - 1e-12 && total() < before[1] - 0.01) improved = true; else undo();
      }
    }
  };

  load(end ? [0, 1] : [0]);
  fill(); straighten(); fill();
  while (total() < budget * 0.93) { // passed by all of them with time left: go for the corners that were missed
    for (let k = 0; k < size; k++) claimed[k] = seen[k] ? 1 : 0;
    const before = path.length;
    if (!addPoints(points.length + 40)) break;
    fill(); straighten(); fill();
    if (path.length === before) break;
  }
  let best = { path: [...path], value, total: total() };
  // Taking stops out can also add time: the direct way may go by nodes that the detour skipped
  const improves = () => value > best.value + 1e-12 && total() <= Math.max(budget, best.total);
  // When what you look for can be anywhere, going up and down in strips is hard to beat: try that too
  for (const strips of worth ? [] : zigzags(g, view)) {
    const first = points.length, stops = [];
    for (const q of strips) { points.push(q); discs.push(discOf(q)); stops.push(points.length - 1); }
    load(end ? [0, 1] : [0]);
    for (const s of stops) {
      const at = path.length - (end ? 2 : 1), undo = swap(at, at + 1, [s]);
      if (total() > budget) { undo(); break; }
    }
    fill(); straighten(); fill();
    if (improves()) best = { path: [...path], value, total: total() };
    else { points.length = discs.length = first; for (const [key] of legs) if (key % 4096 >= first) legs.delete(key); }
  }
  load(best.path);
  while ((effort += EFFORT / 200) < EFFORT && path.length > fixed + 1) { // 200 changes at most
    const inner = path.length - fixed, size_ = 1 + Math.floor(rand() * Math.min(8, inner)), from = Math.floor(rand() * (inner - size_ + 1));
    swap(from, Math.min(from + size_ + 1, end ? path.length - 1 : path.length), []);
    fill(); straighten(); fill();
    if (improves()) best = { path: [...path], value, total: total() };
    else load(best.path);
  }
  load(best.path);
  let meters = 0, found = 0, all = 0;
  for (let i = 1; i < path.length; i++) meters += leg(path[i - 1], path[i]).meters;
  for (let k = 0; k < size; k++) { all += field.value[k]; if (seen[k]) found += field.found[k]; }
  return { path: path.map((i) => points[i]), minutes: total() / 60, meters, value, found, share: all ? value / all : 0 };
}

// ------------------------------------------------------------------ between maps
/** Seconds riding between two points of a map, when the way is not known. */
export const ride = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]) * (DETOUR + ROUGH) / 2 / SPEED;

/** Every way into every map from a point: [{seconds, at: [x, z] where you come in, maps: the ones you go
 *  through}], the fastest first. exits: travel.json, {map: [[x, z, neighbor]...]}. */
function doorsFrom(exits, map, at) {
  const best = new Map(), open = [{ seconds: 0, at, maps: [map] }], out = [];
  while (open.length) {
    const here = open.splice(open.reduce((b, s, k) => (s.seconds < open[b].seconds ? k : b), 0), 1)[0], name = here.maps.at(-1);
    if (here.maps.length > 1 && best.get(`${here.maps.at(-2)}|${name}`) < here.seconds) continue;
    out.push(here);
    for (const [x, z, next] of exits[name] ?? []) {
      if (!exits[next]) continue; // a city or a cave: not a way through
      const seconds = here.seconds + ride(here.at, [x, z]) + LOADING, key = `${name}|${next}`;
      if (best.get(key) <= seconds) continue;
      const back = exits[next].find((e) => e[2] === name) ?? [0, 0];
      best.set(key, seconds);
      open.push({ seconds, at: [back[0], back[1]], maps: [...here.maps, next], exit: here.exit ?? [x, z] });
    }
  }
  return out;
}

/** Fastest way from a point of a map to every other map: Map(name -> see doorsFrom). */
export function travelFrom(exits, map, at) {
  const out = new Map();
  for (const d of doorsFrom(exits, map, at)) if (!out.has(d.maps.at(-1))) out.set(d.maps.at(-1), d);
  return out;
}

/** The same down to a point of another map: {seconds, maps, exit: the first one to take}; null if there is no way. */
export function travelTo(exits, from, at, to, target) {
  let best = null;
  for (const d of doorsFrom(exits, from, at)) {
    const seconds = d.seconds + ride(d.at, target);
    if (d.maps.at(-1) === to && (!best || seconds < best.seconds)) best = { ...d, seconds };
  }
  return best;
}
