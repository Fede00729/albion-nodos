// End-to-end test of the page in demo mode, on an emulated phone (Playwright).
// Usage: (cd web && python -m http.server 8765) in another terminal, then: node scripts/test_page.js
// Requires: npm i -D playwright && npx playwright install chromium
// (or, to use the Chrome you already have: CHANNEL=chrome node scripts/test_page.js)
const { chromium, devices } = require('playwright');

// Stored values are in English; if one of these shows up, a Spanish label is missing.
const STORED = /\b(wood|stone|ore|fiber|hide|mammoth|blue|yellow|red|black|full|empty|harvested|killed|alive|absent|route|free|watch|hunt|gathering|now|undefined)\b|_(route|free)/i;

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
  await p.clock.install(); // to move the clock forward and test the once-a-minute redraw
  p.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
  p.on('pageerror', e => errors.push(String(e)));
  await p.goto('http://localhost:8765/index.html?demo');
  await p.waitForSelector('.node', { timeout: 10000 });
  await checkSpanish('nodes');
  await p.screenshot({ path: 'screenshot_1_nodes.png' });
  const before = await p.locator('.node').first().locator('.p').textContent();
  await p.locator('.node').first().locator('button', { hasText: '.2' }).click();
  await p.waitForTimeout(300);
  const toast = await p.locator('#toast').textContent();
  // mammoths
  await p.click('nav button[data-tab=mammoths]');
  await p.locator('.chip').first().click();
  await p.waitForTimeout(200);
  await checkSpanish('mammoths');
  const mammothNodes = await p.locator('.node').count();
  await p.screenshot({ path: 'screenshot_2_mammoths.png', fullPage: true });
  if (mammothNodes) { await p.locator('.node').first().locator('button', { hasText: 'Muerto + CRÍA' }).click(); await p.waitForTimeout(300); }
  const toast2 = await p.locator('#toast').textContent();
  const kpi = await p.locator('.kpi .v').allTextContents();
  // hunt route
  await p.click('nav button[data-tab=route]');
  await p.waitForTimeout(500);
  await checkSpanish('circuit');
  await p.screenshot({ path: 'screenshot_3_circuit.png', fullPage: true });
  const circuit = await p.locator('.kpi .v').allTextContents();
  await p.click('text=Ruta de recolección');
  await p.waitForTimeout(500);
  await checkSpanish('route');
  const steps = await p.locator('ol.route li').count();
  await p.screenshot({ path: 'screenshot_4_route.png', fullPage: true });
  // data + session
  await p.click('nav button[data-tab=data]');
  await p.waitForTimeout(200);
  await checkSpanish('data');
  await p.screenshot({ path: 'screenshot_5_data.png', fullPage: true });
  const rows = await p.locator('table tr').count();
  await p.click('text=Deshacer mi última'); await p.waitForTimeout(300);
  const toast3 = await p.locator('#toast').textContent();
  await p.click('#btn-session'); await checkSpanish('start session');
  await p.click('text=Sortear caza'); await p.waitForTimeout(400);
  const session = await p.locator('#btn-session').textContent();
  await checkSpanish('session started');
  // the automatic redraw does not wipe what you are doing
  await p.click('nav button[data-tab=data]');
  const zone = p.locator('input[placeholder="nombre de la zona"]');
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
  await p.locator('.node').first().locator('button', { hasText: 'vacío' }).click(); await p.waitForTimeout(300);
  check(await ago.inputValue() === '0', '"hace 15 min" stayed on after logging');
  const delay = await p.evaluate(() => { const o = JSON.parse(localStorage.getItem('albion-nodos-demo-v2')).obs.at(-1); return (Date.now() - Date.parse(o.ts)) / 60000; });
  check(Math.abs(delay - 15) < 1, `the entry should be from 15 min ago and it is from ${delay}`);
  // persistence after reloading
  await p.reload(); await p.waitForTimeout(800);
  const session2 = await p.locator('#btn-session').textContent();
  check(session2.startsWith('● caza'), 'the open session was lost after reloading');
  // closing the session
  await p.click('#btn-session'); await p.click('button:text-is("Terminar")'); await p.waitForTimeout(300);
  check(await p.locator('#btn-session').textContent() === 'Empezar sesión', 'the session did not close');
  if (errors.length) { console.error(errors); process.exitCode = 1; }
  console.log(JSON.stringify({ before, toast, mammothNodes, toast2, kpi, circuit, steps, rows, toast3, session, session2, errors }, null, 1));
  await b.close();
})();
