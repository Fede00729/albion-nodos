// Drawn map of a zone: where each material can appear, the logged nodes and the exits.
// It only draws and reports taps; what to do with them is decided in app.js.
// The view (rotated 45 degrees, like the in-game minimap) follows Fede's own albion-mapas project.

export const MATERIAL_COLOR = { wood: "#3fae49", ore: "#4f86e8", stone: "#c9c2b2", fiber: "#e8c83a", hide: "#d0703a", mammoth: "#ffd774" };
const QUALITY_ALPHA = { high: 0.55, medium: 0.32, low: 0.16 }; // the better the spot, the more solid
const QUALITIES = ["low", "medium", "high"];                   // drawing order: the best on top
const FLATTEN = 0.72, ASPECT = 0.74, MAX_ZOOM = 8;
const NODE_REACH = 24, EXIT_REACH = 18, SPOT_REACH = 16;       // pixels around the finger
const DRAG = 8;                                                // pixels: less than this is a tap

/** Readable version of maps/<id>.json: spots become a list of {resource, quality, tiers, x, z}. */
export function decode(raw) {
  const [origin, size, columns] = raw.grid, spots = [];
  for (const [resource, levels] of Object.entries(raw.spots)) for (const quality of QUALITIES) {
    let cell = 0;
    for (const step of levels[quality] ?? []) {
      cell += step;
      spots.push({ resource, quality, tiers: raw.tiers[resource][quality],
        x: origin + (cell % columns + 0.5) * size, z: origin + (Math.floor(cell / columns) + 0.5) * size });
    }
  }
  return { ...raw, spots };
}

/** Screen <-> map conversion. view: {k: zoom, x, z: center of the screen in map units}. */
export function projection(bounds, view, width) {
  const [x0, z0, x1, z1] = bounds, height = width * ASPECT, half = Math.max(x1 - x0, z1 - z0) / 2;
  const s = view.k * Math.min((width / 2 - 22) / (half * Math.SQRT2), (height / 2 - 18) / (half * Math.SQRT2 * FLATTEN));
  return {
    height, scale: s,
    toScreen(x, z) {
      const a = x - view.x, b = view.z - z;
      return [width / 2 + (a - b) * Math.SQRT1_2 * s, height / 2 + (a + b) * Math.SQRT1_2 * s * FLATTEN];
    },
    toMap(px, py) {
      const u = (px - width / 2) / s, v = (py - height / 2) / (s * FLATTEN);
      return [view.x + (u + v) * Math.SQRT1_2, view.z - (v - u) * Math.SQRT1_2];
    },
  };
}

export const fullView = ([x0, z0, x1, z1]) => ({ k: 1, x: (x0 + x1) / 2, z: (z0 + z1) / 2 });

/** What can appear around a point: [{resource, tier}], the closest first, without repeats. */
export function optionsAt(spots, x, z, reach) {
  const best = new Map();
  for (const s of spots) {
    const d = Math.hypot(s.x - x, s.z - z);
    if (d > reach) continue;
    for (const tier of s.tiers) {
      const key = `${s.resource}|${tier}`;
      if (!best.has(key) || d < best.get(key).d) best.set(key, { resource: s.resource, tier, d });
    }
  }
  return [...best.values()].sort((a, b) => a.d - b.d || b.tier - a.tier).map(({ resource, tier }) => ({ resource, tier }));
}

/** Where to write the name of each exit: beside its dot, outwards if possible, without covering another
 *  name. If no place is free, the least crowded one. items: [{x, y, width}] in screen pixels. */
export function placeLabels(items, width, height) {
  const placed = [];
  const overlap = (a, b) => Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x) + 8) * Math.max(0, 20 - Math.abs(a.y - b.y));
  return items.map(({ x, y, width: w }) => {
    if (!w) return null;
    const right = x + 9, left = x - 9 - w, middle = x - w / 2, outwards = y > height / 2 ? 17 : -17;
    const [near, far] = x > width / 2 ? [right, left] : [left, right];
    const options = [[near, y], [middle, y + outwards], [far, y], [middle, y - outwards]]
      .map(([lx, ly]) => ({ x: Math.max(4, Math.min(lx, width - w - 4)), y: Math.max(10, Math.min(ly, height - 10)), width: w }));
    const onDot = (o) => items.filter((d) => d.x > o.x - 7 && d.x < o.x + w + 7 && Math.abs(d.y - o.y) < 14).length * 200;
    const crowd = (o) => onDot(o) + placed.reduce((sum, q) => sum + overlap(o, q), 0);
    const best = options.reduce((a, b) => (crowd(b) < crowd(a) ? b : a));
    placed.push(best);
    return best;
  });
}

/** The route: a line with arrows, so that it is clear which way to go. */
function drawPath(c, points) {
  if (points.length < 2) return;
  c.lineJoin = c.lineCap = "round";
  const length = points.slice(1).reduce((sum, [x, y], i) => sum + Math.hypot(x - points[i][0], y - points[i][1]), 0) || 1;
  const color = (part) => `hsl(${185 - 150 * part} 95% 66%)`; // from cyan, where you start, to orange, where it ends
  c.beginPath(); for (const q of points) c.lineTo(...q);
  c.lineWidth = 6; c.strokeStyle = "rgba(12,16,22,.85)"; c.stroke();
  c.lineWidth = 3;
  let gone = 0;
  for (let i = 1; i < points.length; i++) {
    const [ax, ay] = points[i - 1], [bx, by] = points[i], d = Math.hypot(bx - ax, by - ay), pieces = Math.max(1, Math.ceil(d / 20));
    for (let k = 0; k < pieces; k++) {
      c.beginPath(); c.moveTo(ax + (bx - ax) * k / pieces, ay + (by - ay) * k / pieces); c.lineTo(ax + (bx - ax) * (k + 1) / pieces, ay + (by - ay) * (k + 1) / pieces);
      c.strokeStyle = color((gone + d * (k + 0.5) / pieces) / length); c.stroke();
    }
    gone += d;
  }
  const every = Math.max(60, length / 24);
  let next = every / 2; gone = 0;
  for (let i = 1; i < points.length; i++) {
    const [ax, ay] = points[i - 1], [bx, by] = points[i], d = Math.hypot(bx - ax, by - ay), a = Math.atan2(by - ay, bx - ax);
    for (; next < d; next += every) {
      c.save(); c.translate(ax + (bx - ax) * next / d, ay + (by - ay) * next / d); c.rotate(a);
      c.beginPath(); c.moveTo(7, 0); c.lineTo(-5, -6); c.lineTo(-5, 6); c.closePath();
      c.fillStyle = color((gone + next) / length); c.fill(); c.lineWidth = 1.5; c.strokeStyle = "#0c1016"; c.stroke(); c.restore();
    }
    next -= d; gone += d;
  }
}

/** state(): {spots, nodes: [{id, x, y, number, color, resource}], view, selected: {x, z} | null,
 *            path: [[x, z]...] | null, marks: [{x, z, text, color}]}
 *  onTap({node} | {exit} | {x, z, reach}); onView(view) after zooming or moving. */
export function mapView(canvas, map, { state, onTap, onView }) {
  const pointers = new Map();
  let start = null, moved = false;
  const project = () => projection(map.bounds, state().view, canvas.clientWidth);

  function draw() {
    const w = canvas.clientWidth;
    if (!w) return;
    const { spots, nodes, selected, path, marks = [] } = state(), p = project(), dpr = window.devicePixelRatio || 1;
    canvas.width = w * dpr; canvas.height = p.height * dpr;
    const c = canvas.getContext("2d");
    c.setTransform(dpr, 0, 0, dpr, 0, 0);
    const [x0, z0, x1, z1] = map.bounds;
    c.beginPath();
    for (const [x, z] of [[x0, z1], [x1, z1], [x1, z0], [x0, z0]]) c.lineTo(...p.toScreen(x, z));
    c.closePath(); c.fillStyle = "#3b3342"; c.fill(); c.strokeStyle = "#e7c98a"; c.lineWidth = 3; c.stroke();
    c.save(); c.clip();
    const r = Math.max(1.6, map.grid[1] * 0.62 * p.scale);
    for (const s of spots) {
      const [x, y] = p.toScreen(s.x, s.z);
      if (x < -r || y < -r || x > w + r || y > p.height + r) continue;
      c.globalAlpha = QUALITY_ALPHA[s.quality]; c.fillStyle = MATERIAL_COLOR[s.resource];
      c.beginPath(); c.ellipse(x, y, r, r * FLATTEN, 0, 0, 7); c.fill();
    }
    c.globalAlpha = 0.8; c.strokeStyle = "#f3d77a"; c.lineWidth = Math.max(1.5, w / 260); c.lineCap = "round"; c.beginPath();
    for (const [ax, az, bx, bz] of map.roads) { c.moveTo(...p.toScreen(ax, az)); c.lineTo(...p.toScreen(bx, bz)); }
    c.stroke(); c.restore();
    if (path) drawPath(c, path.map(([x, z]) => p.toScreen(x, z)));
    c.font = "600 12px system-ui, sans-serif"; c.textBaseline = "middle";
    const exits = map.exits.map(([ex, ez, name]) => [...p.toScreen(ex, ez), name]);
    const labels = placeLabels(exits.map(([x, y, name]) => ({ x, y, width: name ? c.measureText(name).width : 0 })), w, p.height);
    exits.forEach(([x, y, name], i) => {
      c.fillStyle = "#e0b04c"; c.beginPath(); c.arc(x, y, 5, 0, 7); c.fill();
      if (!name) return;
      const l = labels[i];
      c.fillStyle = "rgba(16,15,12,.8)"; c.fillRect(l.x - 3, l.y - 9, l.width + 6, 18);
      c.fillStyle = "#efe7d6"; c.textAlign = "left"; c.fillText(name, l.x, l.y);
    });
    c.textAlign = "center"; c.font = "800 12px system-ui, sans-serif";
    for (const n of nodes) {
      const [x, y] = p.toScreen(n.x, n.y);
      c.beginPath(); c.arc(x, y, 11, 0, 7); c.fillStyle = n.color; c.fill();
      c.lineWidth = 3; c.strokeStyle = MATERIAL_COLOR[n.resource]; c.stroke();
      c.fillStyle = "#fff"; c.fillText(n.number, x, y + 0.5);
    }
    for (const m of marks) {
      const [x, y] = p.toScreen(m.x, m.z), wide = c.measureText(m.text).width / 2 + 8;
      c.beginPath(); c.roundRect(x - wide, y - 11, wide * 2, 22, 11); c.fillStyle = m.color; c.fill(); c.lineWidth = 2; c.strokeStyle = "#0c1016"; c.stroke();
      c.fillStyle = "#0c1016"; c.fillText(m.text, x, y + 0.5);
    }
    if (selected) {
      const [x, y] = p.toScreen(selected.x, selected.z);
      c.beginPath(); c.arc(x, y, 17, 0, 7); c.lineWidth = 3; c.strokeStyle = "#fff"; c.stroke();
    }
  }

  function setView(view) {
    const [x0, z0, x1, z1] = map.bounds, k = Math.min(MAX_ZOOM, Math.max(1, view.k));
    onView(k === 1 ? fullView(map.bounds) : { k, x: Math.min(x1, Math.max(x0, view.x)), z: Math.min(z1, Math.max(z0, view.z)) });
    canvas.style.touchAction = k === 1 ? "pan-y" : "none"; // zoomed out, one finger still scrolls the page
    draw();
  }

  /** Zooms keeping the point under the finger in place. */
  function zoomAt(factor, px = canvas.clientWidth / 2, py = project().height / 2) {
    const { view } = state(), [x, z] = project().toMap(px, py);
    const k = Math.min(MAX_ZOOM, Math.max(1, view.k * factor)), f = view.k / k;
    setView({ k, x: x + (view.x - x) * f, z: z + (view.z - z) * f });
  }

  function tap(px, py) {
    const p = project();
    const nearest = (items, at, reach) => items.map((i) => { const [x, y] = p.toScreen(...at(i)); return [Math.hypot(x - px, y - py), i]; })
      .filter(([d]) => d <= reach).sort((a, b) => a[0] - b[0])[0]?.[1];
    const node = nearest(state().nodes, (n) => [n.x, n.y], NODE_REACH);
    if (node) return onTap({ node });
    const exit = nearest(map.exits.filter((e) => e[2]), (e) => e, EXIT_REACH);
    if (exit) return onTap({ exit: exit[2], x: exit[0], z: exit[1] });
    const [x, z] = p.toMap(px, py);
    onTap({ x: Math.round(x), z: Math.round(z), reach: SPOT_REACH / p.scale });
  }

  const at = (e) => { const b = canvas.getBoundingClientRect(); return [e.clientX - b.left, e.clientY - b.top]; };
  canvas.addEventListener("pointerdown", (e) => {
    pointers.set(e.pointerId, at(e));
    if (pointers.size === 1) { start = at(e); moved = false; }
  });
  canvas.addEventListener("pointermove", (e) => {
    if (!pointers.has(e.pointerId)) return;
    const before = pointers.get(e.pointerId), here = at(e);
    if (pointers.size === 2) {
      const other = [...pointers].find(([id]) => id !== e.pointerId)[1];
      const gap = (a) => Math.hypot(a[0] - other[0], a[1] - other[1]);
      moved = true;
      zoomAt(gap(here) / Math.max(1, gap(before)), (here[0] + other[0]) / 2, (here[1] + other[1]) / 2);
    } else if (moved || Math.hypot(here[0] - start[0], here[1] - start[1]) > DRAG) {
      moved = true;
      const { view } = state();
      if (view.k > 1) {
        const p = project(), [ax, az] = p.toMap(...before), [bx, bz] = p.toMap(...here);
        setView({ k: view.k, x: view.x + ax - bx, z: view.z + az - bz });
      }
    }
    pointers.set(e.pointerId, here);
  });
  const end = (e) => {
    const known = pointers.delete(e.pointerId);
    if (known && e.type === "pointerup" && !pointers.size && !moved) tap(...at(e));
  };
  for (const type of ["pointerup", "pointercancel", "pointerleave"]) canvas.addEventListener(type, end);
  canvas.addEventListener("wheel", (e) => { e.preventDefault(); zoomAt(e.deltaY < 0 ? 1.25 : 0.8, ...at(e)); }, { passive: false });
  canvas.style.touchAction = state().view.k === 1 ? "pan-y" : "none";
  new ResizeObserver(draw).observe(canvas);
  return { draw, zoomAt };
}
