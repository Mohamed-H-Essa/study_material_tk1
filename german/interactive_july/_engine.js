/* Shared engine for German CI study files.
   A page defines: window.PAGE = {slug, ankiDeck, anki:[...], trainers:[...], checkoff:{...}}
   Then calls Engine.init(). Everything below is generic. */

const Engine = (() => {
  const $ = (s, r=document) => r.querySelector(s);
  const el = (t, cls, html) => { const e=document.createElement(t); if(cls)e.className=cls; if(html!=null)e.innerHTML=html; return e; };
  const shuffle = a => { a=a.slice(); for(let i=a.length-1;i>0;i--){const j=Math.floor(Math.random()*(i+1));[a[i],a[j]]=[a[j],a[i]];} return a; };
  let SLUG='';
  const key = s => 'de.'+SLUG+'.'+s;
  const load = (s,d) => { try{const v=localStorage.getItem(key(s));return v==null?d:JSON.parse(v);}catch(e){return d;} };
  const save = (s,v) => { try{localStorage.setItem(key(s),JSON.stringify(v));}catch(e){} };
  // Passing a check-off: write locally AND push to the server right away (no 2s debounce), so a
  // quick tap back to the hub can't beat the ✓ to the backend. Falls back to the plain write.
  const saveDone = () => { save('done','1');
    try { if (window.Sync && Sync.enabled && typeof Sync.setDone === 'function' && SLUG) Sync.setDone(SLUG, true).catch(()=>{}); } catch(e){} };
  const norm = s => String(s).toLowerCase().trim().replace(/\s+/g,' ').replace(/[.!?]$/,'');
  const strip = s => String(s).replace(/<[^>]+>/g,'');
  // app.js (optional) owns sounds + settings. Every call is guarded: no app.js = silent.
  const snd = name => { try { window.AppUI && window.AppUI.sound(name); } catch(e){} };
  // ⤢ Focus: shows one exercise/deck full-screen. The class sits on the block's own element,
  // which survives every innerHTML re-render, so state is never lost when toggling.
  function focusBtn(box){
    const b = el('button','fs-btn');
    const on = box.classList.contains('fs');
    b.type = 'button';
    b.setAttribute('aria-label', on ? 'Close full screen' : 'Full screen');
    b.innerHTML = on ? '✕' : '⤢';
    b.onclick = e => { e.stopPropagation(); setFocus(box, !box.classList.contains('fs')); };
    return b;
  }
  function setFocus(box, on){
    document.querySelectorAll('.fs').forEach(x => { if (x !== box) x.classList.remove('fs'); });
    box.classList.toggle('fs', on);
    document.documentElement.classList.toggle('fs-open', on);
    box.querySelectorAll('.fs-btn').forEach(b => { b.innerHTML = on ? '✕' : '⤢'; b.setAttribute('aria-label', on ? 'Close full screen' : 'Full screen'); });
    if (on) box.scrollTop = 0; else box.scrollIntoView({block:'start'});
    snd('tap');
  }
  /* ---------- ← Back: glance at what came before ----------
     Read-only. The live question's DOM nodes are DETACHED (not copied) while you look back and
     re-attached on return, so their handlers and any answer you already gave are untouched —
     nothing can be re-answered or double-counted. Past questions are stored as the HTML they
     had once answered (colours and explanation included); their buttons are inert copies. */
  function peeker(box){
    const hist = [];                         // html snapshots, oldest first
    let live = null, at = -1;
    function show(i){
      if (!live) { live = [...box.childNodes]; live.forEach(n => n.remove()); }
      at = i;
      box.innerHTML = '';
      const bar = el('div','peek-bar');
      bar.innerHTML = `<span>👀 Looking back · ${hist.length - i} of ${hist.length}</span>`;
      const older = el('button','btn','←'); older.disabled = i === 0; older.onclick = () => { snd('tap'); show(i - 1); };
      const ret = el('button','btn primary','Back to current →'); ret.onclick = () => { snd('tap'); back(); };
      bar.appendChild(older); bar.appendChild(ret);
      box.appendChild(bar);
      const v = el('div','peek-view'); v.innerHTML = hist[i]; v.setAttribute('aria-readonly','true');
      box.appendChild(v);
    }
    function back(){
      if (!live) return;
      box.innerHTML = ''; live.forEach(n => box.appendChild(n)); live = null; at = -1;
    }
    // swipe right = look back, swipe left = forward again (ignored while selecting text)
    let sx = 0, sy = 0, tracking = false;
    box.addEventListener('touchstart', e => { if (e.touches.length !== 1) return; tracking = true; sx = e.touches[0].clientX; sy = e.touches[0].clientY; }, {passive:true});
    box.addEventListener('touchend', e => {
      if (!tracking) return; tracking = false;
      const t = e.changedTouches[0], dx = t.clientX - sx, dy = t.clientY - sy;
      const sel = window.getSelection && window.getSelection();
      if (sel && !sel.isCollapsed && String(sel).trim()) return;
      if (Math.abs(dx) < 70 || Math.abs(dy) > 45) return;
      if (dx > 0) { if (live && at > 0) show(at - 1); else if (!live && hist.length) show(hist.length - 1); }
      else if (live) { if (at < hist.length - 1) show(at + 1); else back(); }
    }, {passive:true});
    return {
      push(html){ hist.push(html); if (hist.length > 30) hist.shift(); },
      reset(){ hist.length = 0; live = null; at = -1; },
      button(){
        const b = el('button','btn back-btn','← Back');
        b.type = 'button'; b.title = 'See the previous one';
        b.disabled = !hist.length;
        b.onclick = () => { if (hist.length) { snd('tap'); show(hist.length - 1); } };
        return b;
      }
    };
  }
  document.addEventListener('keydown', e => { if (e.key === 'Escape') { const o = document.querySelector('.fs'); if (o) setFocus(o, false); } });

  let ankiApi = null, checkoffApi = null;
  /* ---------- ANKI ----------
     A card is {f, b, ex?, hint?}. SENTENCE cards (the format for reworked lessons) add:
       w  — the word the sentence teaches, in the canonical front format
            ("der See → die Seen", "gewinnen ⇄ verlieren", "Das stimmt nicht.")
       wm — that word's English meaning
     f is then a sentence from the video with the word in <b>, and b its translation. The
     hub's vocabulary stats read `w` instead of `f`, so a sentence never counts as a word. */
  const gloss = c => c.w ? '<b>' + c.w + '</b>' + (c.wm ? ' = ' + c.wm : '') : '';
  function anki(mount, deckName, cards){
    const box = el('div','anki');
    const pk = peeker(box);
    let idx = 0, showing = false;
    const ease = load('anki', {});           // {front: ease 1..3}
    const order = () => {                     // due first: again(1) before hard(2) before good(3) before new
      const scored = cards.map((c,i)=>({c,i,e:ease[c.f]||0}));
      return scored.sort((a,b)=> (a.e-b.e) || (a.i-b.i)).map(x=>x.c);
    };
    let seq = order();
    function remaining(){ return cards.filter(c=>(ease[c.f]||0)<3).length; }

    function render(){
      box.innerHTML='';
      const top = el('div','anki-top');
      top.innerHTML = `<span>🃏 ${deckName}</span><span class="anki-count">${cards.length-remaining()}/${cards.length} mastered</span>`;
      top.appendChild(focusBtn(box));
      box.appendChild(top);

      if(remaining()===0){
        box.appendChild(el('div','anki-done','✓ Deck mastered. <span style="color:#8b93a7">Nice.</span>'));
      } else {
        const card = seq[idx % seq.length];
        const cel = el('div','anki-card');
        // A sentence card (one with a `w` word field) gets a smaller front so a whole line fits.
        cel.innerHTML = `<div class="anki-front${card.w?' sentence':''}" lang="de">${card.f}</div>`+
          (card.hint?`<div class="anki-hint">${card.hint}</div>`:'')+
          (showing?`<div class="anki-back"><span lang="de">${card.b}</span>${gloss(card)?`<div class="gloss" lang="de">${gloss(card)}</div>`:''}${card.ex?`<div class="ex" lang="de">${card.ex}</div>`:''}</div>`:`<div class="anki-hint">tap to flip</div>`);
        // Text on the card is selectable (to copy into a translator). A click that ends a text
        // selection inside the card must NOT flip it — flipping re-renders and would wipe the
        // selection. A plain tap/click (no selection) flips exactly as before.
        cel.onclick = ()=>{
          const sel = window.getSelection && window.getSelection();
          if (sel && !sel.isCollapsed && String(sel).trim() && cel.contains(sel.anchorNode)) return;
          showing=!showing; snd('flip'); render();
        };
        box.appendChild(cel);
        if(showing){
          const rate = el('div','anki-rate');
          rate.innerHTML = `<button class="again">Again</button><button class="hard">Hard</button><button class="good">Good</button>`;
          rate.children[0].onclick=()=>grade(card,1);
          rate.children[1].onclick=()=>grade(card,2);
          rate.children[2].onclick=()=>grade(card,3);
          box.appendChild(rate);
        }
      }
      const ctr = el('div','anki-controls');
      ctr.innerHTML = `<button class="reset">↺ Reset deck</button><button class="export">⬇ Export for Anki (TSV)</button>`;
      ctr.insertBefore(pk.button(), ctr.firstChild);
      ctr.querySelector('.reset').onclick=()=>{ Object.keys(ease).forEach(k=>delete ease[k]); save('anki',ease); seq=order(); idx=0; showing=false; render(); };
      ctr.querySelector('.export').onclick=()=>exportTSV(deckName,cards);
      box.appendChild(ctr);
    }
    ankiApi = { ease, cards, rate(f, e){ ease[f] = e; save('anki', ease); seq = order(); render(); } };
    function grade(card,e){ snd(e===1?'soft':'tap');
      pk.push(`<div class="anki-card peeked"><div class="anki-front${card.w?' sentence':''}" lang="de">${card.f}</div><div class="anki-back"><span lang="de">${card.b}</span>${gloss(card)?`<div class="gloss" lang="de">${gloss(card)}</div>`:''}${card.ex?`<div class="ex" lang="de">${card.ex}</div>`:''}</div></div><div class="peek-rated">You rated it: <b>${['','Again','Hard','Good'][e]}</b></div>`);
      ease[card.f]=e; save('anki',ease); showing=false; idx++; if(idx%cards.length===0){seq=order();idx=0;} render(); }
    render();
    mount.appendChild(box);
  }

  /* ---------- CELEBRATION ----------
     Fired once, only when a check-off is passed for the first time (renderDone(justNow)),
     never on a reload of an already-done lesson. Three things happen together:
       1. confetti — one <canvas> on top of everything, self-removing when it settles
       2. the lesson title's letters do a short wave
       3. a brief, very small page tilt
     Everything is decorative and non-blocking: it never touches progress, never awaits
     anything, and is skipped entirely for users who ask for reduced motion. */

  const reducedMotion = () => {
    try { return window.matchMedia('(prefers-reduced-motion: reduce)').matches; }
    catch (e) { return false; }
  };

  function confetti(ms) {
    const cv = el('canvas', 'de-confetti');
    // Fixed, full-viewport, above everything, and click-through so it can never trap a tap.
    cv.style.cssText = 'position:fixed;inset:0;width:100%;height:100%;pointer-events:none;z-index:9999';
    document.body.appendChild(cv);
    const ctx = cv.getContext('2d');
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    function size(){ cv.width = innerWidth * dpr; cv.height = innerHeight * dpr; ctx.setTransform(dpr,0,0,dpr,0,0); }
    size();
    window.addEventListener('resize', size);

    // Palette lifted from the app's own accents so it feels part of the design.
    const COLOURS = ['#4ade80','#7ec8e3','#c9a96e','#a06cff','#ffc371','#ff5f6d','#ffffff'];
    const N = 140;
    const bits = [];
    for (let i=0;i<N;i++){
      bits.push({
        x: innerWidth * (0.15 + Math.random()*0.7),
        y: -20 - Math.random()*innerHeight*0.35,
        vx: (Math.random()-0.5)*3.2,
        vy: 2 + Math.random()*3.4,
        w: 5 + Math.random()*7,
        h: 8 + Math.random()*9,
        rot: Math.random()*Math.PI,
        vr: (Math.random()-0.5)*0.28,
        c: COLOURS[(Math.random()*COLOURS.length)|0],
        sway: 0.6 + Math.random()*1.5,
        phase: Math.random()*Math.PI*2,
      });
    }
    const t0 = performance.now();
    let raf;
    function frame(now){
      const t = now - t0;
      ctx.clearRect(0,0,innerWidth,innerHeight);
      let alive = 0;
      for (const b of bits){
        b.vy += 0.045;                                  // gravity
        b.x += b.vx + Math.sin((t/300)+b.phase)*b.sway; // drift/flutter
        b.y += b.vy;
        b.rot += b.vr;
        if (b.y < innerHeight + 40) alive++;
        // fade out over the last third so it doesn't vanish abruptly
        const k = Math.max(0, Math.min(1, 1 - (t - ms*0.66) / (ms*0.34)));
        ctx.globalAlpha = k;
        ctx.save();
        ctx.translate(b.x, b.y);
        ctx.rotate(b.rot);
        ctx.fillStyle = b.c;
        ctx.fillRect(-b.w/2, -b.h/2, b.w, b.h);
        ctx.restore();
      }
      if (t < ms && alive) raf = requestAnimationFrame(frame);
      else { cancelAnimationFrame(raf); window.removeEventListener('resize', size); cv.remove(); }
    }
    raf = requestAnimationFrame(frame);
  }

  // Split the German part of the <h1> into per-letter spans and wave them once.
  function danceTitle(){
    const target = document.querySelector('h1 .de') || document.querySelector('h1');
    if (!target || target.dataset.danced) return;
    target.dataset.danced = '1';
    const text = target.textContent;
    const frag = document.createDocumentFragment();
    [...text].forEach((ch, i) => {
      if (ch === ' ') { frag.appendChild(document.createTextNode(' ')); return; }
      const sp = document.createElement('span');
      sp.className = 'de-letter';
      sp.textContent = ch;
      sp.style.animationDelay = (i * 35) + 'ms';
      frag.appendChild(sp);
    });
    target.textContent = '';
    target.appendChild(frag);
    // Leave the spans in place; the animation runs once and the letters look identical after.
  }

  // A warm, rising "you did it" chime, synthesised with Web Audio so there is no asset to
  // fetch. A quick C-major arpeggio (C6 E6 G6 -> C7) lands on a full chord with a soft low C
  // underneath for body; each note is a sine with two quiet bell partials, fast attack and an
  // exponential ring-out, and a short filtered echo gives it a little room. ~1.3 s, no vibrato
  // or buzz, so it feels rewarding rather than arcade-y.
  // It plays from the click that passed the check-off, so browsers allow it. Sound is not
  // motion, so it still plays under prefers-reduced-motion; any failure is swallowed.
  const CHIME = [            // [Hz, start s, ring-out s, level]
    [1046.5, 0.00, 0.55, 0.80],
    [1318.5, 0.07, 0.60, 0.75],
    [1568.0, 0.14, 0.75, 0.70],
    [2093.0, 0.21, 1.10, 0.60],
    [523.25, 0.21, 0.90, 0.45],
  ];
  let audioCtx;
  function chime(){
    try {
      if (window.AppUI && !window.AppUI.soundOn()) return;
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      audioCtx = audioCtx || new AC();
      if (audioCtx.state === 'suspended' && audioCtx.resume) audioCtx.resume();
      const ac = audioCtx, t0 = ac.currentTime + 0.01;
      const out = ac.createGain();
      out.gain.value = 0.22 * (window.AppUI ? window.AppUI.volume() * 2 : 1);
      out.connect(ac.destination);
      // A single soft echo through a low-pass: room, not reverb soup.
      const echo = ac.createDelay(), tone = ac.createBiquadFilter(), wet = ac.createGain();
      echo.delayTime.value = 0.12;
      tone.type = 'lowpass'; tone.frequency.value = 3000;
      wet.gain.value = 0.28;
      out.connect(echo); echo.connect(tone); tone.connect(wet); wet.connect(ac.destination);
      CHIME.forEach(([f, at, len, lvl]) => {
        const t = t0 + at;
        [[1, 1], [2, 0.18], [2.76, 0.08]].forEach(([mul, amp]) => {   // fundamental + bell partials
          const o = ac.createOscillator(), g = ac.createGain();
          o.type = 'sine';
          o.frequency.value = f * mul;
          g.gain.setValueAtTime(0.0001, t);
          g.gain.exponentialRampToValueAtTime(lvl * amp, t + 0.008);
          g.gain.exponentialRampToValueAtTime(0.0001, t + len / mul ** 0.3);
          o.connect(g); g.connect(out);
          o.start(t); o.stop(t + len + 0.05);
        });
      });
    } catch (e) { /* no sound is fine */ }
  }

  function celebrate(){
    chime();
    if (reducedMotion()) return;      // respect the OS setting; no motion at all
    try {
      confetti(2600);
      danceTitle();
      // Tilt the CONTENT wrapper, never <body>. A transform on an ancestor makes
      // position:fixed descendants resolve against that ancestor instead of the viewport —
      // so tilting <body> would drag the fixed confetti canvas along with it and rotate it.
      // The canvas is a direct child of <body>, which stays untransformed.
      const stage = document.querySelector('.wrap') || document.body;
      if (!document.querySelector('.fs')) stage.classList.add('de-party');
      setTimeout(() => stage.classList.remove('de-party'), 1400);
    } catch (e) { /* a broken party must never break the lesson */ }
  }

  /* ---------- Anki export ----------
     Output is a tab-separated file with Anki's import header directives (2.1.54+):
       #separator:Tab   the delimiter
       #html:true       so the <br>/<i> we put in the back render as HTML, not literal text
       #deck column:3   column 3 names the destination deck  ("A::B" nests as a subdeck)
     Front and back are columns 1-2. When `deckName` is a plain string every row gets that
     same deck; the multi-deck export instead passes a per-card deck (see exportDecks). */

  // A field must never contain a tab or newline or it would break the column layout.
  const field = s => String(s == null ? '' : s).replace(/[\t\r\n]+/g, ' ').trim();
  const back = c => c.b + (c.w ? '<br>' + gloss(c) : '') + (c.ex ? '<br><i>' + c.ex + '</i>' : '');
  // Anki reads "::" as deck nesting ("Deutsch::16 · Body" = subdeck "16 · Body" of "Deutsch").
  // We DO want that, so split on it, clean each segment, and rejoin — a stray "::" inside a
  // lesson title becomes an em dash instead of silently creating an extra nesting level.
  const deckPath = s => String(s || 'Deck')
    .split('::')
    .map(part => part.replace(/:+/g, '—').replace(/[\t\r\n]+/g, ' ').trim())
    .filter(Boolean)
    .join('::') || 'Deck';

  function download(filename, text){
    const blob = new Blob([text], {type:'text/tab-separated-values;charset=utf-8'});
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = filename;
    document.body.appendChild(a); a.click(); a.remove();
    // Chrome needs the object URL to outlive the click; release it on the next tick.
    setTimeout(()=>URL.revokeObjectURL(a.href), 0);
  }

  function tsvHeader(){
    return ['#separator:Tab', '#html:true', '#deck column:3'].join('\n') + '\n';
  }

  // groups: [{deck:"<name>", cards:[{f,b,ex}]}, ...] -> one file, one deck per row.
  // Cards with a front already seen are skipped: the same word is deliberately taught in
  // more than one lesson, but importing it twice would create duplicate notes in Anki.
  function buildTSV(groups){
    const seen = new Set();
    const rows = [];
    for (const g of groups){
      const deck = deckPath(g.deck);
      for (const c of (g.cards||[])){
        const f = field(c.f);
        if (!f || seen.has(f)) continue;
        seen.add(f);
        rows.push(f + '\t' + field(back(c)) + '\t' + deck);
      }
    }
    return { text: tsvHeader() + rows.join('\n') + '\n', count: rows.length };
  }

  const safeName = s => (s||'deck').replace(/[^\wÀ-ɏ]+/g,'_').replace(/^_+|_+$/g,'') || 'deck';

  // One lesson's deck.
  function exportTSV(deckName, cards){
    const { text } = buildTSV([{deck: deckName, cards}]);
    download(safeName(deckName) + '.txt', text);
  }

  // Many decks in a single file, each row carrying its own deck name.
  // Returns how many unique cards were written, so callers can report it.
  function exportDecks(filename, groups){
    const { text, count } = buildTSV(groups);
    download(safeName(filename) + '.txt', text);
    return count;
  }

  /* ---------- TRAINER (long, repeating, explains wrongs) ---------- */
  function trainer(mount, cfg){
    // cfg: {id,title,kind,items:[{q,sub,type:'mc'|'type',opts?,answer,why}], repeat?}
    const box = el('div','ex-block');
    const pk = peeker(box);
    let pool = buildPool(cfg);
    let pos = 0, correct = 0, answered = false;

    function buildPool(cfg){
      let items = cfg.items.slice();
      if(cfg.shuffle!==false) items = shuffle(items);
      const reps = cfg.repeat || 1;
      let out = [];
      for(let r=0;r<reps;r++) out = out.concat(cfg.shuffle!==false? shuffle(cfg.items): cfg.items);
      return out;
    }

    function render(){
      box.innerHTML='';
      const head = el('div','ex-head');
      head.innerHTML = `<div><div class="ex-title">${cfg.title}</div><div class="ex-kind">${cfg.kind||'Training'} · make the mistake till it sticks</div></div><div class="ex-prog">${Math.min(pos+1,pool.length)} / ${pool.length}</div>`;
      head.appendChild(focusBtn(box));
      box.appendChild(head);
      const pb = el('div','progbar'); const pf=el('div','progfill'); pf.style.width=(pos/pool.length*100)+'%'; pb.appendChild(pf); box.appendChild(pb);

      if(pos>=pool.length){ return results(); }
      const it = pool[pos];
      box.appendChild(el('div','q', it.q));
      if(it.sub) box.appendChild(el('div','qsub', it.sub));

      const fb = el('div','fb');
      if(it.type==='type'){
        const wrap = el('div','typed');
        const inp = el('input'); inp.setAttribute('lang','de'); inp.setAttribute('autocomplete','off'); inp.setAttribute('autocapitalize','off'); inp.setAttribute('spellcheck','false');
        const go = el('button','btn primary','Check');
        wrap.appendChild(inp); wrap.appendChild(go); box.appendChild(wrap); box.appendChild(fb);
        const check=()=>{ if(answered) return; const ok = arr(it.answer).some(a=>norm(a)===norm(inp.value)); mark(ok,it,fb,()=>{inp.classList.add(ok?'right':'wrong');inp.disabled=true;go.disabled=true;}); };
        go.onclick=check; inp.addEventListener('keydown',e=>{if(e.key==='Enter')answered?next():check();}); inp.focus();
      } else {
        const opts = el('div','opts'+(it.opts.length<=2?' two':''));
        const shuffled = it.shuffle===false? it.opts : shuffle(it.opts);
        shuffled.forEach((o,i)=>{
          const b = el('button','opt'); b.setAttribute('lang','de'); b.dataset.val = strip(o);
          b.innerHTML = `<span class="k">${i+1}</span><span>${o}</span>`;
          b.onclick=()=>{ if(answered) return; const ok = arr(it.answer).some(a=>norm(a)===norm(o));
            mark(ok,it,fb,()=>{ [...opts.children].forEach(c=>c.classList.add('disabled'));
              b.classList.add(ok?'right':'wrong');
              if(!ok)[...opts.children].forEach(c=>{ if(arr(it.answer).some(a=>norm(a)===norm(c.dataset.val))) c.classList.add('right'); }); }); };
          opts.appendChild(b);
        });
        box.appendChild(opts); box.appendChild(fb);
      }
      const nav = el('div','ex-nav');
      const next = el('button','btn primary','Next →'); next.disabled=true; next.onclick=()=>gonext();
      nav.appendChild(pk.button()); nav.appendChild(next);
      box.appendChild(nav);
      box._next = next;
    }
    function mark(ok,it,fb,decorate){
      answered=true; decorate(); if(ok)correct++; snd(ok?'correct':'wrong');
      fb.className='fb '+(ok?'ok':'no');
      fb.innerHTML = (ok?'✓ Richtig. ':'✗ Nicht ganz. ') + (it.why?`<span class="why">${it.why}</span>`:'');
      if(box._next) box._next.disabled=false;
    }
    function gonext(){ pk.push(box.innerHTML); pos++; answered=false; render(); }
    function next(){ if(box._next && !box._next.disabled) gonext(); }
    function results(){
      const pct = Math.round(correct/pool.length*100);
      const r = el('div','ex-result');
      r.innerHTML = `<div class="ex-score">${correct}<span class="of"> / ${pool.length}</span></div>
        <div class="ex-msg">${pct>=80?'Solid.':pct>=50?'Getting there — run it again.':'Keep drilling, that\'s the point.'}</div>`;
      const again = el('button','btn primary','↻ Run again'); again.onclick=()=>{ pool=buildPool(cfg); pos=0; correct=0; answered=false; pk.reset(); render(); };
      r.appendChild(again); box.appendChild(r);
    }
    render(); mount.appendChild(box);
  }

  /* ---------- CHECK-OFF (short; passing marks file done) ---------- */
  function checkoff(mount, cfg){
    // cfg: {intro, pass (fraction, default .8), items:[...same shape...]}
    const box = el('div','checkoff');
    const pk = peeker(box);
    const passFrac = cfg.pass || 0.8;
    let pos=0, correct=0, answered=false;
    const items = cfg.items;

    function header(){ const h=el('h2',null,'✅ Check-off: '+(cfg.title||'Do I know this?')); h.appendChild(focusBtn(box)); box.appendChild(h);
      box.appendChild(el('div','co-sub', cfg.intro||'A few quick, repeat-flavoured questions. Pass to mark this video ✓ done on the hub.')); }

    function render(){
      box.innerHTML=''; header();
      if(load('done',0)==='1' || load('done',0)===1){
        return renderDone();
      }
      const pb=el('div','progbar'); const pf=el('div','progfill'); pf.style.width=(pos/items.length*100)+'%'; pb.appendChild(pf); box.appendChild(pb);
      if(pos>=items.length) return grade();
      const it=items[pos];
      box.appendChild(el('div','q',it.q));
      if(it.sub) box.appendChild(el('div','qsub',it.sub));
      const fb=el('div','fb');
      if(it.type==='type'){
        const wrap=el('div','typed'); const inp=el('input'); inp.setAttribute('lang','de'); inp.setAttribute('spellcheck','false'); const go=el('button','btn primary','Check');
        wrap.appendChild(inp); wrap.appendChild(go); box.appendChild(wrap); box.appendChild(fb);
        const check=()=>{ if(answered)return; const ok=arr(it.answer).some(a=>norm(a)===norm(inp.value)); mk(ok,it,fb,()=>{inp.classList.add(ok?'right':'wrong');inp.disabled=true;go.disabled=true;}); };
        go.onclick=check; inp.addEventListener('keydown',e=>{if(e.key==='Enter')answered?nx():check();}); inp.focus();
      } else {
        const opts=el('div','opts'+(it.opts.length<=2?' two':''));
        shuffle(it.opts).forEach((o,i)=>{ const b=el('button','opt'); b.setAttribute('lang','de'); b.dataset.val=strip(o); b.innerHTML=`<span class="k">${i+1}</span><span>${o}</span>`;
          b.onclick=()=>{ if(answered)return; const ok=arr(it.answer).some(a=>norm(a)===norm(o));
            mk(ok,it,fb,()=>{[...opts.children].forEach(c=>c.classList.add('disabled')); b.classList.add(ok?'right':'wrong');
              if(!ok)[...opts.children].forEach(c=>{ if(arr(it.answer).some(a=>norm(a)===norm(c.dataset.val))) c.classList.add('right'); }); }); };
          opts.appendChild(b); });
        box.appendChild(opts); box.appendChild(fb);
      }
      const nav=el('div','ex-nav'); const next=el('button','btn primary','Next →'); next.disabled=true; next.onclick=()=>nx();
      nav.appendChild(pk.button()); nav.appendChild(next); box.appendChild(nav); box._next=next;
    }
    function mk(ok,it,fb,dec){ answered=true; dec(); if(ok)correct++; snd(ok?'correct':'wrong'); fb.className='fb '+(ok?'ok':'no');
      fb.innerHTML=(ok?'✓ ':'✗ ')+(it.why?`<span class="why">${it.why}</span>`:(ok?'Richtig.':'Not quite.')); if(box._next)box._next.disabled=false; }
    function nx(){ pk.push(box.innerHTML); pos++; answered=false; render(); }
    function grade(){
      const pass = correct/items.length >= passFrac;
      if(pass){ saveDone(); renderDone(true); return; }
      const r=el('div','ex-result');
      r.innerHTML=`<div class="ex-score">${correct}<span class="of"> / ${items.length}</span></div><div class="ex-msg">Not passed yet (need ${Math.ceil(passFrac*items.length)}). Watch again, then retry.</div>`;
      const again=el('button','btn primary','↻ Retry'); again.onclick=()=>{pos=0;correct=0;answered=false;pk.reset();render();}; r.appendChild(again); box.appendChild(r);
    }
    function renderDone(justNow){
      // DONE IS PERMANENT by design — there is deliberately no un-done / reset control. Once a
      // lesson is ✓ it stays ✓ forever, on every device, across refreshes. (See the matching
      // client guard in sync.js and the server's monotonic `done` rule.) You can still re-watch
      // the video and re-run the drills above; this only fixes the ✓ so it can never be lost.
      const d=el('div'); d.style.textAlign='center'; d.style.padding='12px 0';
      d.innerHTML=`<span class="co-badge">✓ Marked done</span>`+
        (justNow?'<div class="ex-msg" style="margin-top:12px">Nice — this shows ✓ on the hub, for good.</div>':'');
      box.appendChild(d);
      // Celebrate ONLY on a fresh pass. `justNow` is false when the page merely re-renders an
      // already-done lesson, so reloading never re-triggers it.
      if (justNow) celebrate();
    }
    checkoffApi = { rerender(){ pos=0; correct=0; answered=false; render(); } };
    render(); mount.appendChild(box);
  }

  const arr = x => Array.isArray(x)?x:[x];

  /* ---------- init ---------- */
  function init(){
    // Gate the first render on the initial cross-device sync so we don't paint stale local
    // state (e.g. an un-mastered Anki deck or an un-done check-off) that never repaints once
    // the server data lands. If sync.js isn't present, render immediately.
    if (window.Sync && typeof window.Sync.ready === 'function') window.Sync.ready(render);
    else render();
  }
  // Standalone "download this lesson's deck" buttons. A lesson page puts
  // <div class="anki-export-mount"></div> wherever it wants one (we use top and bottom);
  // every mount gets the same button, so the deck is always one click away.
  function exportButtons(P){
    const mounts = document.querySelectorAll('.anki-export-mount');
    if(!mounts.length || !P.anki || !P.anki.length) return;
    const deck = P.ankiDeck || 'Deck';
    mounts.forEach(m=>{
      m.innerHTML = '';
      const wrap = el('div','anki-export');
      const b = el('button','anki-export-btn', '⬇ Anki-Deck herunterladen <span class="n">'+P.anki.length+' Karten</span>');
      b.title = 'Download this lesson’s flashcards as an Anki-ready file';
      b.onclick = ()=>{
        exportTSV(deck, P.anki);
        const old = b.innerHTML;
        b.innerHTML = '✓ Heruntergeladen';
        b.classList.add('done');
        setTimeout(()=>{ b.innerHTML = old; b.classList.remove('done'); }, 2200);
      };
      wrap.appendChild(b);
      wrap.appendChild(el('span','anki-export-note','Import into Anki — it lands in its own deck.'));
      m.appendChild(wrap);
    });
  }

  /* ---------- SENTENCE BLOCKS ----------
     Reworked lessons teach words inside sentences from the video:
       <div class="sents">
         <div class="sent"><p class="de" lang="de">… <b>Wort</b> …</p><p class="en">…</p>
           <p class="gl" lang="de"><span>das Wort · die Wörter = word</span></p></div>
       </div>
     The markup is plain HTML and reads fine without JS. The engine only adds a 🔊 button per
     sentence (browser speech, German voice) and a "hide English" toggle so you can test
     whether you understood a line before looking. The toggle is a per-device UI preference,
     deliberately stored OUTSIDE the de.* namespace so it never syncs and logout keeps it. */
  const UI_HIDE_EN = 'ui.hideEnglish';
  function speak(text){
    try{
      const ss = window.speechSynthesis; if(!ss) return;
      ss.cancel();
      const u = new SpeechSynthesisUtterance(text);
      u.lang = 'de-DE'; u.rate = 0.9;
      // app.js picks the BEST German voice (and honours the one chosen in ⚙ Settings). The old
      // "first German voice" often landed on iOS's robotic novelty voices (Eddy, Grandma…).
      const v = (window.AppUI && window.AppUI.germanVoice && window.AppUI.germanVoice())
             || (ss.getVoices()||[]).find(v=>/^de(-|_|$)/i.test(v.lang));
      if(v) u.voice = v;
      if(window.AppUI && window.AppUI.speechRate) u.rate = window.AppUI.speechRate();
      ss.speak(u);
    }catch(e){}
  }
  function sentences(){
    const blocks = document.querySelectorAll('.sents');
    if(!blocks.length) return;
    let hide = false;
    try{ hide = localStorage.getItem(UI_HIDE_EN) === '1'; }catch(e){}
    const apply = () => blocks.forEach(b=>{
      b.classList.toggle('hide-en', hide);
      const t = b.querySelector('.sents-toggle');
      if(t) t.textContent = hide ? '👁 Show English' : '🙈 Hide English';
    });
    blocks.forEach(b=>{
      if(b.querySelector('.sents-bar')) return;          // render() can run more than once
      const bar = el('div','sents-bar');
      const t = el('button','sents-toggle');
      t.type = 'button';
      t.onclick = ()=>{ hide = !hide; try{ localStorage.setItem(UI_HIDE_EN, hide?'1':'0'); }catch(e){} apply(); };
      bar.appendChild(t);
      bar.appendChild(el('span','sents-note','Read the German first. Tap a hidden line to peek.'));
      b.insertBefore(bar, b.firstChild);
      b.querySelectorAll('.sent').forEach(s=>{
        const de = s.querySelector('.de'); if(!de) return;
        if(window.speechSynthesis){
          const btn = el('button','say','🔊');
          btn.type = 'button'; btn.title = 'Hear it';
          btn.onclick = e=>{ e.stopPropagation(); speak(de.textContent.replace(btn.textContent,'').trim()); };
          de.insertBefore(btn, de.firstChild);
        }
        const en = s.querySelector('.en');
        if(en) en.onclick = ()=>en.classList.toggle('peek');
      });
    });
    apply();
  }

  function render(){
    const P = window.PAGE; SLUG = P.slug;
    sentences();
    exportButtons(P);
    if(P.anki && P.anki.length){ const m=$('#anki-mount'); if(m) anki(m, P.ankiDeck||'Deck', P.anki); }
    if(P.trainers){ P.trainers.forEach(t=>{ const m = document.getElementById('trainer-'+t.id); if(m) trainer(m,t); }); }
    if(P.checkoff){ const m=$('#checkoff-mount'); if(m) checkoff(m,P.checkoff); }
    // vim-ish scroll
    let g=0;
    document.addEventListener('keydown',e=>{
      if(/^(INPUT|TEXTAREA)$/.test(document.activeElement.tagName)) return;
      if(e.key==='j'){window.scrollBy({top:120,behavior:'smooth'});}
      else if(e.key==='k'){window.scrollBy({top:-120,behavior:'smooth'});}
      else if(e.key==='G'){window.scrollTo({top:document.body.scrollHeight,behavior:'smooth'});}
      else if(e.key==='g'){ if(g){window.scrollTo({top:0,behavior:'smooth'});g=0;}else{g=1;setTimeout(()=>g=0,400);} }
    });
  }
  // Public helper so the Revision hub can bundle every deck into one Anki file.
  function exportAll(deckName, cards){ exportTSV(deckName, cards); }
  // Public: one file containing many decks (used by the hub and the revision page).
  function exportMany(filename, groups){ return exportDecks(filename, groups); }
  // Standalone trainer/checkoff mounts for pages that build their own config (e.g. revision.html)
  function mountTrainer(mount, cfg){ trainer(mount, cfg); }

  /* Hooks for player.js (the step-by-step lesson player). It never duplicates the storage
     rules: ratings and completion go through the same save() the widgets use, and the widgets
     repaint, so the whole-page view and the player always agree. */
  const player = {
    slug: () => SLUG || (window.PAGE && window.PAGE.slug),
    isDone: () => { const v = load('done', 0); return v === '1' || v === 1; },
    markDone(){ saveDone(); if (checkoffApi) checkoffApi.rerender(); },
    ease: () => (ankiApi ? ankiApi.ease : load('anki', {})),
    rate(f, e){ if (ankiApi) ankiApi.rate(f, e); else { const m = load('anki', {}); m[f] = e; save('anki', m); } },
    // Where you are in the step-by-step player (`de.<slug>.pos`; 0 = nothing to resume). Syncs
    // like any other key (last write wins). Uses PAGE.slug: SLUG is unset until render().
    pos: () => { try { return JSON.parse(localStorage.getItem('de.'+window.PAGE.slug+'.pos')); } catch(e){ return null; } },
    savePos(v){ try { localStorage.setItem('de.'+window.PAGE.slug+'.pos', JSON.stringify(v)); } catch(e){} },
    celebrate: () => celebrate(),
    speak: t => speak(t),
    gloss: c => gloss(c),
    norm, arr: x => arr(x), shuffle
  };
  return {init, exportAll, exportMany, mountTrainer, player};
})();
