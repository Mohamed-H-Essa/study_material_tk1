/* Playwright test: reopening a lesson returns to the exact screen, on this device and on others.
 * Runs in Chromium and WebKit (Safari/iPhone): the sync hook once silently did nothing in WebKit.
 * Run: python3 -m http.server 8765 (in this dir), then
 *   NODE_PATH=$(npm root -g) node tools/test_resume_pw.js [chromium|webkit]
 * WEBKIT_PATH may point at a WebKit build if Playwright's own is not installed.
 */
const pw = require('playwright'); const fs = require('fs'); const path = require('path');
const BASE = 'http://localhost:8765/';
const LIVE = '.pl-scr:not(.out-l):not(.out-r)';
const only = process.argv[2];
let failed = 0;

async function run(engine) {
  const check = (ok, m) => { if (!ok) failed++; console.log(`${ok ? 'ok  ' : 'FAIL'} [${engine}] ${m}`); };
  const b = await pw[engine].launch(engine === 'webkit' && process.env.WEBKIT_PATH ? { executablePath: process.env.WEBKIT_PATH } : {});
  // One fake server, last write wins for everything (all this test needs).
  const server = () => ({ state: {}, seq: 0, pullDelay: 0 });
  async function device(srv) {
    const c = await b.newContext({ ...pw.devices['iPhone 15'], reducedMotion: 'reduce' });
    await c.route(/youtube|ytimg/, r => r.abort());
    await c.route(/workers\.dev/, async r => {
      const q = JSON.parse(r.request().postData() || '{}');
      if (q.action === 'push') for (const k in q.changes) srv.state[k] = { v: q.changes[k].v, seq: ++srv.seq, kind: q.changes[k].kind };
      else if (srv.pullDelay) await new Promise(z => setTimeout(z, srv.pullDelay));
      const state = Object.fromEntries(Object.entries(srv.state).filter(([, e]) => e.seq > (q.cursor || 0)));
      await r.fulfill({ contentType: 'application/json', body: JSON.stringify({ ok: true, state, seq: srv.seq, admin: true, hidden: [] }) }).catch(() => {});
    });
    await c.addInitScript(() => { localStorage.setItem('de.__user', 'mohamed'); localStorage.setItem('de.__token', 'x'); localStorage.setItem('de.__syncurl', 'https://german-sync.mhosnytech.workers.dev'); });
    const p = await c.newPage();
    p.on('pageerror', e => check(false, 'page error: ' + e.message));
    return p;
  }
  const open = async (p, f) => { await p.goto(BASE + f); await p.waitForSelector(LIVE); await p.waitForTimeout(250); };
  // What identifies the screen: the word/sentence/question/card itself.
  const what = p => p.evaluate(L => { const s = document.querySelector(L); const x = s.querySelector('.pl-mile-s') /* not .pl-mile-h: a random cheer */ || s.querySelector('.pl-word,.pl-de,.pl-q,.pl-cf,.pl-read,.pl-h1'); return x.className.split(' ')[0] + ': ' + x.textContent.trim(); }, LIVE);
  const pos = p => p.evaluate(() => Engine.player.pos());
  const jump = async (p, name) => { await p.click('.pl-menu'); await p.locator('.pl-sheet .pl-node', { hasText: name }).click(); await p.waitForTimeout(350); };
  const go = async p => { await p.locator(LIVE + ' .pl-go').click(); await p.waitForTimeout(320); };
  // Answer the current question from PAGE's own answer key.
  const answer = async (p, right) => {
    await p.evaluate(([L, right]) => {
      const s = document.querySelector(L), qh = s.querySelector('.pl-q').innerHTML, N = Engine.player.norm;
      const probe = h => { const d = document.createElement('div'); d.innerHTML = h; return d.innerHTML; };
      const it = [...PAGE.trainers.flatMap(t => t.items), ...PAGE.checkoff.items].find(i => probe(i.q) === qh);
      const good = [].concat(it.answer).map(N);
      const inp = s.querySelector('input');
      if (inp) { inp.value = right ? [].concat(it.answer)[0] : 'xx'; s.querySelector('.pl-go').click(); }
      else [...s.querySelectorAll('.pl-opt')].find(o => good.includes(N(o.lastChild.textContent)) === right).click();
    }, [LIVE, right]);
    await p.waitForTimeout(150);
  };
  const L = '02_tea_kitchen.html';

  async function sameDevice() {
    const srv = server(), p = await device(srv);
    await open(p, L);
    check(await pos(p) === null, 'opening a new lesson saves nothing');
    await go(p); for (let i = 0; i < 4; i++) await go(p);
    let w = await what(p); await open(p, L);
    check(await what(p) === w, 'word: resumes at ' + w);
    // a shuffled quiz, with one wrong and one right answer behind us
    await jump(p, 'Which article'); while (!await p.locator(LIVE + ' .pl-q').count()) await go(p);
    await answer(p, false); await go(p); await answer(p, true); await go(p);
    w = await what(p); await open(p, L);
    check(await what(p) === w, 'shuffled quiz: resumes at ' + w);
    await answer(p, true); w = await what(p); await open(p, L);
    check(await what(p) === w && await p.locator(LIVE + ' .pl-fb').count() === 1, 'answered but not continued: still answered');
    // the mistake must still come back at the end of the section
    await go(p);
    for (let i = 0; i < 40 && await p.locator(LIVE + ' .pl-q').count(); i++) { await answer(p, true); await go(p); }
    check(/fix that one/.test(await p.locator(LIVE).textContent()), 'a mistake made before the reload is still re-queued');
    await go(p); w = await what(p); await open(p, L);
    check(await what(p) === w && /One more try/.test(await p.locator(LIVE + ' .pl-kicker').textContent()), 'resumes inside the retry');
    // flashcards re-sort by rating
    await p.evaluate(() => { document.querySelector('.pl-menu').click(); });
    const cards = p.locator('.pl-sheet .pl-node', { hasText: '🃏' }).first();
    if (await cards.count()) {
      await cards.click(); await p.waitForTimeout(350);
      if (await p.locator(LIVE + ' .pl-flip').count()) {
        for (const r of ['good', 'again']) { await p.locator(LIVE + ' .pl-flip').click(); await p.waitForTimeout(350); await p.locator(LIVE + ' .pl-rate .' + r).click(); await p.waitForTimeout(350); }
        w = await what(p); await open(p, L);
        check(await what(p) === w, 'flashcards: resumes at ' + w);
      }
    }
    // a half-done check-off can still be passed; passing clears the position
    await jump(p, 'Check-off'); for (let i = 0; i < 3; i++) { await answer(p, true); await go(p); }
    w = await what(p); await open(p, L);
    check(await what(p) === w, 'check-off: resumes at ' + w);
    for (let i = 0; i < 3; i++) { await answer(p, true); await go(p); }
    check(await p.evaluate(() => Engine.player.isDone()), 'check-off passed across a reload marks the lesson done');
    await open(p, L);
    check(/^pl-h1/.test(await what(p)), 'a finished lesson starts from the start screen');
    // start over
    await go(p); await go(p); await open(p, L); await jump(p, 'Start screen');
    check(/Continue where/.test(await p.locator(LIVE + ' .pl-go').textContent()), 'start screen offers Continue');
    await p.getByText('Start from the beginning').click(); await p.waitForTimeout(300);
    check((await pos(p)).at === 0, 'start over goes to the first screen');
    // lesson edited since: fall back to the section
    await p.evaluate(() => { const x = Engine.player.pos(); x.sig = 'old'; x.sec = 1; x.at = 25; Engine.player.savePos(x); });
    await open(p, L);
    const sec = await p.evaluate(() => document.querySelector('.pl-sec').textContent);
    check(/meaning/.test(sec), 'edited lesson: falls back to the start of the section');
  }

  async function otherDevice() {
    const srv = server(), a = await device(srv), z = await device(srv);
    await open(a, L); await go(a); for (let i = 0; i < 5; i++) await go(a);
    await a.waitForTimeout(2300);                       // the debounced push
    check(!!srv.state['de.tea.pos'], 'position reaches the server');
    let w = await what(a);
    await open(z, L); await z.waitForTimeout(300);
    check(await what(z) === w, 'second device opens at ' + w);
    // z moves on; a (holding an older position) reopens on a slow network
    await go(z); await go(z); await z.waitForTimeout(2300); w = await what(z);
    const n = srv.seq; srv.pullDelay = 1200;
    await open(a, L); const before = await what(a); await a.waitForTimeout(1600);
    check(before !== w && await what(a) === w, 'a late sync moves an untouched lesson to the newer spot');
    await a.waitForTimeout(2300);
    check(srv.seq === n, 'opening a lesson never pushes an old position over a newer one');
    // but never yank someone who has started
    await go(z); await z.waitForTimeout(2300);
    await a.goto(BASE + L); await a.waitForSelector(LIVE); await go(a); w = await what(a);
    await a.waitForTimeout(1800);
    check(await what(a) === w, 'a late sync does not move you once you have started');
  }

  async function ratings() {
    const srv = server(), p = await device(srv);
    await open(p, L); await p.waitForTimeout(400);
    await p.evaluate(() => Engine.player.rate(PAGE.anki[0].f, 3)); await p.waitForTimeout(2300);
    check(!!srv.state['de.tea.anki'], 'flashcard ratings reach the server');
    check(await p.evaluate(() => !Object.keys(localStorage).includes('setItem')), 'no junk "setItem" key');
  }

  async function wholePage() {
    const p = await device(server());
    await p.goto(BASE + L + '#page'); await p.waitForTimeout(500);
    await p.evaluate(() => scrollTo(0, 1500)); await p.waitForTimeout(500);
    await p.goto(BASE + 'manifest.webmanifest'); await p.goto(BASE + L + '#page'); await p.waitForTimeout(600);
    const y = await p.evaluate(() => scrollY);
    check(Math.abs(y - 1500) < 60, 'whole-page view returns to the same place (' + Math.round(y) + ')');
  }

  // Every lesson: jump to the middle of the run, reload, and be on the same screen.
  async function sweep() {
    const files = fs.readdirSync(path.join(__dirname, '..')).filter(f => /^\d\d_.*\.html$/.test(f));
    let good = 0; const queue = files.slice();
    await Promise.all([0, 1, 2, 3].map(async () => {
      const p = await device(server());
      for (let f; (f = queue.shift());) {
        await open(p, f);
        const secs = await p.evaluate(() => { document.querySelector('.pl-menu').click(); return document.querySelectorAll('.pl-sheet .pl-node').length; });
        await p.locator('.pl-sheet .pl-node').nth(Math.ceil(secs / 2)).click(); await p.waitForTimeout(300);
        await p.evaluate(L => { const s = document.querySelector(L + ' .pl-skip, ' + L + ' .pl-go'); if (s && !s.disabled) s.click(); }, LIVE);
        await p.waitForTimeout(300);
        const w = await what(p), at = (await pos(p)).at; await open(p, f);
        if (at > 0 && await what(p) === w) good++; else check(false, f + ': expected ' + w + ' got ' + await what(p));
      }
    }));
    check(good === files.length, `all lessons resume: ${good}/${files.length}`);
  }

  const parts = { sameDevice, otherDevice, ratings, wholePage, sweep };
  await Promise.all(Object.entries(parts).map(([n, f]) => f().catch(e => check(false, n + ' crashed: ' + e.message.split('\n').slice(0, 3).join(' ')))));
  await b.close();
}
Promise.all(['chromium', 'webkit'].filter(e => !only || e === only).map(run)).then(() => {
  console.log(failed ? `RESUME TEST FAILED (${failed})` : 'RESUME TEST PASSED'); process.exitCode = failed ? 1 : 0;
}, e => { console.error(e); process.exitCode = 1; });
