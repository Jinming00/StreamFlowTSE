/* StreamFlowTSE demo page. Two parts: the streaming replay at the top and the sample cards below.
   The replay is a pure function of stream time t (seconds since the first input sample), so seeking and switching need no extra state. */
(function () {
  'use strict';
  var $ = function (id) { return document.getElementById(id); };
  var S = window.SFT, HIST = 1.024, TAIL = (510 - 128) / 16000;
  var calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
  var stopCards = function () {}, stopLive = function () {};

  /* ---------- streaming replay ---------- */
  var st = { sample: 3, chunk: 512, listen: 'out', speed: 1, t: 0, mode: 'idle', poster: true }; // mode: idle | play; poster: still picture shown before the first play
  var ctx = null, nodes = null, clock = null, buffers = {}, scripts = {}, images = {}, raf = 0, token = 0, refNode = null;
  var mix = $('c-mix'), out = $('c-out'), seek = $('seek'), playBtn = $('play'), wordEls = [];

  function model() {
    var c = S.chunks[st.chunk], C = st.chunk / 1000, dur = S.samples[st.sample].dur, comp = c.rtf * C;
    // The first chunk uses the measured first-output latency, later chunks the average compute (real-time factor x chunk).
    var delay = C + Math.max(comp, c.first - C) + TAIL;
    return { C: C, N: c.nfe, dur: dur, comp: comp, first: c.first, delay: delay, last: Math.ceil(dur / C - 1e-6) - 1, end: dur + delay };
  }
  function due(m, k) { return Math.min((k + 1) * m.C, m.dur) + (k === 0 ? m.first - m.C : m.comp); }
  function state(m, t) {
    var k = Math.min(Math.floor(t / m.C) + 1, m.last), done = -1;
    for (; k >= 0; k--) if (due(m, k) <= t) { done = k; break; }
    var cur = Math.min(done + 1, m.last), start = Math.min((cur + 1) * m.C, m.dur);
    return { done: done, frontier: done < 0 ? 0 : Math.min((done + 1) * m.C, m.dur), cur: cur, finished: done === m.last,
      now: Math.min(t, m.dur), q: done < m.last && t >= start ? (t - start) / (due(m, cur) - start) : 0 };
  }

  function image(name) {
    var key = st.sample + '_' + name;
    if (!images[key]) { images[key] = new Image(); images[key].onload = draw; images[key].src = 'spec/' + key + '.jpg'; }
    return images[key].complete && images[key].naturalWidth ? images[key] : null;
  }
  function fit(cv) {
    var r = Math.min(window.devicePixelRatio || 1, 2), w = Math.round(cv.clientWidth * r), h = Math.round(cv.clientHeight * r);
    if (cv.width !== w || cv.height !== h) { cv.width = w; cv.height = h; }
    var g = cv.getContext('2d'); g.setTransform(r, 0, 0, r, 0, 0); g.clearRect(0, 0, w / r, h / r); g.globalAlpha = 1;
    return { g: g, w: w / r, h: h / r };
  }
  function strip(p, img, m, a, b, alpha) {
    if (!img || b <= a) return;
    var s = img.naturalWidth / m.dur, x = p.w / m.dur;
    p.g.globalAlpha = alpha == null ? 1 : alpha;
    p.g.drawImage(img, a * s, 0, (b - a) * s, img.naturalHeight, a * x, 0, (b - a) * x, p.H);
    p.g.globalAlpha = 1;
  }
  function hatch(p, x0, x1) {
    var g = p.g; if (x1 - x0 < 1) return;
    g.save(); g.beginPath(); g.rect(x0, 0, x1 - x0, p.H); g.clip(); g.strokeStyle = '#a3aec3'; g.lineWidth = 1; g.beginPath();
    for (var x = Math.floor((x0 - p.H) / 9) * 9; x < x1; x += 9) { g.moveTo(x, p.H); g.lineTo(x + p.H, 0); }
    g.stroke(); g.restore();
  }
  function lane(cv, m, s, isOut) {
    var p = fit(cv), g = p.g, X = function (t) { return t / m.dur * p.w; };
    p.H = p.h - 9;                                        // the last 9 px hold the history bar
    g.fillStyle = '#fff'; g.fillRect(0, 0, p.w, p.H);
    var gridStep = m.C * p.w / m.dur;
    if (gridStep > 14) { g.fillStyle = '#e3e9f3'; for (var i = 1; i <= m.last; i++) g.fillRect(Math.round(X(i * m.C)), 0, 1, p.H); }
    var a = s.cur * m.C, b = Math.min(a + m.C, m.dur);
    if (!isOut) strip(p, image('mixture'), m, 0, s.now);
    else {
      strip(p, image('sft' + st.chunk), m, 0, s.frontier);
      if (!s.finished) {
        hatch(p, X(s.frontier), X(s.now));
        if (s.q > 0) {                                    // Euler steps: the chunk moves from mixture to target speech
          strip(p, image('mixture'), m, a, b);
          strip(p, image('sft' + st.chunk), m, a, b, Math.min(1, Math.floor(s.q * m.N + 1) / m.N));
        }
      }
      if (!calm && s.done >= 0 && m.C / st.speed >= .25 && st.mode !== 'idle') { // short highlight on the chunk just emitted
        var age = (st.t - due(m, s.done)) / st.speed;
        if (age >= 0 && age < .4) { g.fillStyle = 'rgba(255,255,255,' + (.3 * (1 - age / .4)) + ')'; g.fillRect(X(s.done * m.C), 0, X(s.frontier) - X(s.done * m.C), p.H); }
      }
    }
    if (!s.finished && st.t > 0) {
      var h0 = Math.max(0, a - HIST);
      if (a > h0) { g.fillStyle = '#2a9d68'; g.fillRect(X(h0), p.h - 5, X(a) - X(h0) - 1, 4); }
      g.strokeStyle = '#2f7de1'; g.lineWidth = 2; g.strokeRect(X(a) + 1, 1, Math.max(2, X(b) - X(a) - 2), p.H - 2);
    }
    // White line with a dark edge: what you hear. In the output lane it trails by the playback delay.
    var head = isOut ? st.t - m.delay : st.t, on = (st.listen === 'out') === isOut && st.mode === 'play' && st.speed === 1;
    if (on && head >= 0 && head <= m.dur) {
      g.fillStyle = '#111a2e'; g.fillRect(X(head) - 2, 0, 4, p.H); g.fillStyle = '#fff'; g.fillRect(X(head) - 1, 0, 2, p.H);
      g.beginPath(); g.moveTo(X(head) - 6, 0); g.lineTo(X(head) + 6, 0); g.lineTo(X(head), 8); g.fill();
    }
  }
  function text(el, v) { if (el.textContent !== v) el.textContent = v; }
  function draw() {
    var m = model(), s = state(m, st.t);
    lane(mix, m, s, false); lane(out, m, s, true);
    text($('n-in'), s.now.toFixed(2) + ' s received'); text($('n-out'), s.frontier.toFixed(2) + ' s extracted');
    $('wait').firstChild.style.width = 100 * s.now / m.dur + '%';
    text($('n-off'), st.t >= m.dur ? 'can start only now, after ' + m.dur.toFixed(1) + ' s' : st.t > 0 ? 'waiting for the utterance to end' : 'needs the whole utterance');
    wordEls.forEach(function (w) { w.el.classList.toggle('on', s.finished || s.frontier >= w.end - .02); });
    if (document.activeElement !== seek || st.mode === 'play') seek.value = Math.round(1000 * st.t / m.end);
    seek.setAttribute('aria-valuetext', st.t.toFixed(1) + ' seconds');
  }
  function labels() {
    var c = S.chunks[st.chunk];
    var first = Math.round(c.first * 1000), n = function (v) { return v.toLocaleString('en-US'); };
    $('s-first').innerHTML = n(first) + ' ms <small>= ' + n(st.chunk) + ' chunk + ' + (first - st.chunk) + ' compute</small>'; // measured compute of the first chunk
    $('s-rtf').textContent = c.rtf.toFixed(3);
    $('s-load').firstChild.style.width = 100 * c.rtf + '%';
    playBtn.classList.toggle('on', st.mode === 'play');
    playBtn.lastElementChild.textContent = st.mode === 'play' ? 'Pause' : 'Play';
  }
  function setWords() {
    var box = $('words'); box.textContent = '';
    wordEls = S.samples[st.sample].words.map(function (w, i) {
      var e = document.createElement('span'); e.textContent = w[0]; if (i) box.append(' '); box.append(e); return { el: e, end: w[2] };
    });
  }

  function audio() { if (!ctx) ctx = new (window.AudioContext || window.webkitAudioContext)(); if (ctx.state !== 'running') ctx.resume(); return ctx; }
  function load(sample) { // resolves to {name: AudioBuffer}; the clips are base64 so that this also works from disk
    if (buffers[sample]) return buffers[sample];
    return buffers[sample] = new Promise(function (ok, bad) {
      var e = scripts[sample] = document.createElement('script'); e.src = 'live/' + sample + '.js'; e.onload = ok; e.onerror = bad; document.head.append(e);
    }).then(function () {
      var b = window.SFT_LIVE[sample];
      return Promise.all(Object.keys(b).map(function (k) {
        var r = atob(b[k]), u = new Uint8Array(r.length); for (var i = 0; i < r.length; i++) u[i] = r.charCodeAt(i);
        return new Promise(function (ok, bad) { audio().decodeAudioData(u.buffer, ok, bad); }).then(function (x) { return [k, x]; });
      }));
    }).then(function (l) { var o = {}; l.forEach(function (x) { o[x[0]] = x[1]; }); return o; })
      .catch(function (e) { buffers[sample] = null; throw e; });
  }
  function silence() { if (nodes) { nodes.forEach(function (n) { try { n.src.stop(); } catch (e) {} n.gain.disconnect(); }); nodes = null; } }
  function gains() { if (nodes) nodes.forEach(function (n) { n.gain.gain.setTargetAtTime(n.name === st.listen ? 1 : 0, ctx.currentTime, .012); }); }
  function schedule(buf) {
    silence(); var m = model(), at = ctx.currentTime + .04;
    clock = { t0: st.t, at: at, now: function () { return ctx.currentTime - (ctx.outputLatency || 0); } };
    if (st.speed !== 1) return;
    nodes = [['mix', buf.mixture, 0], ['out', buf['sft' + st.chunk], m.delay]].map(function (x) {
      var n = { name: x[0], src: ctx.createBufferSource(), gain: ctx.createGain() };
      n.src.buffer = x[1]; n.gain.gain.value = n.name === st.listen ? 1 : 0; n.src.connect(n.gain).connect(ctx.destination);
      var pos = st.t - x[2]; if (pos < 0) n.src.start(at - pos, 0); else if (pos < x[1].duration) n.src.start(at, pos);
      return n;
    });
  }
  function tick() {
    raf = 0; if (st.mode === 'idle') return;
    var m = model(); st.t = Math.min(m.end, Math.max(st.t, clock.t0 + (clock.now() - clock.at) * st.speed));
    if (st.t >= m.end) { halt(); draw(); return; }
    draw(); raf = requestAnimationFrame(tick);
  }
  function halt() { token++; st.mode = 'idle'; silence(); labels(); }
  function run() { // start or restart sound from st.t
    var my = ++token; if (st.poster) { st.poster = false; st.t = 0; } stopRef(); stopCards(); audio();
    return load(st.sample).then(function (buf) {
      if (my !== token) return; schedule(buf); st.mode = 'play'; labels(); if (!raf) raf = requestAnimationFrame(tick);
    }).catch(function () { if (my === token) { halt(); $('play').lastElementChild.textContent = 'Audio failed to load'; } });
  }
  function jump(t) { var was = st.mode === 'play'; st.poster = false; st.t = Math.max(0, Math.min(model().end, t)); draw(); if (was) run(); }

  playBtn.addEventListener('click', function () {
    if (st.mode === 'play') { halt(); draw(); return; }
    if (st.t >= model().dur) st.t = 0;
    run();
  });
  function resume() { if (st.t >= model().dur) st.t = 0; labels(); draw(); run(); } // a new setting plays at once, from the same position
  function radios(id, fn) { $(id).addEventListener('change', function (e) { fn(e.target.value); }); }
  radios('pick-sample', function (v) { halt(); st.sample = +v; st.poster = false; st.t = 0; setWords(); labels(); draw(); run(); });
  radios('pick-chunk', function (v) { st.chunk = +v; resume(); });
  radios('pick-listen', function (v) { st.listen = v; gains(); draw(); });
  radios('pick-speed', function (v) { st.speed = +v; resume(); });
  seek.addEventListener('input', function () { jump(seek.value / 1000 * model().end); });
  [mix, out].forEach(function (c) { c.addEventListener('click', function (e) { var r = c.getBoundingClientRect(); jump((e.clientX - r.left) / r.width * model().dur); }); });

  var refBtns = Array.prototype.slice.call(document.querySelectorAll('[data-clip]')); // enrollment and ground truth, played on their own
  function stopRef() { if (refNode) { var n = refNode; refNode = null; try { n.stop(); } catch (e) {} } refBtns.forEach(function (b) { b.classList.remove('on'); }); }
  refBtns.forEach(function (btn) {
    btn.addEventListener('click', function () {
      if (btn.classList.contains('on')) { stopRef(); return; }
      halt(); stopCards(); stopRef(); audio(); draw();
      var my = token;
      load(st.sample).then(function (b) {
        if (my !== token) return; stopRef();
        var n = refNode = ctx.createBufferSource(); n.buffer = b[btn.dataset.clip]; n.connect(ctx.destination); n.start();
        n.onended = function () { if (refNode === n) stopRef(); }; btn.classList.add('on');
      }).catch(function () {});
    });
  });
  stopLive = function () { if (st.mode !== 'idle') { halt(); draw(); } stopRef(); };

  /* ---------- sample cards ---------- */
  var cards = Array.prototype.map.call(document.querySelectorAll('.card'), function (el) {
    var dur = +el.dataset.dur, tiles = Array.prototype.slice.call(el.querySelectorAll('.tile')), btn = el.querySelector('.transport button');
    var bar = el.querySelector('.transport input'), time = el.querySelector('output'), cur = null, pos = 0, on = false, sounds = {}, loop = 0;
    function sound(tile) {
      var src = tile.dataset.src;
      if (!sounds[src]) { sounds[src] = new Audio(src); sounds[src].preload = 'auto'; sounds[src].addEventListener('ended', function () { if (cur === tile) { if (!free(tile)) pos = 0; on = false; sync(); } }); }
      return sounds[src];
    }
    function free(t) { return 'free' in t.dataset; }
    function sync() {
      btn.classList.toggle('on', on); btn.lastElementChild.textContent = on ? 'Pause' : 'Play';
      tiles.forEach(function (t) {
        t.setAttribute('aria-pressed', String(on && t === cur));
        var pic = t.firstElementChild, a = free(t) ? (sounds[t.dataset.src] && t === cur && on ? sounds[t.dataset.src].currentTime / (sounds[t.dataset.src].duration || 1) : 0) : pos / dur;
        pic.style.setProperty('--w', pic.clientWidth - 2 + 'px'); pic.style.setProperty('--p', Math.min(1, a)); pic.style.setProperty('--o', t === cur && a > 0 ? 1 : 0); // position line only on the selected system
      });
      bar.value = Math.round(1000 * pos / dur); time.textContent = pos.toFixed(1) + ' / ' + dur.toFixed(1) + ' s';
    }
    function frame() { loop = 0; if (!on) return; if (!free(cur)) pos = Math.min(dur, sounds[cur.dataset.src].currentTime); sync(); loop = requestAnimationFrame(frame); }
    function pause() { if (cur && on) sound(cur).pause(); on = false; sync(); }
    function start(tile) {
      stopLive(); cards.forEach(function (c) { if (c.el !== el) c.pause(); });
      var old = cur && on && cur !== tile ? sound(cur) : null, a = sound(tile);
      var go = function () {
        a.currentTime = free(tile) ? 0 : Math.min(pos, Math.max(0, (a.duration || dur) - .05));
        a.play().then(function () { if (old) old.pause(); }).catch(function () { if (cur === tile) { on = false; sync(); } });
        if (!loop) loop = requestAnimationFrame(frame);
      };
      cur = tile; on = true; sync(); // warm the other clips of this card so that switching is immediate
      if (a.readyState >= 1) go(); else { a.addEventListener('loadedmetadata', function () { if (cur === tile && on) go(); if (old) old.pause(); }, { once: true }); a.load(); }
      tiles.forEach(function (t) { sound(t); });
    }
    tiles.forEach(function (t) { t.addEventListener('click', function () { if (on && cur === t) pause(); else start(t); }); });
    btn.addEventListener('click', function () { if (on) pause(); else start(cur && !free(cur) ? cur : tiles[0]); });
    bar.addEventListener('input', function () { pos = bar.value / 1000 * dur; if (cur && on && !free(cur)) sound(cur).currentTime = pos; sync(); });
    sync();
    return { el: el, pause: pause, sync: sync };
  });
  stopCards = function () { cards.forEach(function (c) { c.pause(); }); };

  $('pick-table').addEventListener('change', function (e) { // results table: show the streaming rows of one chunk size
    Array.prototype.forEach.call(document.querySelectorAll('#results tbody[data-chunk]'), function (b) { b.hidden = b.dataset.chunk !== e.target.value; }); });

  var wait = 0;
  addEventListener('resize', function () { clearTimeout(wait); wait = setTimeout(function () { draw(); cards.forEach(function (c) { c.sync(); }); }, 60); });
  ['sample', 'chunk', 'listen', 'speed', 'table'].forEach(function (n) { // browsers restore form state on reload: go back to the defaults
    var d = document.querySelector('input[name=' + n + '][checked]'); if (d) d.checked = true; });
  st.t = model().dur * .59; setWords(); labels(); draw(); // still picture in mid-stream; browsers allow sound only after a click
  window.__live = { st: st, model: model, state: state, draw: draw, halt: halt };
})();
