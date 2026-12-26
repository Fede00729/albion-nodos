// Catalog of the game's maps (maps.json, see scripts/build_maps.py) and a typo-tolerant search.
// No interface here, so that it can be tested with Node.

import { decode } from "./mapview.js";

let cache = null;

/** All the maps. If the file cannot be loaded, the page still works by typing zones in by hand. */
export async function loadMaps() {
  try { cache = index(...await Promise.all([getJson("maps.json"), getJson("enchant.json"), getJson("travel.json")])); }
  catch (e) { console.warn("No map catalog:", e); cache = index([]); }
  return cache;
}

async function getJson(url) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`${url}: ${r.status}`);
  return r.json();
}

const drawings = new Map(), ready = new Map();
/** Drawing of one map (spots, exits, roads). Downloaded once, the first time it is opened. */
export function loadDrawing(id) {
  if (!drawings.has(id)) drawings.set(id, getJson(`maps/${id}.json`).then((d) => { ready.set(id, decode(d)); return ready.get(id); })
    .catch((e) => { drawings.delete(id); throw e; }));
  return drawings.get(id);
}
/** The drawing if it was already downloaded: redrawing the page must not blink or jump. */
export const readyDrawing = (id) => ready.get(id);

export function index(maps, enchant = {}, exits = {}) {
  return { exits, // {map: [[x, z, neighbor]...]}, see sweep.js
           odds: { maps: new Map(maps.map((m) => [m.name, m.enchant])), enchant }, // what model.js calls 'catalog'
           byName: new Map(maps.map((m) => [m.name, m])),
           entries: maps.map((m) => { const p = phonetic(m.name); return { map: m, plain: plain(m.name), phonetic: p, pairs: pairs(p) }; }) };
}

const plain = (s) => s.normalize("NFD").toLowerCase().replace(/[^a-z0-9]/g, "");
/** Letters that sound alike to a Spanish speaker become the same one. */
const phonetic = (s) => plain(s).replace(/ph/g, "f").replace(/ck|q|c(?=[aou])|k/g, "k").replace(/[cz]/g, "s")
  .replace(/y/g, "i").replace(/w/g, "u").replace(/v/g, "b").replace(/h/g, "").replace(/(.)\1+/g, "$1");

function pairs(s) {
  const t = ` ${s} `, out = new Set();
  for (let i = 0; i < t.length - 1; i++) out.add(t.slice(i, i + 2));
  return out;
}

function editDistance(a, b) {
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[b.length];
}

const MIN_SCORE = 40; // below this it is not what they were looking for

/** Best matches for a name that may be incomplete or misspelled. */
export function searchMaps({ entries }, text, limit = 6) {
  const q = plain(text), qp = phonetic(text), qPairs = pairs(qp);
  if (q.length < 2) return [];
  const score = (e) => {
    if (e.plain === q) return 100;
    let s = 0;
    if (e.plain.startsWith(q)) s = 90 - (e.plain.length - q.length) * 0.5;
    else if (e.plain.includes(q)) s = 75;
    else if (qp.length >= 4 && e.phonetic.startsWith(qp)) s = 82 - (e.phonetic.length - qp.length) * 0.3;
    let common = 0;
    for (const p of qPairs) if (e.pairs.has(p)) common++;
    const similar = (2 * common) / (qPairs.size + e.pairs.size);
    const distance = editDistance(qp, e.phonetic) / Math.max(qp.length, e.phonetic.length);
    return Math.max(s, similar * 70, (1 - distance) * 80);
  };
  return entries.map((e) => [score(e), e.map]).filter(([s]) => s >= MIN_SCORE)
    .sort((a, b) => b[0] - a[0] || (a[1].name < b[1].name ? -1 : 1)).slice(0, limit).map(([, m]) => m);
}

/** What to store as 'resources' for a map; null when nothing is known. */
export const resourcesOf = (map) => (map.resources.length ? map.resources : null);

/** Pairs of loaded zones that touch in the game and still have no crossing time; the current one first. */
export function missingCrossings({ byName }, zones, connections, current) {
  const loaded = new Set(zones.map((z) => z.name));
  const known = new Set(connections.map((c) => `${c.zone_a}|${c.zone_b}`));
  const out = [];
  for (const a of loaded) for (const b of byName.get(a)?.neighbors ?? [])
    if (a < b && loaded.has(b) && !known.has(`${a}|${b}`) && !known.has(`${b}|${a}`)) out.push(b === current ? [b, a] : [a, b]);
  return out.sort((x, y) => (y[0] === current) - (x[0] === current));
}
