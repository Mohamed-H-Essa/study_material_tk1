/* app.js — the "feels like an app" layer: settings (sound, volume, text size) and soft UI sounds.
 *
 * Loaded in every page's <head>, before _engine.js. Defines one global, window.AppUI, which the
 * engine calls through guarded one-liners, so a page without this file behaves exactly as before.
 *
 * Preferences live under `ui.*` in localStorage — deliberately OUTSIDE `de.*`, so they are a
 * per-device choice: never synced, and kept across log-out (Sync.logout only wipes `de.*`).
 * Nothing here reads or writes progress.
 */
(function () {
  'use strict';
  var SIZES = [0.92, 1, 1.12, 1.26];              // text-size steps; 1 = the default
  var SIZE_NAMES = ['Small', 'Default', 'Large', 'Extra large'];

  function get(k, d) { try { var v = localStorage.getItem('ui.' + k); return v == null ? d : v; } catch (e) { return d; } }
  function set(k, v) { try { localStorage.setItem('ui.' + k, String(v)); } catch (e) {} }

  var soundOn = function () { return get('sound', '1') === '1'; };
  var volume = function () { var v = parseFloat(get('vol', '0.6')); return isFinite(v) ? Math.min(1, Math.max(0, v)) : 0.6; };
  var sizeIdx = function () { var i = parseInt(get('textsize', '1'), 10); return SIZES[i] ? i : 1; };

  // Applied immediately (this file runs in <head>), so the page never flashes at the wrong size.
  function applySize() { document.documentElement.style.setProperty('--ts', SIZES[sizeIdx()]); }
  applySize();

  /* ---------- sounds: tiny Web Audio synth, no files ---------- */
  var ac = null;
  function ctx() {
    var AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return null;
    if (!ac) {
      // "ambient": mixes with music you are playing and obeys the iPhone's silent switch.
      try { if (navigator.audioSession) navigator.audioSession.type = 'ambient'; } catch (e) {}
      ac = new AC();
    }
    if (ac.state === 'suspended' && ac.resume) ac.resume();
    return ac;
  }
  // one soft enveloped note
  function note(a, out, type, f, at, len, lvl, f2) {
    var o = a.createOscillator(), g = a.createGain(), t = a.currentTime + 0.005 + at;
    o.type = type; o.frequency.setValueAtTime(f, t);
    if (f2) o.frequency.exponentialRampToValueAtTime(f2, t + len);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(lvl, t + 0.012);
    g.gain.exponentialRampToValueAtTime(0.0001, t + len);
    o.connect(g); g.connect(out); o.start(t); o.stop(t + len + 0.03);
  }
  var SOUNDS = {
    // two bright rising notes — a small "yes"
    correct: function (a, o) { note(a, o, 'sine', 880, 0, 0.16, 0.5); note(a, o, 'sine', 1318.5, 0.085, 0.26, 0.5); note(a, o, 'sine', 2637, 0.085, 0.18, 0.06); },
    // a low, soft, falling pair — clearly "no" without being a buzzer
    wrong: function (a, o) { note(a, o, 'triangle', 233, 0, 0.18, 0.55); note(a, o, 'triangle', 196, 0.11, 0.26, 0.5); },
    // a quick upward swish for turning a card
    flip: function (a, o) { note(a, o, 'sine', 520, 0, 0.09, 0.28, 980); },
    // the lightest tick, for buttons
    tap: function (a, o) { note(a, o, 'sine', 1400, 0, 0.045, 0.16); },
    // a muted tick (e.g. "Again" on a flashcard)
    soft: function (a, o) { note(a, o, 'sine', 620, 0, 0.07, 0.2); },
    // crisp click when you pick an answer
    select: function (a, o) { note(a, o, 'triangle', 1760, 0, 0.035, 0.22); note(a, o, 'sine', 3520, 0, 0.02, 0.05); },
    // a light upward swoosh between screens
    next: function (a, o) { note(a, o, 'sine', 700, 0, 0.08, 0.12, 1100); },
    // revealing a translation / turning a card face
    reveal: function (a, o) { note(a, o, 'sine', 990, 0, 0.09, 0.16, 1320); },
    // a section finished: three bright rising notes
    section: function (a, o) { [523.25, 659.25, 783.99, 1046.5].forEach(function (f, i) { note(a, o, 'sine', f, i * 0.075, 0.32, 0.38); note(a, o, 'sine', f * 2, i * 0.075, 0.16, 0.05); }); },
    // a streak of right answers: a quick sparkle
    combo: function (a, o) { [1318.5, 1568, 2093, 2637].forEach(function (f, i) { note(a, o, 'sine', f, i * 0.045, 0.14, 0.22); }); }
  };
  function sound(name) {
    if (!soundOn() || !SOUNDS[name]) return;
    try {
      var a = ctx(); if (!a) return;
      var out = a.createGain();
      out.gain.value = 0.32 * volume();
      out.connect(a.destination);
      SOUNDS[name](a, out);
    } catch (e) { /* no sound is fine */ }
  }

  /* ---------- German voice for the 🔊 buttons ----------
     iOS lists many German voices, and the first one is often a robotic "novelty" voice (Eddy,
     Flo, Grandma, Reed, Rocko, Sandy, Shelley…). We rank them: a voice picked in Settings wins;
     then Premium/Enhanced/neural voices; then the good standard ones (Anna, Helena, Markus,
     Petra, Yannick, Google Deutsch); then any de-DE; novelty voices last. */
  var NOVELTY = /\b(eddy|flo|grandma|grandpa|reed|rocko|sandy|shelley|albert|bad news|bahh|bells|boing|bubbles|cellos|good news|jester|organ|superstar|trinoids|whisper|wobble|zarvox|junior|ralph|fred|kathy)\b/i;
  function germanVoices() {
    var ss = window.speechSynthesis; if (!ss) return [];
    return (ss.getVoices() || []).filter(function (v) { return /^de([-_]|$)/i.test(v.lang); });
  }
  function score(v) {
    var n = v.name || '', s = 0;
    if (NOVELTY.test(n)) s -= 100;
    if (/premium/i.test(n)) s += 60;
    if (/enhanced|erweitert|natural|neural|online/i.test(n)) s += 50;
    if (/google/i.test(n)) s += 30;
    if (/\b(anna|helena|markus|petra|yannick|viktor|martin|katja|conrad|amala|seraphina|florian)\b/i.test(n)) s += 20;
    if (/^de[-_]DE$/i.test(v.lang)) s += 10;
    if (v.localService) s += 2;
    return s;
  }
  function germanVoice() {
    var vs = germanVoices(); if (!vs.length) return null;
    var want = get('voice', '');
    if (want) for (var i = 0; i < vs.length; i++) if (vs[i].voiceURI === want || vs[i].name === want) return vs[i];
    return vs.slice().sort(function (a, b) { return score(b) - score(a); })[0];
  }
  var RATES = [0.75, 0.9, 1];
  var RATE_NAMES = ['Slow', 'Normal', 'Natural'];
  var rateIdx = function () { var i = parseInt(get('rate', '1'), 10); return RATES[i] ? i : 1; };
  // iOS fills the voice list late; touching it early makes it available by the first tap.
  try { if (window.speechSynthesis) { window.speechSynthesis.getVoices(); window.speechSynthesis.addEventListener && window.speechSynthesis.addEventListener('voiceschanged', function () {}); } } catch (e) {}
  function sayTest() {
    try {
      var ss = window.speechSynthesis; if (!ss) return; ss.cancel();
      var u = new SpeechSynthesisUtterance('Ich mache mir einen Tee.');
      u.lang = 'de-DE'; u.rate = RATES[rateIdx()]; var v = germanVoice(); if (v) u.voice = v; ss.speak(u);
    } catch (e) {}
  }

  /* ---------- the settings sheet ---------- */
  function el(t, cls, html) { var e = document.createElement(t); if (cls) e.className = cls; if (html != null) e.innerHTML = html; return e; }

  function openSettings() {
    if (document.querySelector('.sheet-back')) return;
    var back = el('div', 'sheet-back');
    var sh = el('div', 'sheet');
    sh.setAttribute('role', 'dialog'); sh.setAttribute('aria-label', 'Settings');
    sh.innerHTML =
      '<div class="sheet-grab"></div>' +
      '<div class="sheet-head"><b>Settings</b><button class="sheet-x" aria-label="Close">✕</button></div>' +
      '<div class="set-row"><div><div class="set-t">Sounds</div><div class="set-s">Soft sounds for right and wrong answers, card flips and finishing a lesson</div></div>' +
      '<label class="switch"><input type="checkbox" id="setSound"><span></span></label></div>' +
      '<div class="set-row col" id="volRow"><div class="set-t">Volume</div>' +
      '<div class="vol"><span>🔈</span><input type="range" id="setVol" min="0" max="1" step="0.05"><span>🔊</span></div></div>' +
      (window.PAGE ? '<div class="set-row col"><div class="set-t">Open lessons as</div>' +
      '<div class="seg two" id="setMode"><button data-v="step">Step by step</button><button data-v="page">Whole page</button></div></div>' +
      '<div class="set-row"><div><div class="set-t">Read sentences aloud</div><div class="set-s">In step-by-step mode, play each new sentence automatically</div></div>' +
      '<label class="switch"><input type="checkbox" id="setAuto"><span></span></label></div>' : '') +
      '<div class="set-row col"><div class="set-t">Text size</div>' +
      '<div class="seg" id="setSize">' + SIZES.map(function (s, i) { return '<button data-i="' + i + '" style="font-size:' + Math.round(13 * s * 1.15) + 'px">A</button>'; }).join('') + '</div>' +
      '<div class="set-s" id="sizeName"></div>' +
      '<p class="preview" lang="de">Ich mache mir einen <b>Tee</b>.</p></div>' +
      (window.speechSynthesis ?
      '<div class="set-row col"><div class="set-t">German voice (🔊 buttons)</div>' +
      '<div class="voice"><select id="setVoice"></select><button class="say-test" type="button">▶ Test</button></div>' +
      '<div class="seg three" id="setRate">' + RATE_NAMES.map(function (n, i) { return '<button data-i="' + i + '">' + n + '</button>'; }).join('') + '</div>' +
      '<div class="set-s">Sounds robotic on iPhone? Get a better free voice: iPhone Settings → Accessibility → Spoken Content → Voices → German → Anna (Premium or Enhanced). Then pick it here.</div></div>' : '') +
      '<div class="set-foot">Saved on this device only.</div>';
    back.appendChild(sh);
    document.body.appendChild(back);
    document.documentElement.classList.add('sheet-open');
    requestAnimationFrame(function () { back.classList.add('in'); });

    var cb = sh.querySelector('#setSound'), vol = sh.querySelector('#setVol'), seg = sh.querySelector('#setSize');
    function paint() {
      cb.checked = soundOn(); vol.value = volume();
      sh.querySelector('#volRow').classList.toggle('off', !soundOn());
      [].forEach.call(seg.children, function (b, i) { b.classList.toggle('on', i === sizeIdx()); });
      sh.querySelector('#sizeName').textContent = SIZE_NAMES[sizeIdx()];
    }
    paint();
    cb.onchange = function () { set('sound', cb.checked ? '1' : '0'); paint(); sound('correct'); };
    vol.oninput = function () { set('vol', vol.value); };
    vol.onchange = function () { sound('correct'); };
    [].forEach.call(seg.children, function (b) {
      b.onclick = function () { set('textsize', b.getAttribute('data-i')); applySize(); paint(); sound('tap'); };
    });
    var md = sh.querySelector('#setMode');
    if (md) {
      var paintMode = function () { [].forEach.call(md.children, function (b) { b.classList.toggle('on', b.getAttribute('data-v') === get('lessonmode', 'step')); }); };
      paintMode();
      [].forEach.call(md.children, function (b) { b.onclick = function () { set('lessonmode', b.getAttribute('data-v')); paintMode(); sound('tap'); }; });
      var au = sh.querySelector('#setAuto'); au.checked = get('autospeak', '0') === '1';
      au.onchange = function () { set('autospeak', au.checked ? '1' : '0'); sound('tap'); };
    }
    var sel = sh.querySelector('#setVoice');
    if (sel) {
      var fill = function () {
        var vs = germanVoices().sort(function (a, b) { return score(b) - score(a); });
        var cur = germanVoice();
        sel.innerHTML = '<option value="">Best available (automatic)</option>' + vs.map(function (v) {
          return '<option value="' + v.voiceURI.replace(/"/g, '&quot;') + '">' + v.name.replace(/</g, '&lt;') + ' · ' + v.lang + '</option>';
        }).join('');
        sel.value = get('voice', '') && cur ? cur.voiceURI : '';
      };
      fill();
      try { window.speechSynthesis.addEventListener('voiceschanged', fill); } catch (e) {}
      sel.onchange = function () { set('voice', sel.value); sayTest(); };
      sh.querySelector('.say-test').onclick = sayTest;
      var rs = sh.querySelector('#setRate');
      var paintRate = function () { [].forEach.call(rs.children, function (b, i) { b.classList.toggle('on', i === rateIdx()); }); };
      paintRate();
      [].forEach.call(rs.children, function (b) { b.onclick = function () { set('rate', b.getAttribute('data-i')); paintRate(); sayTest(); }; });
    }
    function close() {
      back.classList.remove('in');
      document.documentElement.classList.remove('sheet-open');
      setTimeout(function () { back.remove(); }, 220);
    }
    sh.querySelector('.sheet-x').onclick = close;
    back.addEventListener('click', function (e) { if (e.target === back) close(); });
    document.addEventListener('keydown', function esc(e) { if (e.key === 'Escape') { close(); document.removeEventListener('keydown', esc); } });
  }

  // A ⚙ button: at the end of the first top bar (lessons, revision, admin) or in the hub's
  // signed-in strip. The login page gets none.
  function mountGear() {
    if (/login\.html$/.test(location.pathname)) return;
    var b = el('button', 'gear', '⚙');
    b.type = 'button'; b.setAttribute('aria-label', 'Settings'); b.title = 'Settings';
    b.onclick = function (e) { e.preventDefault(); openSettings(); };
    var strip = document.getElementById('topstrip');
    var nav = document.querySelector('.topnav');
    if (strip) strip.insertBefore(b, strip.firstChild);
    else if (nav) nav.appendChild(b);
    else { b.classList.add('floating'); document.body.appendChild(b); }
  }
  /* ---------- tap anywhere to put the keyboard away ----------
     iOS keeps the keyboard up until the field loses focus, and a home-screen app has no "Done"
     bar to do it. A tap on anything that isn't a field or a button blurs the focused field.
     Buttons are left alone so Check and the ä/ö/ü keys still work while typing. */
  function dismissKeyboard(e) {
    var a = document.activeElement;
    if (!a || !/^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName) && !a.isContentEditable) return;
    var t = e.target;
    if (t && t.closest && t.closest('input,textarea,select,button,label,[contenteditable="true"]')) return;
    a.blur();
  }
  document.addEventListener('touchstart', dismissKeyboard, { capture: true, passive: true });
  document.addEventListener('mousedown', dismissKeyboard, true);
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mountGear);
  else mountGear();

  window.AppUI = { pref: get, setPref: set, germanVoice: germanVoice, speechRate: function () { return RATES[rateIdx()]; }, sound: sound, soundOn: soundOn, volume: volume, openSettings: openSettings, textScale: function () { return SIZES[sizeIdx()]; } };
})();
