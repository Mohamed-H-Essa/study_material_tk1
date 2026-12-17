/* Playwright regression test: a check-off ✓ must survive going straight back to the hub even
 * when the lesson page's push reaches the server only AFTER the hub's authoritative refresh.
 * (Before the de.__unacked journal in sync.js, the hub overwrote the local ✓ with not-done.)
 * Run: python3 -m http.server 8765 (in this dir), then NODE_PATH=$(npm root -g) node tools/test_done_race_pw.js
 */
const { chromium, devices } = require('playwright');
(async () => {
  const b = await chromium.launch(); const ctx = await b.newContext({ ...devices['iPhone 15'] });
  const state = {}; let seq = 0; const pushes = []; let dropPushes = true;
  await ctx.route(/youtube|ytimg/, r => r.abort());
  await ctx.route(/workers\.dev/, async r => {
    const body = JSON.parse(r.request().postData() || '{}');
    if (body.action === 'push') {
      pushes.push(Object.keys(body.changes));
      if (dropPushes) return r.abort();
      await new Promise(z => setTimeout(z, 2500));   // the push lands AFTER the hub's refresh
      for (const k in body.changes) state[k] = { v: body.changes[k].v, seq: ++seq, kind: body.changes[k].kind };
      return r.fulfill({ contentType: 'application/json', body: JSON.stringify({ ok: true, state: {}, seq }) });
    }
    return r.fulfill({ contentType: 'application/json', body: JSON.stringify({ ok: true, state, seq, admin: true, hidden: [] }) });
  });
  await ctx.addInitScript(() => { localStorage.setItem('de.__user','mohamed'); localStorage.setItem('de.__token','x'); localStorage.setItem('de.__syncurl','https://german-sync.mhosnytech.workers.dev'); });
  const pg = await ctx.newPage(); pg.on('pageerror', e => console.log('ERR', e.message));
  await pg.goto('http://localhost:8765/53_cassette_tapes.html'); await pg.waitForTimeout(800);
  await pg.evaluate(() => Engine.player.markDone());
  await pg.waitForTimeout(300);
  console.log('journal on lesson page:', await pg.evaluate(() => localStorage.getItem('de.__unacked')));
  // straight to the hub, as "Back to the hub" does; the server never got the ✓
  dropPushes = false;
  await pg.goto('http://localhost:8765/index.html'); await pg.waitForTimeout(3500);
  const done = await pg.evaluate(() => { const c = document.querySelector('[data-slug="kassetten"]') || [...document.querySelectorAll('[data-slug]')].find(x=>/kassetten/.test(x.dataset.slug)); return c && (c.className + ' ' + c.dataset.slug); });
  console.log('hub card:', done, '| local:', await pg.evaluate(() => Object.keys(localStorage).filter(k=>/kassetten.*done/.test(k)).map(k=>k+'='+localStorage.getItem(k))));
  console.log('server has:', Object.keys(state), '| journal now:', await pg.evaluate(() => localStorage.getItem('de.__unacked')));
  console.log('pushes:', JSON.stringify(pushes));
  const ok = /\bdone\b/.test(done || '');
  console.log(ok ? 'DONE-RACE TEST PASSED' : 'DONE-RACE TEST FAILED'); if (!ok) process.exitCode = 1;
  await b.close();
})();
