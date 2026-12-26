// Data access. Two implementations with the same interface:
//  - Supabase: the real shared database (when config.js has a URL and a key).
//  - Demo: sample data stored only in this browser (no config, or with ?demo).
// Error messages reach the page, so they are in Spanish.

const TABLES = ["zones", "connections", "nodes", "observations", "sessions", "members"];
const ORDER = { zones: "position", connections: "zone_a", nodes: "id", observations: "id", sessions: "id", members: "email" };

// Account used to sign in. It must be enabled in Supabase > Authentication > Sign In / Providers.
const PROVIDER = "google";

/** Supabase reports the session state when the page loads, when you return to the tab and when it
 *  renews the token. This calls 'cb' only if the person changed (signed in, out or switched account). */
export function onPersonChange(cb) {
  let previous; // undefined until the first event, which only tells which account it started with
  return (_event, session) => {
    const mail = session?.user?.email?.toLowerCase() ?? null;
    const changed = previous !== undefined && mail !== previous;
    previous = mail;
    if (changed) cb();
  };
}

// ------------------------------------------------------------------ Supabase
export async function backendSupabase(url, key) {
  const { createClient } = await import("https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.49.4/+esm");
  const sb = createClient(url, key);
  const err = (r) => { if (r.error) throw new Error(r.error.message); return r.data; };

  async function fetchAll(table) {
    // Supabase returns at most 1000 rows per request, so we paginate.
    const out = [];
    for (let from = 0; ; from += 1000) {
      const rows = err(await sb.from(table).select("*").order(ORDER[table]).range(from, from + 999));
      out.push(...rows);
      if (rows.length < 1000) return out;
    }
  }

  return {
    mode: "shared",
    async currentUser() {
      const { data } = await sb.auth.getSession();
      return data.session ? data.session.user.email.toLowerCase() : null;
    },
    async login() {
      err(await sb.auth.signInWithOAuth({ provider: PROVIDER, options: {
        redirectTo: location.href.split("#")[0].split("?")[0],
        queryParams: { prompt: "select_account" }, // lets you pick the account if there is more than one
      } }));
    },
    async logout() { await sb.auth.signOut(); },
    onSessionChange(cb) { sb.auth.onAuthStateChange(onPersonChange(cb)); },
    async load() {
      const [zones, connections, nodes, obs, sessions, members] = await Promise.all(TABLES.map(fetchAll));
      return { zones, connections, nodes, obs, sessions, members };
    },
    async insert(table, row) { return err(await sb.from(table).insert(row).select().single()); },
    async upsert(table, row, onConflict) { return err(await sb.from(table).upsert(row, { onConflict }).select()); },
    async update(table, id, changes) { return err(await sb.from(table).update(changes).eq("id", id).select()); },
    async remove(table, id) { return err(await sb.from(table).delete().eq("id", id)); },
    subscribe(cb) {
      sb.channel("changes")
        .on("postgres_changes", { event: "*", schema: "public" }, () => cb())
        .subscribe();
    },
  };
}

// ------------------------------------------------------------------ Demo
const DEMO_KEY = "albion-nodos-demo-v3";

export async function backendDemo(demoUrl = "demo.json") {
  let data = null;
  const save = () => { try { localStorage.setItem(DEMO_KEY, JSON.stringify(data)); } catch { /* no storage: stays in memory */ } };
  try { data = JSON.parse(localStorage.getItem(DEMO_KEY) || "null"); } catch { data = null; }
  if (!data) {
    data = await (await fetch(demoUrl)).json();
    // shifts the dates so the latest entry is from a few minutes ago
    const max = Math.max(...data.obs.map((o) => Date.parse(o.ts)));
    const shift = Date.now() - 6 * 60000 - max;
    const move = (s) => (s ? new Date(Date.parse(s) + shift).toISOString() : s);
    data.obs.forEach((o) => { o.ts = move(o.ts); });
    data.sessions = (data.sessions || []).map((s) => ({ ...s, started_at: move(s.started_at), ended_at: move(s.ended_at) }));
    data.members = [{ email: "demo@ejemplo.com", nickname: "Vos (demo)" }, { email: "amigo@ejemplo.com", nickname: "Amigo (demo)" }];
    save();
  }
  const me = "demo@ejemplo.com";
  const K = (table) => (table === "observations" ? "obs" : table); // in memory it is called "obs", as in load()
  const nextId = (table) => Math.max(0, ...data[K(table)].map((f) => f.id || 0)) + 1;
  return {
    mode: "demo",
    async currentUser() { return me; },
    async login() {}, async logout() {}, onSessionChange() {},
    async load() { return structuredClone(data); },
    async insert(table, row) {
      const f = { ...row };
      if (["nodes", "observations", "sessions"].includes(table)) f.id = nextId(table);
      if (table === "nodes") f.created_by = me;
      if (table === "observations") { f.ts ??= new Date().toISOString(); f.player = me; }
      if (table === "sessions") { f.started_at ??= new Date().toISOString(); f.player = me; }
      if (table === "zones" && data.zones.some((z) => z.name === f.name)) throw new Error("Esa zona ya existe");
      if (table === "nodes" && data.nodes.some((n) => n.zone === f.zone && n.label === f.label)) throw new Error("Ese nodo ya existe en la zona");
      data[K(table)].push(f); save(); return structuredClone(f);
    },
    async upsert(table, row, onConflict) {
      const keys = onConflict.split(",");
      const t = data[K(table)];
      const i = t.findIndex((f) => keys.every((k) => f[k] === row[k]));
      if (i >= 0) t[i] = { ...t[i], ...row }; else t.push({ ...row });
      save(); return [row];
    },
    async update(table, id, changes) {
      const f = data[K(table)].find((x) => x.id === id);
      if (f) Object.assign(f, changes);
      save(); return [f];
    },
    async remove(table, id) { data[K(table)] = data[K(table)].filter((f) => f.id !== id); save(); },
    subscribe() {},
    reset() { try { localStorage.removeItem(DEMO_KEY); } catch { /* ignore */ } },
  };
}
