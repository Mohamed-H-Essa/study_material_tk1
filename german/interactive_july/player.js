/* player.js — the step-by-step lesson player ("app mode").
 *
 * Turns the lesson page you are on into a sequence of full-screen steps, one thing per screen:
 * warm-up questions, each sentence from the video, each tip, each quiz question, each flashcard
 * and the check-off — with transitions, a progress bar, streaks, section milestones and a
 * finish screen. The whole-page view underneath is untouched and always one tap away.
 *
 * READ-ONLY over the page: it CLONES content and never moves or edits the original DOM, so the
 * engine's widgets keep working exactly as before. The only writes go through Engine.player:
 *   - flashcard ratings → Engine.player.rate()    (same `de.<slug>.anki` map the deck uses)
 *   - passing the check-off → Engine.player.markDone()  (same `de.<slug>.done` flag)
 *   - where you are → Engine.player.savePos()     (`de.<slug>.pos`, synced across devices)
 * Reopening a lesson goes straight back to the exact screen: see "2b. resume".
 *
 * Loaded after _engine.js on lesson pages. Opens by default unless Settings says "Whole page"
 * (ui.lessonmode = 'page') or the URL has #page. Never starts under jsdom (the test suites).
 */
(function () {
  'use strict';
  var E = typeof Engine !== 'undefined' ? Engine : null;   // `const Engine` is a global binding, not a window property
  if (!E || !E.player || !window.PAGE) return;
  if (/jsdom/i.test(navigator.userAgent || '')) return;

  var EP = E.player;
  var P = window.PAGE;
  var UI = window.AppUI || { sound: function () {}, pref: function (k, d) { return d; }, setPref: function () {} };
  var snd = function (n) { try { UI.sound(n); } catch (e) {} };
  var reduced = function () { try { return matchMedia('(prefers-reduced-motion: reduce)').matches; } catch (e) { return false; } };

  function el(t, cls, html) { var e = document.createElement(t); if (cls) e.className = cls; if (html != null) e.innerHTML = html; return e; }
  function txt(n) { return (n && n.textContent || '').replace(/\s+/g, ' ').trim(); }
  function stripTags(s) { return String(s).replace(/<[^>]+>/g, ''); }
  function shuffle(a) { return EP.shuffle(a); }
  var arr = function (x) { return Array.isArray(x) ? x : [x]; };
  var same = function (a, b) { return EP.norm(stripTags(a)) === EP.norm(stripTags(b)); };

  /* ================= 1. read the lesson into sections ================= */
  var wrap = document.querySelector('.wrap');
  if (!wrap) return;
  var h1 = wrap.querySelector('h1');
  var lessonTitle = h1 ? h1.innerHTML : document.title;
  var lead = wrap.querySelector('.lead');
  var video = wrap.querySelector('a.videowrap');
  var videoHref = video ? video.getAttribute('href') : '';
  var thumb = video && video.querySelector('img') ? video.querySelector('img').getAttribute('src') : '';
  var nextLink = (function () {
    var navs = wrap.querySelectorAll('.topnav'); var last = navs[navs.length - 1];
    if (!last) return null;
    var as = last.querySelectorAll('a'); var a = as[as.length - 1];
    return a && /→/.test(a.textContent) && !/index\.html/.test(a.getAttribute('href')) ? a.getAttribute('href') : null;
  })();
  var trainerById = {};
  (P.trainers || []).forEach(function (t) { trainerById[t.id] = t; });

  var sections = [];   // {title, icon, kind, steps:[...]}
  function addSection(title, icon, kind, steps) { if (steps.length) sections.push({ title: title, icon: icon, kind: kind, steps: steps }); }

  // Every step gets a stable id: its place in the lesson BEFORE any shuffling or sorting. Saved
  // positions refer to these ids, so "that word" is still that word after a reshuffle.
  var uid = 0;
  function mk(step) { step.id = uid++; return step; }

  function sentenceStep(s) {
    var de = s.querySelector('.de'), en = s.querySelector('.en'), gl = s.querySelector('.gl');
    var deHtml = de ? de.innerHTML.replace(/<button[^>]*class="say"[\s\S]*?<\/button>/, '') : '';
    return mk({ t: 'sent', de: deHtml, en: en ? en.innerHTML : '', gl: gl ? [].map.call(gl.querySelectorAll('span'), function (x) { return x.innerHTML; }) : [] });
  }
  function vocabSteps(table) {
    var rows = [].slice.call(table.querySelectorAll('tr')).filter(function (r) { return r.querySelector('td'); });
    return rows.map(function (r) {
      var art = r.querySelector('.art'), w = r.querySelector('.w'), m = r.querySelector('.m');
      if (!w) { var tds = r.querySelectorAll('td'); return mk({ t: 'read', html: '<table class="vocab">' + r.outerHTML + '</table>' }); }
      return mk({ t: 'word', art: art ? txt(art) : '', w: w.innerHTML, m: m ? m.innerHTML : '' });
    });
  }
  function quizSteps(cfg, mode) {
    var steps = cfg.items.map(function (it) { return mk({ t: 'q', it: it, mode: mode }); });
    return cfg.shuffle !== false ? shuffle(steps) : steps;
  }

  // Walk the page in order: each <h2> opens a section; blocks after it are its content.
  var cur = null;
  function flush() { if (cur) { addSection(cur.title, cur.icon, cur.kind, cur.steps); cur = null; } }
  var kids = [].slice.call(wrap.children);
  var seenH2 = false;
  kids.forEach(function (n) {
    if (n.tagName === 'H2') {
      flush(); seenH2 = true;
      var step = n.querySelector('.step');
      var stepTxt = step ? txt(step) : '';
      var title = n.innerHTML.replace(/<span class="step">[\s\S]*?<\/span>/, '').trim();
      var icon = /revision/i.test(stepTxt) ? '🔁' : /sentence/i.test(stepTxt) ? '💬' : /anki/i.test(stepTxt) ? '🃏' :
                 /train|comprehension|quiz/i.test(stepTxt) ? '🎯' : /word|vocab/i.test(stepTxt) ? '📖' : '💡';
      cur = { title: title || stepTxt, icon: icon, kind: 'learn', steps: [] };
      return;
    }
    if (!seenH2) return;           // intro area (video, h1, lead) is the start screen
    if (n.id === 'checkoff-mount') { flush(); if (P.checkoff) addSection('Check-off', '✅', 'check', quizSteps({ items: P.checkoff.items, shuffle: false }, 'check')); return; }
    if (!cur) return;
    if (n.id && n.id.indexOf('trainer-') === 0) {
      var cfg = trainerById[n.id.slice(8)];
      if (cfg) { cur.kind = cfg.id === 'revision' ? 'warm' : 'quiz'; cur.icon = cfg.id === 'revision' ? '🔁' : '🎯'; cur.steps = cur.steps.concat(quizSteps(cfg, 'quiz')); }
      return;
    }
    if (n.id === 'anki-mount') {
      cur.kind = 'cards'; cur.icon = '🃏';
      var ease = EP.ease();
      var cards = (P.anki || []).map(function (c, i) { return { s: mk({ t: 'card', c: c }), i: i, e: ease[c.f] || 0 }; })
        .sort(function (a, b) { return (a.e - b.e) || (a.i - b.i); });
      cur.steps = cur.steps.concat(cards.map(function (x) { return x.s; }));
      return;
    }
    if (n.classList.contains('sents')) { cur.kind = 'sents'; cur.steps = cur.steps.concat([].map.call(n.querySelectorAll('.sent'), sentenceStep)); return; }
    if (n.tagName === 'TABLE' && n.classList.contains('vocab')) { cur.kind = 'words'; cur.icon = '📖'; cur.steps = cur.steps.concat(vocabSteps(n)); return; }
    if (n.tagName === 'DETAILS' || n.classList.contains('anki-export-mount') || n.classList.contains('topnav')) return;
    if (n.classList.contains('tip') || n.classList.contains('warn') || n.tagName === 'P' || n.tagName === 'TABLE' || n.tagName === 'UL' || n.tagName === 'OL' || n.tagName === 'DIV') {
      if (!txt(n)) return;
      cur.steps.push(mk({ t: 'read', html: n.outerHTML, warn: n.classList.contains('warn') }));
    }
  });
  flush();
  if (!sections.length) return;

  // Flatten into one list of screens, with a milestone after every section.
  var screens = [];
  function rebuild() {
    screens = [];
    sections.forEach(function (sec, si) {
      sec.start = screens.length;
      sec.steps.forEach(function (st) { st.sec = si; screens.push(st); });
      screens.push({ t: 'mile', sec: si });
    });
    screens.push({ t: 'end', sec: sections.length - 1 });
  }
  rebuild();

  /* ================= 2. the shell ================= */
  var root, stage, bar, fill, secLabel, idx = 0, open = false;
  var streak = 0, best = 0, right = 0, total = 0, started = Date.now();
  var retried = {};       // section index -> true once its mistakes were re-queued

  /* ================= 2b. resume =================
     The saved position is the whole run, not just a number: the order the screens were in
     (quizzes shuffle, flashcards re-sort by rating, missed questions are re-queued), where you
     were in it, and what you had answered. So you come back to the same word, and a half-done
     check-off can still be passed. `sig` fingerprints the lesson's content: if the lesson was
     edited since, the details no longer fit, so only the section is restored. */
  var last = -1;          // the screen to resume at; -1 = nothing to resume
  var touched = false;    // any tap/key in the player: from then on a late sync must not move you
  var byId = {};
  sections.forEach(function (sec) { sec.steps.forEach(function (s) { byId[s.id] = s; }); });
  var SIG = (function () {
    var h = 5381;
    Object.keys(byId).forEach(function (id) {      // integer keys: always in ascending order
      var s = byId[id];
      var t = s.t + '|' + stripTags(s.de || s.w || s.html || (s.it ? s.it.q + '|' + (s.it.opts || []).join('|') : s.c.f)).replace(/\s+/g, ' ');
      for (var i = 0; i < t.length; i++) h = (h * 33 ^ t.charCodeAt(i)) >>> 0;
    });
    return h.toString(36);
  })();

  // One short code per screen: 12 = step 12, r12 = its retry, f2:3 = "let's fix those 3" in section 2.
  function code(s) {
    if (s.t === 'mile') return 'm' + s.sec;
    if (s.t === 'fix') return 'f' + s.sec + ':' + s.n;
    if (s.t === 'end') return 'e';
    return (s.retry ? 'r' : '') + s.id;
  }
  function decode(c) {
    var m;
    if (c === 'e') return { t: 'end', sec: sections.length - 1 };
    if ((m = /^m(\d+)$/.exec(c))) return { t: 'mile', sec: +m[1] };
    if ((m = /^f(\d+):(\d+)$/.exec(c))) return { t: 'fix', sec: +m[1], n: +m[2] };
    if ((m = /^r(\d+)$/.exec(c))) { var o = byId[m[1]]; return o && retryOf(o); }
    return byId[c];
  }
  function retryOf(s) { return { t: 'q', it: s.it, mode: 'quiz', retry: true, sec: s.sec, id: s.id }; }

  function savePos() {
    if (idx < 0) return;                          // the start screen is not a place to resume
    if (screens[idx].over) { last = -1; EP.savePos(0); return; }   // finished: next time starts fresh
    last = idx;
    var ans = {};
    screens.forEach(function (s) {
      if (s.state) ans[code(s)] = [s.state.ok ? 1 : 0, s.it.type === 'type' ? s.state.given : s.it.opts.indexOf(s.state.given)];
      else if (s.rated) ans[code(s)] = s.rated;
    });
    EP.savePos({ v: 1, sig: SIG, at: idx, sec: screens[idx].sec, list: screens.map(code).join(' '), ans: ans,
      n: [right, total, best, streak], retried: Object.keys(retried).map(Number), ms: Date.now() - started });
  }

  // Forget this run's answers and start over.
  function reset() {
    Object.keys(byId).forEach(function (id) { var s = byId[id]; delete s.state; delete s.order; delete s.flipped; delete s.rated; });
    sections.forEach(function (sec) { sec.wrong = []; });
    retried = {}; streak = best = right = total = 0; started = Date.now(); last = -1;
    rebuild();
  }

  // Rebuild the saved run. Returns the screen to open, or -1 when there is nothing to resume.
  function restore(p) {
    reset();
    if (!p || p.v !== 1) return -1;
    var list = p.sig === SIG ? String(p.list).split(' ').map(decode) : [];
    if (!list[p.at] || !list.every(Boolean)) return (last = sections[p.sec] ? sections[p.sec].start : -1);
    screens = list;
    sections.forEach(function (sec, si) {
      sec.steps = screens.filter(function (s) { return s.sec === si && s.id != null && !s.retry; });
      sec.start = screens.indexOf(sec.steps[0]);
    });
    screens.forEach(function (s) {
      var a = (p.ans || {})[code(s)];
      if (a == null) return;
      if (s.t === 'card') s.rated = a;
      else if (s.t === 'q') s.state = { ok: !!a[0], given: s.it.type === 'type' ? a[1] : s.it.opts[a[1]] };
    });
    (p.retried || []).forEach(function (si) { retried[si] = true; });
    sections.forEach(function (sec, si) {
      if (!retried[si]) sec.wrong = sec.steps.filter(function (s) { return s.state && !s.state.ok && s.mode !== 'check'; });
    });
    var n = p.n || []; right = n[0] || 0; total = n[1] || 0; best = n[2] || 0; streak = n[3] || 0;
    started = Date.now() - (p.ms || 0);
    return (last = p.at);
  }

  function build() {
    root = el('div', 'pl');
    root.setAttribute('role', 'dialog'); root.setAttribute('aria-label', 'Lesson');
    root.innerHTML =
      '<div class="pl-top">' +
        '<button class="pl-x" aria-label="Close and show the whole page">✕</button>' +
        '<div class="pl-bar"><div class="pl-fill"></div></div>' +
        '<button class="pl-menu" aria-label="Sections">☰</button>' +
      '</div>' +
      '<div class="pl-sec"></div>' +
      '<div class="pl-stage"></div>';
    document.body.appendChild(root);
    ['pointerdown', 'keydown', 'click'].forEach(function (t) { root.addEventListener(t, function () { touched = true; }, true); });
    stage = root.querySelector('.pl-stage');
    fill = root.querySelector('.pl-fill');
    secLabel = root.querySelector('.pl-sec');
    root.querySelector('.pl-x').onclick = function () { snd('tap'); close(); };
    root.querySelector('.pl-menu').onclick = function () { snd('tap'); menu(); };
    // swipe right = back (not while typing or selecting text)
    var sx = 0, sy = 0, on = false;
    stage.addEventListener('touchstart', function (e) { if (e.touches.length === 1) { on = true; sx = e.touches[0].clientX; sy = e.touches[0].clientY; } }, { passive: true });
    stage.addEventListener('touchend', function (e) {
      if (!on) return; on = false;
      var t = e.changedTouches[0], dx = t.clientX - sx, dy = t.clientY - sy;
      var s = getSelection && getSelection(); if (s && !s.isCollapsed && String(s).trim()) return;
      if (dx > 80 && Math.abs(dy) < 50 && sx < innerWidth * 0.6) back();
    }, { passive: true });
    document.addEventListener('keydown', function (e) {
      if (!open) return;
      touched = true;
      if (e.key === 'Escape') { if (document.querySelector('.pl-sheet')) return; close(); }
      if (/^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement && document.activeElement.tagName)) return;
      if (e.key === 'ArrowLeft') back();
      if (e.key === 'Enter' || e.key === 'ArrowRight' || e.key === ' ') { var c = root.querySelector('.pl-go:not([disabled])'); if (c) { e.preventDefault(); c.click(); } }
      if (/^[1-9]$/.test(e.key)) { var o = root.querySelectorAll('.pl-opt:not([disabled])')[+e.key - 1]; if (o) o.click(); }
    });
  }

  function openPlayer(at) {
    if (!root) build();
    open = true;
    document.documentElement.classList.add('pl-open');
    root.hidden = false;
    requestAnimationFrame(function () { root.classList.add('in'); });
    show(at == null ? -1 : at, 0, true);
  }
  function close() {
    open = false;
    root.classList.remove('in');
    document.documentElement.classList.remove('pl-open');
    setTimeout(function () { if (!open) root.hidden = true; }, 220);
    showFab();
  }

  // The classic page gets a floating "▶ Step by step" pill to come back.
  var fab;
  function showFab() {
    if (fab) { fab.hidden = false; return; }
    fab = el('button', 'pl-fab', '▶ Step by step');
    fab.onclick = function () { snd('tap'); fab.hidden = true; openPlayer(idx < 0 && last > 0 ? last : idx); };
    document.body.appendChild(fab);
  }

  /* ================= 3. navigation ================= */
  // `quiet` = opening, not moving: must not save, or merely opening a lesson would overwrite a
  // newer position from another device that is still on its way.
  function show(i, dir, quiet) {
    idx = i;
    var s = i < 0 ? { t: 'start' } : screens[i];
    var pct = i < 0 ? 0 : Math.round(i / (screens.length - 1) * 100);
    fill.style.width = pct + '%';
    var sec = s.sec != null ? sections[s.sec] : null;
    secLabel.innerHTML = sec ? '<span>' + sec.icon + '</span> ' + sec.title : '';
    secLabel.style.visibility = sec && s.t !== 'end' ? 'visible' : 'hidden';
    var scr = el('div', 'pl-scr' + (dir > 0 ? ' fwd' : dir < 0 ? ' bwd' : ''));
    // Send EVERY screen still on stage out (not just the first): fast taps used to leave
    // half-gone screens stacked under the new one.
    [].slice.call(stage.children).forEach(function (old) {
      if (old.classList.contains('out-l') || old.classList.contains('out-r')) { old.remove(); return; }
      old.classList.add(dir < 0 ? 'out-r' : 'out-l');
      setTimeout(function () { if (old.parentNode) old.remove(); }, reduced() ? 0 : 260);
    });
    stage.appendChild(scr);
    RENDER[s.t](scr, s);
    if (!quiet) savePos();        // after rendering: a milestone may just have queued retries
    var first = scr.querySelector('.pl-focus');
    if (first && !('ontouchstart' in window)) setTimeout(function () { first.focus(); }, 280);
  }
  function go(i) { if (i >= screens.length) i = screens.length - 1; snd('next'); show(i, 1); }
  function next() { go(idx + 1); }
  function back() { if (idx <= -1) return; snd('tap'); show(idx - 1, -1); }

  function footer(scr, label, onGo, opts) {
    opts = opts || {};
    var f = el('div', 'pl-foot' + (opts.cls ? ' ' + opts.cls : ''));
    if (idx >= 0 && !opts.noBack) { var b = el('button', 'pl-back', '←'); b.setAttribute('aria-label', 'Previous'); b.onclick = back; f.appendChild(b); }
    var g = el('button', 'pl-go' + (opts.ghost ? ' ghost' : ''), label);
    g.onclick = onGo; if (opts.disabled) g.disabled = true;
    f.appendChild(g);
    scr.appendChild(f);
    return g;
  }
  function speakBtn(text, big) {
    var b = el('button', 'pl-say' + (big ? ' big' : ''), '🔊');
    b.setAttribute('aria-label', 'Hear it');
    b.onclick = function (e) { e.stopPropagation(); b.classList.remove('ping'); void b.offsetWidth; b.classList.add('ping'); EP.speak(text); };
    return b;
  }
  function autoSpeak(text) { if (UI.pref('autospeak', '0') === '1') setTimeout(function () { EP.speak(text); }, 320); }

  /* ================= 4. screens ================= */
  var RENDER = {};

  RENDER.start = function (scr) {
    var saved = last, resume = saved >= 0;
    scr.classList.add('pl-start');
    scr.innerHTML =
      (thumb ? '<a class="pl-thumb" href="' + videoHref + '" target="_blank" rel="noopener"><img src="' + thumb + '" alt=""><span class="pl-play">▶</span><span class="pl-watch">Watch the video</span></a>' : '') +
      '<h1 class="pl-h1">' + lessonTitle + '</h1>' +
      (lead ? '<p class="pl-lead">' + lead.innerHTML + '</p>' : '') +
      (EP.isDone() ? '<div class="pl-donebadge">✓ Done — practise as much as you like</div>' : '') +
      '<div class="pl-path"></div>';
    var path = scr.querySelector('.pl-path');
    sections.forEach(function (sec, si) {
      var row = el('button', 'pl-node' + (resume && screens[saved] && screens[saved].sec === si ? ' here' : '') + (resume && screens[saved] && screens[saved].sec > si ? ' past' : ''));
      row.innerHTML = '<span class="pl-node-i">' + sec.icon + '</span><span class="pl-node-t">' + sec.title + '</span><span class="pl-node-n">' + sec.steps.length + '</span>';
      row.style.animationDelay = (si * 40) + 'ms';
      row.onclick = function () { go(sec.start); };
      path.appendChild(row);
    });
    var f = footer(scr, resume ? 'Continue where I stopped' : 'Start lesson', function () { if (!resume) reset(); go(resume ? saved : 0); }, { noBack: true });
    if (resume) {
      var again = el('button', 'pl-link', 'Start from the beginning');
      again.onclick = function () { reset(); go(0); };
      scr.querySelector('.pl-foot').insertBefore(again, f);
    }
    var whole = el('button', 'pl-link', 'See the whole page instead');
    whole.onclick = close;
    scr.appendChild(whole);
  };

  RENDER.sent = function (scr, s) {
    var hide = UI.pref('hideEnglish', null);
    var plain = stripTags(s.de).trim();
    scr.innerHTML = '<div class="pl-kicker">Listen &amp; read</div>';
    var card = el('div', 'pl-sentence');
    var de = el('p', 'pl-de', s.de); de.setAttribute('lang', 'de');
    card.appendChild(speakBtn(plain, true));
    card.appendChild(de);
    var en = el('p', 'pl-en' + (hide === '1' ? ' blur' : ''), s.en);
    en.onclick = function () { if (en.classList.contains('blur')) { en.classList.remove('blur'); snd('reveal'); } };
    card.appendChild(en);
    if (s.gl.length) {
      var gl = el('div', 'pl-gl'); gl.setAttribute('lang', 'de');
      s.gl.forEach(function (g, i) { var c = el('span', 'pl-chip', g); c.style.animationDelay = (180 + i * 70) + 'ms'; gl.appendChild(c); });
      card.appendChild(gl);
    }
    scr.appendChild(card);
    if (hide === '1') scr.appendChild(el('div', 'pl-hint', 'Tap the blurred line to see the English'));
    footer(scr, 'Continue', next);
    autoSpeak(plain);
  };

  var ARTCLS = { der: 'm', die: 'f', das: 'n' };
  RENDER.word = function (scr, s) {
    var plain = (s.art ? s.art + ' ' : '') + stripTags(s.w).split('·')[0].trim();
    scr.innerHTML = '<div class="pl-kicker">New word</div>';
    var card = el('div', 'pl-word');
    if (s.art) card.appendChild(el('div', 'pl-art ' + (ARTCLS[s.art.toLowerCase()] || ''), s.art));
    var parts = s.w.split(/\s*·\s*/);
    var w = el('div', 'pl-w', parts[0]); w.setAttribute('lang', 'de'); card.appendChild(w);
    if (parts.length > 1) { var pl = el('div', 'pl-plural', 'plural: ' + parts.slice(1).join(' · ')); pl.setAttribute('lang', 'de'); card.appendChild(pl); }
    card.appendChild(el('div', 'pl-m', s.m));
    card.appendChild(speakBtn(plain, true));
    scr.appendChild(card);
    footer(scr, 'Continue', next);
    autoSpeak(plain);
  };

  RENDER.read = function (scr, s) {
    scr.innerHTML = '<div class="pl-kicker">' + (s.warn ? '⚠️ Watch out' : '💡 Good to know') + '</div>';
    var c = el('div', 'pl-read' + (s.warn ? ' warn' : ''), s.html);
    scr.appendChild(c);
    footer(scr, 'Got it', next);
  };

  /* --- questions --- */
  RENDER.q = function (scr, s) {
    var it = s.it;
    scr.innerHTML = '<div class="pl-kicker">' + (s.retry ? '🔁 One more try' : s.mode === 'check' ? '✅ Check-off' : it.type === 'type' ? 'Type the answer' : 'Choose the answer') + '</div>';
    var q = el('div', 'pl-q', it.q); scr.appendChild(q);
    if (it.sub) scr.appendChild(el('div', 'pl-qsub', it.sub));
    var answered = s.state;
    var go;
    function verdict(ok, given) {
      if (!s.state) {
        s.state = { ok: ok, given: given };
        total++; if (ok) { right++; streak++; best = Math.max(best, streak); } else streak = 0;
        if (s.mode !== 'check' && !ok && !s.retry) { (sections[s.sec].wrong = sections[s.sec].wrong || []).push(s); }
        savePos();
        snd(ok ? 'correct' : 'wrong');
        if (ok && (streak === 3 || streak === 5 || streak % 10 === 0)) setTimeout(function () { toast('🔥 ' + streak + ' in a row!'); snd('combo'); }, 380);
      }
      sheet(ok, it);
    }
    function sheet(ok, it) {
      var sh = el('div', 'pl-fb ' + (ok ? 'ok' : 'no'));
      var correct = arr(it.answer)[0];
      sh.innerHTML = '<div class="pl-fb-h">' + (ok ? pick(['Richtig!', 'Super!', 'Genau!', 'Sehr gut!', 'Perfekt!']) : 'Nicht ganz') + '</div>' +
        (!ok ? '<div class="pl-fb-a">Answer: <b lang="de">' + correct + '</b></div>' : '') +
        (it.why ? '<div class="pl-fb-w">' + it.why + '</div>' : '');
      scr.appendChild(sh);
      requestAnimationFrame(function () { sh.classList.add('in'); });
      go.disabled = false; go.textContent = 'Continue';
      go.classList.toggle('bad', !ok);
      go.classList.add('pl-focus');
      if (!('ontouchstart' in window)) setTimeout(function () { go.focus(); }, 50);
    }
    if (it.type === 'type') {
      var row = el('div', 'pl-typed');
      var inp = el('input'); inp.setAttribute('lang', 'de'); inp.setAttribute('autocomplete', 'off'); inp.setAttribute('autocapitalize', 'off'); inp.setAttribute('autocorrect', 'off'); inp.setAttribute('spellcheck', 'false');
      inp.placeholder = 'Type in German…'; inp.className = 'pl-focus';
      row.appendChild(inp); scr.appendChild(row);
      // umlaut helper keys — no German keyboard needed
      var keys = el('div', 'pl-keys');
      ['ä', 'ö', 'ü', 'ß'].forEach(function (k) { var b = el('button', null, k); b.onmousedown = function (e) { e.preventDefault(); }; b.onclick = function () { var p = inp.selectionStart || inp.value.length; inp.value = inp.value.slice(0, p) + k + inp.value.slice(p); inp.focus(); inp.setSelectionRange(p + 1, p + 1); snd('select'); }; keys.appendChild(b); });
      scr.appendChild(keys);
      var check = function () { if (s.state) return next(); if (!inp.value.trim()) return; var ok = arr(it.answer).some(function (a) { return EP.norm(a) === EP.norm(inp.value); }); inp.disabled = true; inp.classList.add(ok ? 'right' : 'wrong'); keys.remove(); verdict(ok, inp.value); };
      inp.addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); check(); } });
      go = footer(scr, 'Check', check);
      if (answered) { inp.value = answered.given; inp.disabled = true; inp.classList.add(answered.ok ? 'right' : 'wrong'); keys.remove(); sheet(answered.ok, it); go.onclick = next; }
      else { go.onclick = check; }
    } else {
      var opts = el('div', 'pl-opts' + (it.opts.length <= 2 && it.opts.every(function (o) { return stripTags(o).length < 18; }) ? ' two' : ''));
      var order = s.order || (s.order = it.shuffle === false ? it.opts.slice() : shuffle(it.opts));
      order.forEach(function (o, i) {
        var b = el('button', 'pl-opt'); b.setAttribute('lang', 'de');
        b.innerHTML = '<span class="pl-k">' + (i + 1) + '</span><span>' + o + '</span>';
        b.style.animationDelay = (i * 50) + 'ms';
        b.onclick = function () {
          if (s.state) return;
          snd('select');
          var ok = arr(it.answer).some(function (a) { return same(a, o); });
          mark(ok, b);
          verdict(ok, o);
        };
        opts.appendChild(b);
      });
      scr.appendChild(opts);
      go = footer(scr, 'Choose an answer', function () { if (s.state) next(); }, { disabled: true });
      function mark(ok, b) {
        [].forEach.call(opts.children, function (c) {
          c.disabled = true;
          var val = c.lastChild.innerHTML;
          if (arr(it.answer).some(function (a) { return same(a, val); })) c.classList.add('right');
        });
        if (!ok) b.classList.add('wrong'); else b.classList.add('chosen');
      }
      if (answered) {
        var chosen = [].filter.call(opts.children, function (c) { return same(c.lastChild.innerHTML, answered.given); })[0];
        mark(answered.ok, chosen || opts.firstChild); sheet(answered.ok, it);
      }
    }
  };

  /* --- flashcards --- */
  RENDER.card = function (scr, s) {
    var c = s.c;
    scr.innerHTML = '<div class="pl-kicker">Flashcard · tap to flip</div>';
    var flip = el('div', 'pl-flip' + (s.flipped ? ' on' : ''));
    var gloss = EP.gloss(c);
    flip.innerHTML =
      '<div class="pl-face front"><div class="pl-cf' + (c.w ? ' sentence' : '') + '" lang="de">' + c.f + '</div><div class="pl-tap">tap to flip</div></div>' +
      '<div class="pl-face back"><div class="pl-cf small' + (c.w ? ' sentence' : '') + '" lang="de">' + c.f + '</div><div class="pl-cb" lang="de">' + c.b + '</div>' +
      (gloss ? '<div class="pl-cg" lang="de">' + gloss + '</div>' : '') + (c.ex ? '<div class="pl-cx" lang="de">' + c.ex + '</div>' : '') + '</div>';
    flip.onclick = function () {
      var sel = getSelection && getSelection(); if (sel && !sel.isCollapsed && String(sel).trim()) return;
      s.flipped = !s.flipped; flip.classList.toggle('on', s.flipped); snd('reveal'); rate.classList.toggle('in', s.flipped);
    };
    scr.appendChild(flip);
    var rate = el('div', 'pl-rate' + (s.flipped ? ' in' : ''));
    [['Again', 1, 'again'], ['Hard', 2, 'hard'], ['Good', 3, 'good']].forEach(function (r) {
      var b = el('button', r[2] + (s.rated === r[1] ? ' on' : ''), r[0]);
      b.onclick = function () { s.rated = r[1]; EP.rate(c.f, r[1]); snd(r[1] === 1 ? 'soft' : 'correct'); next(); };
      rate.appendChild(b);
    });
    scr.appendChild(rate);
    footer(scr, 'Skip', next, { ghost: true });
    var plain = stripTags(c.f);
    scr.insertBefore(speakBtn(plain), flip);
  };

  /* --- milestones --- */
  var CHEERS = ['Schön!', 'Weiter so!', 'Klasse!', 'Stark!', 'Toll gemacht!'];
  function pick(a) { return a[Math.floor(Math.random() * a.length)]; }
  RENDER.mile = function (scr, s) {
    var sec = sections[s.sec];
    // Mistakes from this section come back once before you move on (Duolingo-style).
    if (sec.wrong && sec.wrong.length && !retried[s.sec]) {
      retried[s.sec] = true;
      var extra = sec.wrong.map(retryOf);
      sec.wrong = [];
      screens.splice.apply(screens, [idx, 0, { t: 'fix', sec: s.sec, n: extra.length }].concat(extra));
      sections.forEach(function (x, i) { if (i > s.sec) x.start += extra.length + 1; });
      return RENDER.fix(scr, screens[idx]);
    }
    if (sec.kind === 'check') return RENDER.checkResult(scr, s);
    var left = sections.length - 1 - s.sec;
    var pct = Math.round((s.sec + 1) / sections.length * 100);
    scr.classList.add('pl-mile');
    scr.innerHTML =
      '<div class="pl-ring" style="--p:' + pct + '"><svg viewBox="0 0 120 120"><circle cx="60" cy="60" r="52" class="bg"/><circle cx="60" cy="60" r="52" class="fg"/></svg><b>' + sec.icon + '</b></div>' +
      '<div class="pl-mile-h">' + pick(CHEERS) + '</div>' +
      '<div class="pl-mile-s">' + sec.title + ' — done</div>' +
      '<div class="pl-mile-p">' + (left === 0 ? 'That was the last part!' : left === 1 ? 'Almost there — one part left 💪' : pct >= 70 ? 'Almost there — ' + left + ' parts left' : pct + '% of the lesson done') + '</div>' +
      (total ? '<div class="pl-stats"><span>🎯 ' + Math.round(right / total * 100) + '%</span><span>🔥 best ' + best + '</span></div>' : '');
    snd('section');
    burst(scr.querySelector('.pl-ring'), 26);
    footer(scr, left ? 'Next part' : 'Finish', next);
  };
  RENDER.fix = function (scr, s) {
    scr.classList.add('pl-mile');
    scr.innerHTML = '<div class="pl-big">🔁</div><div class="pl-mile-h">Let\'s fix ' + (s.n === 1 ? 'that one' : 'those ' + s.n) + '</div><div class="pl-mile-s">The ones you missed come back once — that\'s how they stick.</div>';
    footer(scr, 'Go', next);
  };

  /* --- the check-off result: pass marks the lesson done (same flag as the page's check-off) --- */
  RENDER.checkResult = function (scr, s) {
    var sec = sections[s.sec];
    var qs = sec.steps.filter(function (x) { return x.t === 'q'; });
    var ok = qs.filter(function (x) { return x.state && x.state.ok; }).length;
    var need = Math.ceil((P.checkoff.pass || 0.8) * qs.length);
    var all = qs.every(function (x) { return x.state; });
    scr.classList.add('pl-mile');
    if (all && ok >= need) {
      s.over = true;
      var first = !EP.isDone();
      if (first) EP.markDone();
      scr.innerHTML = '<div class="pl-big trophy">🏆</div><div class="pl-mile-h">' + (first ? 'Lesson done!' : 'Passed again!') + '</div>' +
        '<div class="pl-mile-s">' + ok + ' / ' + qs.length + ' on the check-off' + (first ? ' — it shows ✓ on the hub now.' : '') + '</div>';
      if (first) EP.celebrate(); else snd('section');
      burst(scr.querySelector('.pl-big'), 40);
      footer(scr, 'Continue', next);
    } else {
      scr.innerHTML = '<div class="pl-big">💪</div><div class="pl-mile-h">So close</div>' +
        '<div class="pl-mile-s">' + ok + ' / ' + qs.length + ' — you need ' + need + ' to pass.' + (all ? '' : ' Some questions were skipped.') + '</div>';
      footer(scr, 'Try the check-off again', function () {
        sec.steps.forEach(function (x) { delete x.state; delete x.order; });
        rebuild(); go(sec.start);
      });
    }
  };

  RENDER.end = function (scr, s) {
    s.over = true;
    var mins = Math.max(1, Math.round((Date.now() - started) / 60000));
    scr.classList.add('pl-mile', 'pl-end');
    scr.innerHTML = '<div class="pl-big star">🌟</div><div class="pl-mile-h">Lesson complete</div>' +
      '<div class="pl-tiles">' +
        '<div><b>' + (total ? Math.round(right / total * 100) + '%' : '—') + '</b><span>accuracy</span></div>' +
        '<div><b>' + best + '</b><span>best streak</span></div>' +
        '<div><b>' + mins + ' min</b><span>time</span></div>' +
      '</div>';
    snd('section');
    burst(scr.querySelector('.pl-big'), 36);
    var f = footer(scr, nextLink ? 'Next lesson →' : 'Back to the hub', function () { location.href = nextLink || 'index.html'; }, { noBack: true });
    var hub = el('button', 'pl-link', 'Back to the hub'); hub.onclick = function () { location.href = 'index.html'; };
    if (nextLink) scr.appendChild(hub);
  };

  /* ================= 5. sections menu, toasts, bursts ================= */
  function menu() {
    var back = el('div', 'pl-sheet-back');
    var sh = el('div', 'pl-sheet');
    sh.innerHTML = '<div class="pl-sheet-h"><b>Jump to</b><button class="pl-x2" aria-label="Close">✕</button></div>';
    var start = el('button', 'pl-node', '<span class="pl-node-i">🏁</span><span class="pl-node-t">Start screen</span>');
    start.onclick = function () { shut(); snd('tap'); show(-1, -1); };
    sh.appendChild(start);
    var curSec = idx >= 0 && screens[idx] ? screens[idx].sec : -1;
    sections.forEach(function (sec, si) {
      var b = el('button', 'pl-node' + (si === curSec ? ' here' : ''), '<span class="pl-node-i">' + sec.icon + '</span><span class="pl-node-t">' + sec.title + '</span><span class="pl-node-n">' + sec.steps.length + '</span>');
      b.onclick = function () { shut(); go(sec.start); };
      sh.appendChild(b);
    });
    var whole = el('button', 'pl-link', 'See the whole page');
    whole.onclick = function () { shut(); close(); };
    sh.appendChild(whole);
    if (window.AppUI && AppUI.openSettings) { var st = el('button', 'pl-link', '⚙ Settings'); st.onclick = function () { shut(); AppUI.openSettings(); }; sh.appendChild(st); }
    back.appendChild(sh);
    root.appendChild(back);
    requestAnimationFrame(function () { back.classList.add('in'); });
    function shut() { back.classList.remove('in'); setTimeout(function () { back.remove(); }, 200); }
    back.onclick = function (e) { if (e.target === back) shut(); };
    sh.querySelector('.pl-x2').onclick = shut;
  }
  function toast(t) {
    var x = el('div', 'pl-toast', t);
    root.appendChild(x);
    setTimeout(function () { x.classList.add('out'); setTimeout(function () { x.remove(); }, 400); }, 1500);
  }
  // a small burst of coloured bits from an element — CSS only, self-removing
  function burst(from, n) {
    if (reduced() || !from) return;
    var r = from.getBoundingClientRect(), cx = r.left + r.width / 2, cy = r.top + r.height / 2;
    var C = ['#4ade80', '#7ec8e3', '#fcd34d', '#a06cff', '#ff7a8a', '#ffffff'];
    for (var i = 0; i < n; i++) {
      var b = el('i', 'pl-bit');
      var a = Math.random() * Math.PI * 2, d = 70 + Math.random() * 110;
      b.style.left = cx + 'px'; b.style.top = cy + 'px'; b.style.background = C[i % C.length];
      b.style.setProperty('--dx', Math.cos(a) * d + 'px'); b.style.setProperty('--dy', Math.sin(a) * d + 'px');
      b.style.setProperty('--r', (Math.random() * 540 - 270) + 'deg');
      b.style.animationDelay = (Math.random() * 80) + 'ms';
      root.appendChild(b);
      (function (b) { setTimeout(function () { b.remove(); }, 1200); })(b);
    }
  }

  /* ================= 6. start ================= */
  var wantPage = /#page$/.test(location.hash) || UI.pref('lessonmode', 'step') === 'page';
  function resumeAt() { return last > 0 ? last : -1; }
  function openSaved() {
    openPlayer(resumeAt());
    if (resumeAt() > 0) toast('Picked up where you left off');
  }
  // Open at once from what this device knows; if the first sync then brings a newer position
  // (you were on another device), move there, unless you have already started tapping.
  var bootPos = JSON.stringify(EP.pos());
  restore(EP.pos());
  if (wantPage) { showFab(); keepScroll(); } else openSaved();
  if (window.Sync && Sync.ready) Sync.ready(function () {
    if (touched || JSON.stringify(EP.pos()) === bootPos) return;
    restore(EP.pos());
    if (open) openSaved(); else idx = -1;
  });

  // Whole-page view: come back to the same paragraph. Per device (`ui.*`): layouts differ.
  function keepScroll() {
    var K = 'scroll.' + EP.slug(), moved = false, timer;
    ['touchstart', 'wheel', 'keydown', 'mousedown'].forEach(function (t) { addEventListener(t, function () { moved = true; }, { passive: true, once: true }); });
    function watch() {
      addEventListener('scroll', function () {
        clearTimeout(timer);
        timer = setTimeout(function () {
          if (open) return;
          for (var i = 0; i < kids.length; i++) {
            if (kids[i].classList.contains('topnav')) continue;      // sticky: always on top
            var r = kids[i].getBoundingClientRect();
            if (r.height && r.bottom > 0) { UI.setPref(K, scrollY < 40 ? '' : i + ':' + Math.round(r.top)); return; }
          }
        }, 200);
      }, { passive: true });
    }
    function put() {
      var m = /^(\d+):(-?\d+)$/.exec(UI.pref(K, ''));
      if (m && kids[m[1]] && !moved) scrollTo(0, scrollY + kids[m[1]].getBoundingClientRect().top - m[2]);
      watch();
    }
    var later = function () { requestAnimationFrame(put); };   // after the engine has filled the page
    if (window.Sync && Sync.ready) Sync.ready(later); else later();
  }
})();
