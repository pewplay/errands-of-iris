/* Errands of Iris — original PewPlay game, written from scratch.
   A unicorn drills underground for rainbow dust: momentum fades as you dig,
   clay drains it fast, dense dust patches restore it, and resurfacing grows
   a rainbow for Iris. Graphics and sounds are generated from code. */
(function () {
  'use strict';

  var PREFIX = 'errands-of-iris:';
  function store(key, value) {
    try {
      if (value === undefined) { var v = localStorage.getItem(PREFIX + key); return v === null ? null : JSON.parse(v); }
      localStorage.setItem(PREFIX + key, JSON.stringify(value));
    } catch (e) { /* private mode */ }
    return null;
  }
  function $(id) { return document.getElementById(id); }
  function clamp(v, a, b) { return v < a ? a : (v > b ? b : v); }
  function lerp(a, b, t) { return a + (b - a) * t; }
  function angDiff(a, b) { var d = (a - b) % (Math.PI * 2); if (d > Math.PI) d -= Math.PI * 2; if (d < -Math.PI) d += Math.PI * 2; return d; }
  function mulberry32(seed) {
    var a = seed >>> 0;
    return function () {
      a |= 0; a = (a + 0x6D2B79F5) | 0;
      var t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  var WORLD_W = 2600, MAX_DEPTH = 1500, SKY = 320;
  var MODES = {
    gentle:  { label: 'Gentle errand', drag: 0.60, startSpeed: 390, clay: 25, stall: 58,  scoreMul: 1 },
    classic: { label: 'Classic',       drag: 1.00, startSpeed: 355, clay: 34, stall: 70,  scoreMul: 1 },
    swift:   { label: 'Swift errand',  drag: 1.38, startSpeed: 390, clay: 41, stall: 80,  scoreMul: 1.5 }
  };
  var DRAG = { air: 0, tunnel: 2.5, topsoil: 20, sand: 15, clay: 58, rock: 135 };
  var MAX_SPEED = 570, TURN = 2.75;

  var els = {
    play: $('play'), start: $('start'), canvas: $('game'), banner: $('banner'), live: $('live'),
    dust: $('stat-dust'), speed: $('stat-speed'), depth: $('stat-depth'), score: $('stat-score'),
    momentum: $('momentum'), momentumFill: $('momentum-fill'), momentumStall: $('momentum-stall'),
    btnPlay: $('btn-play'), btnPause: $('btn-pause'), btnSound: $('btn-sound'), record: $('record'),
    btnFs: $('btn-fullscreen'), hudModeName: $('hud-mode-name'), dragRing: $('drag-ring'), dragKnob: $('drag-knob'),
    overlay: $('overlay'), ovTitle: $('ov-title'), ovName: $('ov-name'), ovText: $('ov-text'),
    ovPrimary: $('ov-primary'), ovSecondary: $('ov-secondary'), ovTertiary: $('ov-tertiary')
  };
  var ctx = els.canvas.getContext('2d');
  var reducedMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  var mode = store('mode') || 'classic';
  if (!MODES[mode]) mode = 'classic';
  var muted = !!store('muted');

  var S = null;           // run state
  var phase = 'menu';     // menu | playing | paused | rainbow | ended
  var keys = {};
  var dragVec = null;
  var cam = { x: 600, y: 200, scale: 0.7 };
  var particles = [];
  var bannerTimer = 0;
  var lastAnnounce = {};
  var terrain = null;     // offscreen canvas, scale 0.5, origin y=-SKY

  /* ---------------- sound (WebAudio, from code) ---------------- */
  var audio = null;
  function ensureAudio() {
    if (audio || muted) return;
    try {
      var AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      audio = { ctx: new AC(), master: null };
      audio.master = audio.ctx.createGain();
      audio.master.gain.value = 0.5;
      audio.master.connect(audio.ctx.destination);
    } catch (e) { audio = null; }
  }
  function tone(freq, dur, type, gain, when, slideTo) {
    if (!audio || muted) return;
    var t = audio.ctx.currentTime + (when || 0);
    var o = audio.ctx.createOscillator(), g = audio.ctx.createGain();
    o.type = type || 'sine'; o.frequency.setValueAtTime(freq, t);
    if (slideTo) o.frequency.exponentialRampToValueAtTime(slideTo, t + dur);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(gain || 0.12, t + 0.015);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g); g.connect(audio.master);
    o.start(t); o.stop(t + dur + 0.05);
  }
  var sfx = {
    speck: function (n) { tone(880 + (n % 12) * 55, 0.12, 'sine', 0.05); },
    patch: function () { [523, 659, 784, 1047].forEach(function (f, i) { tone(f, 0.22, 'triangle', 0.10, i * 0.06); }); },
    prism: function () { [784, 988, 1175, 1568].forEach(function (f, i) { tone(f, 0.3, 'sine', 0.11, i * 0.07); }); },
    clay: function () { tone(140, 0.18, 'sawtooth', 0.045, 0, 90); },
    stall: function () { tone(320, 0.7, 'triangle', 0.12, 0, 110); },
    rainbow: function () { [392, 523, 659, 784, 1047, 1319].forEach(function (f, i) { tone(f, 0.5, 'sine', 0.10, i * 0.11); }); },
    dive: function () { tone(500, 0.35, 'sine', 0.09, 0, 980); }
  };

  /* ---------------- world generation (seeded) ---------------- */
  function rockLine(x, phaseSeed) {
    return 1290 + 55 * Math.sin(x * 0.0038 + phaseSeed) + 30 * Math.sin(x * 0.0107 + phaseSeed * 2.1);
  }
  function generate(seed, modeKey) {
    var rng = mulberry32(seed);
    var cfg = MODES[modeKey];
    var clay = [];
    for (var i = 0; i < cfg.clay; i++) {
      var cy = 120 + Math.pow(rng(), 0.8) * 1080;
      clay.push({
        x: 60 + rng() * (WORLD_W - 120), y: cy,
        rx: 58 + rng() * 96, ry: 27 + rng() * 40,
        rot: (rng() - 0.5) * 0.7
      });
    }
    var patches = [], specks = [];
    for (var p = 0; p < 46; p++) {
      var px = 90 + rng() * (WORLD_W - 180);
      var py = 100 + Math.pow(rng(), 1.3) * 1150;
      var pr = 48 + rng() * 42;
      var count = 16 + Math.floor(rng() * 15);
      var patch = { x: px, y: py, r: pr, total: count, got: 0, done: false, hue: Math.round((py / 3.6) % 360) };
      patches.push(patch);
      for (var k = 0; k < count; k++) {
        var ang = rng() * Math.PI * 2, dist = Math.abs(rng() + rng() - 1) * pr;
        specks.push({
          x: clamp(px + Math.cos(ang) * dist, 24, WORLD_W - 24),
          y: clamp(py + Math.sin(ang) * dist * 0.78, 36, MAX_DEPTH - 60),
          patch: patch, taken: false, tw: rng() * Math.PI * 2
        });
      }
    }
    for (var s = 0; s < 430; s++) {
      var sy = 50 + Math.pow(rng(), 1.15) * 1220;
      specks.push({ x: 30 + rng() * (WORLD_W - 60), y: sy, patch: null, taken: false, tw: rng() * Math.PI * 2 });
    }
    var prisms = [];
    for (var q = 0; q < 7; q++) {
      prisms.push({ x: 140 + rng() * (WORLD_W - 280), y: 760 + rng() * 480, taken: false, tw: rng() * Math.PI * 2 });
    }
    var flowers = [];
    for (var f = 0; f < 130; f++) flowers.push({ x: rng() * WORLD_W, hue: Math.floor(rng() * 360), r: 2.4 + rng() * 2.4 });
    var trees = [];
    for (var t = 0; t < 9; t++) trees.push({ x: 120 + t * 290 + rng() * 130, s: 0.8 + rng() * 0.55 });
    return { clay: clay, patches: patches, specks: specks, prisms: prisms, flowers: flowers, trees: trees, rockPhase: rng() * 10, seed: seed };
  }
  function materialAt(w, x, y) {
    if (y < 0) return 'air';
    if (y > rockLine(x, w.rockPhase)) return 'rock';
    for (var i = 0; i < w.clay.length; i++) {
      var b = w.clay[i];
      var dx = x - b.x, dy = y - b.y;
      if (Math.abs(dx) > b.rx + 4 || Math.abs(dy) > b.ry + b.rx * 0.4) continue;
      var c = Math.cos(-b.rot), sn = Math.sin(-b.rot);
      var lx = dx * c - dy * sn, ly = dx * sn + dy * c;
      if ((lx * lx) / (b.rx * b.rx) + (ly * ly) / (b.ry * b.ry) <= 1) return 'clay';
    }
    return y < 64 ? 'topsoil' : 'sand';
  }

  /* ---------------- terrain prerender ---------------- */
  function renderTerrain(w) {
    var scale = 0.5, H = SKY + MAX_DEPTH + 140;
    var c = document.createElement('canvas');
    c.width = Math.ceil(WORLD_W * scale); c.height = Math.ceil(H * scale);
    var g = c.getContext('2d');
    g.scale(scale, scale); g.translate(0, SKY);
    var rng = mulberry32(w.seed ^ 0x9e3779b9);
    // strata bands
    var bands = [
      [0, 64, '#6b4423'], [64, 300, '#c98d4e'], [300, 580, '#b97a3e'],
      [580, 880, '#a36534'], [880, 1160, '#8a5129'], [1160, MAX_DEPTH + 140, '#6e3f20']
    ];
    bands.forEach(function (band, bi) {
      g.fillStyle = band[2];
      g.beginPath(); g.moveTo(0, band[1] + 160);
      g.lineTo(0, band[0]);
      for (var x = 0; x <= WORLD_W; x += 65) {
        g.lineTo(x, band[0] + (bi === 0 ? 0 : Math.sin(x * 0.006 + bi * 2.4) * 16 + Math.sin(x * 0.017 + bi) * 6));
      }
      g.lineTo(WORLD_W, band[1] + 160); g.closePath(); g.fill();
    });
    // speckles in the earth
    for (var i = 0; i < 5200; i++) {
      var sx = rng() * WORLD_W, sy = 8 + rng() * (MAX_DEPTH - 10);
      g.fillStyle = rng() < 0.5 ? 'rgba(255,226,180,0.20)' : 'rgba(46,26,12,0.22)';
      g.beginPath(); g.arc(sx, sy, 1.4 + rng() * 2.6, 0, Math.PI * 2); g.fill();
    }
    // clay blobs: darker + diagonal hatch (readable without colour)
    w.clay.forEach(function (b) {
      g.save(); g.translate(b.x, b.y); g.rotate(b.rot);
      g.fillStyle = '#7c4a26';
      g.beginPath(); g.ellipse(0, 0, b.rx, b.ry, 0, 0, Math.PI * 2); g.fill();
      g.clip();
      g.strokeStyle = 'rgba(52,30,14,0.55)'; g.lineWidth = 5;
      for (var hx = -b.rx - b.ry; hx < b.rx + b.ry; hx += 26) {
        g.beginPath(); g.moveTo(hx, b.ry + 6); g.lineTo(hx + b.ry * 1.4, -b.ry - 6); g.stroke();
      }
      g.restore();
      g.save(); g.translate(b.x, b.y); g.rotate(b.rot);
      g.strokeStyle = 'rgba(255,220,170,0.28)'; g.lineWidth = 3;
      g.beginPath(); g.ellipse(0, 0, b.rx, b.ry, 0, 0, Math.PI * 2); g.stroke();
      g.restore();
    });
    // pebbles, roots and fossil spirals in the earth
    for (var pb = 0; pb < 260; pb++) {
      var px2 = rng() * WORLD_W, py2 = 90 + rng() * (MAX_DEPTH - 160);
      g.fillStyle = rng() < 0.5 ? 'rgba(255,226,180,0.16)' : 'rgba(46,26,12,0.20)';
      g.beginPath(); g.ellipse(px2, py2, 6 + rng() * 13, 4 + rng() * 7, rng() * 3, 0, Math.PI * 2); g.fill();
    }
    g.strokeStyle = 'rgba(70,42,18,0.5)'; g.lineWidth = 3.4; g.lineCap = 'round';
    for (var rt = 0; rt < 42; rt++) {
      var rx3 = rng() * WORLD_W, len = 60 + rng() * 150;
      g.beginPath(); g.moveTo(rx3, 6);
      g.quadraticCurveTo(rx3 + (rng() * 70 - 35), len * 0.55, rx3 + (rng() * 110 - 55), len);
      g.stroke();
    }
    g.strokeStyle = 'rgba(255,240,210,0.26)'; g.lineWidth = 3;
    for (var fs2 = 0; fs2 < 16; fs2++) {
      var fx = rng() * WORLD_W, fy = 420 + rng() * 820;
      g.beginPath();
      for (var fa = 0; fa < Math.PI * 5; fa += 0.35) {
        var fr = 2 + fa * 2.6, fpx = fx + Math.cos(fa) * fr, fpy = fy + Math.sin(fa) * fr;
        if (fa === 0) g.moveTo(fpx, fpy); else g.lineTo(fpx, fpy);
      }
      g.stroke();
    }
    // rock floor
    g.fillStyle = '#4c4356';
    g.beginPath(); g.moveTo(0, MAX_DEPTH + 140);
    for (var rx = 0; rx <= WORLD_W; rx += 40) g.lineTo(rx, rockLine(rx, w.rockPhase));
    g.lineTo(WORLD_W, MAX_DEPTH + 140); g.closePath(); g.fill();
    g.strokeStyle = 'rgba(210,200,235,0.35)'; g.lineWidth = 4;
    g.beginPath();
    for (var rx2 = 0; rx2 <= WORLD_W; rx2 += 40) { var ry = rockLine(rx2, w.rockPhase); if (rx2 === 0) g.moveTo(rx2, ry); else g.lineTo(rx2, ry); }
    g.stroke();
    for (var r = 0; r < 700; r++) {
      var px = rng() * WORLD_W, py = rockLine(px, w.rockPhase) + rng() * 190;
      g.fillStyle = rng() < 0.5 ? 'rgba(255,255,255,0.10)' : 'rgba(0,0,0,0.25)';
      g.beginPath(); g.arc(px, py, 2 + rng() * 5, 0, Math.PI * 2); g.fill();
    }
    // grass strip
    var grad = g.createLinearGradient(0, -16, 0, 10);
    grad.addColorStop(0, '#57c46e'); grad.addColorStop(1, '#2f8f47');
    g.fillStyle = grad; g.fillRect(0, -14, WORLD_W, 24);
    g.strokeStyle = '#3fae5a'; g.lineWidth = 3; g.lineCap = 'round';
    for (var gx = 4; gx < WORLD_W; gx += 13) {
      var gh = 8 + rng() * 10;
      g.beginPath(); g.moveTo(gx, -12); g.quadraticCurveTo(gx + 3, -12 - gh * 0.6, gx + (rng() * 8 - 4), -12 - gh); g.stroke();
    }
    return c;
  }

  /* ---------------- run setup ---------------- */
  function newRun(modeKey, seed) {
    var world = generate(seed, modeKey);
    terrain = renderTerrain(world);
    S = {
      mode: modeKey, seed: seed, world: world, t: 0,
      x: 280, y: -205, heading: 0.82, speed: MODES[modeKey].startSpeed,
      dust: 0, dustPts: 0, tunnelPts: 0, maxDepth: 0,
      entryX: null, exitX: null, wasUnder: false, ended: null, doubleRainbow: false,
      tunnel: [], tunnelGrid: {}, lastTunnelPt: null, newTunnel: 0,
      material: 'air', lowWarned: false, patchStreak: 0, patchStreakT: 0,
      rainbowT: 0, finalScore: 0, best: store('best-' + modeKey) || 0, newBest: false
    };
    particles = [];
    cam.x = S.x + 260; cam.y = 120;
    updateHUD(true);
  }
  function start(modeKey, seed) {
    mode = MODES[modeKey] ? modeKey : mode;
    store('mode', mode);
    syncModeButtons();
    newRun(mode, seed == null ? (Math.floor(Math.random() * 900000) + 100000) : seed);
    els.start.classList.add('hidden');
    els.play.classList.remove('hidden');
    document.body.classList.add('playing');
    hideOverlay();
    phase = 'playing';
    resize();
    announce(MODES[mode].label + '. Dive! Steer with arrow keys or drag.');
    els.canvas.focus && els.canvas.setAttribute('tabindex', '-1');
  }
  function toMenu() {
    phase = 'menu';
    hideOverlay();
    els.play.classList.add('hidden');
    els.start.classList.remove('hidden');
    document.body.classList.remove('playing');
    syncRecord();
  }

  /* ---------------- scoring ---------------- */
  function liveScore() {
    if (!S) return 0;
    var base = S.dustPts + S.tunnelPts + Math.round(S.maxDepth * 0.6);
    return Math.round(base * MODES[S.mode].scoreMul);
  }
  function finish(kind) {
    S.ended = kind;
    S.exitX = kind === 'resurfaced' ? S.x : S.entryX;
    var span = Math.abs((S.exitX || 0) - (S.entryX || 0));
    S.doubleRainbow = kind === 'resurfaced' && span >= 420 && span <= 1950 && S.dust >= 12;
    var base = S.dustPts + S.tunnelPts + Math.round(S.maxDepth * 0.6)
      + (kind === 'resurfaced' ? 150 : 0) + (S.doubleRainbow ? 300 : 0);
    S.finalScore = Math.round(base * MODES[S.mode].scoreMul);
    if (S.finalScore > S.best) { S.best = S.finalScore; S.newBest = true; store('best-' + S.mode, S.best); }
    phase = 'rainbow';
    S.rainbowT = reducedMotion ? 1 : 0;
    if (kind === 'stalled') { sfx.stall(); banner('Out of momentum…'); }
    else if (S.doubleRainbow) banner('Double rainbow! +300');
    else banner('Rainbow grown!');
    sfx.rainbow();
    announce(kind === 'stalled'
      ? 'You stalled underground. The rainbow floods the tunnel and washes you out. Score ' + S.finalScore + '.'
      : (S.doubleRainbow ? 'Double rainbow! ' : 'You resurfaced and grew a rainbow. ') + 'Score ' + S.finalScore + '.');
    updateHUD(true);
  }
  function showEndPanel() {
    phase = 'ended';
    var span = Math.round(Math.abs((S.exitX || 0) - (S.entryX || 0)) / 10);
    els.ovTitle.textContent = MODES[S.mode].label + ' · seed ' + S.seed;
    els.ovName.textContent = S.ended === 'stalled' ? 'Washed out by rainbow'
      : (S.doubleRainbow ? 'A double rainbow!' : 'Iris has her bridge');
    els.ovText.innerHTML =
      (S.ended === 'stalled'
        ? 'Momentum ran out at <strong>' + Math.round(S.maxDepth / 10) + ' m</strong> deep, so the gathered dust flooded back through your tunnel and carried you out.'
        : 'You burst back into daylight <strong>' + span + ' m</strong> from your entry hole' +
          (S.doubleRainbow ? ' — the perfect stretch for a second bow.' : '. Come up 42–195 m from the entry for a double rainbow.')) +
      '<br><br>Dust <strong>' + S.dust + '</strong> · deepest <strong>' + Math.round(S.maxDepth / 10) + ' m</strong>' +
      ' · new tunnel <strong>' + Math.round(S.newTunnel / 10) + ' m</strong>' +
      '<br>Score <strong>' + S.finalScore + '</strong>' +
      (S.newBest ? ' — <strong>new best!</strong>' : ' · best ' + S.best);
    els.ovPrimary.textContent = 'Dive again';
    els.ovSecondary.textContent = 'Same seed again';
    els.ovTertiary.textContent = 'Main menu';
    els.overlay.classList.remove('hidden');
    els.ovPrimary.focus();
  }
  function showPause() {
    phase = 'paused';
    els.ovTitle.textContent = MODES[S.mode].label + ' · seed ' + S.seed;
    els.ovName.textContent = 'Paused';
    els.ovText.innerHTML = 'Dust <strong>' + S.dust + '</strong> · depth <strong>' + Math.round(Math.max(0, S.y) / 10) +
      ' m</strong> · score <strong>' + liveScore() + '</strong>. Momentum is holding its breath.';
    els.ovPrimary.textContent = 'Resume';
    els.ovSecondary.textContent = 'Restart same seed';
    els.ovTertiary.textContent = 'Main menu';
    els.overlay.classList.remove('hidden');
    els.ovPrimary.focus();
  }
  function hideOverlay() { els.overlay.classList.add('hidden'); }

  /* ---------------- simulation ---------------- */
  function inTunnel(x, y) {
    var cx = Math.floor(x / 36), cy = Math.floor(y / 36);
    for (var i = -1; i <= 1; i++) for (var j = -1; j <= 1; j++) {
      var cell = S.tunnelGrid[(cx + i) + ',' + (cy + j)];
      if (!cell) continue;
      for (var k = 0; k < cell.length; k++) {
        var p = cell[k];
        if (S.t - p.t < 1.1) continue;
        var dx = p.x - x, dy = p.y - y;
        if (dx * dx + dy * dy < 900) return true;
      }
    }
    return false;
  }
  function desiredHeading() {
    if (dragVec) return Math.atan2(dragVec.y, dragVec.x);
    var dx = (keys.right ? 1 : 0) - (keys.left ? 1 : 0);
    var dy = (keys.down ? 1 : 0) - (keys.up ? 1 : 0);
    if (dx || dy) return Math.atan2(dy, dx);
    return null;
  }
  function burst(x, y, hue, n, spread) {
    if (reducedMotion) return;
    for (var i = 0; i < n && particles.length < 240; i++) {
      var a = Math.random() * Math.PI * 2, v = 30 + Math.random() * (spread || 90);
      particles.push({ x: x, y: y, vx: Math.cos(a) * v, vy: Math.sin(a) * v - 26, life: 0.55 + Math.random() * 0.4, hue: hue, r: 2 + Math.random() * 3 });
    }
  }
  function announce(msg) { els.live.textContent = msg; }
  function announceThrottled(key, msg, gap) {
    var now = performance.now();
    if (lastAnnounce[key] && now - lastAnnounce[key] < (gap || 5000)) return;
    lastAnnounce[key] = now; announce(msg);
  }
  function banner(msg) {
    els.banner.textContent = msg;
    els.banner.classList.add('show');
    clearTimeout(bannerTimer);
    bannerTimer = setTimeout(function () { els.banner.classList.remove('show'); }, 2100);
  }

  function step(dt) {
    S.t += dt;
    var cfg = MODES[S.mode];
    var want = desiredHeading();
    if (want !== null) {
      var d = angDiff(want, S.heading);
      S.heading += clamp(d, -TURN * dt, TURN * dt);
    }
    var mat = materialAt(S.world, S.x, S.y);
    var tunnel = mat !== 'air' && inTunnel(S.x, S.y);
    S.material = tunnel ? 'tunnel' : mat;
    if (mat === 'clay' && !tunnel) { sfx.clay(); announceThrottled('clay', 'Clay! Momentum is draining fast.', 7000); }
    S.speed -= DRAG[S.material] * cfg.drag * dt;
    S.speed = clamp(S.speed, 0, MAX_SPEED);

    var prevY = S.y;
    S.x += Math.cos(S.heading) * S.speed * dt;
    S.y += Math.sin(S.heading) * S.speed * dt;

    // world bounds: soft walls, sky ceiling, rock floor
    if (S.x < 36) { S.x = 36; S.heading = Math.PI - S.heading; }
    if (S.x > WORLD_W - 36) { S.x = WORLD_W - 36; S.heading = Math.PI - S.heading; }
    if (S.y < -SKY + 40) { S.y = -SKY + 40; if (Math.sin(S.heading) < 0) S.heading = -S.heading; }
    var floor = MAX_DEPTH - 26;
    if (S.y > floor) { S.y = floor; if (Math.sin(S.heading) > 0) S.heading = -S.heading; }

    if (prevY < 0 && S.y >= 0 && S.entryX === null) {
      S.entryX = S.x; sfx.dive(); announceThrottled('dive', 'Underground. Find dense star patches to keep momentum.', 1000);
    }
    if (S.y > 0) {
      S.wasUnder = S.wasUnder || S.y > 90;
      S.maxDepth = Math.max(S.maxDepth, S.y);
      if (!tunnel) { S.newTunnel += S.speed * dt; S.tunnelPts = Math.round(S.newTunnel / 14); }
      if (!S.lastTunnelPt || Math.hypot(S.x - S.lastTunnelPt.x, S.y - S.lastTunnelPt.y) > 15) {
        var pt = { x: S.x, y: S.y, t: S.t };
        S.tunnel.push(pt); S.lastTunnelPt = pt;
        var key = Math.floor(S.x / 36) + ',' + Math.floor(S.y / 36);
        (S.tunnelGrid[key] = S.tunnelGrid[key] || []).push(pt);
      }
      if (!reducedMotion && mat !== 'air' && Math.random() < 0.55) {
        particles.push({ x: S.x - Math.cos(S.heading) * 26, y: S.y - Math.sin(S.heading) * 26,
          vx: -Math.cos(S.heading) * 40 + (Math.random() - 0.5) * 50,
          vy: -Math.sin(S.heading) * 40 + (Math.random() - 0.5) * 50,
          life: 0.4 + Math.random() * 0.3, hue: -1, r: 2 + Math.random() * 3.4 });
      }
    }

    // collect dust
    var depthMul = 1 + Math.max(0, S.y) / 950;
    var specks = S.world.specks;
    for (var i = 0; i < specks.length; i++) {
      var sp = specks[i];
      if (sp.taken) continue;
      var dx = sp.x - S.x, dy = sp.y - S.y;
      if (dx * dx + dy * dy > 784) continue;
      sp.taken = true; S.dust++;
      if (sp.patch) {
        S.dustPts += Math.round(15 * depthMul);
        S.speed = clamp(S.speed + 7.5, 0, MAX_SPEED);
        sp.patch.got++;
        S.patchStreak++; S.patchStreakT = S.t;
        if (S.patchStreak === 6) { banner('Dense patch — momentum back!'); announceThrottled('patch', 'Dense patch. Momentum restored.', 4000); }
        if (!sp.patch.done && sp.patch.got >= Math.ceil(sp.patch.total * 0.8)) {
          sp.patch.done = true;
          S.dustPts += 120; S.speed = clamp(S.speed + 30, 0, MAX_SPEED);
          banner('Patch cleared +120'); sfx.patch();
          burst(sp.patch.x, sp.patch.y, sp.patch.hue, 22, 150);
        } else sfx.speck(S.dust);
      } else {
        S.dustPts += Math.round(10 * depthMul);
        sfx.speck(S.dust);
      }
      burst(sp.x, sp.y, sp.patch ? sp.patch.hue : Math.round((sp.y / 3.6) % 360), 3, 60);
    }
    if (S.t - S.patchStreakT > 1.6) S.patchStreak = 0;
    S.world.prisms.forEach(function (pr) {
      if (pr.taken) return;
      if (Math.hypot(pr.x - S.x, pr.y - S.y) < 34) {
        pr.taken = true; S.dust += 5; S.dustPts += 250;
        S.speed = clamp(S.speed + 75, 0, MAX_SPEED);
        banner('Prism shard +250'); sfx.prism();
        announce('Prism shard! Big points and a burst of momentum.');
        burst(pr.x, pr.y, 45, 26, 170);
      }
    });

    if (S.y > 0 && S.speed < cfg.stall + 62 && !S.lowWarned) {
      S.lowWarned = true;
      banner('Momentum low — find a star patch!');
      announce('Momentum low. Find a dense star patch or head for the surface.');
    }
    if (S.speed > cfg.stall + 130) S.lowWarned = false;

    if (S.wasUnder && S.y < -14) { finish('resurfaced'); return; }
    if (S.y > 30 && S.speed <= cfg.stall) { finish('stalled'); return; }
    updateHUD();
  }

  /* ---------------- HUD ---------------- */
  var hudCache = {};
  function setText(el, key, value) { if (hudCache[key] !== value) { hudCache[key] = value; el.textContent = value; } }
  function updateHUD(force) {
    if (!S) return;
    if (force) hudCache = {};
    var cfg = MODES[S.mode];
    var pct = Math.round(clamp(S.speed / MAX_SPEED, 0, 1) * 100);
    setText(els.hudModeName, 'mode', MODES[S.mode].label + (S.mode === 'swift' ? ' ×1.5' : ''));
    setText(els.dust, 'dust', String(S.dust));
    setText(els.speed, 'speed', pct + '%');
    setText(els.depth, 'depth', Math.round(Math.max(0, S.y) / 10) + ' m');
    setText(els.score, 'score', String(phase === 'rainbow' || phase === 'ended' ? S.finalScore : liveScore()));
    els.momentumFill.style.transform = 'scaleX(' + clamp(S.speed / MAX_SPEED, 0, 1) + ')';
    els.momentumStall.style.left = (cfg.stall / MAX_SPEED * 100) + '%';
    els.momentum.setAttribute('aria-valuenow', String(pct));
    els.momentum.classList.toggle('low', S.y > 0 && S.speed < cfg.stall + 62 && phase === 'playing');
  }

  /* ---------------- drawing ---------------- */
  var view = { w: 960, h: 540, dpr: 1 };
  function resize() {
    var r = els.canvas.getBoundingClientRect();
    view.dpr = Math.min(2, window.devicePixelRatio || 1);
    view.w = Math.max(280, r.width); view.h = Math.max(240, r.height);
    els.canvas.width = Math.round(view.w * view.dpr);
    els.canvas.height = Math.round(view.h * view.dpr);
  }
  window.addEventListener('resize', resize);

  function isDark() { return document.documentElement.getAttribute('data-theme') !== 'light'; }
  function star(g, x, y, r, rot) {
    g.beginPath();
    for (var i = 0; i < 8; i++) {
      var a = rot + i * Math.PI / 4, rr = i % 2 ? r * 0.42 : r;
      var px = x + Math.cos(a) * rr, py = y + Math.sin(a) * rr;
      if (i === 0) g.moveTo(px, py); else g.lineTo(px, py);
    }
    g.closePath();
  }
  function drawUnicorn(g, x, y, heading, t, scale) {
    g.save(); g.translate(x, y); g.rotate(heading);
    if (Math.cos(heading) < 0) g.scale(1, -1);
    g.scale(scale, scale);
    var bob = reducedMotion ? 0 : Math.sin(t * 9) * 1.6;
    g.translate(0, bob * 0.4);
    // tail: rainbow ribbons
    var tailCols = ['#e5484d', '#f5a623', '#ffd166', '#3fae5a', '#2e7fd9', '#7c5cfc'];
    tailCols.forEach(function (col, i) {
      g.strokeStyle = col; g.lineWidth = 4.6; g.lineCap = 'round';
      g.beginPath(); g.moveTo(-24, -4 + i * 2.2);
      g.quadraticCurveTo(-42, -8 + i * 4 + bob, -52, 4 + i * 3.4 + bob * 1.4); g.stroke();
    });
    // legs tucked in a gallop
    g.strokeStyle = '#e9e4f5'; g.lineWidth = 6; g.lineCap = 'round';
    [[14, 10, 26, 18], [6, 12, 12, 22], [-14, 11, -26, 17], [-20, 8, -34, 12]].forEach(function (leg) {
      g.beginPath(); g.moveTo(leg[0], leg[1]); g.lineTo(leg[2], leg[3] + bob * 0.5); g.stroke();
    });
    g.fillStyle = '#8a6fd6';
    [[26, 18], [12, 22], [-26, 17], [-34, 12]].forEach(function (h) {
      g.beginPath(); g.arc(h[0], h[1] + bob * 0.5, 3.4, 0, Math.PI * 2); g.fill();
    });
    // body
    var bodyGrad = g.createLinearGradient(0, -18, 0, 16);
    bodyGrad.addColorStop(0, '#ffffff'); bodyGrad.addColorStop(1, '#ddd3f2');
    g.fillStyle = bodyGrad;
    g.beginPath(); g.ellipse(0, 0, 30, 16.5, 0, 0, Math.PI * 2); g.fill();
    // neck + head
    g.beginPath(); g.ellipse(24, -11, 15, 10.5, -0.55, 0, Math.PI * 2); g.fill();
    g.beginPath(); g.ellipse(37, -17, 12.5, 8.6, -0.25, 0, Math.PI * 2); g.fill();
    g.beginPath(); g.ellipse(47, -13.5, 6.4, 5, -0.2, 0, Math.PI * 2); g.fill(); // muzzle
    g.fillStyle = '#f3b8d0';
    g.beginPath(); g.arc(49, -12.5, 1.7, 0, Math.PI * 2); g.fill();
    g.beginPath(); g.arc(38, -11, 3.6, 0, Math.PI * 2); g.globalAlpha = 0.65; g.fill(); g.globalAlpha = 1;
    // ear
    g.fillStyle = '#ffffff';
    g.beginPath(); g.moveTo(28, -25); g.lineTo(31, -34); g.lineTo(35, -25); g.closePath(); g.fill();
    g.fillStyle = '#f3b8d0';
    g.beginPath(); g.moveTo(30, -26); g.lineTo(31.4, -31.5); g.lineTo(33.4, -26); g.closePath(); g.fill();
    // horn: gold, spiral stripes
    g.fillStyle = '#ffd166';
    g.beginPath(); g.moveTo(41, -24); g.lineTo(58, -40); g.lineTo(47, -20); g.closePath(); g.fill();
    g.strokeStyle = '#d99a26'; g.lineWidth = 1.8;
    [0.3, 0.55, 0.8].forEach(function (f) {
      g.beginPath();
      g.moveTo(lerp(41, 58, f), lerp(-24, -40, f));
      g.lineTo(lerp(47, 58, f), lerp(-20, -40, f));
      g.stroke();
    });
    // mane: rainbow arcs along the neck
    tailCols.forEach(function (col, i) {
      g.strokeStyle = col; g.lineWidth = 4.4; g.lineCap = 'round';
      g.beginPath();
      g.moveTo(33 - i * 1.6, -26 + i * 1.2);
      g.quadraticCurveTo(16 - i * 2, -30 + i * 3.4 + bob, 4 - i * 1.4, -16 + i * 3);
      g.stroke();
    });
    // eye
    g.fillStyle = '#23232e';
    g.beginPath(); g.arc(40, -18.5, 2.3, 0, Math.PI * 2); g.fill();
    g.fillStyle = '#fff';
    g.beginPath(); g.arc(40.8, -19.3, 0.85, 0, Math.PI * 2); g.fill();
    g.restore();
  }
  function drawRainbow(g, cx, baseY, radius, height, t, alpha) {
    var cols = ['#e5484d', '#f07f3c', '#ffd166', '#3fae5a', '#2e9fd9', '#7c5cfc'];
    var band = Math.max(7, radius * 0.045);
    g.save(); g.globalAlpha = alpha;
    cols.forEach(function (col, i) {
      var r = radius - i * band;
      if (r <= 10) return;
      g.strokeStyle = col; g.lineWidth = band * 0.92;
      g.beginPath();
      g.ellipse(cx, baseY, r, Math.min(height, r * 1.15) * (1 - i * band / radius), 0, Math.PI, Math.PI + Math.PI * clamp(t, 0, 1));
      g.stroke();
    });
    g.restore();
  }

  function draw() {
    var g = ctx;
    g.setTransform(view.dpr, 0, 0, view.dpr, 0, 0);
    var dark = isDark();
    // sky
    var sky = g.createLinearGradient(0, 0, 0, view.h);
    if (dark) { sky.addColorStop(0, '#241a4a'); sky.addColorStop(0.55, '#5d3560'); sky.addColorStop(1, '#a85a4a'); }
    else { sky.addColorStop(0, '#7ec3ee'); sky.addColorStop(0.55, '#cdeef5'); sky.addColorStop(0.85, '#fbe3b8'); sky.addColorStop(1, '#f7c98b'); }
    g.fillStyle = sky; g.fillRect(0, 0, view.w, view.h);
    if (!S) return;

    // camera
    var targetScale = clamp(Math.min(view.w / 1050, view.h / 800), 0.34, 1.05);
    var tx = S.x + Math.cos(S.heading) * 90, ty = S.y + Math.sin(S.heading) * 60;
    if (phase === 'rainbow' || phase === 'ended') {
      var x1 = S.entryX || S.x, x2 = S.exitX || S.x;
      tx = (x1 + x2) / 2; ty = -120;
      var needW = Math.abs(x2 - x1) + 620;
      targetScale = clamp(Math.min(view.w / needW, view.h / 860), 0.30, 0.95);
    }
    var k = reducedMotion ? 1 : 0.08;
    cam.x = lerp(cam.x, tx, k); cam.y = lerp(cam.y, ty, k);
    cam.scale = lerp(cam.scale, targetScale, reducedMotion ? 1 : 0.05);
    var viewW = view.w / cam.scale, viewH = view.h / cam.scale;
    cam.x = viewW >= WORLD_W + 240 ? WORLD_W / 2 : clamp(cam.x, viewW / 2 - 120, WORLD_W - viewW / 2 + 120);
    cam.y = clamp(cam.y, viewH / 2 - SKY - 60, MAX_DEPTH + 90 - viewH / 2);
    if (viewH > SKY + MAX_DEPTH + 150) cam.y = (MAX_DEPTH - SKY) / 2;

    g.save();
    g.translate(view.w / 2, view.h / 2);
    g.scale(cam.scale, cam.scale);
    g.translate(-cam.x, -cam.y);
    var left = cam.x - viewW / 2 - 60, right = cam.x + viewW / 2 + 60;
    var top = cam.y - viewH / 2 - 60, bottom = cam.y + viewH / 2 + 60;

    // sun / moon + clouds (parallax-lite, world anchored)
    g.fillStyle = dark ? '#f5efdc' : '#fff3b0';
    g.beginPath(); g.arc(420, -238, 34, 0, Math.PI * 2); g.fill();
    if (dark) { g.fillStyle = '#3a2566'; g.beginPath(); g.arc(436, -248, 29, 0, Math.PI * 2); g.fill(); }
    g.fillStyle = dark ? 'rgba(230,225,255,0.20)' : 'rgba(255,255,255,0.85)';
    [[240, -210, 1], [980, -250, 1.3], [1750, -195, 0.9], [2320, -242, 1.15]].forEach(function (cl) {
      if (cl[0] < left - 160 || cl[0] > right + 160) return;
      g.beginPath();
      g.ellipse(cl[0], cl[1], 62 * cl[2], 19 * cl[2], 0, 0, Math.PI * 2);
      g.ellipse(cl[0] + 42 * cl[2], cl[1] + 5, 44 * cl[2], 15 * cl[2], 0, 0, Math.PI * 2);
      g.ellipse(cl[0] - 46 * cl[2], cl[1] + 6, 40 * cl[2], 14 * cl[2], 0, 0, Math.PI * 2);
      g.fill();
    });
    // Iris's faded bridge, faint in the dawn sky + birds
    drawRainbow(g, 1980, -6, 560, 430, 1, dark ? 0.16 : 0.22);
    g.strokeStyle = dark ? 'rgba(253,241,222,0.7)' : 'rgba(58,36,19,0.55)';
    g.lineWidth = 3; g.lineCap = 'round';
    [[640, -252], [706, -232], [1500, -262], [1572, -240]].forEach(function (b) {
      if (b[0] < left - 60 || b[0] > right + 60) return;
      var flap = reducedMotion ? 0 : Math.sin(S.t * 6 + b[0]) * 4;
      g.beginPath();
      g.moveTo(b[0] - 15, b[1] + flap); g.quadraticCurveTo(b[0] - 5, b[1] - 7, b[0], b[1]);
      g.quadraticCurveTo(b[0] + 5, b[1] - 7, b[0] + 15, b[1] + flap);
      g.stroke();
    });
    // hills + trees
    g.fillStyle = dark ? '#2c5c3a' : '#7cc98a';
    g.beginPath(); g.moveTo(left, 0);
    for (var hx = left; hx <= right; hx += 60) g.lineTo(hx, -26 - Math.abs(Math.sin(hx * 0.0022)) * 58);
    g.lineTo(right, 0); g.closePath(); g.fill();
    S.world.trees.forEach(function (tr) {
      if (tr.x < left - 80 || tr.x > right + 80) return;
      g.fillStyle = '#6e4525'; g.fillRect(tr.x - 5 * tr.s, -44 * tr.s, 10 * tr.s, 44 * tr.s);
      g.fillStyle = dark ? '#2f7a44' : '#3fae5a';
      [[0, -78, 34], [-24, -56, 25], [24, -56, 25]].forEach(function (c) {
        g.beginPath(); g.arc(tr.x + c[0] * tr.s, c[1] * tr.s, c[2] * tr.s, 0, Math.PI * 2); g.fill();
      });
    });

    // terrain
    if (terrain) g.drawImage(terrain, 0, -SKY, WORLD_W, SKY + MAX_DEPTH + 140);

    // depth markers
    g.font = '700 21px system-ui, sans-serif';
    for (var dm = 250; dm <= 1250; dm += 250) {
      if (dm < top || dm > bottom) continue;
      g.strokeStyle = 'rgba(255,240,210,0.20)'; g.lineWidth = 2; g.setLineDash([10, 12]);
      g.beginPath(); g.moveTo(Math.max(0, left), dm); g.lineTo(Math.min(WORLD_W, right), dm); g.stroke();
      g.setLineDash([]);
      g.fillStyle = 'rgba(255,240,210,0.75)';
      g.fillText((dm / 10) + ' m', Math.max(14, left + 8), dm - 8);
    }

    // flowers
    S.world.flowers.forEach(function (fl) {
      if (fl.x < left || fl.x > right) return;
      g.fillStyle = 'hsl(' + fl.hue + ',80%,72%)';
      g.beginPath(); g.arc(fl.x, -16, fl.r, 0, Math.PI * 2); g.fill();
      g.fillStyle = '#fff8d6';
      g.beginPath(); g.arc(fl.x, -16, fl.r * 0.42, 0, Math.PI * 2); g.fill();
    });

    // tunnel: dark carved path with rainbow-dust sheen
    if (S.tunnel.length > 1) {
      g.lineCap = 'round'; g.lineJoin = 'round';
      g.strokeStyle = '#33200f'; g.lineWidth = 37;
      g.beginPath();
      S.tunnel.forEach(function (p, i) { if (i === 0) g.moveTo(p.x, p.y); else g.lineTo(p.x, p.y); });
      g.stroke();
      g.strokeStyle = 'rgba(255,209,102,0.5)'; g.lineWidth = 3; g.setLineDash([1, 13]);
      g.beginPath();
      S.tunnel.forEach(function (p, i) { if (i === 0) g.moveTo(p.x, p.y); else g.lineTo(p.x, p.y); });
      g.stroke(); g.setLineDash([]);
    }
    // entry / exit holes
    [S.entryX, S.ended === 'resurfaced' ? S.exitX : null].forEach(function (hx) {
      if (hx === null || hx === undefined) return;
      g.fillStyle = '#33200f';
      g.beginPath(); g.ellipse(hx, -4, 30, 11, 0, 0, Math.PI * 2); g.fill();
      g.fillStyle = '#7a5230';
      g.beginPath(); g.ellipse(hx - 40, -6, 20, 8, 0, Math.PI, Math.PI * 2); g.fill();
      g.beginPath(); g.ellipse(hx + 42, -6, 16, 7, 0, Math.PI, Math.PI * 2); g.fill();
    });

    // dust patches glow + specks (stars = patch, dots = loose)
    var tNow = S.t;
    S.world.patches.forEach(function (p) {
      if (p.done || p.x < left - 140 || p.x > right + 140 || p.y < top - 140 || p.y > bottom + 140) return;
      var pulse = reducedMotion ? 0.16 : 0.13 + Math.sin(tNow * 2.4 + p.x) * 0.05;
      var grad = g.createRadialGradient(p.x, p.y, 4, p.x, p.y, p.r * 1.25);
      grad.addColorStop(0, 'hsla(' + p.hue + ',95%,72%,' + (pulse + 0.14) + ')');
      grad.addColorStop(1, 'hsla(' + p.hue + ',95%,72%,0)');
      g.fillStyle = grad;
      g.beginPath(); g.arc(p.x, p.y, p.r * 1.25, 0, Math.PI * 2); g.fill();
      g.strokeStyle = 'hsla(' + p.hue + ',95%,80%,0.55)'; g.lineWidth = 2.4; g.setLineDash([7, 9]);
      g.beginPath(); g.arc(p.x, p.y, p.r * 1.02, 0, Math.PI * 2); g.stroke(); g.setLineDash([]);
    });
    S.world.specks.forEach(function (sp) {
      if (sp.taken || sp.x < left || sp.x > right || sp.y < top || sp.y > bottom) return;
      var hue = sp.patch ? sp.patch.hue : Math.round((sp.y / 3.6) % 360);
      if (sp.patch) {
        var tw = reducedMotion ? 1 : 0.82 + Math.sin(tNow * 5 + sp.tw) * 0.28;
        g.fillStyle = 'hsl(' + hue + ',95%,74%)';
        star(g, sp.x, sp.y, 8.6 * tw, sp.tw); g.fill();
        g.fillStyle = '#ffffff';
        g.beginPath(); g.arc(sp.x, sp.y, 2.5, 0, Math.PI * 2); g.fill();
      } else {
        g.fillStyle = 'hsla(' + hue + ',90%,78%,0.9)';
        g.beginPath(); g.arc(sp.x, sp.y, 3.4, 0, Math.PI * 2); g.fill();
      }
    });
    // prism shards: white-outlined diamonds
    S.world.prisms.forEach(function (pr) {
      if (pr.taken || pr.x < left || pr.x > right || pr.y < top || pr.y > bottom) return;
      var bob = reducedMotion ? 0 : Math.sin(tNow * 2.6 + pr.tw) * 5;
      g.save(); g.translate(pr.x, pr.y + bob); g.rotate(Math.PI / 4);
      var pg = g.createLinearGradient(-15, -15, 15, 15);
      pg.addColorStop(0, '#e5484d'); pg.addColorStop(0.35, '#ffd166');
      pg.addColorStop(0.65, '#3fae5a'); pg.addColorStop(1, '#7c5cfc');
      g.fillStyle = pg; g.fillRect(-14, -14, 28, 28);
      g.strokeStyle = '#ffffff'; g.lineWidth = 3.4; g.strokeRect(-14, -14, 28, 28);
      g.restore();
    });

    // rainbow finale
    if (phase === 'rainbow' || phase === 'ended') {
      var x1 = S.entryX || S.x, x2 = S.exitX || S.x;
      var cx = (x1 + x2) / 2;
      var spanR = Math.abs(x2 - x1) / 2;
      var dustR = clamp(210 + S.dust * 3.4, 230, 720);
      var radius = Math.max(spanR + 40, Math.min(dustR, spanR + 330));
      var height = clamp(240 + S.dust * 2.6, 260, 620);
      drawRainbow(g, cx, -6, radius, height, S.rainbowT, 0.92);
      if (S.doubleRainbow) drawRainbow(g, cx, -6, radius + 74, height + 66, S.rainbowT, 0.5);
    }

    // particles
    particles.forEach(function (p) {
      g.globalAlpha = clamp(p.life * 1.8, 0, 1);
      g.fillStyle = p.hue < 0 ? '#8a5a33' : 'hsl(' + p.hue + ',95%,74%)';
      g.beginPath(); g.arc(p.x, p.y, p.r, 0, Math.PI * 2); g.fill();
    });
    g.globalAlpha = 1;

    // unicorn (washed out to the entry hole after a stall)
    var ux = S.x, uy = S.y, uh = S.heading;
    if ((phase === 'rainbow' || phase === 'ended') && S.ended === 'stalled') {
      ux = S.entryX || S.x; uy = -46; uh = -0.5;
    } else if (phase === 'rainbow' || phase === 'ended') {
      uy = Math.min(S.y, -52); uh = Math.cos(S.heading) < 0 ? Math.PI + 0.35 : -0.35;
    }
    // soft shadow / glow underground
    if (uy > 0) {
      var glow = g.createRadialGradient(ux, uy, 6, ux, uy, 130);
      glow.addColorStop(0, 'rgba(255,240,200,0.30)'); glow.addColorStop(1, 'rgba(255,240,200,0)');
      g.fillStyle = glow; g.beginPath(); g.arc(ux, uy, 130, 0, Math.PI * 2); g.fill();
    }
    drawUnicorn(g, ux, uy, uh, S.t, 1.38);

    // low-momentum warning chevron toward nearest patch
    if (phase === 'playing' && S.y > 0 && S.speed < MODES[S.mode].stall + 62) {
      var bestP = null, bestD = 1e12;
      S.world.patches.forEach(function (p) {
        if (p.done) return;
        var d = Math.hypot(p.x - S.x, p.y - S.y);
        if (d < bestD) { bestD = d; bestP = p; }
      });
      if (bestP && bestD > 150) {
        var a = Math.atan2(bestP.y - S.y, bestP.x - S.x);
        var ax = S.x + Math.cos(a) * 86, ay = S.y + Math.sin(a) * 86;
        g.save(); g.translate(ax, ay); g.rotate(a);
        g.fillStyle = '#ffd166'; g.strokeStyle = 'rgba(60,35,5,0.8)'; g.lineWidth = 2;
        g.beginPath(); g.moveTo(17, 0); g.lineTo(-9, -12); g.lineTo(-3, 0); g.lineTo(-9, 12); g.closePath();
        g.fill(); g.stroke(); g.restore();
      }
    }
    g.restore();

    // vignette underground
    if (S.y > 60 && phase === 'playing') {
      var vg = g.createRadialGradient(view.w / 2, view.h / 2, Math.min(view.w, view.h) * 0.42, view.w / 2, view.h / 2, Math.max(view.w, view.h) * 0.78);
      vg.addColorStop(0, 'rgba(20,10,4,0)'); vg.addColorStop(1, 'rgba(20,10,4,0.34)');
      g.fillStyle = vg; g.fillRect(0, 0, view.w, view.h);
    }
  }

  /* ---------------- main loop ---------------- */
  var lastTs = 0, acc = 0;
  function frame(ts) {
    requestAnimationFrame(frame);
    var dt = Math.min(0.1, (ts - lastTs) / 1000 || 0);
    lastTs = ts;
    if (phase === 'playing' && S) {
      acc += dt;
      var stepDt = 1 / 120, guard = 0;
      while (acc >= stepDt && phase === 'playing' && guard++ < 14) { step(stepDt); acc -= stepDt; }
      if (guard >= 14) acc = 0;
    } else if (phase === 'rainbow' && S) {
      S.t += dt;
      S.rainbowT = clamp(S.rainbowT + dt / 1.7, 0, 1);
      if (S.rainbowT >= 1 && !S.panelShown) { S.panelShown = true; setTimeout(showEndPanel, reducedMotion ? 60 : 650); }
    }
    if (S && phase !== 'paused') {
      for (var i = particles.length - 1; i >= 0; i--) {
        var p = particles[i];
        p.life -= dt; p.x += p.vx * dt; p.y += p.vy * dt; p.vy += 130 * dt;
        if (p.life <= 0) particles.splice(i, 1);
      }
    }
    if (!els.play.classList.contains('hidden')) draw();
  }
  requestAnimationFrame(frame);

  /* ---------------- input ---------------- */
  var KEYMAP = {
    ArrowLeft: 'left', KeyA: 'left', ArrowRight: 'right', KeyD: 'right',
    ArrowUp: 'up', KeyW: 'up', ArrowDown: 'down', KeyS: 'down'
  };
  document.addEventListener('keydown', function (e) {
    if (KEYMAP[e.code]) { keys[KEYMAP[e.code]] = true; if (phase === 'playing') e.preventDefault(); }
    else if (e.code === 'Escape' && fsElement()) { /* Esc esce dal fullscreen, niente pausa */ }
    else if (e.code === 'Escape' || e.code === 'KeyP') {
      if (phase === 'playing') showPause();
      else if (phase === 'paused') resume();
    } else if (e.code === 'KeyM') toggleSound();
    else if ((e.code === 'Enter' || e.code === 'Space') && phase === 'menu' && document.activeElement === document.body) {
      ensureAudio(); start(mode);
    }
  });
  document.addEventListener('keyup', function (e) { if (KEYMAP[e.code]) keys[KEYMAP[e.code]] = false; });
  window.addEventListener('blur', function () { keys = {}; dragVec = null; if (phase === 'playing') showPause(); });
  document.addEventListener('visibilitychange', function () { if (document.hidden && phase === 'playing') showPause(); });

  var dragStart = null;
  els.canvas.addEventListener('pointerdown', function (e) {
    ensureAudio();
    dragStart = { x: e.clientX, y: e.clientY };
    if (phase === 'playing') {
      els.dragRing.classList.remove('hidden');
      els.dragRing.style.left = e.clientX + 'px';
      els.dragRing.style.top = e.clientY + 'px';
      els.dragKnob.style.transform = 'translate(-50%,-50%)';
    }
    els.canvas.setPointerCapture && e.pointerId !== undefined && els.canvas.setPointerCapture(e.pointerId);
  });
  els.canvas.addEventListener('pointermove', function (e) {
    if (!dragStart) return;
    var dx = e.clientX - dragStart.x, dy = e.clientY - dragStart.y;
    if (Math.hypot(dx, dy) > 14) dragVec = { x: dx, y: dy };
    var kd = Math.min(30, Math.hypot(dx, dy)), ka = Math.atan2(dy, dx);
    els.dragKnob.style.transform = 'translate(calc(-50% + ' + (Math.cos(ka) * kd) + 'px), calc(-50% + ' + (Math.sin(ka) * kd) + 'px))';
  });
  function endDrag() { dragStart = null; dragVec = null; els.dragRing.classList.add('hidden'); }
  els.canvas.addEventListener('pointerup', endDrag);
  els.canvas.addEventListener('pointercancel', endDrag);

  function resume() { hideOverlay(); phase = 'playing'; }
  function toggleSound() {
    muted = !muted; store('muted', muted);
    els.btnSound.classList.toggle('muted', muted);
    els.btnSound.setAttribute('aria-pressed', String(!muted));
    els.btnSound.setAttribute('aria-label', muted ? 'Sound off' : 'Sound on');
    if (!muted) { ensureAudio(); sfx.speck(4); }
  }
  els.btnSound.classList.toggle('muted', muted);
  els.btnSound.setAttribute('aria-pressed', String(!muted));
  els.btnSound.setAttribute('aria-label', muted ? 'Sound off' : 'Sound on');
  els.btnSound.addEventListener('click', toggleSound);
  els.btnPause.addEventListener('click', function () { if (phase === 'playing') showPause(); });
  els.btnPlay.addEventListener('click', function () { ensureAudio(); start(mode); });
  els.ovPrimary.addEventListener('click', function () {
    ensureAudio();
    if (phase === 'paused') resume();
    else start(S.mode); // dive again, new seed
  });
  els.ovSecondary.addEventListener('click', function () { ensureAudio(); start(S.mode, S.seed); });
  els.ovTertiary.addEventListener('click', toMenu);

  var segButtons = Array.prototype.slice.call(document.querySelectorAll('.pp-seg [data-mode]'));
  function syncModeButtons() {
    segButtons.forEach(function (b) {
      var on = b.getAttribute('data-mode') === mode;
      b.classList.toggle('active', on);
      b.setAttribute('aria-pressed', String(on));
    });
    syncRecord();
  }
  segButtons.forEach(function (b) {
    b.addEventListener('click', function () {
      mode = b.getAttribute('data-mode'); store('mode', mode); syncModeButtons();
    });
  });
  function syncRecord() {
    var best = store('best-' + mode) || 0;
    els.record.textContent = best > 0
      ? 'Best ' + MODES[mode].label + ' score: ' + best + ' · saved on this device'
      : 'No rainbow yet in ' + MODES[mode].label + ' — the first one is yours to grow.';
  }
  /* fullscreen: red button inside the game, also in the menu.
     iPhone Safari has no element fullscreen: button hidden.
     If the request is refused (iframe without allowfullscreen) it hides. */
  function fsElement() { return document.fullscreenElement || document.webkitFullscreenElement || null; }
  function fsSupported() {
    var el = document.documentElement;
    return !!((document.fullscreenEnabled || document.webkitFullscreenEnabled) &&
              (el.requestFullscreen || el.webkitRequestFullscreen));
  }
  function syncFs() { els.btnFs.setAttribute('aria-label', fsElement() ? 'Exit fullscreen' : 'Enter fullscreen'); }
  if (!fsSupported()) els.btnFs.classList.add('hidden');
  document.addEventListener('fullscreenchange', syncFs);
  document.addEventListener('webkitfullscreenchange', syncFs);
  els.btnFs.addEventListener('click', function () {
    try {
      var pr;
      if (fsElement()) pr = document.exitFullscreen ? document.exitFullscreen() : document.webkitExitFullscreen();
      else {
        var el = document.documentElement;
        pr = el.requestFullscreen ? el.requestFullscreen() : el.webkitRequestFullscreen();
      }
      if (pr && pr.catch) pr.catch(function () { els.btnFs.classList.add('hidden'); });
    } catch (err) { els.btnFs.classList.add('hidden'); }
  });

  syncModeButtons();
  resize();

  /* ---------------- test / screenshot hooks ---------------- */
  window.ErrandsOfIris = {
    start: function (m, seed) { start(m || mode, seed); },
    state: function () {
      if (!S) return { phase: phase };
      return {
        phase: phase, mode: S.mode, seed: S.seed, x: Math.round(S.x), y: Math.round(S.y),
        heading: S.heading, speed: Math.round(S.speed), dust: S.dust,
        score: phase === 'rainbow' || phase === 'ended' ? S.finalScore : liveScore(),
        maxDepth: Math.round(S.maxDepth), entryX: S.entryX, exitX: S.exitX,
        ended: S.ended, doubleRainbow: S.doubleRainbow, material: S.material,
        patches: S.world.patches.length, patchesDone: S.world.patches.filter(function (p) { return p.done; }).length,
        specks: S.world.specks.length, best: S.best, tunnelPts: S.tunnel.length
      };
    },
    steer: function (deg) { dragVec = { x: Math.cos(deg * Math.PI / 180), y: Math.sin(deg * Math.PI / 180) }; },
    unsteer: function () { dragVec = null; },
    teleport: function (x, y, headingDeg, speed) {
      S.x = x; S.y = y;
      if (headingDeg != null) S.heading = headingDeg * Math.PI / 180;
      if (speed != null) S.speed = speed;
      cam.x = x; cam.y = y;
    },
    setSpeed: function (v) { S.speed = v; },
    nearestPatch: function () {
      var bestP = null, bestD = 1e12;
      S.world.patches.forEach(function (p) {
        if (p.done) return;
        var d = Math.hypot(p.x - S.x, p.y - S.y);
        if (d < bestD) { bestD = d; bestP = p; }
      });
      return bestP ? { x: Math.round(bestP.x), y: Math.round(bestP.y), dist: Math.round(bestD), hue: bestP.hue } : null;
    },
    arrange: function (kind) {
      // Deterministic mid-run scene for screenshots.
      start(kind === 'swift' ? 'swift' : 'classic', 20261214);
      var pts = [];
      for (var i = 0; i <= 46; i++) {
        var f = i / 46;
        pts.push({ x: 420 + f * 760, y: -6 + Math.sin(f * 2.6) * 130 + f * 430, t: -10 + f });
      }
      S.tunnel = pts; S.lastTunnelPt = pts[pts.length - 1];
      S.tunnelGrid = {};
      pts.forEach(function (p) {
        var key = Math.floor(p.x / 36) + ',' + Math.floor(p.y / 36);
        (S.tunnelGrid[key] = S.tunnelGrid[key] || []).push(p);
      });
      S.entryX = 420; S.wasUnder = true; S.t = 12;
      var last = pts[pts.length - 1];
      S.x = last.x + 30; S.y = last.y + 8; S.heading = 0.5; S.speed = 330;
      S.dust = 64; S.dustPts = 1180; S.newTunnel = 820; S.tunnelPts = 59; S.maxDepth = 470;
      // clear specks behind the unicorn so the tunnel looks travelled
      S.world.specks.forEach(function (sp) { if (sp.x < S.x - 60 && Math.abs(sp.y - S.y) < 420) sp.taken = Math.random() < 0.6; });
      cam.x = S.x; cam.y = S.y; cam.scale = 0.8;
      if (kind === 'deep') { S.y += 380; S.maxDepth = 860; cam.y = S.y; }
      if (kind === 'rainbow') {
        S.x = 1420; S.y = -40; S.dust = 118; S.dustPts = 2600; S.maxDepth = 690;
        finish('resurfaced'); S.rainbowT = 1; S.panelShown = true;
        cam.x = 920; cam.y = -120;
      }
      updateHUD(true);
      draw();
    }
  };
})();
