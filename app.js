'use strict';

/* =========================================================
 * 定数
 * ========================================================= */
const W = 480, H = 640;
const STEP = 1000 / 60;              // ロジックは常に60fpsで進める
const BOSS_HP = 900, PHASE_HP = 300; // 1形態あたりのHP

const DIFF = {
  easy:    { density: 0.65, speed: 0.85, life: 5 },
  normal:  { density: 1,    speed: 1,    life: 4 },
  hard:    { density: 1.35, speed: 1.12, life: 4 },
  lunatic: { density: 1.8,  speed: 1.25, life: 3 },
};

const TIMELINE = [
  [1, 'line', 5], [4.5, 'line', 5], [8, 'snake', 6], [12, 'circle', 8],
  [16, 'line', 7], [20, 'snake', 8], [24, 'circle', 10], [28, 'cross', 6],
  [33, 'snake', 8], [37, 'circle', 10], [41, 'cross', 8], [46, 'line', 8],
  [52, 'boss', 1],
];

const PHASE_NAMES = ['第1形態 — 二重螺旋', '第2形態 — リング＋扇弾幕', '第3形態 — 複合弾幕'];

/* =========================================================
 * DOM
 * ========================================================= */
const $ = (id) => document.getElementById(id);
const canvas = $('game');
const ctx = canvas.getContext('2d');
const ui = {
  score: $('scoreEl'), hi: $('hiEl'), graze: $('grazeEl'), lives: $('livesEl'),
  bombs: $('bombsEl'), power: $('powerEl'), bar: $('bossBar'), phase: $('bossPhase'),
  timer: $('timerEl'), title: $('titleOverlay'), pause: $('pauseOverlay'), end: $('endOverlay'),
};
const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');

/* =========================================================
 * 保存（使えない環境では黙って無視）
 * ========================================================= */
const store = {
  get(key, fallback) {
    try { return JSON.parse(localStorage.getItem('danmaku-stg.' + key)) ?? fallback; }
    catch { return fallback; }
  },
  set(key, value) {
    try { localStorage.setItem('danmaku-stg.' + key, JSON.stringify(value)); }
    catch { /* プライベートモードなど */ }
  },
};

/* =========================================================
 * 状態
 * ========================================================= */
let state = 'title'; // title | playing | paused | clear | over
let diffKey = store.get('diff', 'normal');
if (!DIFF[diffKey]) diffKey = 'normal';
const hiScores = store.get('hi', {});
let soundOn = store.get('sound', true);

let player, boss, bullets, ebullets, enemies, particles, items;
let time = 0, stageTime = 0, score = 0, graze = 0, shake = 0, spawnIdx = 0;

const stars = Array.from({ length: 90 }, () => ({
  x: Math.random() * W, y: Math.random() * H,
  s: Math.random() * 1.8 + 0.4, v: Math.random() * 1.2 + 0.3,
}));

function initWorld() {
  const d = DIFF[diffKey];
  player = {
    x: W / 2, y: H - 90, r: 3, grazeR: 22, speed: 4.3, slowSpeed: 1.9,
    shotCd: 0, inv: 120, lives: d.life, bombs: 3, power: 1, slow: false,
  };
  boss = null;
  bullets = []; ebullets = []; enemies = []; particles = []; items = [];
  time = stageTime = score = graze = shake = spawnIdx = 0;
  ui.phase.textContent = '道中';
}

/* =========================================================
 * サウンド
 * ========================================================= */
let audioCtx = null;

function unlockAudio() {
  if (!soundOn) return;
  try {
    audioCtx ??= new (window.AudioContext || window.webkitAudioContext)();
    if (audioCtx.state !== 'running') audioCtx.resume().catch(() => {});
  } catch { audioCtx = null; }
}

function beep(freq, dur, type = 'square', vol = 0.04, delay = 0) {
  if (!soundOn || !audioCtx) return;
  const t = audioCtx.currentTime + delay;
  const osc = audioCtx.createOscillator();
  const gain = audioCtx.createGain();
  osc.type = type;
  osc.frequency.value = freq;
  gain.gain.setValueAtTime(vol, t);
  gain.gain.exponentialRampToValueAtTime(0.001, t + dur);
  osc.connect(gain).connect(audioCtx.destination);
  osc.start(t);
  osc.stop(t + dur);
}

/* =========================================================
 * 画面遷移
 * ========================================================= */
function setState(next) {
  state = next;
  ui.title.classList.toggle('hidden', state !== 'title');
  ui.pause.classList.toggle('hidden', state !== 'paused');
  ui.end.classList.toggle('hidden', state !== 'over' && state !== 'clear');
}

function startGame() {
  saveHi();
  unlockAudio();
  releaseInput();
  initWorld();
  setState('playing');
  document.activeElement?.blur(); // Enter/Space でボタンが再発火しないように
  updateHUD();
}

function toTitle() {
  saveHi();
  releaseInput();
  initWorld();
  setState('title');
  updateHUD();
}

function togglePause() {
  if (state === 'playing') {
    releaseInput();
    setState('paused');
  } else if (state === 'paused') {
    unlockAudio();
    setState('playing');
    document.activeElement?.blur();
  }
}

function autoPause() {
  releaseInput();
  if (state === 'playing') togglePause();
}

function saveHi() {
  if (score > (hiScores[diffKey] || 0)) {
    hiScores[diffKey] = score;
    store.set('hi', hiScores);
  }
}

function finish(clear) {
  let bonus = 0;
  if (clear) {
    bonus = player.bombs * 10000 + Math.max(0, player.lives - 1) * 20000;
    score += bonus;
  }
  const isRecord = score > (hiScores[diffKey] || 0);
  saveHi();
  releaseInput();
  setState(clear ? 'clear' : 'over');
  $('endTitle').textContent = clear ? 'ALL CLEAR!' : 'GAME OVER';
  $('endText').innerHTML =
    `スコア <b>${score.toLocaleString()}</b> ／ グレイズ ${graze}` +
    (clear ? `<br>残機・ボムボーナス +${bonus.toLocaleString()}` : '') +
    (isRecord ? '<br><b>ハイスコア更新！</b>' : '') +
    `<br><small>難易度 ${diffKey.toUpperCase()}</small>`;
  updateHUD();
}

/* =========================================================
 * HUD（変化があった要素だけ書き換える）
 * ========================================================= */
function setText(el, value) {
  if (el.textContent !== value) el.textContent = value;
}

function updateHUD() {
  setText(ui.score, score.toLocaleString());
  setText(ui.hi, Math.max(score, hiScores[diffKey] || 0).toLocaleString());
  setText(ui.graze, String(graze));
  setText(ui.lives, '♥'.repeat(Math.max(0, player.lives)) || '—');
  setText(ui.bombs, `ボム × ${player.bombs}`);
  setText(ui.power, `POWER ${player.power.toFixed(2)}`);
  const hpRate = boss ? Math.max(0, boss.hp / BOSS_HP) : state === 'clear' ? 0 : 1;
  const width = `${(hpRate * 100).toFixed(1)}%`;
  if (ui.bar.style.width !== width) ui.bar.style.width = width;
  const s = Math.floor(stageTime);
  setText(ui.timer, `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`);
}

/* =========================================================
 * 生成
 * ========================================================= */
function spawnWave(kind, count) {
  const n = Math.round(count * DIFF[diffKey].density);
  for (let i = 0; i < n; i++) {
    const e = { kind, vx: 0, t: 0, dead: false };
    if (kind === 'line') {
      Object.assign(e, { x: 60 + (W - 120) * (n === 1 ? 0.5 : i / (n - 1)), y: -20 - i * 8, vy: 1.6, hp: 6, shootCd: 40 + i * 12 });
    } else if (kind === 'snake') {
      Object.assign(e, { x: 80 + i * 18, baseX: 80 + i * 18, y: -20 - i * 36, vy: 1.35, hp: 5, t: i * 0.4, shootCd: 60 });
    } else if (kind === 'circle') {
      const a = (i / n) * Math.PI * 2;
      Object.assign(e, { x: W / 2 + Math.cos(a) * 130, y: -30, vx: Math.cos(a) * 0.3, vy: 1.2, hp: 5, shootCd: 50 + i * 6 });
    } else { // cross
      const left = i % 2 === 0;
      Object.assign(e, { x: left ? 40 : W - 40, y: -20 - i * 30, vx: left ? 0.7 : -0.7, vy: 1.5, hp: 8, shootCd: 45 });
    }
    enemies.push(e);
  }
}

function spawnBoss() {
  boss = { x: W / 2, y: 110, hp: BOSS_HP, phase: 1, t: 0, shot: 30, ang: 0, inv: 60, noBomb: true };
  ui.phase.textContent = PHASE_NAMES[0];
  beep(55, 1.2, 'sawtooth', 0.08);
  beep(78, 1.2, 'sawtooth', 0.06);
  beep(58, 1, 'square', 0.04, 0.3);
  shake = 12;
}

// 弾速の難易度補正は移動時にまとめて掛ける
function addBullet(x, y, angle, speed, color, driftY = 0) {
  ebullets.push({ x, y, vx: Math.cos(angle) * speed, vy: Math.sin(angle) * speed + driftY, color, r: 5, grazed: false });
}
function ring(x, y, n, speed, color, offset = 0) {
  for (let i = 0; i < n; i++) addBullet(x, y, offset + (i / n) * Math.PI * 2, speed, color);
}
const angleToPlayer = (x, y) => Math.atan2(player.y - y, player.x - x);
const aimed = (x, y, speed, color) => addBullet(x, y, angleToPlayer(x, y), speed, color);

function explode(x, y, color = '#ffe14d', n = 14) {
  for (let i = 0; i < n; i++) {
    const a = Math.random() * Math.PI * 2, s = Math.random() * 3 + 0.5;
    particles.push({ x, y, vx: Math.cos(a) * s, vy: Math.sin(a) * s, life: 22 + Math.random() * 18, color, r: Math.random() * 3 + 1 });
  }
}

/* =========================================================
 * プレイヤー行動
 * ========================================================= */
function useBomb() {
  if (state !== 'playing' || player.bombs <= 0) return;
  player.bombs--;
  player.inv = Math.max(player.inv, 90);
  shake = 14;
  score += ebullets.length * 100;
  ebullets = [];
  for (const e of enemies) e.hp -= 30;
  if (boss) {
    boss.noBomb = false;
    damageBoss(90);
  }
  explode(player.x, player.y, '#37e6ff', 40);
  beep(120, 0.4, 'sawtooth', 0.08);
  updateHUD();
}

// 形態の境目を超えるダメージは持ち越さない
function damageBoss(amount) {
  if (!boss || boss.inv > 0) return;
  const floor = BOSS_HP - boss.phase * PHASE_HP;
  boss.hp = Math.max(floor, boss.hp - amount);
}

function hitPlayer() {
  if (player.inv > 0 || state !== 'playing') return;
  player.lives--;
  player.power = Math.max(1, player.power - 0.5);
  explode(player.x, player.y, '#ff3355', 30);
  shake = 10;
  beep(90, 0.35, 'sawtooth', 0.08);
  if (player.lives <= 0) {
    finish(false);
    return;
  }
  ebullets = [];
  player.inv = 150;
  player.x = W / 2;
  player.y = H - 90;
  releaseDrag();
}

/* =========================================================
 * 更新（1回 = 1/60秒）
 * ========================================================= */
const clamp = (v, min, max) => Math.max(min, Math.min(max, v));

function movePlayerTo(x, y) {
  player.x = clamp(x, 12, W - 12);
  player.y = clamp(y, 20, H - 12);
}

function updateStars(scale) {
  for (const s of stars) {
    s.y += s.v * scale;
    if (s.y > H) { s.y = -2; s.x = Math.random() * W; }
  }
}

function updatePlayer() {
  player.slow = keys.has('ShiftLeft') || keys.has('ShiftRight') || touchSlow;
  const speed = player.slow ? player.slowSpeed : player.speed;
  const held = (a, b) => (keys.has(a) || keys.has(b) ? 1 : 0);
  const dx = held('ArrowRight', 'KeyD') - held('ArrowLeft', 'KeyA');
  const dy = held('ArrowDown', 'KeyS') - held('ArrowUp', 'KeyW');
  const norm = dx && dy ? Math.SQRT1_2 : 1; // 斜め移動が速くならないように
  movePlayerTo(player.x + dx * speed * norm, player.y + dy * speed * norm);

  if (player.inv > 0) player.inv--;
  if (--player.shotCd > 0) return;
  player.shotCd = 6;
  const { x, y, power } = player;
  const shot = (ox, oy, vx, vy) => bullets.push({ x: x + ox, y: y + oy, vx, vy, dmg: 1 });
  shot(-8, -12, 0, -11);
  shot(8, -12, 0, -11);
  if (power >= 1.5) shot(0, -16, 0, -12);
  if (power >= 2) { shot(-14, -6, -0.7, -10); shot(14, -6, 0.7, -10); }
  if (Math.random() < 0.3) beep(880, 0.03, 'square', 0.012);
}

function updateEnemies(d) {
  for (const e of enemies) {
    e.t += 1 / 60;
    if (e.kind === 'snake') e.x = e.baseX + Math.sin(e.t * 2.2) * 46;
    e.x += e.vx;
    e.y += e.vy * d.speed;

    if (--e.shootCd <= 0 && e.y > 0 && e.y < 300) {
      e.shootCd = 90 / d.density + Math.random() * 40;
      aimed(e.x, e.y, 2.1, '#ff9f1c');
      if (diffKey === 'hard' || diffKey === 'lunatic') aimed(e.x, e.y, 1.7, '#ff4d8d');
    }

    for (const b of bullets) {
      if (e.hp <= 0) break;
      if (!b.hit && Math.hypot(b.x - e.x, b.y - e.y) < 16) {
        e.hp -= b.dmg;
        b.hit = true;
        score += 100;
      }
    }

    if (e.hp <= 0) {
      e.dead = true;
      score += 1000;
      explode(e.x, e.y, '#c77dff', 16);
      beep(520, 0.08, 'square', 0.03);
      if (Math.random() < 0.22) items.push({ x: e.x, y: e.y, vy: 1.4, type: Math.random() < 0.5 ? 'power' : 'point' });
      else if (Math.random() < 0.06) items.push({ x: e.x, y: e.y, vy: 1.2, type: 'bomb' });
    } else if (Math.hypot(e.x - player.x, e.y - player.y) < 14) {
      hitPlayer();
    }
  }
  enemies = enemies.filter((e) => !e.dead && e.y < H + 40);
}

function updateBoss(d) {
  boss.t++;
  if (boss.inv > 0) boss.inv--;
  boss.x = W / 2 + Math.sin(boss.t * 0.012) * 150;
  boss.y = 110 + Math.sin(boss.t * 0.02) * 18;
  boss.shot--;

  const { x, y, t } = boss;
  if (boss.phase === 1) {
    if (boss.shot <= 0) {
      boss.shot = 7;
      boss.ang += 0.32;
      addBullet(x, y, boss.ang, 2.2, '#ff4d8d', 0.4);
      addBullet(x, y, -boss.ang, 2.2, '#ff4d8d', 0.4);
    }
    if (t % 70 === 0) aimed(x, y, 3, '#37e6ff');
  } else if (boss.phase === 2) {
    if (boss.shot <= 0) {
      boss.shot = 22;
      ring(x, y, Math.round(18 * d.density), 1.9, '#c77dff');
      const base = angleToPlayer(x, y);
      for (let f = -2; f <= 2; f++) addBullet(x, y, base + f * 0.18, 2.8, '#ffe14d');
    }
  } else {
    if (boss.shot <= 0) {
      boss.shot = 5;
      boss.ang += 0.42;
      addBullet(x, y, boss.ang, 2.6, '#ff3355');
      addBullet(x, y, boss.ang + Math.PI, 2.6, '#37e6ff');
    }
    if (t % 55 === 0) ring(x, y, Math.round(14 * d.density), 1.7, '#ff9f1c', boss.ang);
    if (t % 90 === 0) aimed(x, y, 3.4, '#ffffff');
  }

  for (const b of bullets) {
    if (!b.hit && Math.hypot(b.x - boss.x, b.y - boss.y) < 38) {
      b.hit = true;
      if (boss.inv === 0) { damageBoss(b.dmg); score += 50; }
    }
  }

  if (boss.hp > BOSS_HP - boss.phase * PHASE_HP) return;

  // 形態撃破
  if (boss.noBomb) score += 50000;
  ebullets = [];
  if (boss.hp <= 0) {
    score += 100000;
    explode(boss.x, boss.y, '#ffe14d', 60);
    explode(boss.x, boss.y, '#ff4d8d', 40);
    beep(140, 0.5, 'sawtooth', 0.09);
    boss = null;
    ui.phase.textContent = '撃破！';
    finish(true);
    return;
  }
  boss.phase++;
  boss.inv = 60;
  boss.shot = 60;
  boss.noBomb = true;
  explode(boss.x, boss.y, '#ffe14d', 30);
  ui.phase.textContent = PHASE_NAMES[boss.phase - 1];
  beep(180, 0.3, 'sawtooth', 0.07);
}

function updateEnemyBullets(d) {
  for (const b of ebullets) {
    b.x += b.vx * d.speed;
    b.y += b.vy * d.speed;
    const dist = Math.hypot(b.x - player.x, b.y - player.y);
    if (dist < player.r + b.r - 1) {
      hitPlayer();
      if (state !== 'playing') return;
    } else if (!b.grazed && player.inv === 0 && dist < player.grazeR) {
      b.grazed = true;
      graze++;
      score += 500 + Math.min(graze, 100) * 5;
      particles.push({ x: player.x, y: player.y - 10, vx: 0, vy: -1, life: 14, color: '#37e6ff', r: 2 });
      if (graze % 20 === 0) beep(1200, 0.06, 'sine', 0.03);
    }
  }
  ebullets = ebullets.filter((b) => b.x > -20 && b.x < W + 20 && b.y > -20 && b.y < H + 20);
}

function updateItems() {
  for (const it of items) {
    it.y += it.vy;
    if (Math.hypot(it.x - player.x, it.y - player.y) < 90) {
      it.x += (player.x - it.x) * 0.18;
      it.y += (player.y - it.y) * 0.18;
    }
    if (Math.hypot(it.x - player.x, it.y - player.y) >= 14) continue;
    it.got = true;
    if (it.type === 'power') { player.power = Math.min(2.5, player.power + 0.25); score += 1000; }
    else if (it.type === 'bomb') { if (player.bombs < 5) player.bombs++; else score += 5000; }
    else score += player.y < 180 ? 3000 : 1000;
    beep(980, 0.07, 'sine', 0.04);
  }
  items = items.filter((it) => !it.got && it.y < H + 20);
}

function updateParticles() {
  for (const p of particles) { p.x += p.vx; p.y += p.vy; p.life--; }
  particles = particles.filter((p) => p.life > 0);
  shake = shake < 0.3 ? 0 : shake * 0.88;
}

function update() {
  if (state === 'title') { updateStars(0.4); return; }
  if (state !== 'playing') return;

  const d = DIFF[diffKey];
  time++;
  stageTime += 1 / 60;
  updateStars(1 + stageTime * 0.002);

  while (spawnIdx < TIMELINE.length && stageTime >= TIMELINE[spawnIdx][0]) {
    const [, kind, n] = TIMELINE[spawnIdx++];
    if (kind === 'boss') spawnBoss(); else spawnWave(kind, n);
  }

  updatePlayer();
  for (const b of bullets) { b.x += b.vx; b.y += b.vy; }

  // 途中でゲームオーバー / クリアになったら残りの処理はしない
  updateEnemies(d);
  if (state === 'playing' && boss) updateBoss(d);
  if (state === 'playing') updateEnemyBullets(d);
  if (state === 'playing') updateItems();

  bullets = bullets.filter((b) => !b.hit && b.y > -20 && b.x > -20 && b.x < W + 20);
  updateParticles();
  updateHUD();
}

/* =========================================================
 * 描画
 * ========================================================= */
const background = ctx.createLinearGradient(0, 0, 0, H);
background.addColorStop(0, '#0a0c26');
background.addColorStop(0.6, '#070818');
background.addColorStop(1, '#12081f');

function resizeCanvas() {
  const rect = canvas.getBoundingClientRect();
  if (!rect.width) return;
  const scale = Math.min(3, (rect.width / W) * (window.devicePixelRatio || 1));
  canvas.width = Math.round(W * scale);
  canvas.height = Math.round(H * scale);
}

function circle(x, y, r, color) {
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.fill();
}

function polygon(points, color) {
  ctx.fillStyle = color;
  ctx.beginPath();
  points.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
  ctx.closePath();
  ctx.fill();
}

function drawAt(x, y, fn) {
  ctx.save();
  ctx.translate(x, y);
  fn();
  ctx.restore();
}

// ボスの見た目（当たり判定には影響しない）
function drawBoss() {
  const { t, phase, inv } = boss;
  const pulse = reducedMotion.matches ? 0 : Math.sin(t * 0.08);
  const eye = ['#ff2436', '#ff3df2', '#fff23d'][phase - 1];
  drawAt(boss.x, boss.y, () => {
    // 瘴気
    const r = 68 + phase * 8 + pulse * 5;
    const aura = ctx.createRadialGradient(0, 0, 16, 0, 0, r);
    aura.addColorStop(0, 'rgba(0,0,0,0.95)');
    aura.addColorStop(0.55, 'rgba(96,0,44,0.55)');
    aura.addColorStop(1, 'rgba(60,0,80,0)');
    circle(0, 0, r, aura);

    // 回転する呪いの輪
    ctx.strokeStyle = 'rgba(190,0,40,0.65)';
    ctx.lineWidth = 2;
    ctx.save();
    ctx.rotate(reducedMotion.matches ? 0 : t * 0.01 * phase);
    ctx.beginPath();
    for (let i = 0; i <= 7; i++) {
      const a = (i * 3 / 7) * Math.PI * 2;
      ctx[i ? 'lineTo' : 'moveTo'](Math.cos(a) * 46, Math.sin(a) * 46);
    }
    ctx.stroke();
    ctx.restore();

    // 裂けた翼と角（左右対称）
    for (const side of [1, -1]) {
      ctx.save();
      ctx.scale(side, 1);
      const f = pulse * 4;
      polygon([[18, -6], [44, -30 - f], [78, -36 - f], [62, -18], [74, 2 + f], [54, -4], [56, 24 + f], [38, 8], [32, 30], [20, 12]], '#14020c');
      ctx.strokeStyle = '#a80c34';
      ctx.stroke();
      polygon([[9, -23], [31, -36], [34, -58], [24, -43], [16, -37], [3, -27]], '#8d0b28');
      ctx.restore();
    }

    // 本体と冠
    const flash = inv > 0 && Math.floor(inv / 4) % 2;
    polygon([[0, 36], [-20, 20], [-28, -6], [-17, -24], [0, -18], [17, -24], [28, -6], [20, 20]], flash ? '#fff' : '#1c0312');
    ctx.strokeStyle = '#e01245';
    ctx.stroke();
    polygon([[-15, -20], [-17, -40], [-7, -30], [0, -48], [7, -30], [17, -40], [15, -20]], '#b8902a');
    circle(0, -29, 3, eye);

    // 三つ目
    ctx.save();
    ctx.shadowColor = eye;
    ctx.shadowBlur = 12;
    polygon([[-19, -10], [-4, -3], [-13, 0]], eye);
    polygon([[19, -10], [4, -3], [13, 0]], eye);
    polygon([[0, -18], [3, -11], [0, -5], [-3, -11]], eye);
    // 牙のある口
    polygon([[-13, 9], [-8, 17], [-4, 11], [0, 19], [4, 11], [8, 17], [13, 9], [7, 25], [-7, 25]], eye);
    ctx.restore();

    ctx.font = 'bold 12px serif';
    ctx.lineWidth = 3;
    ctx.strokeStyle = '#000';
    ctx.strokeText('神罪閣下親王', 0, 52);
    ctx.fillStyle = '#ff6b7d';
    ctx.fillText('神罪閣下親王', 0, 52);
  });
}

function draw() {
  ctx.setTransform(canvas.width / W, 0, 0, canvas.height / H, 0, 0);
  ctx.save();
  if (shake && state === 'playing' && !reducedMotion.matches) {
    ctx.translate((Math.random() - 0.5) * shake, (Math.random() - 0.5) * shake);
  }
  ctx.fillStyle = background;
  ctx.fillRect(-20, -20, W + 40, H + 40);
  ctx.fillStyle = 'rgba(80,40,120,0.10)';
  ctx.fillRect(0, 120 + Math.sin(time * 0.01) * 10, W, 70);
  ctx.fillStyle = 'rgba(30,80,120,0.10)';
  ctx.fillRect(0, 360, W, 54);
  if (boss) {
    ctx.fillStyle = 'rgba(70,0,14,0.28)';
    ctx.fillRect(-20, -20, W + 40, H + 40);
  }
  for (const s of stars) {
    ctx.fillStyle = `rgba(255,255,255,${0.35 + s.s * 0.25})`;
    ctx.fillRect(s.x, s.y, s.s, s.s * 2.2);
  }

  ctx.font = 'bold 13px sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  for (const it of items) {
    if (it.type === 'power') {
      circle(it.x, it.y, 9, '#ff4d8d');
      ctx.fillStyle = '#fff';
      ctx.fillText('P', it.x, it.y + 1);
    } else if (it.type === 'bomb') {
      ctx.fillStyle = '#ffe14d';
      ctx.fillText('★', it.x, it.y);
    } else {
      circle(it.x, it.y, 8, '#37e6ff');
      ctx.fillStyle = '#06202a';
      ctx.fillText('点', it.x, it.y + 1);
    }
  }

  for (const e of enemies) {
    drawAt(e.x, e.y, () => {
      polygon([[0, 14], [-12, -8], [-4, -4], [0, -12], [4, -4], [12, -8]], '#b388ff');
      circle(0, 0, 3.5, '#fff');
    });
  }

  if (boss) drawBoss();

  ctx.fillStyle = '#aef7ff';
  for (const b of bullets) ctx.fillRect(b.x - 2, b.y - 8, 4, 12);

  for (const b of ebullets) {
    circle(b.x, b.y, b.r, b.color);
    circle(b.x, b.y, 2, 'rgba(255,255,255,0.9)');
  }

  const blink = player.inv > 0 && Math.floor(time / 4) % 2 === 0;
  if (state !== 'title' && state !== 'over' && !blink) {
    drawAt(player.x, player.y, () => {
      polygon([[0, -16], [-11, 12], [0, 7], [11, 12]], '#37e6ff');
      circle(0, 0, 5, '#fff');
    });
  }
  // 当たり判定は点滅中も表示し続ける
  if (state !== 'title' && state !== 'over' && player.slow) {
    circle(player.x, player.y, player.r + 1.5, '#fff');
    circle(player.x, player.y, player.r, '#ff3355');
  }

  for (const p of particles) {
    ctx.globalAlpha = clamp(p.life / 30, 0, 1);
    circle(p.x, p.y, p.r, p.color);
  }
  ctx.globalAlpha = 1;
  ctx.restore();
}

/* =========================================================
 * 入力
 * ========================================================= */
const keys = new Set();
let drag = null; // { id, dx, dy }
let touchSlow = false;

function releaseDrag() { drag = null; }
function releaseInput() {
  keys.clear();
  releaseDrag();
  touchSlow = false;
  $('touchSlow').classList.remove('held');
}

window.addEventListener('keydown', (e) => {
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  const onButton = e.target instanceof HTMLButtonElement;
  if (state === 'playing' && (e.code.startsWith('Arrow') || (e.code === 'Space' && !onButton))) e.preventDefault();
  keys.add(e.code);
  if (e.repeat) return;
  if (e.code === 'KeyP' || e.code === 'Escape') togglePause();
  else if (e.code === 'KeyX') useBomb();
  else if (e.code === 'Enter' && !onButton && ['title', 'over', 'clear'].includes(state)) startGame();
});
window.addEventListener('keyup', (e) => keys.delete(e.code));
window.addEventListener('blur', autoPause);
document.addEventListener('visibilitychange', () => { if (document.hidden) autoPause(); });
window.addEventListener('pagehide', saveHi);

function canvasPos(e) {
  const r = canvas.getBoundingClientRect();
  return { x: ((e.clientX - r.left) / r.width) * W, y: ((e.clientY - r.top) / r.height) * H };
}
canvas.addEventListener('pointerdown', (e) => {
  if (state !== 'playing' || drag) return;
  const p = canvasPos(e);
  drag = { id: e.pointerId, dx: player.x - p.x, dy: player.y - p.y };
  canvas.setPointerCapture(e.pointerId);
});
canvas.addEventListener('pointermove', (e) => {
  if (state !== 'playing' || drag?.id !== e.pointerId) return;
  const p = canvasPos(e);
  movePlayerTo(p.x + drag.dx, p.y + drag.dy);
});
for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) {
  canvas.addEventListener(type, (e) => { if (drag?.id === e.pointerId) releaseDrag(); });
}

const slowBtn = $('touchSlow');
slowBtn.addEventListener('pointerdown', () => { touchSlow = true; slowBtn.classList.add('held'); });
for (const type of ['pointerup', 'pointercancel', 'pointerleave']) {
  slowBtn.addEventListener(type, () => { touchSlow = false; slowBtn.classList.remove('held'); });
}
document.querySelector('.stage-card').addEventListener('contextmenu', (e) => e.preventDefault());

// ボムは指を置いた瞬間に発動（移動中の2本目の指でも反応する）
$('touchBomb').addEventListener('pointerdown', useBomb);
$('touchBomb').addEventListener('click', (e) => { if (e.detail === 0) useBomb(); }); // キーボード操作
$('ctrlBomb').addEventListener('click', useBomb);
$('touchPause').addEventListener('click', togglePause);
$('ctrlPause').addEventListener('click', togglePause);
$('resumeBtn').addEventListener('click', togglePause);
for (const id of ['startBtn', 'retryBtn', 'ctrlStart']) $(id).addEventListener('click', startGame);
for (const b of document.querySelectorAll('[data-action="title"]')) b.addEventListener('click', toTitle);

function selectDiff(key) {
  diffKey = key;
  store.set('diff', key);
  for (const b of document.querySelectorAll('.diff-btn')) {
    const active = b.dataset.diff === key;
    b.classList.toggle('active', active);
    b.setAttribute('aria-pressed', String(active));
  }
  initWorld();
  updateHUD();
}
$('diffRow').addEventListener('click', (e) => {
  const key = e.target.dataset.diff;
  if (key) selectDiff(key);
});

function renderSoundButton() {
  $('ctrlSound').textContent = soundOn ? 'サウンド ON' : 'サウンド OFF';
  $('ctrlSound').setAttribute('aria-pressed', String(soundOn));
}
$('ctrlSound').addEventListener('click', () => {
  soundOn = !soundOn;
  store.set('sound', soundOn);
  renderSoundButton();
  unlockAudio();
  beep(660, 0.08);
});

/* =========================================================
 * 起動
 * ========================================================= */
let last = performance.now();
let acc = 0;
function loop(now) {
  acc += clamp(now - last, 0, 100); // 長い停止のあとに早送りしない
  last = now;
  while (acc >= STEP) { update(); acc -= STEP; }
  draw();
  requestAnimationFrame(loop);
}

renderSoundButton();
selectDiff(diffKey);
new ResizeObserver(resizeCanvas).observe(canvas);
resizeCanvas();
requestAnimationFrame(loop);

if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('sw.js').catch((err) => console.warn('SW登録に失敗:', err));
  });
}
