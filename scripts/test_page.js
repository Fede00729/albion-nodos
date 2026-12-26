// End-to-end test of the page in demo mode, on an emulated phone (Playwright).
// Usage: (cd web && python -m http.server 8765) in another terminal, then: node scripts/test_page.js
// Requires: npm i -D playwright && npx playwright install chromium
// (or, to use the Chrome you already have: CHANNEL=chrome node scripts/test_page.js)
const { chromium, devices } = require('playwright');

// Stored values are in English; if one of these shows up, a Spanish label is missing.
const STORED = /\b(wood|stone|ore|fiber|hide|mammoth|common|ancient|aspect|guardian|blue|yellow|red|black|full|empty|harvested|killed|alive|absent|route|free|watch|hunt|gathering|now|undefined|null|NaN)\b|_(route|free)/i;

(async () => {
  const b = await chromium.launch({ channel: process.env.CHANNEL });
  const ctx = await b.newContext({ ...devices['Pixel 7'] });
  const p = await ctx.newPage();
  const errors = [];
  const check = (ok, what) => { if (!ok) errors.push('FAIL: ' + what); };
  // textContent also covers select options and closed <details>
  const checkSpanish = async (where) => {
    const texts = await p.evaluate(() => {
      const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT), out = [];
      while (w.nextNode()) if (!w.currentNode.parentElement.closest('script')) out.push(w.currentNode.data);
      for (const e of document.body.querySelectorAll('[title],[aria-label],[placeholder]'))
        for (const a of ['title', 'aria-label', 'placeholder']) if (e.hasAttribute(a)) out.push(e.getAttribute(a));
      return out;
    });
    const bad = texts.filter((t) => STORED.test(t));
    check(!bad.length, `English text on the page (${where}): ${[...new Set(bad)].join(' | ')}`);
  };
  /** Logs on the first node of the list: on a drawn map, tapping it opens the panel with the buttons. */
  const logFirst = async (text) => {
    const node = p.locator('.node').first(), line = await node.evaluate((e) => e.matches('.line'));
    if (line) await node.click();
    await (line ? p.locator('.sheet') : node).locator('button', { hasText: text }).click(); await p.waitForTimeout(300);
  };
  const find = async (name) => { await p.click('text=🔍 Otro mapa'); await p.fill('input[type=search]', name); await p.keyboard.press('Enter'); await p.waitForTimeout(300); };
  /** Everything that can be tapped has to be at least 44 px tall, except links inside a text (24, the WCAG minimum). */
  const checkTargets = async (where) => {
    const small = await p.evaluate(() => [...document.querySelectorAll('button, select, input:not([type=checkbox])')].filter((e) => e.checkVisibility() && !e.closest('details:not([open])'))
      .map((e) => [e, e.getBoundingClientRect()]).filter(([e, r]) => r.height < (e.matches('.link, .banner button') ? 24 : 44) || r.width < 24 || r.right > innerWidth + 1 && !e.closest('.chips'))
      .map(([e, r]) => `${e.textContent || e.ariaLabel} ${Math.round(r.width)}x${Math.round(r.height)}`));
    check(!small.length, `hard to tap (${where}): ${small.join(' | ')}`);
    check(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `the page scrolls sideways (${where})`);
  };
  await p.clock.install(); // to move the clock forward and test the once-a-minute redraw
  p.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
  p.on('pageerror', e => errors.push(String(e)));
  await p.goto('http://localhost:8765/index.html?demo');
  await p.waitForSelector('.node', { timeout: 10000 });
  await checkSpanish('nodes');
  await p.screenshot({ path: 'screenshot_1_nodes.png' });
  await checkTargets('nodes');
  const before = await p.locator('.node').first().locator('.p').textContent();
  const count = () => p.evaluate(() => JSON.parse(localStorage.getItem('albion-nodos-demo-v3'))?.obs.length);
  await logFirst('.1');
  const logged = await count();
  await p.click('#toast button:text-is("Deshacer")'); await p.waitForTimeout(300);
  check(await count() === logged - 1, 'the undo of the message did not take the entry back');
  await logFirst('.2');
  const toast = await p.locator('#toast').textContent();
  // mammoths
  await p.click('nav button[data-tab=mammoths]');
  await p.locator('.chip').nth(1).click(); // the first one opens the search
  await p.waitForTimeout(200);
  await checkSpanish('mammoths'); await checkTargets('mammoths');
  const mammothNodes = await p.locator('.node').count();
  await p.screenshot({ path: 'screenshot_2_mammoths.png', fullPage: true });
  if (mammothNodes) await logFirst('Muerto + CRÍA');
  const toast2 = await p.locator('#toast').textContent();
  const kpi = await p.locator('.kpi .v').allTextContents();
  // hunt route
  await p.click('nav button[data-tab=route]');
  await p.waitForTimeout(300);
  check(await p.locator('text=De esta zona no tengo el dibujo').count() === 1, 'a made-up zone does not say that it has no drawing');
  await p.click('text=Ronda de mamuts'); await p.waitForTimeout(500);
  await checkSpanish('circuit'); await checkTargets('circuit');
  await p.screenshot({ path: 'screenshot_3_circuit.png', fullPage: true });
  const circuit = await p.locator('.kpi .v').allTextContents();
  await p.click('text=Entre mapas');
  await p.waitForTimeout(500);
  await checkSpanish('route'); await checkTargets('route');
  const steps = await p.locator('ol.route li').count();
  await p.screenshot({ path: 'screenshot_4_route.png', fullPage: true });
  // data + session
  await p.click('nav button[data-tab=data]');
  await p.waitForTimeout(200);
  await checkSpanish('data'); await checkTargets('data');
  await p.screenshot({ path: 'screenshot_5_data.png', fullPage: true });
  const rows = await p.locator('.entry').count();
  await p.click('text=Deshacer mi última'); await p.waitForTimeout(300);
  const toast3 = await p.locator('#toast').textContent();
  await p.click('#btn-session'); await checkSpanish('start session');
  await p.click('text=Sortear caza'); await p.waitForTimeout(400);
  const session = await p.locator('#btn-session').textContent();
  await checkSpanish('session started');
  // the automatic redraw does not wipe what you are doing
  await p.click('nav button[data-tab=data]');
  const zone = p.locator('input[placeholder="nombre de la zona"]');
  await p.click('text=Cargar una zona a mano');
  await zone.fill('A medio escribir'); await zone.blur();
  await p.clock.runFor(61000);
  check(await zone.inputValue() === 'A medio escribir', 'the redraw wiped the form');
  await p.click('#btn-session'); await p.clock.runFor(61000);
  check(await p.locator('text=Terminar sesión').count() === 1, 'the redraw closed the session dialog');
  await checkSpanish('end session');
  // with nothing half done, it does redraw
  await p.click('nav button[data-tab=nodes]');
  await p.evaluate(() => { document.querySelector('.node').dataset.stale = '1'; });
  check(await p.locator('[data-stale]').count() === 1, 'could not mark the node');
  await p.clock.runFor(61000);
  check(await p.locator('[data-stale]').count() === 0, 'it stopped redrawing by itself');
  // "hace N min" applies to a single entry
  const ago = p.locator('select[aria-label="Cuándo pasó"]');
  await ago.selectOption('15');
  await logFirst('vacío');
  check(await ago.inputValue() === '0', '"hace 15 min" stayed on after logging');
  const delay = await p.evaluate(() => { const o = JSON.parse(localStorage.getItem('albion-nodos-demo-v3')).obs.at(-1); return (Date.now() - Date.parse(o.ts)) / 60000; });
  check(Math.abs(delay - 15) < 1, `the entry should be from 15 min ago and it is from ${delay}`);
  // persistence after reloading
  await p.reload(); await p.waitForTimeout(800);
  const session2 = await p.locator('#btn-session').textContent();
  check(session2.startsWith('● caza'), 'the open session was lost after reloading');
  // closing the session
  await p.click('#btn-session'); await p.click('button:text-is("Terminar")'); await p.waitForTimeout(300);
  check(await p.locator('#btn-session').textContent() === 'Empezar sesión', 'the session did not close');
  // empty database: every tab says what to do, and each zone only offers its own materials
  await p.evaluate(() => { const k = 'albion-nodos-demo-v3', d = JSON.parse(localStorage.getItem(k));
    localStorage.setItem(k, JSON.stringify({ ...d, zones: [], connections: [], nodes: [], obs: [], sessions: [] })); });
  await p.reload(); await p.waitForTimeout(500);
  for (const t of ['nodes', 'mammoths', 'route']) {
    await p.click(`nav button[data-tab=${t}]`); await p.waitForTimeout(100);
    check(await p.locator('text=Todavía no hay zonas').count() === 1, `empty ${t} tab does not say what to do`);
  }
  // picking a map from the catalog fills everything in, even if it is misspelled
  await p.click('nav button[data-tab=nodes]');
  const search = p.locator('input[type=search]');
  check(await search.count() === 1, 'the empty tab does not show the search');
  await search.fill('roscorps step');
  await p.click('.search .chip:has-text("Roastcorpse Steppe")'); await p.waitForTimeout(300);
  check((await p.locator('#app').textContent()).includes('T6 · roja · estepa · mineral, fibra, cuero'), 'the map was not filled in');
  // the drawing: tapping a place offers what can appear there, and logging creates the node at that place
  await p.waitForSelector('#map canvas');
  check(await p.locator('text=+ nodo nuevo').count() === 0, 'it still asks for a nickname on a drawn map');
  const canvas = p.locator('#map canvas'), stored = () => p.evaluate(() => JSON.parse(localStorage.getItem('albion-nodos-demo-v3')));
  const box = await canvas.boundingBox();
  await canvas.tap({ position: { x: box.width * 0.4, y: box.height * 0.55 } }); await p.waitForTimeout(500);
  const covered = await p.evaluate(() => document.querySelector('#map canvas').getBoundingClientRect().bottom - document.querySelector('.sheet').getBoundingClientRect().top);
  check(covered <= 0, `the panel covers ${covered} px of the map`);
  await checkTargets('panel');
  const options = await p.locator('.sheet .chip').allTextContents();
  check(options.length && options.every((o) => /^(cuero|fibra|mineral) T[456]$/.test(o)), `impossible options: ${options}`);
  await p.screenshot({ path: 'screenshot_6_map.png', fullPage: true });
  await p.locator('.sheet .chip').first().click();
  check(/encantado en este mapa|no salen encantados/.test(await p.locator('.sheet').textContent()), 'it does not show the enchantment odds');
  await checkSpanish('tapped place');
  await p.locator('.sheet button:text-is("vacío")').click(); await p.waitForTimeout(300);
  let d = await stored();
  check(d.nodes.length === 1 && d.obs.length === 1 && d.nodes[0].x != null && d.obs[0].node_id === d.nodes[0].id, 'the place was not logged');
  // tapping the same place again picks that node instead of adding another one
  await p.waitForSelector('#map canvas');
  await canvas.tap({ position: { x: box.width * 0.4 + 5, y: box.height * 0.55 } }); await p.waitForTimeout(100);
  check(await p.locator('.sheet .chip').count() === 0, 'the logged node was not recognized');
  check(await p.locator('button:text-is(".4")').count() === 0, 'it still offers .4');
  await p.locator('.sheet button:text-is("cargado")').click(); await p.waitForTimeout(300);
  d = await stored();
  check(d.nodes.length === 1 && d.obs.length === 2, 'tapping a node added another one');
  // zooming keeps the place under the finger; undoing everything removes the place
  await p.waitForSelector('#map canvas'); await p.click('button[aria-label="Acercar"]');
  await p.click('text=T5'); await p.waitForTimeout(100);
  await p.screenshot({ path: 'screenshot_6b_zoom.png' });
  await p.click('nav button[data-tab=data]');
  for (let i = 0; i < 2; i++) { await p.click('text=Deshacer mi última'); await p.waitForTimeout(300); }
  d = await stored();
  check(!d.nodes.length && !d.obs.length, 'undoing did not remove the place');
  await p.click('nav button[data-tab=nodes]');
  await p.click('.chip:text-is("Mardale")'); await p.waitForTimeout(300);
  check(await p.locator('select[aria-label="Zona actual"]').inputValue() === 'Mardale', 'tapping a neighbor did not move there');
  await p.click('nav button[data-tab=mammoths]');
  check(await p.locator('text=En este mapa no salen mamuts').count() === 1, 'mammoths offered outside the steppe');
  await p.click('nav button[data-tab=data]');
  await p.fill('input[aria-label="Minutos entre Mardale y Roastcorpse Steppe"]', '3.5');
  await p.screenshot({ path: 'screenshot_7_data.png', fullPage: true });
  await p.click('.zone button:text-is("Guardar")'); await p.waitForTimeout(300);
  check(await p.locator('text=Medir un cruce').count() === 0, 'the crossing is still pending after saving it');
  await checkSpanish('real maps');
  // a zone typed in by hand
  await p.click('text=Cargar una zona a mano');
  await p.fill('input[placeholder="nombre de la zona"]', 'Mapa uno');
  await p.click('button:text-is("Agregar")');
  check(await p.locator('#toast').textContent() === 'Marcá los materiales del mapa', 'added a zone without materials');
  for (const r of ['madera', 'fibra', 'cuero']) await p.click(`.chip:text-is("${r}")`);
  await p.screenshot({ path: 'screenshot_8_zone.png', fullPage: true });
  await p.click('button:text-is("Agregar")'); await p.waitForTimeout(300);
  await p.click('nav button[data-tab=nodes]'); await p.click('text=+ nodo nuevo');
  const materials = await p.locator('select[aria-label="Material"] option').allTextContents();
  check(materials.join() === 'madera,fibra,cuero', `the node form offers ${materials}`);
  await p.click('nav button[data-tab=mammoths]');
  check(await p.locator('text=En este mapa no salen mamuts').count() === 1, 'it does not say there are no mammoths');
  check(await p.locator('text=+ punto de mamut nuevo').count() === 0, 'it offers a mammoth spot where they do not spawn');
  await checkSpanish('zone without mammoths');
  await p.click('nav button[data-tab=data]'); await p.click('text=Zonas cargadas (3)');
  await p.click('button[aria-label="Corregir Mapa uno"]'); await p.click('.chip:text-is("salen mamuts")');
  await checkSpanish('edit zone');
  await p.click('text=Guardar cambios'); await p.waitForTimeout(300);
  await p.click('nav button[data-tab=mammoths]');
  check(await p.locator('text=+ punto de mamut nuevo').count() === 1, 'editing the zone did not enable mammoths');
  await p.click('nav button[data-tab=route]'); await p.waitForTimeout(200);
  // a map with mammoths: tapping offers only that
  await p.click('nav button[data-tab=nodes]'); await find('Sunfang Dawn');
  await p.click('nav button[data-tab=mammoths]'); await p.waitForSelector('#map canvas');
  await canvas.tap({ position: { x: box.width * 0.5, y: box.height * 0.5 } }); await p.waitForTimeout(100);
  check((await p.locator('.sheet').textContent()).startsWith('¿Qué mamut es?') && await p.locator('.sheet .buttons').count() === 0, 'it guessed which mammoth it was');
  await p.click('.sheet .chip:text-is("mamut T8")');
  check((await p.locator('.sheet').textContent()).includes('mamut T8 centro'), 'the mammoth was not offered');
  check(await p.locator('.sheet button:text-is("No está")').count() === 0, 'it offers "not there" at a place that nobody marked');
  await p.locator('.sheet button:text-is("Vivo")').click(); await p.waitForTimeout(300);
  await p.screenshot({ path: 'screenshot_9_mammoth.png', fullPage: true });
  d = await stored();
  check(d.nodes.at(-1).resource === 'mammoth' && d.nodes.at(-1).tier === 8 && d.nodes.at(-1).kind === 'common', 'the mammoth was not logged');
  // a T6 one on the same map: no schedule, and its calf counts apart
  await p.waitForSelector('#map canvas');
  await canvas.tap({ position: { x: box.width * 0.35, y: box.height * 0.5 } }); await p.waitForTimeout(100);
  await p.click('.sheet .chip:has-text("Blanco anciano")');
  await p.locator('.sheet button:text-is("Muerto + CRÍA")').click(); await p.waitForTimeout(300);
  d = await stored();
  check(d.nodes.at(-1).tier === 6 && d.nodes.at(-1).kind === 'guardian' && d.obs.at(-1).calf === 1, 'the T6 mammoth was not logged');
  const odds = await p.locator('.odds').allTextContents();
  check(odds.length === 4 && /1 de 1/.test(odds[3]) && /segura/.test(odds[3]) && /no da/.test(odds[2]) && /1 en 2\.000/.test(odds[0]), `wrong calf odds: ${odds}`);
  check(await p.locator('.node .p:text-is("al azar")').count() === 1, 'the T6 mammoth shows a made-up probability');
  await checkSpanish('kinds of mammoth');
  await p.screenshot({ path: 'screenshot_10_kinds.png', fullPage: true });
  // the message of the last entry does not cover the buttons of the next one
  await p.locator('.node.line').first().click(); await p.waitForTimeout(400);
  const [message, sheet] = [await p.locator('#toast.show').boundingBox(), await p.locator('.sheet').boundingBox()];
  check(message && message.y + message.height <= sheet.y, 'the message covers the panel');
  await p.screenshot({ path: 'screenshot_12_message.png' });
  // the calf of another kind does not count as a rate of the common one
  await p.locator('.node.line', { hasText: 'mamut T8' }).click(); await p.locator('.sheet button:text-is("Muerto")').click(); await p.waitForTimeout(300);
  await p.click('nav button[data-tab=route]'); await p.click('text=Ronda de mamuts'); await p.waitForTimeout(300);
  const estimate = await p.locator('#app').textContent();
  check(/1 en 2\.000\): ~[\d.]+ h de caza/.test(estimate), `wrong hours per calf: ${estimate.slice(-200)}`);
  // the route inside a map: from where you are, with nothing logged; then the portal and its clock
  await p.click('.segmented button:text-is("En este mapa")'); await p.waitForSelector('#map canvas');
  check(await p.locator('text=Tocá en el mapa dónde estás parado').count() === 1, 'it does not ask where you are');
  await checkTargets('route inside a map, empty');
  await p.click('.chip:text-is("Mamuts")'); await p.waitForSelector('#map canvas');
  await canvas.tap({ position: { x: box.width * 0.45, y: box.height * 0.6 } });
  await p.waitForFunction(() => /a qué mapa/.test(document.querySelector('#app').textContent), null, { timeout: 20000 });
  const sweep = async () => (await p.locator('#app').textContent());
  check(/del mapa a la vista/.test(await sweep()) && /Seguí las flechas/.test(await sweep()), 'no route to look for the rare mammoths');
  check(await p.locator('.zone:has-text("Razorrock Ravine")').count() === 1, 'it does not suggest the neighbors');
  await p.screenshot({ path: 'screenshot_13_sweep_hunt.png', fullPage: true });
  check(Number((await p.locator('.kpi .v').first().textContent()).replace('′', '')) >= 15, 'it stops looking long before the time is over');
  check(await p.evaluate(() => document.querySelector('#map canvas').getBoundingClientRect().top + scrollY < innerHeight * 0.75), 'the map is too far down');
  const change = () => p.click('.goal .change');
  await change(); await p.click('.chip:text-is("Matar mamuts T8")'); await p.waitForFunction(() => /mamuts T8a?/.test(document.querySelector('.kpis')?.textContent ?? ''), null, { timeout: 20000 });
  await p.waitForFunction(() => /a qué mapa/.test(document.querySelector('#app').textContent), null, { timeout: 20000 });
  check(!/~0 mamuts/.test(await sweep()) && /no tiene lo que buscás/.test(await sweep()), 'it recommends a map without T8 mammoths to kill T8 mammoths');
  await p.click('.chip:text-is("Recursos")'); await p.click('.chip:text-is("solo T8")'); await p.click('.chip:text-is("mineral")'); await p.click('.chip:text-is("10 min")');
  await p.waitForFunction(() => /nodos con carga/.test(document.querySelector('.kpis')?.textContent ?? '') && /a qué mapa/.test(document.querySelector('#app').textContent), null, { timeout: 20000 });
  check(Number((await p.locator('.kpi .v').first().textContent()).replace('′', '')) <= 10, 'the route takes longer than the time given');
  // a group of nodes marked on the in-game minimap: which place, which icon, which tier; then the route goes by
  await change(); await p.click('.sources button'); await p.waitForSelector('.marking');
  await checkTargets('marking a source'); await p.screenshot({ path: 'screenshot_17_marking.png' });
  await canvas.tap({ position: { x: box.width * 0.75, y: box.height * 0.5 } }); await p.waitForSelector('.marking .chip');
  await p.click('.marking .chip:text-is("cuero")'); await checkTargets('choosing the source'); await checkSpanish('choosing the source');
  await p.screenshot({ path: 'screenshot_18_choosing.png' });
  await p.click('.marking .chip:text-is("T8 (mamuts)")');
  await p.waitForFunction(() => document.querySelector('.kpis') && /mamuts T8/.test(document.querySelector('.sources').textContent), null, { timeout: 20000 });
  await p.screenshot({ path: 'screenshot_19_source.png', fullPage: true });
  check(!/no entra lo que marcaste/.test(await sweep()), 'the route does not pass by the marked source');
  check(await p.evaluate(() => JSON.parse(localStorage.getItem(Object.keys(localStorage).find((k) => k.endsWith('sources'))))['Sunfang Dawn'].length) === 1, 'the source was not saved');
  await p.click('.sources button:text-is("Quitar")'); await p.waitForFunction(() => document.querySelector('.kpis'), null, { timeout: 20000 });
  check(await p.locator('.sources .row').count() === 0, 'the source cannot be taken out');
  await change();
  // the end of the route can be the portal without having marked it before
  const ending = p.locator('.field select');
  await ending.selectOption('portal');
  await p.waitForFunction(() => /Tu portal está en Sunfang Dawn/.test(document.querySelector('#app').textContent) && document.querySelector('.kpis'), null, { timeout: 20000 });
  check(await ending.evaluate((e) => e.selectedOptions[0].textContent) === 'en el portal', 'choosing the portal as the end does not stay chosen');
  check(await ending.locator('option[value=portal]').count() === 0, 'it offers to mark a portal that is already marked');
  check(/Si salís ahora, estás en el portal a las \d\d:\d\d/.test(await sweep()), 'it does not say when you are back at the portal');
  // staying for a short while is fine: the 90 minutes are only the limit
  if (!await p.locator('.goal[open]').count()) await change();
  // a better tool empties nodes faster, so more fit in the same time; one two tiers below cannot
  const nodesFound = async () => parseInt((await p.locator('.kpi .v').nth(2).textContent()).replace('~', ''));
  const waitRoute = () => p.waitForFunction(() => document.querySelector('.kpis') || /Con esa herramienta no se puede/.test(document.querySelector('#map').textContent), null, { timeout: 20000 });
  await p.click('.chip:text-is("herramienta T6")'); await waitRoute();
  check(/Con esa herramienta no se puede/.test(await sweep()), 'it plans a route that the tool cannot do');
  await p.click('.chip:text-is("herramienta T7")'); await waitRoute(); const slow = await nodesFound();
  await p.click('.chip:text-is("del tier del nodo")'); await waitRoute(); check(await nodesFound() >= slow, 'a worse tool finds more');
  await p.click('.chip:text-is("5 min")'); await p.waitForFunction(() => parseInt(document.querySelector('.kpis .v')?.textContent) <= 5, null, { timeout: 20000 });
  await checkTargets('a short route'); await p.screenshot({ path: 'screenshot_16_portal_end.png', fullPage: true });
  await p.click('.chip:text-is("10 min")'); await p.waitForFunction(() => parseInt(document.querySelector('.kpis .v')?.textContent) > 5, null, { timeout: 20000 });
  await p.click('text=Ya volví / se cerró'); await p.waitForFunction(() => document.querySelector('.kpis'), null, { timeout: 20000 });
  await ending.selectOption(''); await p.waitForFunction(() => document.querySelector('.kpis'), null, { timeout: 20000 });
  await p.click('button:text-is("Sí, caí donde marqué")');
  check(/Tu portal está en Sunfang Dawn/.test(await sweep()) && /Como muy tarde, empezá a volver a las \d\d:\d\d/.test(await sweep()), 'the portal does not say when to go back');
  await p.waitForFunction(() => /a qué mapa/.test(document.querySelector('#app').textContent), null, { timeout: 20000 });
  await checkSpanish('route inside a map'); await checkTargets('route inside a map');
  await p.screenshot({ path: 'screenshot_14_sweep.png', fullPage: true });
  await p.locator('.field select').selectOption('start'); await change();
  await p.waitForFunction(() => document.querySelector('.kpis'), null, { timeout: 20000 });
  // moving to the next map keeps the portal, and starts at the door you came in
  await p.waitForFunction(() => /a qué mapa/.test(document.querySelector('#app').textContent), null, { timeout: 20000 });
  await p.click('button[aria-label="Ya estoy en Sunfang Approach"]');
  await p.waitForFunction(() => document.querySelector('.kpis') && /Sunfang Approach → Sunfang Dawn/.test(document.querySelector('#app').textContent), null, { timeout: 20000 });
  await p.screenshot({ path: 'screenshot_15_next.png', fullPage: true });
  await p.clock.runFor(80 * 60000);
  if (!await p.locator('.goal[open]').count()) await change();
  await p.click('.chip:text-is("20 min")'); await p.waitForTimeout(500);
  check(/Lo acorté|volvé al portal|Volvé ya/.test(await sweep()), 'it does not shorten the route when the portal is closing');
  await p.click('text=Ya volví / se cerró');
  await p.click('nav button[data-tab=nodes]'); await find('Sunfang Dawn');
  // a T6 red steppe only has the Aspect, so there is nothing to choose
  await p.click('nav button[data-tab=nodes]'); await find('Roastcorpse Steppe');
  await p.click('nav button[data-tab=mammoths]'); await p.waitForSelector('#map canvas');
  await canvas.tap({ position: { x: box.width * 0.5, y: box.height * 0.5 } }); await p.waitForTimeout(100);
  check((await p.locator('.sheet').textContent()).startsWith('Aspecto T6 (1 espada)'), 'the only mammoth of the map was not picked');
  check((await p.locator('.odds').allTextContents()).filter((o) => /no sale acá/.test(o)).length === 3, 'it gives odds of mammoths that do not spawn there');
  await p.screenshot({ path: 'screenshot_11_t6.png', fullPage: true });
  if (errors.length) { console.error(errors); process.exitCode = 1; }
  console.log(JSON.stringify({ before, toast, mammothNodes, toast2, kpi, circuit, steps, rows, toast3, session, session2, errors }, null, 1));
  await b.close();
})();
