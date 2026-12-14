// Castle Siege — multiplayer catapult game server.
// The server owns the game: it runs the physics, decides hits and damage,
// and tells every browser in the room what happened.
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const http = require('http');
const express = require('express');
const { Server } = require('socket.io');
const S = require('./public/shared.js');
const { CONFIG, CATAPULTS, clamp } = S;

const PORT = process.env.PORT || 3000;
const app = express();

// A fingerprint of the game's code. When the game is updated it changes, and
// every open browser reloads itself so nobody keeps playing with old code.
const PUBLIC_DIR = path.join(__dirname, 'public');
const VERSION = (() => {
  const h = crypto.createHash('sha1');
  h.update(fs.readFileSync(__filename));
  for (const f of fs.readdirSync(PUBLIC_DIR).sort()) h.update(fs.readFileSync(path.join(PUBLIC_DIR, f)));
  return h.digest('hex').slice(0, 10);
})();
const INDEX_HTML = fs.readFileSync(path.join(PUBLIC_DIR, 'index.html'), 'utf8')
  .replace(/(src|href)="([\w-]+\.(?:js|css))"/g, `$1="$2?v=${VERSION}"`)
  .replace('</head>', `<script>window.SIEGE_VERSION = "${VERSION}";</script>\n</head>`);
app.get(['/', '/index.html'], (_req, res) => {
  res.set('Cache-Control', 'no-cache');
  res.type('html').send(INDEX_HTML);
});
app.use(express.static(PUBLIC_DIR, { index: false, setHeaders: res => res.set('Cache-Control', 'no-cache') }));
app.get('/health', (_req, res) => res.send('ok'));
const server = http.createServer(app);
const io = new Server(server, { pingInterval: 10000, pingTimeout: 20000 });

const COLORS = ['#e6194b', '#3cb44b', '#4363d8', '#f58231', '#911eb4', '#17becf', '#f032e6', '#9a6324'];
const BOT_NAMES = ['Sir Bot-a-lot', 'Lady Gearwick', 'Baron Boulder', 'Duke Rubble', 'Countess Cog', 'Lord Lever', 'Dame Pulley', 'Earl Axle'];
const GRACE_MS = 30000;
const rooms = new Map();

// ---------- helpers ----------
function makeCode() {
  const letters = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  let code;
  do {
    code = Array.from({ length: 4 }, () => letters[Math.floor(Math.random() * letters.length)]).join('');
  } while (rooms.has(code));
  return code;
}
function cleanName(n) {
  const s = String(n || '').replace(/\s+/g, ' ').trim().slice(0, 16);
  return s || 'Player';
}
function shuffle(a) {
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}
function freeColor(room) {
  const used = new Set([...room.players.values()].map(p => p.color));
  return COLORS.find(c => !used.has(c)) || COLORS[room.players.size % COLORS.length];
}
function castleCount(room, exceptKey) {
  return [...room.players.values()].filter(p => p.key !== exceptKey && p.catapult && p.catapult !== 'spectator').length;
}
function randomWind() {
  return Math.round((Math.random() * 2 - 1) * CONFIG.WIND_MAX);
}
function nextWindDelay() {
  return CONFIG.WIND_MIN_MS + Math.random() * (CONFIG.WIND_MAX_MS - CONFIG.WIND_MIN_MS);
}

function roomState(room) {
  return {
    code: room.code,
    hostKey: room.hostKey,
    phase: room.phase,
    settings: room.settings,
    maxCastles: CONFIG.MAX_CASTLES,
    players: [...room.players.values()].map(p => ({
      key: p.key, name: p.name, color: p.color, catapult: p.catapult, isBot: p.isBot, connected: p.connected,
    })),
  };
}
function broadcastRoom(room) { io.to(room.code).emit('roomState', roomState(room)); }
function feed(room, text) { io.to(room.code).emit('feed', { text }); }

function pickNewHost(room) {
  const next = [...room.players.values()].find(p => !p.isBot && p.connected);
  if (next) room.hostKey = next.key;
}

// ---------- terrain ----------
function makeTerrain(width, xs) {
  const n = Math.ceil(width / CONFIG.TERRAIN_STEP) + 1;
  const bumps = [];
  for (let i = 0; i < xs.length - 1; i++) {
    const a = xs[i], b = xs[i + 1];
    const count = 1 + Math.floor(Math.random() * 2);
    for (let k = 0; k < count; k++) {
      bumps.push({ c: a + (b - a) * (0.3 + Math.random() * 0.4), w: 50 + Math.random() * 80, h: 25 + Math.random() * 90 });
    }
  }
  bumps.push({ c: xs[0] - 260, w: 90, h: 40 + Math.random() * 60 });
  bumps.push({ c: xs[xs.length - 1] + 260, w: 90, h: 40 + Math.random() * 60 });
  const p1 = Math.random() * 6.28, p2 = Math.random() * 6.28;
  const out = new Array(n);
  for (let i = 0; i < n; i++) {
    const x = i * CONFIG.TERRAIN_STEP;
    let h = 10 * Math.sin(x / 170 + p1) + 6 * Math.sin(x / 63 + p2);
    for (const b of bumps) h += b.h * Math.exp(-(((x - b.c) / b.w) ** 2));
    let f = 1; // flatten the ground around every castle
    for (const cx of xs) {
      const t = clamp((Math.abs(x - cx) - 70) / 110, 0, 1);
      f = Math.min(f, t * t * (3 - 2 * t));
    }
    out[i] = Math.round(CONFIG.GROUND_BASE - h * f);
  }
  return out;
}

// ---------- match ----------
function startMatch(room) {
  const now = Date.now();
  const parts = shuffle([...room.players.values()].filter(p =>
    p.catapult && p.catapult !== 'spectator' && (p.connected || p.isBot)));
  const n = parts.length;
  const width = CONFIG.MARGIN * 2 + CONFIG.SPACING * (n - 1);
  const castles = parts.map((p, i) => ({
    id: 'c' + i,
    ownerKey: p.key,
    name: p.name,
    color: p.color,
    catapult: p.catapult,
    isBot: p.isBot,
    x: CONFIG.MARGIN + CONFIG.SPACING * i,
    gy: CONFIG.GROUND_BASE,
    hp: CONFIG.CASTLE_HP,
    maxHp: CONFIG.CASTLE_HP,
    alive: true,
    destroyedAt: 0,
    nextFireAt: now + CONFIG.COUNTDOWN_MS,
    lastAngle: 45,
    lastDir: i < n / 2 ? 1 : -1,
    stats: { shots: 0, hits: 0, damage: 0 },
    gone: false,
    bias: {}, botDelay: 500 + Math.random() * 2000,
  }));
  const startsAt = now + CONFIG.COUNTDOWN_MS;
  room.match = {
    width,
    terrain: makeTerrain(width, castles.map(c => c.x)),
    castles,
    shots: [],
    shotSeq: 0,
    wind: randomWind(),
    nextWindAt: startsAt + nextWindDelay(),
    startsAt,
    endsAt: room.settings.timeLimit > 0 ? startsAt + room.settings.timeLimit * 60000 : 0,
    over: false,
  };
  room.phase = 'playing';
  broadcastRoom(room);
  io.to(room.code).emit('matchStart', snapshot(room));
}

function snapshot(room) {
  const m = room.match, now = Date.now();
  return {
    width: m.width,
    terrain: m.terrain,
    wind: m.wind,
    startsInMs: Math.max(0, m.startsAt - now),
    endsInMs: m.endsAt ? Math.max(0, m.endsAt - now) : null,
    ceasefire: !!m.ceasefire,
    castles: m.castles.map(c => ({
      id: c.id, ownerKey: c.ownerKey, name: c.name, color: c.color, catapult: c.catapult, isBot: c.isBot,
      x: c.x, gy: c.gy, hp: c.hp, maxHp: c.maxHp, alive: c.alive, gone: c.gone,
      lastAngle: c.lastAngle, lastDir: c.lastDir, reloadLeftMs: Math.max(0, c.nextFireAt - now),
    })),
  };
}

function fireShot(room, c, angle, power, dir, now) {
  const m = room.match;
  const def = CATAPULTS[c.catapult];
  angle = clamp(Number(angle) || 0, def.minAngle, def.maxAngle);
  power = clamp(Number(power) || 0, 5, 100);
  dir = dir < 0 ? -1 : 1;
  const wobble = () => Math.random() * 2 - 1;
  const speed = def.maxSpeed * (power / 100) * (1 + wobble() * def.spread);
  const a = (angle + wobble() * def.spread * 30) * Math.PI / 180;
  const lp = S.launchPoint(c, dir);
  const shot = {
    id: ++m.shotSeq, castleId: c.id, type: c.catapult,
    x0: lp.x, y0: lp.y, vx: Math.cos(a) * speed * dir, vy: -Math.sin(a) * speed,
    ax: m.wind * def.windFactor, startedAt: now, t: 0, angle, power, dir,
  };
  m.shots.push(shot);
  c.nextFireAt = now + def.reloadMs;
  c.lastAngle = angle;
  c.lastDir = dir;
  c.stats.shots++;
  io.to(room.code).emit('shot', {
    id: shot.id, castleId: c.id, type: shot.type, x0: shot.x0, y0: shot.y0, vx: shot.vx, vy: shot.vy, ax: shot.ax,
    angle, power, dir, reloadMs: def.reloadMs,
  });
}

function damageCastle(room, target, attacker, dmg, now) {
  const real = Math.min(dmg, target.hp);
  target.hp -= real;
  attacker.stats.damage += real;
  if (target.hp <= 0 && target.alive) {
    target.alive = false;
    target.destroyedAt = now;
    const m = room.match;
    if (!m.ceasefire && needsRegroup(m)) {
      // Stop new shots, let the ones in the air land, then move the armies.
      m.ceasefire = true;
      m.regroupAt = now + REGROUP_DELAY_MS;
      io.to(room.code).emit('ceasefire');
    }
    feed(room, `💥 ${attacker.name} destroyed ${target.name}'s castle!`);
  }
  return real;
}

function handleImpact(room, shot, hit, now) {
  const m = room.match;
  const def = CATAPULTS[shot.type];
  const owner = m.castles.find(c => c.id === shot.castleId);
  const hits = [];
  if (hit.castle) {
    const dmg = damageCastle(room, hit.castle, owner, def.damage, now);
    hits.push({ id: hit.castle.id, dmg, hp: hit.castle.hp });
  } else if (hit.ground) {
    for (const c of m.castles) {
      if (!c.alive || c.id === owner.id) continue;
      const d = Math.max(0, Math.abs(hit.x - c.x) - CONFIG.CASTLE_W / 2);
      if (d < def.splash) {
        const dmg = damageCastle(room, c, owner, Math.max(1, Math.round(def.damage * 0.5 * (1 - d / def.splash))), now);
        hits.push({ id: c.id, dmg, hp: c.hp });
      }
    }
  }
  if (hits.length) owner.stats.hits++;

  // Bots "calibrate" by remembering how far they missed.
  if (owner.isBot && owner.botTarget) {
    const t = m.castles.find(c => c.id === owner.botTarget);
    if (t && !hit.out) {
      const err = hit.x - t.x;
      const direct = hit.castle && hit.castle.id === t.id;
      owner.bias[t.id] = (owner.bias[t.id] || 0) - err * (direct ? 0.2 : 0.7);
    } else if (t && hit.out) {
      owner.bias[t.id] = (owner.bias[t.id] || 0) - Math.sign(hit.x - t.x) * 150;
    }
  }

  io.to(room.code).emit('impact', { id: shot.id, x: hit.x, y: hit.y, direct: !!hit.castle, out: !!hit.out, hits });
}

function botThink(room, c, now) {
  const m = room.match;
  if (m.ceasefire || now < c.nextFireAt + c.botDelay) return;
  const enemies = m.castles.filter(e => e.alive && e.id !== c.id);
  if (!enemies.length) return;
  let t = enemies.find(e => e.id === c.botTarget);
  if (!t || Math.random() < 0.1) {
    enemies.sort((a, b) => Math.abs(a.x - c.x) - Math.abs(b.x - c.x));
    t = enemies[Math.random() < 0.75 ? 0 : Math.floor(Math.random() * enemies.length)];
  }
  c.botTarget = t.id;
  const def = CATAPULTS[c.catapult];
  const dir = Math.sign(t.x - c.x) || 1;
  const angle = clamp(c.catapult === 'ballista' ? 28 : 48, def.minAngle, def.maxAngle);
  const lp = S.launchPoint(c, dir);
  const aimX = t.x + (c.bias[t.id] || 0) + (Math.random() - 0.5) * 60;
  const dx = Math.max(10, Math.abs(aimX - lp.x));
  const dh = (t.gy - CONFIG.CASTLE_H / 2) - lp.y;
  const th = angle * Math.PI / 180;
  const denom = 2 * Math.cos(th) ** 2 * (dh + dx * Math.tan(th));
  const v = denom > 0 ? Math.sqrt(CONFIG.G * dx * dx / denom) : def.maxSpeed;
  fireShot(room, c, angle, clamp(v / def.maxSpeed * 100, 5, 100), dir, now);
  c.botDelay = 400 + Math.random() * 1800;
}

function endMatch(room, reason) {
  const m = room.match;
  if (!m || m.over) return;
  m.over = true;
  room.phase = 'ended';
  const standings = [...m.castles].sort((a, b) =>
    (b.alive - a.alive) || (b.destroyedAt - a.destroyedAt) || (b.hp - a.hp) || (b.stats.damage - a.stats.damage));
  m.endData = {
    reason,
    standings: standings.map(c => ({
      id: c.id, ownerKey: c.ownerKey, name: c.name, color: c.color, catapult: c.catapult, isBot: c.isBot,
      hp: c.hp, alive: c.alive, ...c.stats,
    })),
  };
  io.to(room.code).emit('matchEnd', m.endData);
  broadcastRoom(room);
}

// When castles fall, the survivors can end up too far apart to reach each
// other. Close the gaps: move the surviving castles together on a new map.
const REGROUP_DELAY_MS = 2500; // let the explosion play out first
const REGROUP_PAUSE_MS = 4000; // everyone waits for a countdown after regrouping
function needsRegroup(m) {
  const alive = m.castles.filter(c => c.alive).sort((a, b) => a.x - b.x);
  return alive.length >= 2 && alive.some((c, i) => i > 0 && c.x - alive[i - 1].x > CONFIG.SPACING + 1);
}
function regroup(room, now) {
  const m = room.match;
  m.ceasefire = false;
  const alive = m.castles.filter(c => c.alive).sort((a, b) => a.x - b.x);
  if (!needsRegroup(m)) {
    io.to(room.code).emit('ceasefireOver');
    return;
  }
  const n = alive.length;
  m.width = CONFIG.MARGIN * 2 + CONFIG.SPACING * (n - 1);
  alive.forEach((c, i) => {
    c.x = CONFIG.MARGIN + CONFIG.SPACING * i;
    if (i === 0) c.lastDir = 1;
    if (i === n - 1) c.lastDir = -1;
    c.nextFireAt = Math.max(c.nextFireAt, now + REGROUP_PAUSE_MS);
    c.bias = {};
    c.botDelay = 300 + Math.random() * 1500;
  });
  for (const c of m.castles) if (!c.alive) c.gone = true;
  m.terrain = makeTerrain(m.width, alive.map(c => c.x));
  m.startsAt = now + REGROUP_PAUSE_MS;
  // Send everyone a complete fresh copy of the battlefield, like a reload.
  io.to(room.code).emit('matchStart', { ...snapshot(room), regroup: true });
  feed(room, '⚔️ The armies march closer — recalibrate!');
}

function tickMatch(room, now) {
  const m = room.match;
  if (m.regroupAt && now >= m.regroupAt && m.shots.length === 0) {
    m.regroupAt = 0;
    regroup(room, now);
  }
  if (now >= m.nextWindAt) {
    m.wind = randomWind();
    m.nextWindAt = now + nextWindDelay();
    io.to(room.code).emit('wind', { wind: m.wind });
  }
  if (now >= m.startsAt) {
    for (const c of m.castles) if (c.alive && c.isBot) botThink(room, c, now);
  }
  for (let i = m.shots.length - 1; i >= 0; i--) {
    const shot = m.shots[i];
    const t = (now - shot.startedAt) / 1000;
    const hit = S.traceShot(shot, shot.t, t, m.castles, m.terrain, m.width);
    shot.t = t;
    if (hit) {
      m.shots.splice(i, 1);
      handleImpact(room, shot, hit, now);
    }
  }
  const alive = m.castles.filter(c => c.alive).length;
  if (alive <= 1 && m.shots.length === 0) endMatch(room, alive === 1 ? 'last-standing' : 'draw');
  else if (m.endsAt && now >= m.endsAt) endMatch(room, 'time');
}

setInterval(() => {
  const now = Date.now();
  for (const room of rooms.values()) {
    if (room.phase === 'playing' && room.match) tickMatch(room, now);
  }
}, 1000 / 60);

// Remove rooms nobody has been connected to for a while.
setInterval(() => {
  const now = Date.now();
  for (const [code, room] of rooms) {
    const anyone = [...room.players.values()].some(p => p.connected && !p.isBot);
    if (anyone) room.emptySince = 0;
    else if (!room.emptySince) room.emptySince = now;
    else if (now - room.emptySince > 5 * 60000) rooms.delete(code);
  }
}, 30000);

// ---------- sockets ----------
io.on('connection', socket => {
  socket.emit('hello', { version: VERSION });
  let room = null;
  let key = null;

  const me = () => room && room.players.get(key);
  const isHost = () => room && room.hostKey === key;

  socket.on('join', (data, ack) => {
    ack = typeof ack === 'function' ? ack : () => {};
    data = data || {};
    const k = String(data.key || '').slice(0, 64);
    if (!k) return ack({ error: 'Missing player id.' });
    let r;
    if (data.create) {
      r = { code: makeCode(), hostKey: k, phase: 'lobby', players: new Map(), match: null, settings: { timeLimit: 5 } };
      rooms.set(r.code, r);
    } else {
      r = rooms.get(String(data.code || '').toUpperCase().trim());
      if (!r) return ack({ error: 'Room not found. Check the code.' });
    }
    if (room && room !== r) leaveRoom();
    room = r;
    key = k;
    let p = room.players.get(key);
    if (p) {
      const old = p.socketId && p.socketId !== socket.id && io.sockets.sockets.get(p.socketId);
      if (old) { old.emit('replaced'); old.disconnect(true); }
      p.socketId = socket.id;
      p.connected = true;
      if (data.name) p.name = cleanName(data.name);
    } else {
      if (room.players.size >= 40) return ack({ error: 'This room is full.' });
      p = { key, name: cleanName(data.name), color: freeColor(room), catapult: null, isBot: false, connected: true, socketId: socket.id };
      room.players.set(key, p);
      feed(room, `👋 ${p.name} joined`);
    }
    socket.join(room.code);
    ack({ ok: true, code: room.code });
    broadcastRoom(room);
    if (room.match && room.phase !== 'lobby') {
      socket.emit('matchStart', snapshot(room));
      if (room.match.endData) socket.emit('matchEnd', room.match.endData);
    }
  });

  socket.on('pick', ({ catapult } = {}) => {
    const p = me();
    if (!p || room.phase !== 'lobby') return;
    if (catapult !== 'spectator' && !CATAPULTS[catapult]) return;
    if (catapult !== 'spectator' && castleCount(room, key) >= CONFIG.MAX_CASTLES) {
      return socket.emit('toast', { text: `Only ${CONFIG.MAX_CASTLES} castles fit on the battlefield — you can spectate or start another room.` });
    }
    p.catapult = catapult;
    broadcastRoom(room);
  });

  socket.on('addBot', () => {
    if (!isHost() || room.phase !== 'lobby') return;
    if (castleCount(room) >= CONFIG.MAX_CASTLES) return;
    const used = new Set([...room.players.values()].map(p => p.name));
    const name = BOT_NAMES.find(n => !used.has(n)) || 'Bot ' + Math.floor(Math.random() * 100);
    const types = Object.keys(CATAPULTS);
    const bk = 'bot-' + Math.random().toString(36).slice(2, 9);
    room.players.set(bk, { key: bk, name, color: freeColor(room), catapult: types[Math.floor(Math.random() * types.length)], isBot: true, connected: true });
    broadcastRoom(room);
  });

  socket.on('kick', ({ key: target } = {}) => {
    if (!isHost() || target === key) return;
    const p = room.players.get(target);
    if (!p) return;
    if (room.phase === 'playing' && room.match?.castles.some(c => c.ownerKey === target && c.alive)) {
      return socket.emit('toast', { text: 'You can remove players between matches.' });
    }
    room.players.delete(target);
    if (p.socketId) {
      const s = io.sockets.sockets.get(p.socketId);
      if (s) { s.emit('kicked'); s.leave(room.code); }
    }
    broadcastRoom(room);
  });

  socket.on('settings', ({ timeLimit } = {}) => {
    if (!isHost() || room.phase !== 'lobby') return;
    room.settings.timeLimit = clamp(Math.round(Number(timeLimit) || 0), 0, 30);
    broadcastRoom(room);
  });

  socket.on('start', () => {
    if (!isHost() || room.phase !== 'lobby') return;
    const n = [...room.players.values()].filter(p => p.catapult && p.catapult !== 'spectator' && (p.connected || p.isBot)).length;
    if (n < 2) return socket.emit('toast', { text: 'You need at least 2 castles. Add a practice bot to test on your own.' });
    startMatch(room);
  });

  socket.on('fire', ({ angle, power, dir } = {}) => {
    if (!room || room.phase !== 'playing' || !room.match) return;
    const m = room.match, now = Date.now();
    const c = m.castles.find(x => x.ownerKey === key);
    if (!c || !c.alive) return;
    if (m.ceasefire) return socket.emit('fireRejected', { reason: 'ceasefire', waitMs: 0 });
    const wait = Math.max(m.startsAt, c.nextFireAt) - now;
    if (wait > 0) return socket.emit('fireRejected', { reason: 'reloading', waitMs: wait });
    fireShot(room, c, angle, power, dir, now);
  });

  socket.on('stop', () => {
    if (!isHost() || room.phase !== 'playing') return;
    endMatch(room, 'stopped');
  });

  socket.on('backToLobby', () => {
    if (!isHost() || !room.match) return;
    if (room.phase === 'playing') endMatch(room, 'stopped');
    room.phase = 'lobby';
    room.match = null;
    // Drop people who left during the match.
    for (const [k, p] of room.players) if (!p.connected && !p.isBot) room.players.delete(k);
    broadcastRoom(room);
  });

  socket.on('leave', () => leaveRoom());

  function leaveRoom() {
    if (!room) return;
    const r = room, k = key;
    const p = r.players.get(k);
    socket.leave(r.code);
    room = null;
    if (!p) return;
    const inMatch = r.match && r.match.castles.some(c => c.ownerKey === k);
    if (inMatch && r.phase === 'playing') { p.connected = false; p.socketId = null; }
    else r.players.delete(k);
    if (r.hostKey === k) pickNewHost(r);
    feed(r, `🚪 ${p.name} left`);
    broadcastRoom(r);
  }

  socket.on('disconnect', () => {
    if (!room) return;
    const r = room, k = key;
    const p = r.players.get(k);
    if (!p || p.socketId !== socket.id) return;
    p.connected = false;
    p.socketId = null;
    broadcastRoom(r);
    setTimeout(() => {
      const still = r.players.get(k);
      if (!still || still.connected) return;
      if (r.phase === 'lobby') r.players.delete(k);
      if (r.hostKey === k) pickNewHost(r);
      broadcastRoom(r);
    }, GRACE_MS);
  });
});

// A bug in one room must never take the whole server (and every class) down.
process.on('uncaughtException', err => console.error('Uncaught error:', err));
process.on('unhandledRejection', err => console.error('Unhandled rejection:', err));

server.listen(PORT, () => {
  console.log(`Castle Siege running on http://localhost:${PORT}`);
});
