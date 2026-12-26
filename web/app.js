// Shared page interface. The model logic lives in model.js.
// Everything visible on the page is in Spanish; stored values are in English and go through the
// *_LABEL maps before being shown.
import * as M from "./model.js";
import { SUPABASE_URL, SUPABASE_ANON_KEY } from "./config.js";
import { backendSupabase, backendDemo } from "./backend.js";
import { loadMaps, loadDrawing, readyDrawing, searchMaps, resourcesOf, missingCrossings } from "./maps.js";
import { mapView, fullView, optionsAt, MATERIAL_COLOR } from "./mapview.js";
import * as S from "./sweep.js";

const RESOURCES = ["wood", "stone", "ore", "fiber", "hide"];
const COLORS = ["blue", "yellow", "red", "black", "avalon"];
const ENC_LABEL = ["", ".1", ".2", ".3", ".4"]; // .4 cannot be logged any more, only shown in old entries
const RESOURCE_LABEL = { wood: "madera", stone: "piedra", ore: "mineral", fiber: "fibra", hide: "cuero", mammoth: "mamut" };
const KIND_LABEL = { common: "mamut T8", ancient: "mamut anciano T8", aspect: "Aspecto T6 (1 espada)", guardian: "Blanco anciano T6 (2 espadas)" };
const COLOR_LABEL = { blue: "azul", yellow: "amarilla", red: "roja", black: "negra", avalon: "avalon" };
const BIOME_LABEL = { forest: "bosque", steppe: "estepa", mountain: "montaña", swamp: "pantano", highland: "tierras altas" };
const STATE_LABEL = { full: "cargado", empty: "vacío", harvested: "cosechado" };
const STRATEGY_LABEL = { route: "ruta", free: "libre", watch: "vigilia", hunt_route: "caza ruta", hunt_free: "caza libre" };
const VIEWS = { nodes: nodesView, mammoths: mammothsView, route: routeView, data: dataView }; // tab -> view

let db, me, data, tab, maps;
const ui = {
  zone: readPref("zone") || "", ago: 0, fight: null, lastFight: null,
  routeMin: 60, roundTrip: false, lap: 90,
  dirty: false, dialog: false, // see isBusy()
  editZone: null, // name of the zone being edited in the Datos tab
  map: null,      // see mapState()
  searching: false, // is the map search box open?
  here: null,     // {zone, x, z}: where you are, for the route inside a map
  goalOpen: true, // is the choice of what to look for unfolded?
  path: null,     // {zone, points}: last route worked out, also drawn in the other tabs
  swept: {},      // {key, plan, rows}: last result of the Ruta tab, so that a redraw does not work it out again
};

// ------------------------------------------------------------------ helpers
function readPref(k) { try { return localStorage.getItem("an-" + k); } catch { return null; } }
const readJson = (k) => { try { return JSON.parse(readPref(k)); } catch { return null; } };
function writePref(k, v) { try { localStorage.setItem("an-" + k, v); } catch { /* no storage */ } }

/** Creates elements without innerHTML: all text goes in as textContent. */
function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else if (k === "class") el.className = v;
    else el.setAttribute(k, v === true ? "" : v);
  }
  for (const c of children.flat()) if (c !== null && c !== undefined && c !== false) el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  return el;
}
const num = (x, digits = 1) => x.toLocaleString("es-AR", { minimumFractionDigits: digits, maximumFractionDigits: digits });
const clock = (ts) => new Date(ts).toLocaleTimeString("es-AR", { hour: "2-digit", minute: "2-digit", hour12: false });
/** "hace 35 min", "hace 3 h", "hace 2 días" */
function agoText(ts) {
  const m = Math.max(0, Math.round((Date.now() - Date.parse(ts)) / 60000));
  if (m < 1) return "recién";
  if (m < 90) return `hace ${m} min`;
  return m < 36 * 60 ? `hace ${Math.round(m / 60)} h` : `hace ${Math.round(m / 1440)} días`;
}
const pct = (p) => `${Math.round(p * 100)}%`;
const probText = (p) => (p == null ? "al azar" : pct(p));
const PROB_COLOR = { high: "#1f7a4d", medium: "#8a6d1a", low: "#4a525c", rare: "#6b4fa0" }; // like the .p classes, for the drawing
const probClass = (p) => (p == null ? "rare" : p >= 0.6 ? "high" : p >= 0.3 ? "medium" : "low");
const nickname = (mail) => data.members.find((m) => m.email.toLowerCase() === (mail || "").toLowerCase())?.nickname || (mail || "?").split("@")[0];
let toastT;
/** Short message. With 'undo' it stays longer and carries a button to take the entry back. */
function toast(msg, undo = null) {
  const t = document.getElementById("toast"), hide = () => t.classList.remove("show");
  t.replaceChildren(msg, undo ? h("button", { onclick: () => { hide(); undo(); } }, "Deshacer") : "");
  t.classList.add("show");
  clearTimeout(toastT); toastT = setTimeout(hide, undo ? 6000 : 1800);
}
function vibrate() { try { navigator.vibrate?.(30); } catch { /* ignore */ } }
const now = () => new Date(Date.now() + 1000);
const context = (mode) => new M.Context({ ...data, catalog: maps.odds }, now(), M.DEFAULT_METHOD, mode);
const logTs = () => new Date(Date.now() - ui.ago * 60000).toISOString();

async function attempt(fn, ok) {
  try { const r = await fn(); if (ok) { toast(ok); vibrate(); } return r; }
  catch (e) { toast("Error: " + e.message); console.error(e); return null; }
}

// ------------------------------------------------------------------ startup
async function init() {
  const demo = !SUPABASE_URL || !SUPABASE_ANON_KEY || new URLSearchParams(location.search).has("demo");
  db = demo ? await backendDemo() : await backendSupabase(SUPABASE_URL, SUPABASE_ANON_KEY);
  db.onSessionChange(() => location.reload());
  me = await db.currentUser();
  if (!me) return loginScreen();
  [maps] = await Promise.all([loadMaps(), reloadData()]);
  if (db.mode === "shared" && !data.members.some((m) => m.email.toLowerCase() === me)) return notMemberScreen();
  document.getElementById("tabs").classList.remove("hidden");
  document.querySelectorAll("#tabs button").forEach((b) => b.addEventListener("click", () => goTo(b.dataset.tab)));
  document.getElementById("btn-session").addEventListener("click", sessionDialog);
  let timer;
  db.subscribe(() => { clearTimeout(timer); timer = setTimeout(async () => { await reloadData(); refresh(); }, 800); });
  setInterval(refresh, 60000); // probabilities change over time
  // in the capture phase, so it runs before the controls that redraw (and clear the flag)
  for (const ev of ["input", "change"]) document.getElementById("app").addEventListener(ev, () => { ui.dirty = true; }, true);
  goTo(readPref("tab"));
}

async function reloadData() { data = await db.load(); }

function loginScreen() {
  const app = document.getElementById("app");
  app.replaceChildren(h("div", { class: "center" },
    h("h2", {}, "Entrar"),
    h("p", { class: "muted" }, "Usá la cuenta de Google con el mail que está en la lista de miembros."),
    h("button", { class: "btn primary", onclick: () => attempt(() => db.login()) }, "Entrar con Google")));
}

function notMemberScreen() {
  document.getElementById("app").replaceChildren(h("div", { class: "center" },
    h("h2", {}, "Todavía no estás habilitado"),
    h("p", { class: "muted" }, `Entraste como ${me}. Pedile a quien armó la página que agregue ese mail a la lista de miembros.`),
    h("button", { class: "btn", onclick: () => db.logout() }, "Salir")));
}

function goTo(t) {
  if (!Object.hasOwn(VIEWS, t)) t = "nodes";
  if (t !== tab) scrollTo(0, 0);
  tab = t; ui.editZone = null; ui.searching = false; writePref("tab", t);
  document.querySelectorAll("#tabs button").forEach((b) => b.setAttribute("aria-current", String(b.dataset.tab === t)));
  render();
}

/** Is anything half typed or half chosen that a redraw would lose? */
function isBusy() {
  const app = document.getElementById("app"), focused = document.activeElement;
  return ui.dirty || ui.dialog || !!app.querySelector("details[open]")
    || (app.contains(focused) && focused.matches("input, select"));
}

/** Automatic redraw (clock or someone else's entry): waits if you are in the middle of something. */
function refresh() { if (isBusy()) renderHeader(); else render(); }

function renderHeader() {
  document.getElementById("who").textContent = nickname(me);
  const s = openSession();
  document.getElementById("btn-session").classList.toggle("on", !!s);
  document.getElementById("btn-session").textContent = s ? `● ${STRATEGY_LABEL[s.strategy]} ${Math.round(M.minutes(s.started_at, new Date()))}′` : "Empezar sesión";
}

function render() {
  const app = document.getElementById("app");
  ui.dirty = ui.dialog = false;
  renderHeader();
  const banner = db.mode === "demo"
    ? h("div", { class: "banner" }, h("span", {}, "Demo: datos de ejemplo, solo en este dispositivo"),
        h("button", { onclick: () => { db.reset(); location.reload(); } }, "Reiniciar"))
    : null;
  const view = VIEWS[tab](), scroll = scrollY;
  app.replaceChildren(...[banner, ...[].concat(view)].filter(Boolean));
  if (scrollY !== scroll) scrollTo(0, scroll); // logging something must not move the page
}

// ------------------------------------------------------------------ shared pieces
/** Can that resource appear in the zone? If the zone's resources were not filled in, anything can. */
function canHave(zone, resource) {
  const known = data.zones.find((z) => z.name === zone)?.resources;
  return !known?.length || known.includes(resource);
}

function noZonesCard() {
  return h("div", { class: "card" }, h("h2", {}, "Todavía no hay zonas"),
    h("p", {}, "Buscá el mapa donde estás parado. El tier, el color y los materiales se completan solos."),
    mapSearch());
}

/** Moves to a map. The first time, it is added to the shared zones with what the catalog knows. */
async function goToMap(name) {
  const m = maps.byName.get(name);
  if (!data.zones.some((z) => z.name === name)) {
    const row = { name, tier: m.tier, color: m.color, resources: resourcesOf(m) };
    if (!await attempt(() => db.insert("zones", row), `${name}: agregado`)) return;
    await reloadData();
  }
  ui.zone = name; ui.searching = false; writePref("zone", name); render();
}

const describeMap = (m) => ["T" + m.tier, COLOR_LABEL[m.color], BIOME_LABEL[m.biome]].filter(Boolean).join(" · ");

function mapSearch() {
  const results = h("div", { class: "chips wrap" });
  const input = h("input", { type: "search", class: "wide", placeholder: "Buscar un mapa del juego", "aria-label": "Buscar un mapa del juego", autocomplete: "off", spellcheck: "false",
    oninput: () => {
      const found = searchMaps(maps, input.value);
      results.replaceChildren(...found.map((m) => h("button", { class: "chip", onclick: () => goToMap(m.name) }, m.name, h("span", { class: "muted" }, ` ${describeMap(m)}`))));
      if (!found.length && input.value.trim().length > 2) results.replaceChildren(h("p", { class: "muted" }, "No lo encuentro. Podés cargarlo a mano en la pestaña Datos."));
    },
    onkeydown: (e) => { if (e.key === "Enter") results.querySelector("button")?.click(); } });
  return h("div", { class: "search" }, input, results);
}

/** Tier, color, biome and materials of the current zone. */
function aboutZone() {
  const z = data.zones.find((x) => x.name === ui.zone), m = maps.byName.get(ui.zone);
  const materials = (z?.resources || []).filter((r) => r !== "mammoth").map((r) => RESOURCE_LABEL[r]).join(", ");
  const about = [z?.tier ? "T" + z.tier : null, COLOR_LABEL[z?.color], BIOME_LABEL[m?.biome], materials].filter(Boolean).join(" · ");
  return about ? h("p", { class: "muted" }, about) : null;
}

function neighborsCard() {
  const neighbors = maps.byName.get(ui.zone)?.neighbors ?? [];
  if (!neighbors.length) return null;
  return h("div", { class: "card" }, h("h2", {}, "Pasar a un mapa vecino"),
    h("div", { class: "chips wrap" }, neighbors.map((n) => h("button", { class: "chip", onclick: () => goToMap(n) }, n))));
}

function zoneSelector(onPick, suggested = null, describe = (z) => z, withTime = true) {
  const zones = data.zones.map((z) => z.name);
  if (!zones.includes(ui.zone)) ui.zone = zones[0] || "";
  const recent = [...new Set(data.obs.filter((o) => o.player === me).slice(-80).reverse()
    .map((o) => data.nodes.find((n) => n.id === o.node_id)?.zone).filter(Boolean))].slice(0, 6);
  const chips = suggested || recent;
  const sel = h("select", { class: "grow", "aria-label": "Zona actual", onchange: (e) => { ui.zone = e.target.value; writePref("zone", ui.zone); onPick(); } },
    zones.map((z) => h("option", { value: z, selected: z === ui.zone }, describe(z))));
  const ago = h("select", { "aria-label": "Cuándo pasó", class: ui.ago ? "on" : null, onchange: (e) => { ui.ago = Number(e.target.value); render(); } },
    [0, 2, 5, 10, 15, 30].map((m) => h("option", { value: m, selected: m === ui.ago }, m ? `hace ${m} min` : "ahora")));
  return h("div", { class: "card" },
    h("div", { class: "row" }, sel, withTime ? ago : null),
    h("div", { class: "chips" },
      h("button", { class: "chip", "aria-expanded": String(ui.searching), onclick: () => {
        ui.searching = !ui.searching; render();
        if (ui.searching) document.querySelector("input[type=search]").focus();
      } }, ui.searching ? "✕ Cerrar" : "🔍 Otro mapa"),
      chips.map((z) => h("button", { class: "chip", "aria-pressed": String(z === ui.zone), onclick: () => { ui.zone = z; writePref("zone", z); onPick(); } }, z))),
    ui.searching ? mapSearch() : null, aboutZone());
}

// ------------------------------------------------------------------ names of the nodes
const HALF_MAP = 415; // map units from the center to the edge
const AREAS = ["este", "noreste", "norte", "noroeste", "oeste", "suroeste", "sur", "sureste"];
/** Part of the map a node is in, as seen on the drawing (north is up). */
function areaOf({ x, y }) {
  const right = x + y, up = y - x;
  if (Math.hypot(right, up) < 0.35 * HALF_MAP) return "centro";
  return AREAS[(Math.round(Math.atan2(up, right) / (Math.PI / 4)) + 8) % 8];
}
const isDrawn = (n) => n.x != null && n.y != null;
/** Number of a node on the drawing: its order among those of its zone. */
const nodeNumber = (n) => data.nodes.filter((o) => o.zone === n.zone && isDrawn(o) && o.id <= n.id).length;
const nodeName = (n) => (isDrawn(n) ? `${nodeNumber(n)} · ${areaOf(n)}` : n.label);
const typeName = ({ resource, tier, kind }) => (resource === "mammoth" ? KIND_LABEL[kind ?? "common"] : `${RESOURCE_LABEL[resource]} T${tier}`);
const fullName = (n) => (isDrawn(n) ? `${typeName(n)} ${areaOf(n)}` : n.label);

// ------------------------------------------------------------------ drawn map
const MAMMOTH_TIER = 8;
/** Kinds of mammoth the game files allow on a map. */
const mammothsAt = (zone) => maps.byName.get(zone)?.mammoths ?? [];
const mammothOption = (kind) => ({ resource: "mammoth", tier: M.MAMMOTHS[kind][0], kind });
/** What can be logged: what the game allows there, or everything if the map is not in the catalog. */
const mammothOptions = (zone) => Object.keys(M.MAMMOTHS)
  .filter((k) => !mammothsAt(zone).length || mammothsAt(zone).includes(k)).map(mammothOption);
/** Loot factor of a map: the more dangerous, the more creatures drop. 1 if it is not in the catalog. */
const lootAt = (zone) => maps.byName.get(zone)?.loot ?? 1;
/** What is being looked at on the drawing. It starts over when the zone or the tab changes. */
function mapState() {
  if (ui.map?.zone !== ui.zone || ui.map.tab !== tab)
    ui.map = { zone: ui.zone, tab, view: null, spot: null, hidden: new Set(), tier: null };
  return ui.map;
}
const hasDrawing = () => !!maps.byName.get(ui.zone)?.id;

/** mode: "gathering" or "hunt"; nodes: the ones from Context.details(); buttons(target, node): how to log. */
function mapCard(mode, nodes, buttons) {
  if (!hasDrawing()) return null;
  const st = mapState(), id = maps.byName.get(ui.zone).id, ready = readyDrawing(id);
  if (ready) return h("div", { class: "card", id: "map" }, drawnMap(mode, ready, nodes, st, buttons));
  const body = h("div", { class: "drawing-space" }, h("p", { class: "muted" }, "Cargando el mapa…"));
  loadDrawing(id)
    .then((map) => { body.className = ""; body.replaceChildren(...drawnMap(mode, map, nodes, st, buttons)); })
    .catch((e) => { console.warn(e); body.replaceChildren(h("p", { class: "muted" }, "No pude cargar el dibujo del mapa. Fijate la conexión y recargá.")); });
  return h("div", { class: "card", id: "map" }, body);
}

function spotsOf(map, mode) {
  // the T8 hide of a steppe is the mammoth: it has its own tab
  const common = mammothsAt(ui.zone).includes("common");
  const isMammoth = (s, t) => common && s.resource === "hide" && t === MAMMOTH_TIER;
  return map.spots.map((s) => (mode === "hunt"
    ? { ...s, resource: "mammoth", tiers: s.tiers.filter((t) => isMammoth(s, t)) }
    : { ...s, tiers: s.tiers.filter((t) => !isMammoth(s, t)) })).filter((s) => s.tiers.length);
}

function drawnMap(mode, map, nodes, st, buttons) {
  const all = spotsOf(map, mode), canvas = h("canvas", { "aria-label": `Mapa de ${ui.zone}` }), sheet = h("div", {});
  st.view ??= fullView(map.bounds);
  const visible = () => all.filter((s) => !st.hidden.has(s.resource) && (!st.tier || s.tiers.includes(st.tier)));
  let shown = visible();
  const drawn = nodes.filter(isDrawn).map((n) => ({ ...n, number: String(nodeNumber(n)), color: PROB_COLOR[probClass(n.p)] }));
  const update = () => { shown = visible(); view.draw(); sheet.replaceChildren(spotSheet(mode, st, nodes, buttons, update)); };
  // the panel must not cover the place that was just tapped
  const reveal = () => {
    const hidden = canvas.getBoundingClientRect().bottom - (sheet.firstElementChild?.getBoundingClientRect().top ?? 0);
    const room = canvas.getBoundingClientRect().top - document.querySelector("header").offsetHeight - 8;
    if (hidden > 0 && room > 0) scrollBy({ top: Math.min(hidden + 8, room), behavior: "smooth" });
  };
  const view = mapView(canvas, map, {
    state: () => ({ spots: shown, nodes: drawn, view: st.view, selected: st.spot, path: ui.path?.zone === ui.zone ? ui.path.points : null }),
    onView: (v) => { st.view = v; },
    onTap: ({ node, exit, x, z, reach }) => {
      if (exit) return goToMap(exit);
      if (node) st.spot = { x: node.x, z: node.y, node: node.id };
      else {
        const [x0, z0, x1, z1] = map.bounds;
        if (x < x0 || x > x1 || z < z0 || z > z1) return;
        const near = mode === "hunt" ? mammothOptions(ui.zone) : optionsAt(shown, x, z, reach);
        const options = near.length ? near : everyOption(all);
        st.spot = { x, z, options, unexpected: !near.length, pick: options.length === 1 ? options[0] : null };
      }
      vibrate(); update(); reveal();
    },
  });
  const materials = [...new Set(all.map((s) => s.resource))], tiers = [...new Set(all.flatMap((s) => s.tiers))].sort((a, b) => b - a);
  const chip = (text, on, onclick, color) => h("button", { class: "chip", "aria-pressed": String(on), onclick },
    color ? h("span", { class: "dot", style: `background:${color}` }) : null, text);
  const legend = h("div", {});
  const drawLegend = () => legend.replaceChildren(
    materials.length > 1 ? h("div", { class: "chips wrap" }, materials.map((r) => chip(RESOURCE_LABEL[r], !st.hidden.has(r), () => {
      if (!st.hidden.delete(r)) st.hidden.add(r);
      drawLegend(); update();
    }, MATERIAL_COLOR[r]))) : "",
    tiers.length > 1 ? h("div", { class: "chips wrap" }, [null, ...tiers].map((t) => chip(t ? `T${t}` : "todos los tiers", st.tier === t, () => { st.tier = t; drawLegend(); update(); }))) : "");
  drawLegend();
  sheet.replaceChildren(spotSheet(mode, st, nodes, buttons, update));
  return [
    h("div", { class: "drawing" }, canvas, h("div", { class: "zoom" },
      h("button", { class: "btn small", "aria-label": "Acercar", onclick: () => view.zoomAt(1.6) }, "+"),
      h("button", { class: "btn small", "aria-label": "Alejar", onclick: () => view.zoomAt(1 / 1.6) }, "−"))),
    sheet, legend,
    h("p", { class: "muted" }, mode === "hunt" ? (all.length ? "Tocá donde viste el mamut. En dorado, donde puede salir el T8; los demás aparecen al azar."
      : "Tocá donde viste el mamut. En este mapa aparecen al azar y el juego no publica dónde.")
      : "Tocá el lugar del recurso para anotarlo. En color, donde puede salir cada material (más fuerte, mejor tier); los números son los nodos ya anotados."),
  ];
}

function everyOption(spots) {
  const seen = new Map();
  for (const s of spots) for (const tier of s.tiers) seen.set(`${s.resource}|${tier}`, { resource: s.resource, tier });
  return [...seen.values()].sort((a, b) => (a.resource < b.resource ? -1 : a.resource > b.resource ? 1 : b.tier - a.tier));
}

/** Panel at the bottom of the screen with what to log at the tapped place; empty if nothing is selected. */
function spotSheet(mode, st, nodes, buttons, update) {
  const spot = st.spot, known = spot && nodes.find((n) => n.id === spot.node);
  if (!known && !spot?.options) return "";
  const close = h("button", { class: "btn close", "aria-label": "Cerrar", onclick: () => { st.spot = null; update(); } }, "✕");
  const panel = (name, about, ...content) => h("div", { class: "sheet", role: "region", "aria-label": "Anotar" },
    h("div", { class: "head" }, h("div", { class: "grow" }, h("div", { class: "name" }, name), about ? h("div", { class: "muted" }, about) : null),
      known ? h("span", { class: `p ${probClass(known.p)}` }, probText(known.p)) : null, close),
    ui.ago ? h("p", { class: "when" }, `Se anota como hace ${ui.ago} min`) : null, content);
  if (known) return panel(fullName(known), lastSeen(known), buttons(() => known, known));
  const where = areaOf({ x: spot.x, y: spot.z });
  return panel(spot.pick ? `${typeName(spot.pick)} ${where}` : `${mode === "hunt" ? "¿Qué mamut es?" : "¿Qué hay acá?"} (${where})`,
    spot.pick && mode !== "hunt" ? enchantText(spot.pick.tier) : null,
    spot.unexpected ? h("p", { class: "muted" }, "Según los datos del juego, acá no sale nada. Si lo viste igual, elegí qué es:") : null,
    spot.options.length > 1 ? h("div", { class: "chips wrap" }, spot.options.map((o) =>
      h("button", { class: "chip", "aria-pressed": String(o === spot.pick), onclick: () => { spot.pick = o; update(); } },
        h("span", { class: "dot", style: `background:${MATERIAL_COLOR[o.resource]}` }), typeName(o)))) : null,
    spot.pick ? buttons(() => nodeAt(spot), spot.pick) : null);
}

/** Enchantment odds of the current map for a tier, according to the game's table. */
function enchantText(tier) {
  if (tier < M.MIN_ENCHANTED_TIER) return "Los de este tier no salen encantados.";
  const table = maps.odds.enchant[maps.odds.maps.get(ui.zone)];
  if (!table) return "";
  const odds = (table[tier] ?? table["*"]).slice(1).map((p, i) => `${ENC_LABEL[i + 1]} ${(p * 100).toFixed(1).replace(".0", "").replace(".", ",")}%`);
  return `Chance de encantado en este mapa: ${odds.join(" · ")}`;
}

/** The node at the tapped place, adding it the first time something is logged there. */
async function nodeAt({ x, z, pick }) {
  const row = { zone: ui.zone, label: `${x},${z} ${pick.resource}`, resource: pick.resource, tier: pick.tier, kind: pick.kind ?? null, x, y: z };
  const node = await attempt(() => db.insert("nodes", row));
  if (node) data.nodes.push(node);
  return node;
}

/** What an entry says, in words. */
function describeEntry(o, n) {
  if (n?.resource === "mammoth") return { harvested: o.calf ? "muerto + CRÍA" : "muerto", full: "vivo", empty: "no estaba" }[o.state];
  return o.state === "harvested" ? `cosechado ${ENC_LABEL[o.enchantment] || ".0"}` : STATE_LABEL[o.state];
}

/** "vacío hace 12 min": the last thing anyone logged about a node. */
function lastSeen(n) {
  const last = data.obs.filter((o) => o.node_id === n.id).reduce((a, b) => (a && Date.parse(a.ts) >= Date.parse(b.ts) ? a : b), null);
  return last ? `${describeEntry(last, n)} ${agoText(last.ts)}` : "sin anotaciones";
}

/** Takes back one of my entries; if that was all there was at a place I tapped, the place goes too. */
async function undoEntry(entry) {
  if (!await attempt(async () => { await db.remove("observations", entry.id); return true; }, "Borrada tu última anotación")) return;
  await reloadData();
  const n = data.nodes.find((x) => x.id === entry.node_id);
  if (n && isDrawn(n) && n.created_by === me && !data.obs.some((o) => o.node_id === n.id)
    && await attempt(async () => { await db.remove("nodes", n.id); return true; })) await reloadData();
  render();
}

/** target: function that returns the node, or adds it if it is a new place on the drawing. */
async function logObservation(target, state, extra = {}) {
  const node = await target();
  if (!node) return null;
  const row = { node_id: node.id, state, ts: logTs(), ...extra };
  if (state === "empty") row.enchantment = null;
  const r = await attempt(() => db.insert("observations", row));
  // "hace N min" applies to a single entry: if it stayed on, it would shift the time of the next ones
  if (!r) return null;
  ui.ago = 0; if (ui.map) ui.map.spot = null;
  data.obs.push({ ...r, player: r.player || me }); render();
  toast(`${fullName(node)}: ${extra.calf ? "¡CRÍA! 🎉" : describeEntry(r, node)}`, () => undoEntry(r));
  return node;
}

function newNodeForm(kind) {
  const labelInput = h("input", { placeholder: kind === "mammoth" ? "apodo del punto (lago-1)" : "apodo (puente-1)", class: "grow" });
  const zoneTier = Math.max(4, data.zones.find((z) => z.name === ui.zone)?.tier ?? 6);
  const possible = RESOURCES.filter((r) => canHave(ui.zone, r));
  const rec = h("select", { "aria-label": "Material" }, (possible.length ? possible : RESOURCES).map((r) => h("option", { value: r }, RESOURCE_LABEL[r])));
  const mammoth = kind === "mammoth";
  const tier = mammoth
    ? h("select", { "aria-label": "Mamut" }, mammothOptions(ui.zone).map((o) => h("option", { value: o.kind }, KIND_LABEL[o.kind])))
    : h("select", { "aria-label": "Tier" }, [4, 5, 6, 7, 8].map((t) => h("option", { value: t, selected: t === zoneTier }, "T" + t)));
  return h("details", { class: "card" }, h("summary", {}, kind === "mammoth" ? "+ punto de mamut nuevo" : "+ nodo nuevo"),
    h("div", { class: "row", style: "margin-top:10px" }, labelInput, kind === "mammoth" ? null : rec, tier,
      h("button", { class: "btn primary", onclick: async () => {
        const label = labelInput.value.trim();
        if (!ui.zone) return toast("Primero cargá una zona (pestaña Datos)");
        if (!label) return toast("Falta el apodo");
        const r = await attempt(() => db.insert("nodes", { zone: ui.zone, label, ...(mammoth ? mammothOption(tier.value) : { resource: rec.value, tier: Number(tier.value) }) }), "Agregado");
        if (r) { data.nodes.push(r); render(); }
      } }, "Agregar")));
}

// ------------------------------------------------------------------ Nodes
function nodesView() {
  if (!data.zones.length) return noZonesCard();
  const selector = zoneSelector(render);
  const ctx = context("gathering");
  const nodes = ctx.details(ui.zone);
  const buttons = (target, { tier }) => {
    const levels = tier < M.MIN_ENCHANTED_TIER ? [0] : [0, 1, 2, 3];
    return h("div", { class: `buttons ${levels.length > 1 ? "enc" : "plain"}` },
      levels.map((e) => h("button", { class: `e${e}`, "aria-label": `cosechado ${e}`, onclick: () => logObservation(target, "harvested", { enchantment: e }) }, ENC_LABEL[e] || ".0")),
      h("button", { onclick: () => logObservation(target, "empty") }, "vacío"),
      h("button", { onclick: () => logObservation(target, "full") }, "cargado"));
  };
  const list = h("div", { class: "card" }, h("h2", {}, `Nodos en ${ui.zone || "—"}`),
    nodes.length ? nodes.map((n) => nodeRow(n, buttons))
      : h("p", { class: "muted" }, hasDrawing() ? "Todavía no hay nodos acá. Tocá el mapa donde veas uno." : "Todavía no hay nodos en esta zona."));
  return [selector, mapCard("gathering", nodes, buttons), list, hasDrawing() ? null : newNodeForm("node"), neighborsCard(),
    h("details", { class: "card" }, h("summary", {}, "¿Qué significa cada botón?"), h("p", { class: "muted" }, "Tocá .0 a .3 cuando lo vaciás vos (con su encantamiento), «vacío» si pasás y no tiene cargas, «cargado» si lo ves y no lo tocás. Los .4 no se anotan: salen al azar con timer, no vuelven a ese lugar."))];
}

/** A node in a list. On a drawn map it is one line, and tapping it opens the panel; otherwise it carries its buttons. */
function nodeRow(n, buttons) {
  const p = h("span", { class: `p ${probClass(n.p)}`, title: n.p == null ? "aparece al azar, sin horario" : "probabilidad de que esté ahora" }, probText(n.p));
  const text = (name) => h("span", { class: "grow" }, h("span", { class: "name" }, name), h("span", { class: "meta" }, lastSeen(n)));
  if (!isDrawn(n) || !hasDrawing())
    return h("div", { class: "node" }, h("div", { class: "head" }, text(`${n.label} · ${typeName(n)}`), p), buttons(() => n, n));
  return h("button", { class: "node line", onclick: () => { mapState().spot = { x: n.x, z: n.y, node: n.id }; render(); } },
    h("span", { class: "badge", style: `border-color:${MATERIAL_COLOR[n.resource]};background:${PROB_COLOR[probClass(n.p)]}` }, nodeNumber(n)),
    text(`${typeName(n)} ${areaOf(n)}`), p);
}

// ------------------------------------------------------------------ Mammoths
/** 0.000161 -> "1 en 6.200"; 0.364 -> "36%"; from 1 up there is always at least one. */
function chanceText(p) {
  if (!p) return "no da";
  if (p >= 1) return "segura";
  return p > 0.05 ? pct(p) : `1 en ${Number((1 / p).toPrecision(2)).toLocaleString("es-AR", { useGrouping: "always" })}`;
}

function mammothStats() {
  const mam = new Map(data.nodes.filter((n) => n.resource === "mammoth").map((n) => [n.id, n.kind ?? "common"]));
  const kills = data.obs.filter((o) => mam.has(o.node_id) && o.state === "harvested");
  const byKind = Object.fromEntries(Object.keys(M.MAMMOTHS).map((k) => [k, { kills: 0, calves: 0 }]));
  for (const k of kills) { const c = byKind[mam.get(k.node_id)]; c.kills++; c.calves += k.calf === 1 ? 1 : 0; }
  const calves = kills.filter((k) => k.calf === 1);
  const byPlayer = {};
  for (const k of kills) byPlayer[k.player] = (byPlayer[k.player] || 0) + 1;
  const mins = kills.map((k) => k.minutes).filter((x) => x != null);
  return { kills: kills.length, calves: calves.length, byPlayer, byKind, rate: M.calfRate(byKind.common.kills, byKind.common.calves),
           fight: mins.length ? mins.reduce((a, b) => a + b, 0) / mins.length : null, calvesBy: calves.map((c) => c.player) };
}

function mammothsView() {
  if (!data.zones.length) return noZonesCard();
  const withMammoth = [...new Set([
    ...data.nodes.filter((n) => n.resource === "mammoth").map((n) => n.zone),
    ...data.zones.filter((z) => z.resources?.includes("mammoth") || mammothsAt(z.name).length).map((z) => z.name)])];
  const hasMammoths = (z) => withMammoth.includes(z) || canHave(z, "mammoth");
  const selector = zoneSelector(render, withMammoth, (z) => (hasMammoths(z) ? z : `${z} (sin mamuts)`));
  const ctx = context("hunt");
  const spots = [...ctx.details(ui.zone), ...data.nodes.filter((n) => n.zone === ui.zone && n.resource === "mammoth" && M.isRare(n)).map((n) => ({ ...n, p: null }))];
  const fightMinutes = () => (ui.lastFight != null ? { minutes: ui.lastFight } : {});
  const killed = async (target, calf) => {
    const n = await logObservation(target, "harvested", { enchantment: 0, calf: calf ? 1 : 0, ...fightMinutes() });
    if (n) ui.lastFight = null;
  };
  // "it was not there" only makes sense for a place somebody already marked
  const buttons = (target, node) => h("div", { class: `buttons mammoth${node.id ? "" : " new"}` },
    h("button", { onclick: () => killed(target, false) }, "Muerto"),
    h("button", { class: "calf", onclick: () => killed(target, true) }, "Muerto + CRÍA"),
    h("button", { onclick: () => logObservation(target, "full") }, "Vivo"),
    node.id ? h("button", { onclick: () => logObservation(target, "empty") }, "No está") : null);
  const stopwatch = h("div", { class: "card" }, h("h2", {}, "Cronómetro de pelea"),
    h("div", { class: "row" },
      h("span", { class: "large grow" }, ui.fight ? "peleando…" : ui.lastFight != null ? `${num(ui.lastFight)} min` : "—"),
      ui.fight
        ? h("button", { class: "btn primary", onclick: () => { ui.lastFight = (Date.now() - ui.fight) / 60000; ui.fight = null; render(); } }, "Terminé")
        : h("button", { class: "btn", onclick: () => { ui.fight = Date.now(); render(); } }, "Empiezo")),
    h("p", { class: "muted" }, "Opcional: el tiempo se guarda con el próximo «muerto» y ajusta el cálculo del circuito."));
  const list = h("div", { class: "card" }, h("h2", {}, `Mamuts en ${ui.zone || "—"}`),
    spots.length ? spots.map((n) => nodeRow(n, buttons))
    : h("p", { class: "muted" }, hasMammoths(ui.zone) ? "Todavía no hay puntos de mamut en esta zona."
      : "Según los datos del juego, en este mapa no salen mamuts. Si viste uno, corregilo en la pestaña Datos."));
  const s = mammothStats();
    const kpis = h("div", { class: "card" }, h("h2", {}, "Entre todos"),
    h("div", { class: "kpis" },
      h("div", { class: "kpi" }, h("div", { class: "v" }, s.kills), h("div", { class: "l" }, "mamuts muertos")),
      h("div", { class: "kpi" }, h("div", { class: "v" }, s.calves), h("div", { class: "l" }, "crías"))),
    h("p", { class: "muted" }, Object.entries(s.byPlayer).map(([j, n]) => `${nickname(j)}: ${n}`).join(" · ") || "Todavía nadie mató un mamut."),
    h("h3", {}, mammothsAt(ui.zone).length ? `Chance de cría por muerte en ${ui.zone}` : "Chance de cría por muerte"),
    Object.entries(M.MAMMOTHS).map(([k, [, chance]]) => {
      const own = s.byKind[k];
      const here = !mammothsAt(ui.zone).length || mammothsAt(ui.zone).includes(k);
      return h("div", { class: "odds" }, h("span", { class: "grow" }, KIND_LABEL[k]), h("strong", {}, here ? chanceText(chance * lootAt(ui.zone)) : "no sale acá"),
        h("span", { class: "muted" }, own.kills ? `ustedes: ${own.calves} de ${own.kills}` : "ustedes: —"));
    }),
    h("p", { class: "muted" }, `Sale de los archivos del juego${mammothsAt(ui.zone).length ? "" : " (chance base)"}: sube con el peligro del mapa, y con Premium es 1,5 veces mayor. Al lado, lo que les tocó a ustedes.`));
  return [selector, hasMammoths(ui.zone) ? mapCard("hunt", spots, buttons) : null, list, stopwatch, kpis,
    hasMammoths(ui.zone) && !hasDrawing() ? newNodeForm("mammoth") : null, neighborsCard(),
    h("details", { class: "card" }, h("summary", {}, "¿Qué significa cada botón?"), h("p", { class: "muted" }, "Tocá el mapa donde ves un mamut, elegí cuál es y si está vivo o lo mataste. Queda marcado con un número. Si más tarde volvés a pasar por ese número y no hay nada, tocalo y poné «No está»: con eso se aprende cuánto tarda en volver."))];
}

// ------------------------------------------------------------------ Route inside a map (sweep.js)
const TIMES = [5, 10, 20, 30, 45], NEXT_MINUTES = 10, SPARE_MINUTES = 3;
const goalOf = () => ({ mode: "gathering", skip: [], tier: null, herd: false, enchanted: false, minutes: 20, end: "", tool: null, ...readJson("sweep") });
/** Position of the S.A.F.E. Portal you came through, while it lasts: {zone, x, z, at}. */
function openPortal() {
  const t = readJson("portal");
  return t && Date.now() - t.at < S.PORTAL_MINUTES * 60000 ? t : null;
}
const markPortal = (here) => writePref("portal", JSON.stringify({ zone: ui.zone, x: here.x, z: here.z, at: Date.now() }));
const portalMinutes = (t) => S.PORTAL_MINUTES - (Date.now() - t.at) / 60000;
/** Minutes to ride back to the portal from a point; null if there is no way. */
function wayBack(portal, zone, at) {
  const t = S.travelTo(maps.exits, zone, at, portal.zone, [portal.x, portal.z]);
  return t && { ...t, minutes: t.seconds / 60 };
}

/** From which tier up: the chosen one, or the two best of the map. A map with only lower ones gives its best. */
const lowestTier = (info, goal) => Math.min(info.tier, goal.tier ?? info.tier - 1);
/** Groups of nodes somebody saw marked on the in-game minimap, while they last: [{x, z, size, resource, tier, at}]. */
const sourcesAt = (zone) => (readJson("sources")?.[zone] ?? []).filter((s) => Date.now() - s.at < S.SOURCE_HOURS * 3600000);
const saveSources = (zone, list) => writePref("sources", JSON.stringify({ ...readJson("sources"), [zone]: list }));
/** On steppes, T8 hide is the mammoth. */
const isHerd = (zone, s) => s.resource === "hide" && s.tier === MAMMOTH_TIER && s.size === "small" && maps.byName.get(zone).biome === "steppe";
const sourceName = (zone, s) => (isHerd(zone, s) ? "mamuts T8" : `${RESOURCE_LABEL[s.resource]}${s.tier && s.size === "small" ? ` T${s.tier}` : ""}`);
const SOURCE_TIME = 0.5; // share of the minutes to spend in the marked groups; the rest is for getting there and back
/** Their nodes as the route planner wants them. worth(source, tier): {value, p, seconds}, or null to ignore that tier. */
function sourceField(zone, minutes, worth) {
  const sources = sourcesAt(zone);
  return sources.flatMap((s) => {
    const nodes = S.sourceNodes(s.size, maps.byName.get(zone).tier, s.tier), points = S.sourcePoints(s);
    return S.inTime(Object.entries(nodes).flatMap(([tier, n]) => { const w = worth(s, Number(tier)); return w ? points.map((p) => ({ ...p, ...w, p: w.p * n / points.length })) : []; }), minutes * 60 * SOURCE_TIME / sources.length);
  });
}

/** Which marked groups the route has to pass by. herd: killing common mammoths; false: looking for the rare ones. */
const wantedSources = (zone, herd) => (herd === false ? [] : sourcesAt(zone).filter((s) => !herd || (s.resource === "hide" && s.tier === MAMMOTH_TIER)));

/** What a map is worth for a goal: the grid and the field that planSweep needs. null if it has nothing of that. */
function fieldFor(zone, map, goal) {
  const info = maps.byName.get(zone), kinds = mammothsAt(zone), 
    grid = S.gridOf({ ...map, spots: [...map.spots, ...sourcesAt(zone).flatMap(S.sourcePoints)] });
  if (goal.mode === "hunt") {
    if (!kinds.length) return null;
    const herd = goal.herd && kinds.includes("common");
    const known = !herd ? [] : context("hunt").details(zone).filter(isDrawn).map((n) => ({ x: n.x, z: n.y, value: 1, p: n.p, seconds: M.MINUTES_PER_KILL * 60 })).concat(sourceField(zone, goal.minutes, (s, t) => (s.resource === "hide" && t === MAMMOTH_TIER ? { value: 1, p: S.presence("hide", t), seconds: M.MINUTES_PER_KILL * 60 } : null)));
    return { grid, herd, field: S.fieldOf(map, grid, (r, t) => (herd && r === "hide" && t === MAMMOTH_TIER ? { value: 1, p: S.presence(r, t), seconds: M.MINUTES_PER_KILL * 60 } : null), { even: herd ? 0 : 1, known }) };
  }
  const lowest = lowestTier(info, goal);
  const mammoth = (r, t) => r === "hide" && t === MAMMOTH_TIER && kinds.includes("common");
  const seconds = (t) => S.nodeSeconds(t, goal.tool ?? t); // null: that tool cannot harvest it
  const wanted = (r, t) => !goal.skip.includes(r) && t >= lowest && seconds(t) !== null && !mammoth(r, t);
  const enchanted = (t) => { if (!goal.enchanted) return 1; const row = maps.odds.enchant[info.enchant]; return t < M.MIN_ENCHANTED_TIER || !row ? 0 : 1 - (row[t] ?? row["*"])[0]; };
  const worth = (only) => (r, t) => (wanted(r, t) && (!only || t === only) ? { value: 2 ** (t - 4), p: S.presence(r, t) * enchanted(t), seconds: seconds(t) } : null);
  const known = context("gathering").details(zone).filter((n) => isDrawn(n) && wanted(n.resource, n.tier))
    .map((n) => ({ x: n.x, z: n.y, value: 2 ** (n.tier - 4), p: n.p * enchanted(n.tier), seconds: seconds(n.tier) }))
    // somebody marked them, so they count even if that material or tier was not being looked for
    .concat(sourceField(zone, goal.minutes, (s, t) => (seconds(t) !== null && (s.size === "small" || t >= lowest)
      ? { value: 2 ** (t - 4), p: S.presence(s.resource, t) * enchanted(t), seconds: isHerd(zone, { ...s, tier: t, size: "small" }) ? M.MINUTES_PER_KILL * 60 : seconds(t) } : null)));
  const field = S.fieldOf(map, grid, worth(), { known });
  return field.found.some((x) => x > 0) ? { grid, field } : null;
}

/** "norte → centro → sur": the parts of the map in the order you go through them. */
function areasOf(points) {
  const out = [];
  for (let i = 1; i < points.length; i++) for (let k = 0; k <= 4; k++) {
    const [a, b] = [points[i - 1], points[i]], area = areaOf({ x: a[0] + (b[0] - a[0]) * k / 4, y: a[1] + (b[1] - a[1]) * k / 4 });
    if (out.at(-1) !== area) out.push(area);
  }
  return out.filter((a, i) => a !== "centro" || i === 0 || i === out.length - 1 || out.length < 6);
}

function sweepView(picker) {
  const selector = zoneSelector(render, null, undefined, false), info = maps.byName.get(ui.zone);
  if (!hasDrawing()) return [h("div", { class: "card" }, picker, h("p", { class: "muted" }, "De esta zona no tengo el dibujo. Buscá un mapa del juego con «Otro mapa».")), selector];
  const goal = goalOf(), portal = openPortal(), kinds = mammothsAt(ui.zone);
  if (goal.mode === "hunt" && !kinds.length) goal.mode = "gathering";
  const set = (change) => { writePref("sweep", JSON.stringify({ ...goalOf(), mode: goal.mode, ...change })); render(); };
  if (!ui.here || ui.here.zone !== ui.zone) ui.here = portal?.zone === ui.zone ? { zone: ui.zone, x: portal.x, z: portal.z } : null;
  const here = ui.here, chip = (text, on, onclick, color) => h("button", { class: "chip", "aria-pressed": String(on), onclick }, color ? h("span", { class: "dot", style: `background:${color}` }) : null, text);

  const materials = info.resources.filter((r) => r !== "mammoth"), hunt = goal.mode === "hunt";
  const summary = [hunt ? (goal.herd && kinds.includes("common") ? "mamuts T8" : "mamuts raros") : materials.filter((r) => !goal.skip.includes(r)).map((r) => RESOURCE_LABEL[r]).join(", "),
    hunt ? null : `T${lowestTier(info, goal)}${lowestTier(info, goal) < info.tier ? " o más" : ""}${goal.enchanted ? " encantados" : ""}`, !hunt && goal.tool ? `herramienta T${goal.tool}` : null, `${goal.minutes} min`].filter(Boolean).join(" · ");
  const what = h("details", { class: "card goal", open: ui.goalOpen, ontoggle: (e) => { ui.goalOpen = e.target.open; } }, h("summary", {}, h("span", { class: "grow" }, "Buscás: ", h("strong", {}, summary)), h("span", { class: "change" }, "Cambiar")),
    h("h3", {}, "¿Qué buscás?"),
    h("div", { class: "chips wrap" }, chip("Recursos", !hunt, () => set({ mode: "gathering" })),
      kinds.length ? chip("Mamuts", hunt, () => set({ mode: "hunt" })) : h("span", { class: "muted", style: "align-self:center" }, "En este mapa no salen mamuts")),
    hunt ? (kinds.includes("common") ? h("div", { class: "chips wrap" }, chip("Barrer el mapa por los raros", !goal.herd, () => set({ herd: false })), chip("Matar mamuts T8", goal.herd, () => set({ herd: true }))) : null)
      : [h("div", { class: "chips wrap" }, materials.map((r) => chip(RESOURCE_LABEL[r], !goal.skip.includes(r), () => {
          const skip = goal.skip.includes(r) ? goal.skip.filter((x) => x !== r) : [...goal.skip, r];
          if (materials.every((m) => skip.includes(m))) return toast("Dejá al menos un material");
          set({ skip });
        }, MATERIAL_COLOR[r]))),
        h("div", { class: "chips wrap" }, [0, 1, 2].map((k) => info.tier - k).map((t) => chip(t === info.tier ? `solo T${t}` : `T${t} o más`, lowestTier(info, goal) === t, () => set({ tier: t }))),
          chip("solo encantados", goal.enchanted, () => set({ enchanted: !goal.enchanted })))],
    hunt ? null : [h("h3", {}, "¿Qué herramienta llevás?"), h("div", { class: "chips wrap" },
      chip("del tier del nodo", !goal.tool, () => set({ tool: null })), [8, 7, 6, 5].map((t) => chip(`herramienta T${t}`, goal.tool === t, () => set({ tool: t }))))],
    h("h3", {}, "¿Cuántos minutos en este mapa?"),
    h("div", { class: "chips wrap" }, TIMES.map((m) => chip(`${m} min`, goal.minutes === m, () => set({ minutes: m })))));

  const result = h("div", {}), next = h("div", {}), canvasCard = h("div", { class: "card", id: "map" }, h("div", { class: "drawing-space" }, h("p", { class: "muted" }, "Cargando el mapa…")));
  const zone = ui.zone, sources = sourcesAt(zone), rare = hunt && !(goal.herd && kinds.includes("common"));
  if (ui.marking?.zone !== zone || rare) ui.marking = null;
  const marking = ui.marking;
  const show = (map) => {
    const st = mapState(), canvas = h("canvas", { "aria-label": `Recorrido en ${zone}` });
    st.view ??= fullView(map.bounds);
    const target = fieldFor(zone, map, goal);
    const wanted = (s) => (hunt ? kinds.includes("common") && s.resource === "hide" && s.tiers.includes(MAMMOTH_TIER) : !goal.skip.includes(s.resource)
      && s.tiers.some((t) => t >= lowestTier(info, goal)));
    const spots = map.spots.filter(wanted).map((s) => (hunt ? { ...s, resource: "mammoth" } : s));
    const free = map.sources.filter(([x, z]) => !sources.some((s) => s.x === x && s.z === z));
    const marks = () => [...sources.map((s) => ({ x: s.x, z: s.z, text: sourceName(zone, s), color: MATERIAL_COLOR[s.resource] })),
      ...(marking ? (marking.at ? [marking.at] : free).map(([x, z]) => ({ x, z, text: "?", color: "#5ff0ff" })) : []), portal?.zone === zone ? { x: portal.x, z: portal.z, text: "portal", color: "#c59bff" } : null,
      here && !(portal?.zone === zone && portal.x === here.x && portal.z === here.z) ? { x: here.x, z: here.z, text: "vos", color: "#fff" } : null].filter(Boolean);
    const view = mapView(canvas, map, {
      state: () => ({ spots, nodes: [], view: st.view, path: ui.path?.zone === zone && !marking ? ui.path.points : null, marks: marks() }),
      onView: (v) => { st.view = v; },
      onTap: ({ x, z }) => {
        if (marking) { // the closest of the possible places
          vibrate(); marking.at = [...free].sort((a, b) => Math.hypot(a[0] - x, a[1] - z) - Math.hypot(b[0] - x, b[1] - z))[0]; return render();
        }
        const [x0, z0, x1, z1] = map.bounds; if (x < x0 || x > x1 || z < z0 || z > z1) return; vibrate(); ui.here = { zone, x, z }; ui.goalOpen = false; render();
      },
    });
    canvasCard.replaceChildren(...[h("div", { class: "drawing" }, canvas, h("div", { class: "zoom" },
      h("button", { class: "btn small", "aria-label": "Acercar", onclick: () => view.zoomAt(1.6) }, "+"),
      h("button", { class: "btn small", "aria-label": "Alejar", onclick: () => view.zoomAt(1 / 1.6) }, "−"))),
      marking ? markingPanel(zone, marking, materials) : h("p", { class: "muted" }, here ? "Tocá otro lugar (o la salida por donde entraste) y se recalcula desde ahí." : h("strong", {}, "Tocá en el mapa dónde estás parado, o la salida por donde entraste.")),
      !marking && !rare && map.sources.length ? sourceList(zone, sources, free) : null, marking ? null : result].filter(Boolean));
    if (marking) return view.draw();
    if (!here || !target) { ui.path = null; view.draw(); if (!target) result.replaceChildren(h("p", { class: "muted" }, !hunt && goal.tool && goal.tool < lowestTier(info, goal) - 1 ? "Con esa herramienta no se puede: llega hasta un tier más que el suyo." : "Acá no sale nada de eso. Cambiá lo que buscás.")); return; }
    const go = () => showSweep({ map, zone, goal, target, here, portal, result, next, view, set });
    if (ui.swept.key === sweepKey(zone, goal, here, portal)) return go();
    ui.path = null;
    result.replaceChildren(h("p", { class: "muted" }, "Armando el recorrido…"));
    setTimeout(() => { if (canvas.isConnected) go(); }, 30); // lets the page draw first
  };
  if (readyDrawing(info.id)) show(readyDrawing(info.id));
  else loadDrawing(info.id).then(show).catch((e) => { console.warn(e); canvasCard.replaceChildren(h("p", { class: "muted" }, "No pude cargar el dibujo del mapa. Fijate la conexión y recargá.")); });
  return [h("div", { class: "card" }, picker), selector, what, canvasCard, next, portalCard(portal, here, goal), sweepHelp()];
}

/** Two taps to say what the minimap shows: which place, and which icon. */
function markingPanel(zone, marking, materials) {
  const cancel = h("button", { class: "btn small", onclick: () => { ui.marking = null; render(); } }, "Cancelar");
  if (!marking.at) return h("div", { class: "marking" }, h("p", {}, h("strong", {}, "Mirá el minimapa del juego: "), "¿en cuál de estos lugares hay un ícono de recurso? Tocalo en el dibujo."), cancel);
  const [x, z, size] = marking.at, info = maps.byName.get(zone);
  const save = (tier) => { saveSources(zone, [...sourcesAt(zone), { x, z, size, resource: marking.resource, tier, at: Date.now() }]); ui.marking = null; render(); toast("Punto de recurso marcado"); };
  const choose = (r) => { marking.resource = r; if (size === "medium") save(info.tier); else render(); };
  const steppe = info.biome === "steppe", tiers = Object.keys(S.SMALL_SOURCE[info.tier] ?? {}).map(Number).sort((a, b) => b - a);
  return h("div", { class: "marking" }, h("p", {}, h("strong", {}, "¿Qué ícono es?"), size === "medium" ? " Este lugar es de los grandes: 40 nodos." : " Son 10 nodos juntos."),
    h("div", { class: "chips wrap" }, materials.map((r) => h("button", { class: "chip", "aria-pressed": String(marking.resource === r), onclick: () => choose(r) }, h("span", { class: "dot", style: `background:${MATERIAL_COLOR[r]}` }), RESOURCE_LABEL[r]))),
    marking.resource ? [h("p", {}, h("strong", {}, "¿De qué tier?")), h("div", { class: "chips wrap" },
      tiers.map((t) => h("button", { class: "chip", onclick: () => save(t) }, steppe && marking.resource === "hide" && t === MAMMOTH_TIER ? "T8 (mamuts)" : `T${t}`)),
      h("button", { class: "chip", onclick: () => save(null) }, "no sé"))] : null, cancel);
}

/** The marked groups, and the way to mark another one. */
function sourceList(zone, sources, free) {
  return h("div", { class: "sources" }, sources.map((s) => h("div", { class: "row" }, h("span", { class: "dot", style: `background:${MATERIAL_COLOR[s.resource]}` }),
      h("div", { class: "grow" }, h("strong", {}, sourceName(zone, s)), h("div", { class: "muted", "data-source": `${s.x},${s.z}` }, `${s.size === "medium" ? "40 nodos" : "10 nodos"} · marcado ${agoText(new Date(s.at).toISOString())}`)),
      h("button", { class: "btn small", "aria-label": `Quitar ${sourceName(zone, s)}`, onclick: () => { saveSources(zone, sources.filter((o) => o !== s)); render(); } }, "Quitar"))),
    free.length ? h("button", { class: "btn small", onclick: () => { ui.marking = { zone }; ui.goalOpen = false; render(); } }, "¿Ves un ícono de recurso en el minimapa? Marcalo") : null);
}

const timeLeft = (portal, zone, at) => (portal ? portalMinutes(portal) - (wayBack(portal, zone, at)?.minutes ?? 0) - SPARE_MINUTES : Infinity);
const sweepKey = (zone, goal, here, portal) => JSON.stringify([zone, goal, here, data.obs.length, sourcesAt(zone), portal?.zone, Math.floor(Math.min(goal.minutes, timeLeft(portal, zone, [here.x, here.z])))]);

/** Works out the route from where you are, draws it and says what to expect. */
function showSweep({ map, zone, goal, target, here, portal, result, next, view, set }) {
  const at = [here.x, here.z], hunt = goal.mode === "hunt", key = sweepKey(zone, goal, here, portal), rare = hunt && !target.herd;
  const minutes = Math.min(goal.minutes, timeLeft(portal, zone, at));
  if (minutes < 1) { ui.path = null; view.draw(); return result.replaceChildren(h("p", { class: "warn" }, "Ya casi no queda tiempo: volvé al portal ahora.")); }
  const ends = [["", "donde convenga"], ["start", portal?.zone === zone ? "en el portal" : "donde estoy"],
    // nobody marked the portal yet: choosing it here marks it where you are
    ...(!portal && maps.byName.get(zone).color === "black" ? [["portal", "en el portal seguro (caí donde dice «vos»)"]] : []), ...map.exits.filter((e) => e[2]).map((e) => [e[2], `en la salida a ${e[2]}`])];
  const chosen = ends.some(([k]) => k === goal.end) ? goal.end : "", exit = map.exits.find((e) => e[2] === chosen);
  const end = exit ? [exit[0], exit[1]] : chosen === "start" ? (portal?.zone === zone ? [portal.x, portal.z] : at) : null;
  if (ui.swept.key !== key) ui.swept = { key, plan: S.planSweep(target.grid, S.prefer(target.field, target.grid, wantedSources(zone, target.herd)), { start: at, end, minutes, worth: rare ? 0 : S.WORTH }), rows: null };
  const { plan } = ui.swept, spare = !rare && plan.minutes < minutes - 3;
  const missed = wantedSources(zone, target.herd).filter((s) => !S.passes(plan.path, s)).map((s) => sourceName(zone, s));
  ui.path = { zone, points: plan.path }; view.draw();
  const km = num(plan.meters / 1000), kpi = (v, l) => h("div", { class: "kpi" }, h("div", { class: "v" }, v), h("div", { class: "l" }, l));
  const found = Math.round(plan.found), kinds = mammothsAt(zone), late = plan.minutes > minutes + 1;
  const areas = areasOf(plan.path), toPortal = portal?.zone === zone && chosen === "start";
  result.replaceChildren(...[
    h("div", { class: "kpis" }, kpi(`${Math.round(plan.minutes)}′`, "de recorrido"), kpi(`${km} km`, "a caballo"),
      hunt && !target.herd ? kpi(pct(plan.share), "del mapa a la vista") : kpi(`~${found}`, hunt ? "mamuts T8" : goal.enchanted ? "nodos encantados" : "nodos con carga")),
    minutes < goal.minutes ? h("p", { class: "warn" }, `Lo acorté a ${Math.round(minutes)} min para que llegues al portal.`) : null,
    toPortal && !late ? h("p", {}, "Si salís ahora, ", h("strong", {}, `estás en el portal a las ${clock(Date.now() + plan.minutes * 60000)}`), ".") : null,
    spare ? h("p", {}, h("strong", {}, `Con ${Math.max(1, Math.round(plan.minutes))} min alcanza. `), "Lo que queda en este mapa rinde poco para lo que buscás: conviene seguir en otro.") : null,
    missed.length ? h("p", { class: "warn" }, `En ${goal.minutes} min no entra lo que marcaste (${missed.join(", ")}). Elegí más tiempo para pasar por ahí.`) : null,
    late ? h("p", { class: "warn" }, "Ese final queda lejos: solo llegar ya lleva más que el tiempo que pusiste.") : null,
    h("p", {}, h("strong", {}, "Seguí las flechas"), areas.length > 1 && areas.length < 7 ? `: ${areas.join(" → ")}.` : " desde donde estás.", " La línea empieza celeste y termina naranja."),
    h("label", { class: "field" }, h("span", {}, "Terminar"), h("select", { onchange: (e) => {
      if (e.target.value !== "portal") return set({ end: e.target.value });
      markPortal(here); set({ end: "start" }); toast("Portal marcado: el recorrido termina ahí");
    } }, ends.map(([k, t]) => h("option", { value: k, selected: k === chosen }, t)))),
    hunt && !target.herd ? h("p", { class: "muted" }, kinds.includes("guardian") ? `Buscás el Blanco anciano (2 espadas): si lo matás acá, la cría es ${chanceText(M.MAMMOTHS.guardian[1] * lootAt(zone))}${M.MAMMOTHS.guardian[1] * lootAt(zone) < 1 ? " (segura con Premium)" : ""}. No está siempre: si terminás de barrer y no aparece, pasá a otro mapa.`
      : "Acá solo sale el Aspecto (1 espada), que da cuero pero no cría.") : null,
    h("p", { class: "muted" }, "Los números son una estimación y la línea es orientativa: esquivá lo que haya en el medio.")].filter(Boolean));
  suggestNext({ zone, goal, from: plan.path.at(-1), portal, next });
}

/** Neighboring maps, best first, for the same goal: what you would find in a few minutes, coming in from here. */
async function suggestNext({ zone, goal, from, portal, next }) {
  const rows = ui.swept.rows ?? [], swept = ui.swept;
  goal = { ...goal, herd: goal.herd && mammothsAt(zone).includes("common") }; // the same that is being looked for here
  if (!swept.rows) for (const [x, z, name] of maps.exits[zone] ?? []) {
    const info = maps.byName.get(name);
    if (!info?.id) continue;
    const map = await loadDrawing(info.id).catch(() => null), target = map && fieldFor(name, map, goal);
    if (!next.isConnected) return;
    const door = maps.exits[name].find((e) => e[2] === zone);
    if (!target || !door || (goal.mode === "hunt" && goal.herd && !target.herd)) { rows.push({ name, info, rate: -1 }); continue; }
    const at = [door[0], door[1]], back = portal && wayBack(portal, name, at);
    const ride = (S.ride(from, [x, z]) + S.LOADING) / 60;
    const plan = S.planSweep(target.grid, target.field, { start: at, minutes: NEXT_MINUTES, worth: goal.mode === "hunt" && !target.herd ? 0 : S.WORTH });
    const calves = goal.mode === "hunt" && !target.herd ? plan.share * (mammothsAt(name).includes("guardian") ? lootAt(name) : 0.01) : plan.value;
    rows.push({ name, info, at, ride, plan, back, rate: calves / (ride + (goal.mode === "hunt" && !target.herd ? NEXT_MINUTES : plan.minutes)), lower: goal.mode !== "hunt" && goal.tier > info.tier, late: portal && portalMinutes(portal) - ride - (back?.minutes ?? Infinity) < SPARE_MINUTES + 5 });
    await new Promise((r) => setTimeout(r)); // keeps the page responsive between maps
  }
  if (!next.isConnected || !rows.length) return;
  swept.rows = rows;
  rows.sort((a, b) => !!a.late - !!b.late || !!a.lower - !!b.lower || b.rate - a.rate);
  const about = (r) => (r.rate < 0 ? "no tiene lo que buscás" : r.late ? "no te da el tiempo para volver al portal"
    : `a ~${Math.max(1, Math.round(r.ride))} min · en 10 min: ${goal.mode === "hunt" && !goal.herd ? `${pct(r.plan.share)} del mapa${mammothsAt(r.name).includes("guardian") ? "" : ", pero solo sale el Aspecto"}` : `~${Math.round(r.plan.found)} ${goal.mode === "hunt" ? "mamuts" : `nodos${r.lower ? `, pero solo hasta T${r.info.tier}` : ""}`}`}`);
  next.replaceChildren(h("div", { class: "card" }, h("h2", {}, "Después, ¿a qué mapa?"),
    rows.map((r, i) => h("div", { class: "row zone" }, h("div", { class: "grow" }, h("strong", {}, r.name), i === 0 && r.rate > 0 && !r.late ? h("span", { class: "tag" }, "el mejor") : null,
      h("div", { class: "muted" }, `${describeMap(r.info)} · ${about(r)}`)),
      h("button", { class: "btn small", "aria-label": `Ya estoy en ${r.name}`, onclick: () => { if (r.at) ui.here = { zone: r.name, x: r.at[0], z: r.at[1] }; goToMap(r.name); } }, "Ya estoy ahí")))));
}

function portalCard(portal, here, goal) {
  if (portal) {
    const at = here ?? (ui.zone === portal.zone ? portal : null), back = at && wayBack(portal, ui.zone, [at.x, at.z]), left = portalMinutes(portal);
    const leave = back && new Date(Date.now() + (left - back.minutes - SPARE_MINUTES) * 60000);
    return h("div", { class: "card portal" }, h("div", { class: "head" }, h("h2", {}, "Portal seguro"), h("span", { class: `p ${left > 30 ? "high" : left > 12 ? "medium" : "low"}` }, `${Math.floor(left)} min`)),
      h("p", {}, `Tu portal está en ${portal.zone} y se cierra a las ${clock(portal.at + S.PORTAL_MINUTES * 60000)}. Podés irte antes, cuando quieras.`),
      back ? h("p", {}, h("strong", {}, leave > new Date() ? `Como muy tarde, empezá a volver a las ${clock(leave)}. ` : "¡Volvé ya! "), `Son ~${Math.max(1, Math.round(back.minutes))} min${back.maps.length > 1 ? `: ${back.maps.join(" → ")}` : " por este mapa"}.`)
        : ui.zone === portal.zone || here ? null : h("p", { class: "muted" }, "Tocá en el mapa dónde estás y te digo cuánto tardás en volver."),
      h("p", { class: "muted" }, "Se pierde si sacás cosas de un banco o cofre, si te pasan algo por intercambio o si entrás a una ciudad o hideout."),
      h("button", { class: "btn", onclick: () => { writePref("portal", "null"); render(); } }, "Ya volví / se cerró"));
  }
  if (maps.byName.get(ui.zone)?.color !== "black") return portalCities(goal);
  return h("div", { class: "card portal" }, h("h2", {}, "¿Caíste con el portal seguro?"),
    h("p", { class: "muted" }, "Dura hasta 90 minutos, pero podés volver cuando quieras. Marcá dónde caíste y el recorrido puede terminar ahí, en los minutos que elijas."),
    h("button", { class: "btn primary", disabled: !here, onclick: () => { markPortal(here); render(); } }, here ? "Sí, caí donde marqué" : "Primero tocá el mapa"),
    portalCities(goal, true));
}

/** Which city to leave from: of the 43 maps its portal can send you to, how many have what you want. */
function portalCities(goal, inside = false) {
  const cities = [...new Set([...maps.byName.values()].map((m) => m.portal).filter(Boolean))].sort();
  const hunt = goal.mode === "hunt", lookFor = RESOURCES.filter((r) => !goal.skip.includes(r) && maps.byName.get(ui.zone)?.resources.includes(r));
  const rows = cities.map((city) => { const all = [...maps.byName.values()].filter((m) => m.portal === city), count = (f) => all.filter(f).length;
    return { city, total: all.length, a: hunt ? count((m) => m.mammoths?.includes("guardian")) : count((m) => m.tier >= 7 && lookFor.some((r) => m.resources.includes(r))), b: hunt ? count((m) => m.mammoths?.includes("common")) : count((m) => m.tier === 8 && lookFor.some((r) => m.resources.includes(r))) }; })
    .sort((x, y) => y.a - x.a || y.b - x.b);
  const names = lookFor.map((r) => RESOURCE_LABEL[r]).join(" o ");
  const body = [h("summary", {}, "¿Desde qué ciudad conviene usar el portal?"),
    h("p", { class: "muted" }, `El portal te manda a uno de 43 mapas, al azar. De esos, cuántos tienen ${hunt ? "Blanco anciano posible (y mamuts T8)" : `${names} en T7 o T8 (y cuántos son T8)`}:`),
    ...rows.map((r) => h("div", { class: "odds" }, h("span", { class: "grow" }, r.city), h("strong", {}, `${r.a} (${r.b})`)))];
  return h("details", inside ? { style: "margin-top:10px" } : { class: "card" }, body);
}

function sweepHelp() {
  return h("details", { class: "card" }, h("summary", {}, "¿Cómo arma el recorrido?"),
    h("p", { class: "muted" }, "Los archivos del juego dicen en qué lugares de cada mapa puede salir cada recurso y cuántos nodos reparte. Con eso calcula qué zonas del mapa tienen más por encontrar, y busca el camino que más muestra en los minutos que tenés, contando lo que tardás en andar y en cosechar."),
    h("p", { class: "muted" }, "No sabe dónde hay nodos llenos en este momento: eso cambia y depende de quién pasó antes. Los que ustedes anotan sí los tiene en cuenta, así que mejora a medida que anotan."),
    h("p", { class: "muted" }, "En mapas amarillos, rojos y negros, el minimapa del juego a veces marca con un ícono un grupo de nodos juntos del mismo recurso, que dura 24 horas. La página no lo puede ver: si lo marcás, el recorrido pasa por ahí si te da el tiempo. Queda guardado solo en este dispositivo."),
    h("p", { class: "muted" }, "El recorrido queda dibujado también en las pestañas Nodos y Mamuts, para ir anotando mientras lo seguís."));
}

// ------------------------------------------------------------------ Route
/** Measured crossings, and an estimate for the pairs of maps that nobody timed (exits and distances are known). */
function allConnections() {
  const measured = new Set(data.connections.map((c) => `${c.zone_a}|${c.zone_b}`)), known = data.zones.map((z) => z.name).filter((z) => maps.exits[z]);
  const ways = new Map(), out = [...data.connections];
  for (const a of known) {
    const reach = S.travelFrom(maps.exits, a, [0, 0]);
    for (const b of known) {
      const w = reach.get(b);
      if (a === b || !w || measured.has(`${a}|${b}`) || measured.has(`${b}|${a}`)) continue;
      out.push({ zone_a: a, zone_b: b, minutes: w.seconds / 60 }); ways.set(`${a}|${b}`, w.maps.slice(1, -1));
    }
  }
  return { connections: out, ways };
}

function routeView() {
  if (!data.zones.length) return noZonesCard();
  const mode = readPref("route-mode") || "map";
  const about = { map: "Por dónde ir adentro del mapa donde estás. No hace falta haber anotado nada.",
    hunt: "Una ronda entre mapas para repetir: la que mata más mamuts T8 por hora. Usa solo los mamuts que ustedes anotaron.",
    gathering: "Qué mapas visitar y en qué orden, según los nodos que ustedes anotaron y cuáles ya deberían haber vuelto." };
  const { connections, ways } = mode === "map" ? { connections: [], ways: new Map() } : allConnections();
  const network = M.graph(data.zones, connections);
  /** Maps you cross on the way, also inside the estimated stretches. */
  const between = (leg) => leg.flatMap((z, i) => (i ? [...(ways.get(`${leg[i - 1]}|${z}`) ?? []), z] : [])).slice(0, -1);
  const field = (label, control) => h("label", { class: "field" }, h("span", {}, label), control);
  const zoneLink = (z) => h("button", { class: "link", "aria-label": `Abrir ${z}`, onclick: () => { ui.zone = z; writePref("zone", z); goTo(mode === "hunt" ? "mammoths" : "nodes"); } }, z);
  const chances = (nodes, name) => h("div", { class: "chances" }, nodes.map((n) => h("span", {}, `${name(n)} `, h("b", { class: probClass(n.p) }, pct(n.p)))));
  const picker = h("div", { class: "segmented" },
    [["map", "En este mapa"], ["hunt", "Ronda de mamuts"], ["gathering", "Entre mapas"]].map(([m, t]) =>
      h("button", { "aria-pressed": String(m === mode), onclick: () => { writePref("route-mode", m); render(); } }, t)));
  const head = [picker, h("p", { class: "muted" }, about[mode])];
  if (mode === "map") return sweepView(head);
  const start = h("select", { "aria-label": "Zona de salida", onchange: () => recompute() }, data.zones.map((z) => h("option", { value: z.name, selected: z.name === ui.zone }, z.name)));
  const output = h("div", {});
  let controls, recompute;
  if (mode === "hunt") {
    const lap = h("input", { type: "number", min: 10, max: 180, value: ui.lap, inputmode: "numeric", "aria-label": "minutos máximos por vuelta", onchange: () => recompute() });
    const compute = () => {
      ui.lap = Number(lap.value) || 90;
      const ctx = context("hunt");
      const c = M.circuit(ctx, network, start.value, ui.lap);
      if (!c.zones.length) return output.replaceChildren(h("p", { class: "muted" }, "Todavía no hay mamuts T8 anotados cerca. Marcá en la pestaña Mamuts dónde los viste. Mientras tanto, usá «En este mapa»."));
      const s = mammothStats();
      const p = s.rate?.[0] || null; // 0 while no common one dropped a calf, even if another kind did
      const chance = p ?? M.MAMMOTHS.common[1] * c.zones.reduce((sum, z) => sum + lootAt(z), 0) / c.zones.length;
      output.replaceChildren(
        h("div", { class: "kpis" },
          h("div", { class: "kpi" }, h("div", { class: "v" }, `${Math.round(c.lap)}′`), h("div", { class: "l" }, "por vuelta")),
          h("div", { class: "kpi" }, h("div", { class: "v" }, num(c.kills_per_lap)), h("div", { class: "l" }, "mamuts por vuelta")),
          h("div", { class: "kpi" }, h("div", { class: "v" }, num(c.kills_per_h)), h("div", { class: "l" }, "mamuts por hora"))),
        h("ol", { class: "route" }, c.zones.map((z, i) => {
          const via = between(c.legs[i]);
          return h("li", {}, zoneLink(z), via.length ? h("div", { class: "muted" }, `pasando por ${via.join(" → ")}`) : null,
            chances(ctx.details(z), nodeName));
        }), h("li", { class: "muted" }, `volver a ${start.value} y repetir`)),
        h("p", { class: "muted" }, `Cuenta solo el mamut T8 común, el único con horario. ${p ? "Con la tasa de cría de ustedes" : "Con la chance que dan los archivos del juego, sin Premium"} (${chanceText(chance)}): ~${Math.round(1 / chance / c.kills_per_h).toLocaleString("es-AR")} h de caza en promedio por cría.`));
    };
    recompute = compute;
    controls = h("div", { class: "fields" }, field("Salís de", start), field("Vuelta máxima (min)", lap));
    compute();
  } else {
    const min = h("input", { type: "number", min: 10, max: 240, value: ui.routeMin, inputmode: "numeric", "aria-label": "minutos disponibles", onchange: () => recompute() });
    const roundTrip = h("input", { type: "checkbox", checked: ui.roundTrip, onchange: () => recompute() });
    const compute = () => {
      ui.routeMin = Number(min.value) || 60; ui.roundTrip = roundTrip.checked;
      const ctx = context("gathering");
      const plan = M.planRoute(ctx, network, start.value, ui.routeMin, { roundTrip: ui.roundTrip });
      if (!plan.stops.length) return output.replaceChildren(h("p", { class: "muted" }, "Nada entra en ese tiempo. Probá con más minutos, o usá «En este mapa»."));
      output.replaceChildren(h("ol", { class: "route" }, plan.stops.map(([z, arrival, v, dur], i) => {
        const via = between(plan.legs[i]);
        const top = ctx.details(z, arrival).filter((n) => n.p >= 0.3).slice(0, 6);
        return h("li", {}, zoneLink(z), h("div", { class: "muted" }, `llegás a los ${num(arrival, 0)} min · te lleva ~${num(dur, 0)} min · ${num(v)} puntos`),
          via.length ? h("div", { class: "muted" }, `pasando por ${via.join(" → ")}`) : null,
          top.length ? chances(top, fullName) : ctx.nodes.get(z) ? null : h("div", { class: "muted" }, "zona sin datos: explorala"));
      })), h("p", { class: "muted" }, `En total: ${num(plan.value)} puntos en ${num(plan.min, 0)} min. Un nodo .1 vale 1 punto; un .2, 2; un .3, 4.`));
    };
    recompute = compute;
    controls = h("div", { class: "fields" }, field("Salís de", start), field("Tenés (min)", min), h("label", { class: "check" }, roundTrip, "Terminar donde empecé"));
    compute();
  }
  return [h("div", { class: "card" }, head, controls, output,
    ways.size ? h("p", { class: "muted" }, "Los cruces entre mapas que no midieron están estimados por la distancia.") : null)];
}

// ------------------------------------------------------------------ Data
/** Form to add a zone, or to edit ui.editZone (everything but its name, which is its key). */
function zoneForm() {
  const old = data.zones.find((z) => z.name === ui.editZone);
  const name = h("input", { placeholder: "nombre de la zona", class: "grow", value: old?.name, disabled: !!old });
  const tier = h("select", { "aria-label": "Tier" }, [2, 3, 4, 5, 6, 7, 8].map((t) => h("option", { value: t, selected: t === (old?.tier ?? 6) }, "T" + t)));
  const color = h("select", { "aria-label": "Color" }, COLORS.map((c) => h("option", { value: c, selected: c === (old?.color ?? "red") }, COLOR_LABEL[c])));
  const picked = new Set(old?.resources || []);
  const toggle = (r, text) => h("button", { class: "chip", "aria-pressed": String(picked.has(r)), onclick: (e) => {
    if (!picked.delete(r)) picked.add(r);
    e.target.setAttribute("aria-pressed", String(picked.has(r)));
    ui.dirty = true;
  } }, text);
  const save = async () => {
    const key = old ? old.name : name.value.trim();
    if (!key) return toast("Falta el nombre");
    if (!RESOURCES.some((r) => picked.has(r))) return toast("Marcá los materiales del mapa");
    const row = { name: key, tier: Number(tier.value), color: color.value,
                  resources: [...RESOURCES, "mammoth"].filter((r) => picked.has(r)) };
    const ok = await attempt(() => (old ? db.upsert("zones", row, "name") : db.insert("zones", row)), old ? "Zona guardada" : "Zona agregada");
    if (!ok) return;
    ui.editZone = null;
    if (!old) { ui.zone = key; writePref("zone", key); }
    await reloadData(); render();
  };
  const card = (...content) => (old ? h("div", { class: "card" }, h("h2", {}, "Corregir zona"), ...content)
    : h("details", { class: "card" }, h("summary", {}, "Cargar una zona a mano (si no aparece en el buscador)"), ...content));
  return card(
    h("div", { class: "row", style: "margin-top:10px" }, name, tier, color),
    h("p", { class: "muted" }, "¿Qué materiales tiene este mapa?"),
    h("div", { class: "chips wrap" }, RESOURCES.map((r) => toggle(r, RESOURCE_LABEL[r]))),
    h("p", { class: "muted" }, "¿Pueden salir mamuts? Marcalo solo si es así."),
    h("div", { class: "chips wrap" }, toggle("mammoth", "salen mamuts")),
    h("div", { class: "row" }, h("button", { class: "btn primary", onclick: save }, old ? "Guardar cambios" : "Agregar"),
      old ? h("button", { class: "btn", onclick: () => { ui.editZone = null; render(); } }, "Cancelar") : null));
}

async function saveCrossing(a, b, minutes) {
  if (a === b || !(minutes > 0)) return toast("Elegí dos zonas distintas y los minutos");
  const ok = await attempt(async () => {
    await db.upsert("connections", { zone_a: a, zone_b: b, minutes }, "zone_a,zone_b");
    await db.upsert("connections", { zone_a: b, zone_b: a, minutes }, "zone_a,zone_b");
    return true;
  }, "Conexión guardada");
  if (ok) { await reloadData(); render(); }
}

const MAX_CROSSINGS = 6; // so that the list does not take over the screen
/** Loaded maps that touch in the game: only the minutes are missing. */
function crossingsToTime() {
  const missing = missingCrossings(maps, data.zones, data.connections, ui.zone);
  if (!missing.length) return null;
  return h("div", { class: "card" }, h("h2", {}, "Medir un cruce (opcional)"),
    h("p", { class: "muted" }, "Estos mapas se tocan. La pestaña Ruta estima cuánto tardás; si anotás los minutos reales, usa esos."),
    missing.slice(0, MAX_CROSSINGS).map(([a, b]) => {
      const mins = h("input", { type: "number", min: 0.5, step: 0.5, placeholder: "min", style: "width:80px", "aria-label": `Minutos entre ${a} y ${b}` });
      return h("div", { class: "row zone" }, h("div", { class: "grow" }, `${a} ↔ ${b}`), mins,
        h("button", { class: "btn small", onclick: () => saveCrossing(a, b, Number(mins.value)) }, "Guardar"));
    }),
    missing.length > MAX_CROSSINGS ? h("p", { class: "muted" }, `Y ${missing.length - MAX_CROSSINGS} más: van apareciendo a medida que anotás.`) : null);
}

function zoneList() {
  if (!data.zones.length) return null;
  const about = (z) => [z.tier ? "T" + z.tier : null, COLOR_LABEL[z.color],
    z.resources?.length ? z.resources.map((r) => (r === "mammoth" ? "mamuts" : RESOURCE_LABEL[r])).join(", ") : "faltan los materiales"].filter(Boolean).join(" · ");
  return h("details", { class: "card" }, h("summary", {}, `Zonas cargadas (${data.zones.length})`),
    data.zones.map((z) => h("div", { class: "row zone" },
      h("div", { class: "grow" }, h("strong", {}, z.name), h("div", { class: "muted" }, about(z))),
      h("button", { class: "btn small", "aria-label": `Corregir ${z.name}`, onclick: () => { ui.editZone = z.name; render(); scrollTo(0, 0); } }, "Corregir"))));
}

function dataView() {
  const zoneA = h("select", { class: "grow" }, data.zones.map((z) => h("option", { value: z.name, selected: z.name === ui.zone }, z.name)));
  const zoneB = h("select", { class: "grow" }, data.zones.map((z) => h("option", { value: z.name }, z.name)));
  const mins = h("input", { type: "number", min: 0.5, step: 0.5, placeholder: "min", style: "width:80px" });
  const mine = data.obs.filter((o) => o.player === me);
  const node = new Map(data.nodes.map((n) => [n.id, n]));
  const recent = [...data.obs].sort((a, b) => Date.parse(b.ts) - Date.parse(a.ts)).slice(0, 15);
  const entry = (o) => {
    const n = node.get(o.node_id);
    return h("div", { class: "entry" }, h("time", { datetime: o.ts, title: agoText(o.ts) }, clock(o.ts)),
      h("div", { class: "grow" }, h("div", {}, h("strong", {}, describeEntry(o, n)), n ? ` · ${fullName(n)}` : ""),
        h("div", { class: "muted" }, [n?.zone, nickname(o.player)].filter(Boolean).join(" · "))));
  };
  return [
    ui.editZone ? zoneForm() : null,
    h("div", { class: "card" }, h("div", { class: "head" }, h("h2", {}, "Últimas anotaciones"),
      h("button", { class: "btn danger", disabled: !mine.length, onclick: () => undoEntry(mine.reduce((a, b) => (a.id > b.id ? a : b))) }, "Deshacer mi última")),
      recent.length ? recent.map(entry) : h("p", { class: "muted" }, "Todavía no hay anotaciones.")),
    crossingsToTime(),
    h("div", { class: "card" }, h("h2", {}, "Agregar un mapa"), mapSearch()),
    zoneList(),
    ui.editZone ? null : zoneForm(),
    h("details", { class: "card" }, h("summary", {}, "Cargar o corregir un cruce"),
      h("p", { class: "muted" }, "Minutos de portal a portal, montado. Se guarda en los dos sentidos."),
      h("div", { class: "row" }, zoneA, zoneB, mins,
        h("button", { class: "btn primary", onclick: () => saveCrossing(zoneA.value, zoneB.value, Number(mins.value)) }, "Guardar"))),
    h("div", { class: "card" }, h("h2", {}, "Miembros"),
      h("p", { class: "muted" }, data.members.map((m) => m.nickname).join(" · ") || "—"),
      h("div", { class: "row" }, h("button", { class: "btn", onclick: exportData }, "Descargar datos (JSON)"),
        db.mode === "shared" ? h("button", { class: "btn", onclick: () => db.logout() }, "Salir") : null)),
  ];
}

function exportData() {
  const blob = new Blob([JSON.stringify({ exported_at: new Date().toISOString(), ...data }, null, 1)], { type: "application/json" });
  const a = h("a", { href: URL.createObjectURL(blob), download: `albion-nodos-${new Date().toISOString().slice(0, 10)}.json` });
  document.body.append(a); a.click(); a.remove();
}

// ------------------------------------------------------------------ sessions
function openSession() { return data.sessions.find((s) => s.player === me && !s.ended_at) || null; }

function draw(mode) {
  const [a, b] = mode === "hunt" ? ["hunt_route", "hunt_free"] : ["route", "free"];
  const done = data.sessions.filter((s) => s.player === me && [a, b].includes(s.strategy))
    .sort((x, y) => Date.parse(x.started_at) - Date.parse(y.started_at)).map((s) => s.strategy);
  if (done.length % 2 === 1) return done[done.length - 1] === a ? b : a;
  return Math.random() < 0.5 ? a : b;
}

async function sessionDialog() {
  ui.dialog = true;
  const s = openSession();
  const app = document.getElementById("app");
  if (s) {
    const silver = h("input", { type: "number", placeholder: "plata ganada (opcional)", class: "grow" });
    return app.replaceChildren(h("div", { class: "card" }, h("h2", {}, `Terminar sesión (${STRATEGY_LABEL[s.strategy]})`),
      h("div", { class: "row" }, silver, h("button", { class: "btn primary", onclick: async () => {
        const ok = await attempt(() => db.update("sessions", s.id, { ended_at: new Date().toISOString(), silver: silver.value ? Number(silver.value) : null }), "Sesión cerrada");
        if (ok) { await reloadData(); render(); }
      } }, "Terminar"), h("button", { class: "btn", onclick: render }, "Cancelar"))));
  }
  const begin = async (strategy) => {
    const r = await attempt(() => db.insert("sessions", { strategy, start_zone: ui.zone || null }), `Sesión ${STRATEGY_LABEL[strategy]} iniciada`);
    if (r) { await reloadData(); goTo(strategy.startsWith("hunt") ? (strategy === "hunt_route" ? "route" : "mammoths") : (strategy === "route" ? "route" : "nodes")); }
  };
  app.replaceChildren(h("div", { class: "card" }, h("h2", {}, "Empezar sesión"),
    h("p", { class: "muted" }, "Para el experimento, dejá que la página sortee. Así se sabe si la ruta rinde de verdad."),
    h("div", { class: "row" },
      h("button", { class: "btn primary", onclick: () => { const e = draw("hunt"); toast(`Te tocó: ${STRATEGY_LABEL[e]}`); begin(e); } }, "Sortear caza"),
      h("button", { class: "btn primary", onclick: () => { const e = draw("gathering"); toast(`Te tocó: ${STRATEGY_LABEL[e]}`); begin(e); } }, "Sortear recolección")),
    h("details", { style: "margin-top:10px" }, h("summary", {}, "Elegir a mano"),
      h("div", { class: "row", style: "margin-top:8px" },
        ["hunt_route", "hunt_free", "route", "free", "watch"].map((e) => h("button", { class: "btn small", onclick: () => begin(e) }, STRATEGY_LABEL[e])))),
    h("div", { class: "row", style: "margin-top:10px" }, h("button", { class: "btn", onclick: render }, "Cancelar"))));
}

init().catch((e) => {
  document.getElementById("app").replaceChildren(h("div", { class: "center" }, h("h2", {}, "No pude arrancar"), h("p", { class: "muted" }, e.message)));
  console.error(e);
});
