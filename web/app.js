// Shared page interface. The model logic lives in model.js.
// Everything visible on the page is in Spanish; stored values are in English and go through the
// *_LABEL maps before being shown.
import * as M from "./model.js";
import { SUPABASE_URL, SUPABASE_ANON_KEY } from "./config.js";
import { backendSupabase, backendDemo } from "./backend.js";

const RESOURCES = ["wood", "stone", "ore", "fiber", "hide"];
const COLORS = ["blue", "yellow", "red", "black", "avalon"];
const ENC_LABEL = ["", ".1", ".2", ".3", ".4"];
const RESOURCE_LABEL = { wood: "madera", stone: "piedra", ore: "mineral", fiber: "fibra", hide: "cuero", mammoth: "mamut" };
const COLOR_LABEL = { blue: "azul", yellow: "amarilla", red: "roja", black: "negra", avalon: "avalon" };
const STATE_LABEL = { full: "cargado", empty: "vacío", harvested: "cosechado" };
const STRATEGY_LABEL = { route: "ruta", free: "libre", watch: "vigilia", hunt_route: "caza ruta", hunt_free: "caza libre" };
const VIEWS = { nodes: nodesView, mammoths: mammothsView, route: routeView, data: dataView }; // tab -> view

let db, me, data, tab;
const ui = {
  zone: readPref("zone") || "", ago: 0, fight: null, lastFight: null,
  routeMin: 60, roundTrip: false, lap: 90,
  dirty: false, dialog: false, // see isBusy()
};

// ------------------------------------------------------------------ helpers
function readPref(k) { try { return localStorage.getItem("an-" + k); } catch { return null; } }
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
const pct = (p) => `${Math.round(p * 100)}%`;
const probClass = (p) => (p >= 0.6 ? "high" : p >= 0.3 ? "medium" : "low");
const nickname = (mail) => data.members.find((m) => m.email.toLowerCase() === (mail || "").toLowerCase())?.nickname || (mail || "?").split("@")[0];
let toastT;
function toast(msg) {
  const t = document.getElementById("toast");
  t.textContent = msg; t.classList.add("show");
  clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove("show"), 1800);
}
function vibrate() { try { navigator.vibrate?.(30); } catch { /* ignore */ } }
const now = () => new Date(Date.now() + 1000);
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
  await reloadData();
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
  tab = t; writePref("tab", t);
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
  document.getElementById("btn-session").textContent = s ? `● ${STRATEGY_LABEL[s.strategy]} ${Math.round(M.minutes(s.started_at, new Date()))}′` : "Empezar sesión";
}

function render() {
  const app = document.getElementById("app");
  ui.dirty = ui.dialog = false;
  renderHeader();
  const banner = db.mode === "demo"
    ? h("div", { class: "banner" }, h("span", {}, "Modo demo: datos de ejemplo, guardados solo en este celular."),
        h("button", { class: "btn small", onclick: () => { db.reset(); location.reload(); } }, "Reiniciar"))
    : null;
  const view = VIEWS[tab]();
  app.replaceChildren(...[banner, ...[].concat(view)].filter(Boolean));
}

// ------------------------------------------------------------------ shared pieces
function zoneSelector(onPick, suggested = null) {
  const zones = data.zones.map((z) => z.name);
  if (!zones.includes(ui.zone)) ui.zone = zones[0] || "";
  const recent = [...new Set(data.obs.filter((o) => o.player === me).slice(-80).reverse()
    .map((o) => data.nodes.find((n) => n.id === o.node_id)?.zone).filter(Boolean))].slice(0, 6);
  const chips = suggested || recent;
  const sel = h("select", { class: "grow", "aria-label": "Zona actual", onchange: (e) => { ui.zone = e.target.value; writePref("zone", ui.zone); onPick(); } },
    zones.map((z) => h("option", { value: z, selected: z === ui.zone }, z)));
  const ago = h("select", { "aria-label": "Cuándo pasó", onchange: (e) => { ui.ago = Number(e.target.value); render(); } },
    [0, 2, 5, 10, 15, 30].map((m) => h("option", { value: m, selected: m === ui.ago }, m ? `hace ${m} min` : "ahora")));
  return h("div", { class: "card" },
    h("div", { class: "row" }, sel, ago),
    chips.length ? h("div", { class: "chips", style: "margin-top:8px" }, chips.map((z) =>
      h("button", { class: "chip", "aria-pressed": String(z === ui.zone), onclick: () => { ui.zone = z; writePref("zone", z); onPick(); } }, z))) : null);
}

async function logObservation(node, state, extra = {}) {
  const row = { node_id: node.id, state, ts: logTs(), ...extra };
  if (state === "empty") row.enchantment = null;
  const r = await attempt(() => db.insert("observations", row));
  // "hace N min" applies to a single entry: if it stayed on, it would shift the time of the next ones
  if (r) { ui.ago = 0; data.obs.push({ ...r, player: r.player || me }); render(); }
  return r;
}

function newNodeForm(kind) {
  const labelInput = h("input", { placeholder: kind === "mammoth" ? "apodo del punto (lago-1)" : "apodo (puente-1)", class: "grow" });
  const rec = h("select", {}, RESOURCES.map((r) => h("option", { value: r }, RESOURCE_LABEL[r])));
  const tier = h("select", {}, [4, 5, 6, 7, 8].map((t) => h("option", { value: t, selected: t === (kind === "mammoth" ? 8 : 6) }, "T" + t)));
  return h("details", { class: "card" }, h("summary", {}, kind === "mammoth" ? "+ punto de mamut nuevo" : "+ nodo nuevo"),
    h("div", { class: "row", style: "margin-top:10px" }, labelInput, kind === "mammoth" ? null : rec, tier,
      h("button", { class: "btn primary", onclick: async () => {
        const label = labelInput.value.trim();
        if (!ui.zone) return toast("Primero cargá una zona (pestaña Datos)");
        if (!label) return toast("Falta el apodo");
        const r = await attempt(() => db.insert("nodes", { zone: ui.zone, label, resource: kind === "mammoth" ? "mammoth" : rec.value, tier: Number(tier.value) }), "Agregado");
        if (r) { data.nodes.push(r); render(); }
      } }, "Agregar")));
}

// ------------------------------------------------------------------ Nodes
function nodesView() {
  const selector = zoneSelector(render);
  const ctx = new M.Context(data, now());
  const nodes = ctx.details(ui.zone);
  const list = h("div", { class: "card" }, h("h2", {}, `Nodos en ${ui.zone || "—"}`),
    nodes.length ? nodes.map((n) => h("div", { class: "node" },
      h("div", { class: "head" }, h("span", { class: "name" }, n.label), h("span", { class: "meta" }, `${RESOURCE_LABEL[n.resource]} T${n.tier}`),
        h("span", { class: `p ${probClass(n.p)}`, title: "probabilidad de que esté cargado ahora" }, pct(n.p))),
      h("div", { class: "buttons enc" },
        [0, 1, 2, 3, 4].map((e) => h("button", { class: `e${e}`, "aria-label": `cosechado ${e}`, onclick: () => logObservation(n, "harvested", { enchantment: e }).then((r) => r && toast(`${n.label}: cosechado ${ENC_LABEL[e] || ".0"}`)) }, e ? ENC_LABEL[e] : ".0")),
        h("button", { onclick: () => logObservation(n, "empty").then((r) => r && toast(`${n.label}: vacío`)) }, "vacío"),
        h("button", { onclick: () => logObservation(n, "full").then((r) => r && toast(`${n.label}: cargado`)) }, "cargado"))))
    : h("p", { class: "muted" }, "Todavía no hay nodos en esta zona."));
  return [selector, list, newNodeForm("node"),
    h("p", { class: "muted" }, "Tocá .0 a .4 cuando lo vaciás vos (con su encantamiento), «vacío» si pasás y no tiene cargas, «cargado» si lo ves y no lo tocás.")];
}

// ------------------------------------------------------------------ Mammoths
function mammothStats() {
  const mam = new Set(data.nodes.filter((n) => n.resource === "mammoth").map((n) => n.id));
  const kills = data.obs.filter((o) => mam.has(o.node_id) && o.state === "harvested");
  const calves = kills.filter((k) => k.calf === 1);
  const byPlayer = {};
  for (const k of kills) byPlayer[k.player] = (byPlayer[k.player] || 0) + 1;
  const mins = kills.map((k) => k.minutes).filter((x) => x != null);
  return { kills: kills.length, calves: calves.length, byPlayer, rate: M.calfRate(kills.length, calves.length),
           fight: mins.length ? mins.reduce((a, b) => a + b, 0) / mins.length : null, calvesBy: calves.map((c) => c.player) };
}

function mammothsView() {
  const withMammoth = [...new Set(data.nodes.filter((n) => n.resource === "mammoth").map((n) => n.zone))];
  const selector = zoneSelector(render, withMammoth);
  const ctx = new M.Context(data, now(), M.DEFAULT_METHOD, "hunt");
  const spots = ctx.details(ui.zone);
  const fightMinutes = () => (ui.lastFight != null ? { minutes: ui.lastFight } : {});
  const killed = async (n, calf) => {
    const r = await logObservation(n, "harvested", { enchantment: 0, calf: calf ? 1 : 0, ...fightMinutes() });
    if (r) { ui.lastFight = null; toast(calf ? "¡CRÍA! Anotada 🎉" : `${n.label}: muerto`); }
  };
  const stopwatch = h("div", { class: "card" }, h("h2", {}, "Cronómetro de pelea"),
    h("div", { class: "row" },
      h("span", { class: "large grow" }, ui.fight ? "peleando…" : ui.lastFight != null ? `${ui.lastFight.toFixed(1)} min` : "—"),
      ui.fight
        ? h("button", { class: "btn primary", onclick: () => { ui.lastFight = (Date.now() - ui.fight) / 60000; ui.fight = null; render(); } }, "Terminé")
        : h("button", { class: "btn", onclick: () => { ui.fight = Date.now(); render(); } }, "Empiezo")),
    h("p", { class: "muted" }, "Opcional: el tiempo se guarda con el próximo «muerto» y ajusta el cálculo del circuito."));
  const list = h("div", { class: "card" }, h("h2", {}, `Mamuts en ${ui.zone || "—"}`),
    spots.length ? spots.map((n) => h("div", { class: "node" },
      h("div", { class: "head" }, h("span", { class: "name" }, n.label), h("span", { class: "meta" }, `T${n.tier}`),
        h("span", { class: `p ${probClass(n.p)}`, title: "probabilidad de que esté ahora" }, pct(n.p))),
      h("div", { class: "buttons mammoth" },
        h("button", { onclick: () => killed(n, false) }, "Muerto"),
        h("button", { class: "calf", onclick: () => killed(n, true) }, "Muerto + CRÍA"),
        h("button", { onclick: () => logObservation(n, "full").then((r) => r && toast(`${n.label}: vivo`)) }, "Vivo"),
        h("button", { onclick: () => logObservation(n, "empty").then((r) => r && toast(`${n.label}: ausente`)) }, "Ausente"))))
    : h("p", { class: "muted" }, "No hay puntos de mamut en esta zona."));
  const s = mammothStats();
  const rate = s.rate;
  const kpis = h("div", { class: "card" }, h("h2", {}, "Entre todos"),
    h("div", { class: "kpis" },
      h("div", { class: "kpi" }, h("div", { class: "v" }, s.kills), h("div", { class: "l" }, "mamuts muertos")),
      h("div", { class: "kpi" }, h("div", { class: "v" }, s.calves), h("div", { class: "l" }, "crías")),
      h("div", { class: "kpi" }, h("div", { class: "v" }, rate ? (rate[0] * 100).toFixed(1) + "%" : "—"), h("div", { class: "l" }, "tasa de cría"))),
    h("p", { class: "muted" }, Object.entries(s.byPlayer).map(([j, n]) => `${nickname(j)}: ${n}`).join(" · ") || "Todavía nadie mató un mamut."),
    rate ? h("p", { class: "muted" }, s.calves
      ? `IC 95%: ${(rate[1] * 100).toFixed(1)}% a ${(rate[2] * 100).toFixed(1)}%. Para 50% de chance hacen falta ~${M.killsNeeded(rate[0], 0.5)} mamuts; para 90%, ~${M.killsNeeded(rate[0], 0.9)}.`
      : `Sin crías todavía: con ${s.kills} muertes solo se sabe que la tasa es menor a ~${(rate[2] * 100).toFixed(1)}%.`) : null);
  return [selector, list, stopwatch, kpis, newNodeForm("mammoth")];
}

// ------------------------------------------------------------------ Route
function routeView() {
  const network = M.graph(data.zones, data.connections);
  const mode = readPref("route-mode") || "hunt";
  const picker = h("div", { class: "chips" },
    [["hunt", "Circuito de mamuts"], ["gathering", "Ruta de recolección"]].map(([m, t]) =>
      h("button", { class: "chip", "aria-pressed": String(m === mode), onclick: () => { writePref("route-mode", m); render(); } }, t)));
  const start = h("select", { class: "grow", "aria-label": "Zona de salida" }, data.zones.map((z) => h("option", { value: z.name, selected: z.name === ui.zone }, z.name)));
  const output = h("div", {});
  let controls;
  if (mode === "hunt") {
    const lap = h("input", { type: "number", min: 10, max: 180, value: ui.lap, style: "width:90px", "aria-label": "minutos máximos por vuelta" });
    const compute = () => {
      ui.lap = Number(lap.value) || 90;
      const ctx = new M.Context(data, now(), M.DEFAULT_METHOD, "hunt");
      const c = M.circuit(ctx, network, start.value, ui.lap);
      if (!c.zones.length) return output.replaceChildren(h("p", { class: "muted" }, "No hay puntos de mamut al alcance. Cargá puntos y conexiones."));
      const s = mammothStats();
      const p = s.rate && s.calves ? s.rate[0] : null;
      output.replaceChildren(
        h("div", { class: "kpis" },
          h("div", { class: "kpi" }, h("div", { class: "v" }, `${Math.round(c.lap)}′`), h("div", { class: "l" }, "por vuelta")),
          h("div", { class: "kpi" }, h("div", { class: "v" }, c.kills_per_lap.toFixed(1)), h("div", { class: "l" }, "mamuts por vuelta")),
          h("div", { class: "kpi" }, h("div", { class: "v" }, c.kills_per_h.toFixed(1)), h("div", { class: "l" }, "mamuts por hora"))),
        h("ol", { class: "route" }, c.zones.map((z, i) => {
          const via = c.legs[i].slice(1, -1);
          return h("li", {}, h("strong", {}, z), via.length ? h("span", { class: "muted" }, ` (pasando por ${via.join(" → ")})`) : null,
            h("div", { class: "muted" }, ctx.details(z).map((n) => `${n.label} ${pct(n.p)}`).join(" · ")));
        }), h("li", { class: "muted" }, `volver a ${start.value} y repetir`)),
        p ? h("p", { class: "muted" }, `Con la tasa de cría de ustedes (${(p * 100).toFixed(1)}%): ~${(1 / p / c.kills_per_h).toFixed(1)} h de caza en promedio por cría.`) : null);
    };
    controls = h("div", { class: "row" }, start, h("span", { class: "muted" }, "vuelta máx."), lap, h("button", { class: "btn primary", onclick: compute }, "Calcular"));
    queueMicrotask(compute);
  } else {
    const min = h("input", { type: "number", min: 10, max: 240, value: ui.routeMin, style: "width:90px", "aria-label": "minutos disponibles" });
    const roundTrip = h("input", { type: "checkbox", checked: ui.roundTrip });
    const compute = () => {
      ui.routeMin = Number(min.value) || 60; ui.roundTrip = roundTrip.checked;
      const ctx = new M.Context(data, now());
      const plan = M.planRoute(ctx, network, start.value, ui.routeMin, { roundTrip: ui.roundTrip });
      if (!plan.stops.length) return output.replaceChildren(h("p", { class: "muted" }, "Nada entra en ese tiempo. ¿Cargaste las conexiones?"));
      output.replaceChildren(h("ol", { class: "route" }, plan.stops.map(([z, arrival, v, dur], i) => {
        const via = plan.legs[i].slice(1, -1);
        const top = ctx.details(z, arrival).filter((n) => n.p >= 0.3).slice(0, 6);
        return h("li", {}, h("strong", {}, z), h("span", { class: "muted" }, ` min ${arrival.toFixed(0)} · valor ${v.toFixed(1)} · ~${dur.toFixed(0)} min`),
          via.length ? h("div", { class: "muted" }, `pasando por ${via.join(" → ")}`) : null,
          h("div", { class: "muted" }, top.length ? "revisar: " + top.map((n) => `${n.label} ${pct(n.p)}`).join(", ")
            : ctx.nodes.get(z) ? "" : "zona sin datos: explorala"));
      })), h("p", { class: "muted" }, `Valor esperado ${plan.value.toFixed(1)} en ${plan.min.toFixed(0)} min.`));
    };
    controls = h("div", { class: "row" }, start, min, h("span", { class: "muted" }, "min"),
      h("label", { class: "check" }, roundTrip, "volver"), h("button", { class: "btn primary", onclick: compute }, "Calcular"));
    queueMicrotask(compute);
  }
  return [h("div", { class: "card" }, picker, controls, h("div", { style: "margin-top:10px" }, output))];
}

// ------------------------------------------------------------------ Data
function dataView() {
  const name = h("input", { placeholder: "nombre de la zona", class: "grow" });
  const tier = h("select", {}, [2, 3, 4, 5, 6, 7, 8].map((t) => h("option", { value: t, selected: t === 6 }, "T" + t)));
  const color = h("select", {}, COLORS.map((c) => h("option", { value: c, selected: c === "red" }, COLOR_LABEL[c])));
  const zoneA = h("select", { class: "grow" }, data.zones.map((z) => h("option", { value: z.name, selected: z.name === ui.zone }, z.name)));
  const zoneB = h("select", { class: "grow" }, data.zones.map((z) => h("option", { value: z.name }, z.name)));
  const mins = h("input", { type: "number", min: 0.5, step: 0.5, placeholder: "min", style: "width:80px" });
  const mine = data.obs.filter((o) => o.player === me);
  const node = new Map(data.nodes.map((n) => [n.id, n]));
  const recent = [...data.obs].sort((a, b) => Date.parse(b.ts) - Date.parse(a.ts)).slice(0, 15);
  const describe = (o) => {
    const n = node.get(o.node_id);
    if (!n) return "?";
    if (n.resource === "mammoth") return { harvested: o.calf ? "muerto + CRÍA" : "muerto", full: "vivo", empty: "ausente" }[o.state];
    return o.state === "harvested" ? `cosechado ${ENC_LABEL[o.enchantment] || ".0"}` : STATE_LABEL[o.state];
  };
  return [
    h("div", { class: "card" }, h("h2", {}, "Nueva zona"),
      h("div", { class: "row" }, name, tier, color, h("button", { class: "btn primary", onclick: async () => {
        if (!name.value.trim()) return toast("Falta el nombre");
        const r = await attempt(() => db.insert("zones", { name: name.value.trim(), tier: Number(tier.value), color: color.value }), "Zona agregada");
        if (r) { await reloadData(); ui.zone = r.name; writePref("zone", ui.zone); render(); }
      } }, "Agregar"))),
    h("div", { class: "card" }, h("h2", {}, "Conexión entre zonas"),
      h("p", { class: "muted" }, "Minutos de portal a portal, montado. Se guarda en los dos sentidos."),
      h("div", { class: "row" }, zoneA, zoneB, mins, h("button", { class: "btn primary", onclick: async () => {
        const m = Number(mins.value);
        if (zoneA.value === zoneB.value || !(m > 0)) return toast("Elegí dos zonas distintas y los minutos");
        const ok = await attempt(async () => {
          await db.upsert("connections", { zone_a: zoneA.value, zone_b: zoneB.value, minutes: m }, "zone_a,zone_b");
          await db.upsert("connections", { zone_a: zoneB.value, zone_b: zoneA.value, minutes: m }, "zone_a,zone_b");
          return true;
        }, "Conexión guardada");
        if (ok) { await reloadData(); render(); }
      } }, "Guardar"))),
    h("div", { class: "card" }, h("h2", {}, "Últimas anotaciones"),
      h("table", {}, h("tr", {}, h("th", {}, "hora"), h("th", {}, "quién"), h("th", {}, "dónde"), h("th", {}, "qué")),
        recent.map((o) => h("tr", {}, h("td", {}, new Date(o.ts).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })),
          h("td", {}, nickname(o.player)), h("td", {}, `${node.get(o.node_id)?.zone ?? "?"} / ${node.get(o.node_id)?.label ?? "?"}`), h("td", {}, describe(o))))),
      h("div", { class: "row", style: "margin-top:10px" },
        h("button", { class: "btn danger", disabled: !mine.length, onclick: async () => {
          const last = mine.reduce((a, b) => (a.id > b.id ? a : b));
          if (await attempt(() => db.remove("observations", last.id), "Borrada tu última anotación")) { await reloadData(); render(); }
        } }, "Deshacer mi última"))),
    h("div", { class: "card" }, h("h2", {}, "Exportar"),
      h("p", { class: "muted" }, "Baja todo en un archivo para analizarlo en la compu con import_data.py y las herramientas de Python."),
      h("button", { class: "btn", onclick: exportData }, "Descargar datos (JSON)")),
    h("div", { class: "card" }, h("h2", {}, "Miembros"),
      h("p", { class: "muted" }, data.members.map((m) => m.nickname).join(" · ") || "—"),
      db.mode === "shared" ? h("button", { class: "btn small", onclick: () => db.logout() }, "Salir") : null),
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
