// Port of model.py and routes.py for the shared page.
// It must give the SAME results as Python: tests/test_js_parity.py checks it.
// If you change something here, change it in Python too (and vice versa).
// Error messages may reach the page, so they are in Spanish.

export const ENC_WEIGHT = { 0: 0.25, 1: 1.0, 2: 2.0, 3: 4.0 }; // no .4: it is a timed event, not a respawning node
export const ENC_PRIOR_STRENGTH = 30;
export const MIN_ENCHANTED_TIER = 4;
export const DEFAULT_METHOD = "game";
export const MIN_CYCLES = 3;
export const TOLERANCE = 0.10;
export const P_MAX = 0.90;
export const P_MIN = 0.02;
export const P_NO_DATA = 0.50;
export const MAX_INFORMATIVE_CYCLE = 120;
export const CREATURES = ["mammoth"];
// How the game refills an empty node, {tier: [minutes between tries, chance]}: see model.py
export const REGROWTH = { 1: [2, 1], 2: [1, 1], 3: [2, 1], 4: [4, 1], 5: [12, 1], 6: [15, 0.2554], 7: [15, 0.0669], 8: [15, 0.0537] };
export const SURE_REGROWTH = ["hide"];
export const COLORS = ["blue", "yellow", "red", "black", "avalon", "?"];
export const P_MAX_PRIOR = [0.6, 5];
export const PRIOR_WINDOW = { mammoth: [7.5, 22.5] };
export const RESOURCE_TOLERANCE = { mammoth: 0.5 };
/** Kinds of mammoth: [tier, calf chance per kill according to the game files]. */
export const MAMMOTHS = { common: [8, 0.000161], ancient: [8, 0.002885], aspect: [6, 0], guardian: [6, 0.364] };
/** Only the common mammoth respawns on a schedule; the others turn up at random. */
export const isRare = (node) => (node.kind ?? "common") !== "common";

export const ZONE_BASE_MINUTES = 3.0;
export const MINUTES_PER_NODE = 1.5;
export const HUNT_ZONE_BASE_MINUTES = 1.5;
export const MINUTES_PER_KILL = 3.0;
export const DEFAULT_EXPLORATION_VALUE = 1.0;
export const TIE = 1e-9;

const mean = (xs) => xs.reduce((a, b) => a + b, 0) / xs.length;
const median = (xs) => {
  const v = [...xs].sort((a, b) => a - b);
  const n = v.length;
  return n % 2 ? v[(n - 1) / 2] : (v[n / 2 - 1] + v[n / 2]) / 2;
};
// bisect with the same semantics as Python
const bisectLeft = (a, x) => { let lo = 0, hi = a.length; while (lo < hi) { const m = (lo + hi) >> 1; if (a[m] < x) lo = m + 1; else hi = m; } return lo; };
const bisectRight = (a, x) => { let lo = 0, hi = a.length; while (lo < hi) { const m = (lo + hi) >> 1; if (x < a[m]) hi = m; else lo = m + 1; } return lo; };

export const family = (resource) => (CREATURES.includes(resource) ? "creature" : "node");
export const parseTs = (s) => (s instanceof Date ? s : new Date(s));
export const minutes = (a, b) => (parseTs(b) - parseTs(a)) / 60000;
const addMin = (t, m) => new Date(parseTs(t).getTime() + m * 60000);

/** Groups observations (already sorted by node_id and ts) by node, in order of appearance. */
export function byNode(rows) {
  const out = new Map();
  for (const r of rows) {
    if (!out.has(r.node_id)) out.set(r.node_id, []);
    out.get(r.node_id).push(r);
  }
  return out;
}

/** Sorts like load_observations: by node_id and time. */
export function sortRows(rows) {
  return [...rows].sort((a, b) => (a.node_id - b.node_id) || (parseTs(a.ts) - parseTs(b.ts)));
}

// ------------------------------------------------------------ respawn
export function respawnIntervals(rows) {
  const res = [];
  for (const obs of byNode(rows).values()) {
    let t0 = null, lo = 0;
    for (const r of obs) {
      const ts = parseTs(r.ts);
      if (t0 !== null) {
        const m = minutes(t0, ts);
        if (r.state === "empty") { lo = Math.max(lo, m); continue; }
        res.push({ resource: r.resource, tier: r.tier, color: r.color, family: family(r.resource),
                   lo, hi: m, enc: r.enchantment || 0 });
        t0 = null;
      }
      if (r.state === "harvested") { t0 = ts; lo = 0; }
    }
  }
  return res;
}

export function consistency(ivs) {
  const cands = [...new Set([...ivs.map((i) => i.lo), ...ivs.map((i) => i.hi)])].sort((a, b) => a - b);
  const his = ivs.map((i) => i.hi).sort((a, b) => a - b);
  const los = ivs.map((i) => i.lo).sort((a, b) => a - b);
  let best = null, bestR = null;
  for (const r of cands) {
    const cost = bisectLeft(his, r) + (los.length - bisectRight(los, r));
    if (best === null || cost <= best) { best = cost; bestR = r; }
  }
  return bestR;
}

function summarize(ivs) {
  const los = ivs.map((i) => i.lo), his = ivs.map((i) => i.hi);
  const short = ivs.filter((i) => i.hi <= MAX_INFORMATIVE_CYCLE);
  const base = short.length >= MIN_CYCLES ? short : ivs;
  return { n: ivs.length, n_short: short.length, lo: median(los), hi: median(his),
           min_hi: Math.min(...his), max_lo: Math.max(...los), robust: consistency(base) };
}

export function summarizeRespawn(intervals) {
  const rt = new Map(), t = new Map(), f = new Map();
  const push = (m, k, v) => { if (!m.has(k)) m.set(k, []); m.get(k).push(v); };
  for (const i of intervals) {
    push(rt, `${i.resource}|${i.tier}`, i);
    push(t, `${i.family}|${i.tier}`, i);
    push(f, i.family, i);
  }
  const map = (m) => new Map([...m].map(([k, v]) => [k, summarize(v)]));
  return { rt: map(rt), t: map(t), global: map(f) };
}

export function gameWindow(resource, tier) {
  const [step, chance] = REGROWTH[tier];
  if (chance >= 1 || SURE_REGROWTH.includes(resource)) return [0.5 * step, 1.5 * step, step, 1];
  return [0.5 * step, step * (0.5 + Math.log(0.1) / Math.log(1 - chance)), step, chance];
}

export function regrown([lo, hi, step, chance], elapsed) {
  if (chance < 1) return 1 - (1 - chance) ** Math.max(0, elapsed / step - 0.5);
  return Math.max(0, Math.min(1, (elapsed - lo) / (hi - lo)));
}

export function estimate(summary, resource, tier, method = DEFAULT_METHOD) {
  if (method === "game" && REGROWTH[tier] && family(resource) === "node") return [gameWindow(resource, tier), "game"];
  const field = method === "interval" ? "n" : "n_short";
  const fam = family(resource);
  let r = null, source = null;
  for (const [level, key, f] of [["rt", `${resource}|${tier}`, "own"], ["t", `${fam}|${tier}`, "tier"]]) {
    const x = summary[level].get(key);
    if (x && x[field] >= MIN_CYCLES) { r = x; source = f; break; }
  }
  if (!r) {
    if (PRIOR_WINDOW[resource]) return [PRIOR_WINDOW[resource], "prior"];
    r = summary.global.get(fam) || null; source = "global";
  }
  if (!r) return [null, "no data"];
  if (method === "interval") return [[r.lo, r.hi], source];
  const tol = RESOURCE_TOLERANCE[resource] ?? TOLERANCE;
  return [[r.robust * (1 - tol), r.robust * (1 + tol)], source];
}

// ------------------------------------------------------------ state and probability
export function currentState(obs) {
  if (!obs || !obs.length) return null;
  const last = obs[obs.length - 1];
  if (last.state === "full") return ["full", parseTs(last.ts)];
  let t0 = null, exact = true;
  for (let i = obs.length - 1; i >= 0; i--) {
    const r = obs[i];
    if (r.state === "harvested") return ["empty", parseTs(r.ts), true];
    if (r.state === "full") break;
    t0 = parseTs(r.ts); exact = false;
  }
  return ["empty", t0, exact];
}

export function probFull(state, window, now, pMax = P_MAX) {
  if (!state) return Math.min(P_NO_DATA, pMax);
  if (state[0] === "full") return Math.max(Math.min(P_NO_DATA, pMax), P_MAX - minutes(state[1], now) / 240);
  if (!window) return Math.min(P_NO_DATA, pMax);
  return P_MIN + (pMax - P_MIN) * regrown(window, minutes(state[1], now));
}

export function pMaxByColor(rows, summary, method = DEFAULT_METHOD, minimum = 20) {
  const counts = new Map(), [share, weight] = P_MAX_PRIOR;
  const likely = new Map(method === "game" ? COLORS.map((c) => [`node|${c}`, [share * weight, weight]]) : []);
  for (const obs of byNode(rows).values()) {
    for (let i = 1; i < obs.length; i++) {
      const state = currentState(obs.slice(0, i));
      if (!state || state[0] !== "empty") continue;
      const o = obs[i];
      const [window, source] = estimate(summary, o.resource, o.tier, method);
      const k = `${family(o.resource)}|${o.color || "?"}`;
      if (source === "game") {
        const c = likely.get(k);
        c[0] += o.state !== "empty" ? 1 : 0; c[1] += regrown(window, minutes(state[1], o.ts));
        continue;
      }
      if (!window || minutes(state[1], o.ts) < window[1]) continue;
      if (!counts.has(k)) counts.set(k, [0, 0]);
      const c = counts.get(k);
      c[0] += o.state !== "empty" ? 1 : 0; c[1] += 1;
    }
  }
  const out = new Map(), rate = ([a, n]) => Math.max(P_MIN, Math.min(P_MAX, a / n));
  for (const [k, c] of likely) out.set(k, rate(c));
  for (const [k, c] of counts) if (c[1] >= minimum) out.set(k, rate(c));
  return out;
}
export const pmaxFor = (pmax, resource, color) => pmax.get(`${family(resource)}|${color || "?"}`) ?? P_MAX;

export function expectedEncByColor(rows) {
  const by = new Map();
  for (const r of rows) {
    if (r.state !== "empty" && family(r.resource) === "node") {
      const c = r.color || "?";
      if (!by.has(c)) by.set(c, []);
      by.get(c).push(ENC_WEIGHT[r.enchantment || 0]);
    }
  }
  const all = [...by.values()].flat();
  return [new Map([...by].map(([c, ws]) => [c, mean(ws)])), all.length ? mean(all) : 0.5];
}

/** catalog: {maps: Map(zone -> distribution), enchant: {distribution: {tier: [P]}}}. See model.py. */
export function encPrior(catalog, zone, tier) {
  const name = catalog?.maps.get(zone), table = catalog?.enchant[name];
  if (!table) return null;
  if (tier < MIN_ENCHANTED_TIER) return ["plain|*", ENC_WEIGHT[0]];
  const key = String(tier) in table ? String(tier) : "*";
  return [`${name}|${key}`, table[key].reduce((s, p, k) => s + p * ENC_WEIGHT[k], 0)];
}
export function encByPrior(rows, catalog) {
  const out = new Map();
  for (const r of rows) {
    if (r.state !== "harvested" || r.enchantment == null || family(r.resource) !== "node") continue;
    const prior = encPrior(catalog, r.zone, r.tier);
    if (!prior) continue;
    const g = out.get(prior[0]) ?? [0, 0];
    out.set(prior[0], [g[0] + ENC_WEIGHT[r.enchantment], g[1] + 1]);
  }
  return out;
}
export function encWeight(catalog, harvests, zone, tier) {
  const prior = encPrior(catalog, zone, tier);
  if (!prior) return null;
  const [total, n] = harvests.get(prior[0]) ?? [0, 0];
  return (ENC_PRIOR_STRENGTH * prior[1] + total) / (ENC_PRIOR_STRENGTH + n);
}

export function calfRate(kills, calves, z = 1.96) {
  if (kills === 0) return null;
  const p = calves / kills, den = 1 + (z * z) / kills;
  const center = (p + (z * z) / (2 * kills)) / den;
  const margin = (z * Math.sqrt((p * (1 - p)) / kills + (z * z) / (4 * kills * kills))) / den;
  let lo = Math.max(0, center - margin), hi = Math.min(1, center + margin);
  if (calves === 0) hi = Math.min(hi, 3 / kills);
  return [p, lo, hi];
}
export function killsNeeded(p, prob = 0.5) {
  if (!p || p <= 0) return null;
  if (p >= 1) return 1;
  return Math.ceil(Math.log(1 - prob) / Math.log(1 - p));
}

// ------------------------------------------------------------ graph
/** zones: [{name, color}] in order; connections: [{zone_a, zone_b, minutes}] (both directions). */
export function graph(zones, connections) {
  const names = zones.map((z) => z.name);
  const dist = {}, nextHop = {};
  for (const a of names) {
    dist[a] = {}; nextHop[a] = {};
    for (const b of names) { dist[a][b] = a === b ? 0 : Infinity; nextHop[a][b] = a === b ? b : null; }
  }
  for (const r of connections) {
    if (!(r.zone_a in dist) || !(r.zone_b in dist)) continue;
    if (r.minutes < dist[r.zone_a][r.zone_b]) { dist[r.zone_a][r.zone_b] = r.minutes; nextHop[r.zone_a][r.zone_b] = r.zone_b; }
  }
  for (const k of names) for (const i of names) {
    const dik = dist[i][k];
    if (dik === Infinity) continue;
    for (const j of names) if (dik + dist[k][j] < dist[i][j]) { dist[i][j] = dik + dist[k][j]; nextHop[i][j] = nextHop[i][k]; }
  }
  return { dist, nextHop, names };
}
export function shortestPath(nextHop, a, b) {
  if (nextHop[a][b] === null) return [];
  const out = [a];
  while (a !== b) { a = nextHop[a][b]; out.push(a); }
  return out;
}

// ------------------------------------------------------------ context and search
/** data: {zones, connections, nodes: [{id, zone, label, resource, tier}], obs: [{node_id, ts, state, enchantment, ...}],
 *         catalog: see encPrior (optional)}
 *  'obs' comes raw: resource, tier, color and zone are filled in from nodes and zones. */
export function enrich(data) {
  const node = new Map(data.nodes.map((n) => [n.id, n]));
  const color = new Map(data.zones.map((z) => [z.name, z.color]));
  return sortRows(data.obs.filter((o) => node.has(o.node_id) && !isRare(node.get(o.node_id)) && (o.enchantment ?? 0) < 4).map((o) => {
    const n = node.get(o.node_id);
    return { ...o, zone: n.zone, label: n.label, resource: n.resource, tier: n.tier, color: color.get(n.zone) ?? null };
  }));
}

export class Context {
  constructor(data, now, method = DEFAULT_METHOD, mode = "gathering") {
    this.now = parseTs(now); this.mode = mode;
    const wanted = mode === "hunt" ? "creature" : "node";
    const rows = enrich(data).filter((r) => parseTs(r.ts) < this.now);
    this.rows = rows;
    this.summary = summarizeRespawn(respawnIntervals(rows));
    [this.wColor, this.wDefault] = expectedEncByColor(rows);
    this.pmax = pMaxByColor(rows, this.summary, method);
    this.color = new Map(data.zones.map((z) => [z.name, z.color]));
    const harvests = encByPrior(rows, data.catalog);
    const obs = byNode(rows);
    this.nodes = new Map();
    for (const n of [...data.nodes].sort((a, b) => a.id - b.id)) {
      if (family(n.resource) !== wanted || isRare(n)) continue;
      const [window, source] = estimate(this.summary, n.resource, n.tier, method);
      const c = this.color.get(n.zone) || "?";
      const w = mode === "hunt" ? 1.0 : (encWeight(data.catalog, harvests, n.zone, n.tier) ?? this.wColor.get(c) ?? this.wDefault);
      if (!this.nodes.has(n.zone)) this.nodes.set(n.zone, []);
      this.nodes.get(n.zone).push({ id: n.id, label: n.label, zone: n.zone, resource: n.resource, tier: n.tier, x: n.x ?? null, y: n.y ?? null,
        state: currentState(obs.get(n.id) || []), window, source, w, pm: pmaxFor(this.pmax, n.resource, c) });
    }
    const byColor = new Map();
    for (const [zone, ns] of this.nodes) {
      const c = this.color.get(zone) ?? null;
      if (!byColor.has(c)) byColor.set(c, []);
      byColor.get(c).push(ns.reduce((s, n) => s + Math.min(P_NO_DATA, n.pm) * n.w, 0));
    }
    this.explore = new Map([...byColor].map(([c, v]) => [c, mean(v)]));
    this.exploreDefault = this.explore.size ? mean([...this.explore.values()]) : DEFAULT_EXPLORATION_VALUE;
  }
  value(zone, minute) {
    const t = addMin(this.now, minute);
    const ns = this.nodes.get(zone);
    if (!ns || !ns.length) {
      if (this.mode === "hunt") return [0, HUNT_ZONE_BASE_MINUTES];
      const c = this.color.get(zone) ?? null;
      return [this.explore.has(c) ? this.explore.get(c) : this.exploreDefault, ZONE_BASE_MINUTES * 2];
    }
    let v = 0, sp = 0;
    for (const n of ns) { const p = probFull(n.state, n.window, t, n.pm); v += p * n.w; sp += p; }
    return this.mode === "hunt" ? [v, HUNT_ZONE_BASE_MINUTES + MINUTES_PER_KILL * sp] : [v, ZONE_BASE_MINUTES + MINUTES_PER_NODE * sp];
  }
  details(zone, minute = 0) {
    const t = addMin(this.now, minute);
    return (this.nodes.get(zone) || []).map((n) => ({ ...n, p: probFull(n.state, n.window, t, n.pm) }))
      .sort((a, b) => b.p - a.p);
  }
  steadyStateKills(zone, lap) {
    const t = addMin(this.now, lap);
    let total = 0;
    for (const n of this.nodes.get(zone) || []) total += probFull(["empty", this.now, true], n.window, t, n.pm);
    return total;
  }
}

export function planRoute(ctx, network, start, budget, { roundTrip = false, k = 7 } = {}) {
  const { dist, nextHop, names } = network;
  if (!(start in dist)) throw new Error(`No conozco la zona '${start}'.`);
  const reachable = (z) => dist[start][z] + ZONE_BASE_MINUTES + (roundTrip ? dist[z][start] : 0) <= budget;
  let cands = names.filter(reachable);
  const key = new Map(cands.map((z) => [z, ctx.value(z, dist[start][z])[0] / (dist[start][z] + ZONE_BASE_MINUTES)]));
  cands.sort((a, b) => key.get(b) - key.get(a));
  cands = cands.slice(0, k);
  const best = { value: 0, min: 0, stops: [] };
  const stops = [];
  const dfs = (current, t, value, remaining) => {
    const end = t + (roundTrip ? dist[current][start] : 0);
    if (end <= budget && (value > best.value + 1e-9 || (Math.abs(value - best.value) < 1e-9 && end < best.min - 1e-9))) {
      best.value = value; best.min = end; best.stops = stops.map((p) => [...p]);
    }
    for (const z of [...remaining].sort()) {
      const arrival = t + dist[current][z];
      if (arrival >= budget) continue;
      const [v, dur] = ctx.value(z, arrival);
      const departure = arrival + dur;
      if (departure + (roundTrip ? dist[z][start] : 0) > budget) continue;
      stops.push([z, arrival, v, dur]);
      dfs(z, departure, value + v, new Set([...remaining].filter((x) => x !== z)));
      stops.pop();
    }
  };
  dfs(start, 0, 0, new Set(cands));
  const legs = []; let current = start;
  for (const [z] of best.stops) { legs.push(shortestPath(nextHop, current, z)); current = z; }
  if (roundTrip && best.stops.length) legs.push(shortestPath(nextHop, current, start));
  return { ...best, legs };
}

export function circuit(ctx, network, start, maxLap = 90, { k = 7 } = {}) {
  const { dist, nextHop } = network;
  if (!(start in dist)) throw new Error(`No conozco la zona '${start}'.`);
  let cands = [...ctx.nodes.keys()].filter((z) => z in dist && dist[start][z] + dist[z][start] <= maxLap);
  const key = new Map(cands.map((z) => [z, ctx.nodes.get(z).length / (dist[start][z] + dist[z][start] + 1)]));
  cands.sort((a, b) => key.get(b) - key.get(a));
  cands = cands.slice(0, k);
  const best = { kills_per_h: 0, zones: [], lap: 0, kills_per_lap: 0 };
  let bestDelay = Infinity;
  const evaluate = (zones) => {
    let travel = 0, current = start;
    for (const z of zones) { travel += dist[current][z]; current = z; }
    travel += dist[current][start];
    let lap = travel + HUNT_ZONE_BASE_MINUTES * zones.length, kills = 0;
    for (let it = 0; it < 6; it++) {
      kills = zones.reduce((s, z) => s + ctx.steadyStateKills(z, lap), 0);
      const newLap = travel + HUNT_ZONE_BASE_MINUTES * zones.length + MINUTES_PER_KILL * kills;
      if (Math.abs(newLap - lap) < 0.05) break;
      lap = newLap;
    }
    return [lap, kills];
  };
  /** Average minute of the lap at which its mammoths are killed. */
  const killDelay = (zones, lap) => {
    let t = 0, current = start, weighted = 0, total = 0;
    for (const z of zones) {
      const kills = ctx.steadyStateKills(z, lap);
      t += dist[current][z] + HUNT_ZONE_BASE_MINUTES + MINUTES_PER_KILL * kills;
      weighted += t * kills; total += kills; current = z;
    }
    return weighted / total;
  };
  const zones = [];
  const dfs = (current, travel, remaining) => {
    if (zones.length) {
      const [lap, kills] = evaluate(zones);
      const gain = (kills * 60) / lap - best.kills_per_h;
      if (lap <= maxLap && kills > 0 && gain > -TIE) {
        // A lap and its reverse tie: prefer the one that reaches the mammoths sooner,
        // because sessions usually end in the middle of a lap.
        const delay = killDelay(zones, lap);
        if (gain > TIE || delay < bestDelay - TIE) {
          Object.assign(best, { kills_per_h: (kills * 60) / lap, zones: [...zones], lap, kills_per_lap: kills });
          bestDelay = delay;
        }
      }
    }
    for (const z of [...remaining].sort()) {
      const v = travel + dist[current][z];
      if (v + dist[z][start] > maxLap) continue;
      zones.push(z);
      dfs(z, v, new Set([...remaining].filter((x) => x !== z)));
      zones.pop();
    }
  };
  dfs(start, 0, new Set(cands));
  const legs = []; let current = start;
  for (const z of best.zones) { legs.push(shortestPath(nextHop, current, z)); current = z; }
  if (best.zones.length) legs.push(shortestPath(nextHop, current, start));
  return { ...best, legs };
}
