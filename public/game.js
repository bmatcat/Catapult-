(() => {
  'use strict';
  const { CONFIG, CATAPULTS, clamp, flatRange, launchPoint, posAt, traceShot } = window.Shared;
  const $ = id => document.getElementById(id);
  const VIEW_H = 960;          // world height shown at zoom 1
  const M_PER_UNIT = 0.25;     // display distances in metres

  // ---------- identity & connection ----------
  function makeKey() {
    if (window.crypto && crypto.getRandomValues) {
      return Array.from(crypto.getRandomValues(new Uint8Array(12)), b => b.toString(16).padStart(2, '0')).join('');
    }
    return Math.random().toString(36).slice(2) + Date.now().toString(36);
  }
  const myKey = localStorage.getItem('siegeKey') || makeKey();
  localStorage.setItem('siegeKey', myKey);

  const socket = io();
  let session = JSON.parse(sessionStorage.getItem('siegeSession') || 'null');
  let room = null;
  let match = null;
  let endData = null;
  const ctrl = { angle: 45, power: 60, dir: 1 };
  let reloadUntil = 0, reloadTotal = 1;

  // ---------- small UI helpers ----------
  function show(id) {
    for (const s of ['home', 'lobby', 'game']) $(s).classList.toggle('hidden', s !== id);
    if (id === 'game') resize();
  }
  function setText(el, t) { if (el.textContent !== t) el.textContent = t; }
  function homeError(t) { $('homeError').textContent = t || ''; }
  let toastTimer;
  function toast(text) {
    const t = $('toast');
    t.textContent = text;
    t.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.add('hidden'), 3500);
  }
  function addFeed(text) {
    const d = document.createElement('div');
    d.textContent = text;
    $('feed').prepend(d);
    while ($('feed').children.length > 5) $('feed').lastChild.remove();
    setTimeout(() => { d.style.opacity = '0'; }, 6000);
    setTimeout(() => d.remove(), 6700);
  }
  function metres(units) { return Math.round(Math.abs(units) * M_PER_UNIT); }
  const Sfx = window.Sfx;
  // Sounds far from what you are looking at are quieter.
  function vol(x, mine) {
    if (mine) return 1;
    const d = Math.abs(x - (cam.x + viewW() / 2));
    return 0.8 * clamp(1 - d / (viewW() * 1.5), 0.2, 1);
  }

  // ---------- home ----------
  $('nameInput').value = localStorage.getItem('siegeName') || '';
  const qpRoom = new URLSearchParams(location.search).get('room');
  if (qpRoom) $('codeInput').value = qpRoom.toUpperCase().slice(0, 4);

  function saveSession(s) {
    session = s;
    if (s) sessionStorage.setItem('siegeSession', JSON.stringify(s));
    else sessionStorage.removeItem('siegeSession');
  }
  function join(opts, silent) {
    socket.emit('join', { ...opts, key: myKey }, res => {
      if (!res || res.error) {
        if (silent) {
          saveSession(null);
          match = null;
          room = null;
          show('home');
          homeError('That game has ended because the game server restarted (this happens when the game is updated). Create or join a new room to keep playing.');
          return;
        }
        homeError(res ? res.error : 'Could not connect.');
        return;
      }
      homeError('');
      saveSession({ code: res.code, name: opts.name });
      history.replaceState(null, '', '?room=' + res.code);
    });
  }
  function doJoin(create) {
    const name = $('nameInput').value.trim();
    if (!name) return homeError('Please type your name first.');
    localStorage.setItem('siegeName', name);
    const code = $('codeInput').value.trim().toUpperCase();
    if (!create && code.length !== 4) return homeError('Enter the 4-letter room code.');
    join({ name, code, create });
  }
  $('joinBtn').onclick = () => doJoin(false);
  $('createBtn').onclick = () => doJoin(true);
  $('codeInput').addEventListener('keydown', e => { if (e.key === 'Enter') doJoin(false); });
  $('nameInput').addEventListener('keydown', e => { if (e.key === 'Enter') doJoin($('codeInput').value.trim().length !== 4); });

  setInterval(() => { if (session) fetch('/health', { cache: 'no-store' }).catch(() => {}); }, 4 * 60000);

  // If the game was updated, reload so this browser runs the new version.
  socket.on('hello', ({ version }) => {
    if (!window.SIEGE_VERSION || version === window.SIEGE_VERSION) { sessionStorage.removeItem('siegeReloads'); return; }
    const tries = +(sessionStorage.getItem('siegeReloads') || 0);
    if (tries >= 3) return; // never get stuck in a reload loop
    sessionStorage.setItem('siegeReloads', String(tries + 1));
    location.reload();
  });

  // The same player opened the game in another tab/window.
  let replaced = false;
  socket.on('replaced', () => {
    replaced = true;
    $('replacedOverlay').classList.remove('hidden');
  });
  $('playHereBtn').onclick = () => {
    replaced = false;
    $('replacedOverlay').classList.add('hidden');
    if (socket.connected) { if (session) join({ name: session.name, code: session.code }, true); }
    else socket.connect();
  };

  socket.on('connect', () => { if (session) join({ name: session.name, code: session.code }, true); });
  socket.on('disconnect', () => { if (!replaced) toast('Connection lost — reconnecting…'); });

  // ---------- lobby ----------
  const ENGINE_TYPES = [...Object.keys(CATAPULTS), 'spectator'];
  const maxStat = {
    range: Math.max(...Object.values(CATAPULTS).map(flatRange)),
    damage: Math.max(...Object.values(CATAPULTS).map(d => d.damage)),
    reload: Math.min(...Object.values(CATAPULTS).map(d => d.reloadMs)),
  };
  function buildCards() {
    const wrap = $('catapultCards');
    wrap.innerHTML = '';
    for (const type of ENGINE_TYPES) {
      const el = document.createElement('div');
      el.className = 'engine';
      el.dataset.type = type;
      const cv = document.createElement('canvas');
      cv.width = 360; cv.height = 160;
      el.appendChild(cv);
      const h = document.createElement('h4');
      const p = document.createElement('p');
      if (type === 'spectator') {
        h.textContent = '👀 Spectate';
        p.textContent = 'Watch the battle without a castle — handy for the teacher\'s projector screen.';
        el.append(h, p);
      } else {
        const d = CATAPULTS[type];
        h.textContent = d.name;
        p.textContent = d.blurb;
        el.append(h, p);
        const stats = [
          ['Range', flatRange(d) / maxStat.range],
          ['Reload', maxStat.reload / d.reloadMs],
          ['Damage', d.damage / maxStat.damage],
          ['Accuracy', 1 - d.spread / 0.065],
          ['Wind-proof', 1.3 - d.windFactor],
        ];
        for (const [label, v] of stats) {
          const row = document.createElement('div');
          row.className = 'stat';
          row.innerHTML = '<span></span><div class="bar"><i></i></div>';
          row.querySelector('span').textContent = label;
          row.querySelector('i').style.width = Math.round(clamp(v, 0.08, 1) * 100) + '%';
          el.appendChild(row);
        }
        const g = cv.getContext('2d');
        g.scale(2, 2);
        g.fillStyle = '#7fae4f';
        g.fillRect(0, 62, 180, 18);
        g.translate(80, 62);
        g.scale(1.2, 1.2);
        drawCatapult(g, type, 0, 0, type === 'ballista' ? 20 : 50, 1, true);
      }
      el.onclick = () => socket.emit('pick', { catapult: type });
      wrap.appendChild(el);
    }
  }
  buildCards();

  function renderLobby() {
    const me = room.players.find(p => p.key === myKey);
    const isHost = room.hostKey === myKey;
    setText($('roomCode'), room.code);
    setText($('joinHint'), `Everyone opens ${location.host} on their device and enters code ${room.code}.`);
    for (const el of $('catapultCards').children) {
      el.classList.toggle('selected', !!me && me.catapult === el.dataset.type);
    }
    const list = $('playerList');
    list.innerHTML = '';
    for (const p of room.players) {
      const li = document.createElement('li');
      if (!p.connected) li.classList.add('off');
      const dot = document.createElement('span');
      dot.className = 'dot';
      dot.style.background = p.color;
      const name = document.createElement('span');
      name.className = 'pname';
      name.textContent = (p.key === room.hostKey ? '👑 ' : '') + p.name + (p.key === myKey ? ' (you)' : '') + (p.isBot ? ' 🤖' : '');
      const type = document.createElement('span');
      type.className = 'ptype';
      type.textContent = p.catapult === 'spectator' ? 'Spectating' : (CATAPULTS[p.catapult]?.name || 'choosing…');
      li.append(dot, name, type);
      if (isHost && p.key !== myKey) {
        const b = document.createElement('button');
        b.textContent = '✕';
        b.title = 'Remove';
        b.onclick = () => socket.emit('kick', { key: p.key });
        li.appendChild(b);
      }
      list.appendChild(li);
    }
    const castles = room.players.filter(p => p.catapult && p.catapult !== 'spectator').length;
    setText($('playerCount'), `· ${castles}/${room.maxCastles} castles`);
    $('hostControls').classList.toggle('hidden', !isHost);
    $('waitMsg').classList.toggle('hidden', isHost);
    $('timeLimit').value = String(room.settings.timeLimit);
    const unpicked = room.players.filter(p => !p.catapult && !p.isBot).length;
    setText($('startHint'), castles < 2
      ? 'Need at least 2 castles to start. Add a bot to practise solo.'
      : unpicked ? `${unpicked} player(s) haven't chosen yet — they will spectate.` : 'Everyone is ready!');
    $('startBtn').disabled = castles < 2;
  }
  $('addBotBtn').onclick = () => socket.emit('addBot');
  $('startBtn').onclick = () => socket.emit('start');
  $('timeLimit').onchange = e => socket.emit('settings', { timeLimit: +e.target.value });
  $('leaveBtn').onclick = () => {
    socket.emit('leave');
    saveSession(null);
    room = null;
    history.replaceState(null, '', location.pathname);
    show('home');
  };

  socket.on('roomState', r => {
    room = r;
    if (r.phase === 'lobby') {
      match = null;
      endData = null;
      $('endOverlay').classList.add('hidden');
      show('lobby');
      renderLobby();
    } else if (endData) {
      renderEnd();
    }
  });
  socket.on('toast', d => toast(d.text));
  socket.on('feed', d => addFeed(d.text));
  socket.on('kicked', () => {
    saveSession(null);
    room = null; match = null;
    show('home');
    homeError('The host removed you from the room.');
  });

  // ---------- match events ----------
  function myCastle() { return match && match.castles.find(c => c.ownerKey === myKey); }

  socket.on('matchStart', snap => {
    const now = performance.now();
    const prev = match;
    match = {
      width: snap.width,
      terrain: snap.terrain,
      wind: snap.wind,
      castles: snap.castles,
      byId: {},
      shots: new Map(),
      trails: {},
      particles: [],
      rings: [],
      texts: [],
      myShots: [],
      lastBeep: null,
      wasReloading: false,
      startsAt: now + snap.startsInMs,
      endsAt: snap.endsInMs == null ? null : now + snap.endsInMs,
      ceasefire: !!snap.ceasefire,
      clouds: Array.from({ length: Math.ceil(snap.width / 350) + 3 }, () => ({
        x: Math.random() * (snap.width + 800) - 400, y: 80 + Math.random() * 260, s: 0.6 + Math.random() * 0.9,
      })),
    };
    for (const c of match.castles) { match.byId[c.id] = c; c.shake = 0; }
    const mine = myCastle();
    if (mine) {
      const d = CATAPULTS[mine.catapult];
      $('angle').min = d.minAngle;
      $('angle').max = d.maxAngle;
      setAngle(clamp(ctrl.angle, d.minAngle, d.maxAngle));
      setPower(ctrl.power);
      setDir(mine.lastDir);
      reloadUntil = now + mine.reloadLeftMs;
      reloadTotal = d.reloadMs;
    }
    if (snap.regroup && prev) {
      // Keep the shot log, marked so students know the old settings no longer apply.
      match.myShots = prev.myShots;
      if (match.myShots.length && !match.myShots[0].divider) match.myShots.unshift({ divider: true });
      match.wind = snap.wind;
      match.regroup = true;
      Sfx.wind();
    }
    endData = null;
    $('endOverlay').classList.add('hidden');
    renderShotLog();
    show('game');
    homeView();
  });

  socket.on('wind', d => {
    if (!match) return;
    match.wind = d.wind;
    addFeed(`🌬️ The wind changed: ${windText(d.wind)}`);
    Sfx.wind();
  });

  socket.on('shot', s => {
    if (!match) return;
    const now = performance.now();
    Object.assign(s, { recvAt: now, lastT: 0, lastPointT: 0, points: [{ x: s.x0, y: s.y0 }], pos: { x: s.x0, y: s.y0 } });
    match.shots.set(s.id, s);
    const c = match.byId[s.castleId];
    if (c) { c.lastAngle = s.angle; c.lastDir = s.dir; c.firedAt = now; }
    const mine = c && c.ownerKey === myKey;
    if (mine) {
      reloadUntil = now + s.reloadMs;
      reloadTotal = s.reloadMs;
      match.wasReloading = true;
      match.myShots.unshift({ id: s.id, n: match.myShots.filter(e => !e.divider).length + 1, angle: s.angle, power: s.power, dir: s.dir, wind: match.wind, result: 'flying…' });
      renderShotLog();
    }
    for (let i = 0; i < 6; i++) puff(s.x0, s.y0, '#d8cbb3', 40);
    Sfx.launch(s.type, vol(s.x0, mine));
  });

  socket.on('impact', d => {
    if (!match) return;
    const s = match.shots.get(d.id);
    match.shots.delete(d.id);
    const owner = s && match.byId[s.castleId];
    const mine = owner && owner.ownerKey === myKey;
    if (s) {
      s.points.push({ x: d.x, y: d.y });
      const list = match.trails[s.castleId] || (match.trails[s.castleId] = []);
      list.unshift({ points: s.points, x: d.x, y: d.y, angle: s.angle, power: s.power, hit: d.hits.length > 0 });
      list.length = Math.min(list.length, mine ? 3 : 1);
    }
    if (!d.out) {
      explosion(d.x, d.y, d.direct);
      Sfx.impact(d.direct || d.hits.length > 0, vol(d.x, mine));
    }
    const logEntry = mine && match.myShots.find(e => e.id === d.id);
    if (logEntry) {
      if (d.hits.length) logEntry.result = (d.direct ? 'Hit ' : 'Splash ') + d.hits.map(h => '-' + h.dmg).join(' ');
      else if (d.out) logEntry.result = 'Off the map';
      logEntry.hit = d.hits.length > 0;
    }
    for (const h of d.hits) {
      const c = match.byId[h.id];
      if (!c) continue;
      c.hp = h.hp;
      c.shake = 0.5;
      match.texts.push({ x: c.x, y: c.gy - CONFIG.CASTLE_H - 60, text: '-' + h.dmg, color: '#ff4d3a', life: 1.6, size: 28 });
      if (c.hp <= 0 && c.alive) {
        c.alive = false;
        Sfx.destroyed(vol(c.x, c.ownerKey === myKey));
        for (let i = 0; i < 4; i++) explosion(c.x + (Math.random() - 0.5) * 70, c.gy - Math.random() * 80, true);
      }
    }
    // Calibration feedback for your own shots
    if (mine && !d.hits.length) {
      const enemies = match.castles.filter(c => c.alive && c.id !== s.castleId);
      if (d.out) {
        match.texts.push({ x: clamp(d.x, 60, match.width - 60), y: 500, text: 'Off the map!', color: '#fff', life: 2.2, size: 22 });
      } else if (enemies.length) {
        enemies.sort((a, b) => Math.abs(a.x - d.x) - Math.abs(b.x - d.x));
        const t = enemies[0];
        const gap = Math.abs(d.x - t.x) - CONFIG.CASTLE_W / 2;
        const short = (t.x - d.x) * s.dir > 0;
        match.texts.push({ x: d.x, y: d.y - 40, text: `${metres(gap)} m ${short ? 'short' : 'long'}`, color: '#fff', life: 2.2, size: 22 });
        if (logEntry) logEntry.result = `${metres(gap)} m ${short ? 'short' : 'long'}`;
      }
    } else if (mine && d.hits.length) {
      match.texts.push({ x: d.x, y: d.y - 70, text: d.direct ? 'DIRECT HIT!' : 'Splash hit!', color: '#ffd84d', life: 1.8, size: 26 });
    }
    if (logEntry) renderShotLog();
  });

  function renderShotLog() {
    const panel = $('shotLog');
    const mine = myCastle();
    panel.classList.toggle('hidden', !mine);
    if (!mine) return;
    const tb = panel.querySelector('tbody');
    tb.innerHTML = '';
    for (const e of match.myShots.slice(0, 8)) {
      const tr = document.createElement('tr');
      if (e.divider) {
        const td = document.createElement('td');
        td.colSpan = 5;
        td.className = 'divider-row';
        td.textContent = '⚔️ Armies moved closer — new map';
        tr.appendChild(td);
        tb.appendChild(tr);
        continue;
      }
      if (e.hit) tr.className = 'hit';
      for (const v of [e.n, `${e.angle}° ${e.dir > 0 ? '▶' : '◀'}`, e.power + '%', windText(e.wind), e.result]) {
        const td = document.createElement('td');
        td.textContent = v;
        tr.appendChild(td);
      }
      tb.appendChild(tr);
    }
    panel.querySelector('.log-empty').classList.toggle('hidden', match.myShots.length > 0);
  }

  socket.on('ceasefire', () => {
    if (!match) return;
    match.ceasefire = true;
  });
  socket.on('ceasefireOver', () => { if (match) match.ceasefire = false; });
  socket.on('fireRejected', d => {
    if (!match) return;
    reloadUntil = performance.now() + (d.waitMs || 0);
  });

  socket.on('matchEnd', d => {
    endData = d;
    renderEnd();
    const win = d.standings[0];
    if (d.reason !== 'stopped' && win && win.ownerKey === myKey) Sfx.victory();
    else if (d.standings.some(s => s.ownerKey === myKey)) Sfx.defeat();
  });

  function renderEnd() {
    const d = endData;
    if (!d || !room) return;
    const win = d.standings[0];
    const iWon = win && win.ownerKey === myKey;
    setText($('endTitle'), d.reason === 'draw' ? 'Draw!' : iWon ? '🏆 Victory!' : `🏆 ${win.name} wins!`);
    setText($('endSub'), {
      time: 'Time is up — the strongest castle wins.',
      stopped: 'The host ended the match.',
      draw: 'Every castle was destroyed!',
      'last-standing': 'Last castle standing!',
    }[d.reason] || '');
    const tb = $('standings').querySelector('tbody');
    tb.innerHTML = '';
    d.standings.forEach((s, i) => {
      const tr = document.createElement('tr');
      if (s.ownerKey === myKey) tr.className = 'me';
      const acc = s.shots ? Math.round(100 * s.hits / s.shots) + '%' : '–';
      const cells = [i + 1, s.name + (s.isBot ? ' 🤖' : ''), CATAPULTS[s.catapult].name,
        s.alive ? `${s.hp} HP` : 'destroyed', s.damage, `${acc} (${s.hits}/${s.shots})`];
      for (const v of cells) {
        const td = document.createElement('td');
        td.textContent = v;
        tr.appendChild(td);
      }
      tr.firstChild.style.color = s.color;
      tb.appendChild(tr);
    });
    const isHost = room.hostKey === myKey;
    $('lobbyBtn').classList.toggle('hidden', !isHost);
    $('endWait').classList.toggle('hidden', isHost);
    $('endOverlay').classList.remove('hidden');
  }
  $('lobbyBtn').onclick = () => socket.emit('backToLobby');
  $('stopBtn').onclick = () => { if (confirm('End this match for everyone?')) socket.emit('stop'); };

  // ---------- controls ----------
  function setAngle(v) {
    const m = myCastle();
    const d = m && CATAPULTS[m.catapult];
    ctrl.angle = clamp(Math.round(v), d ? d.minAngle : 0, d ? d.maxAngle : 90);
    $('angle').value = ctrl.angle;
    if (document.activeElement !== $('angleVal')) $('angleVal').value = ctrl.angle;
  }
  function setPower(v) {
    ctrl.power = clamp(Math.round(v), 5, 100);
    $('power').value = ctrl.power;
    if (document.activeElement !== $('powerVal')) $('powerVal').value = ctrl.power;
  }
  function setDir(d) {
    ctrl.dir = d < 0 ? -1 : 1;
    setText($('dirBtn'), ctrl.dir > 0 ? 'Aim ▶' : '◀ Aim');
  }
  function canFire() {
    const m = myCastle();
    const now = performance.now();
    return !!(m && m.alive && room && room.phase === 'playing' && socket.connected && !match.ceasefire &&
      now >= match.startsAt && now >= reloadUntil);
  }
  function fire() {
    if (!canFire()) return;
    socket.emit('fire', { angle: ctrl.angle, power: ctrl.power, dir: ctrl.dir });
    reloadUntil = performance.now() + 400; // until the server confirms
  }
  $('angle').addEventListener('input', e => setAngle(+e.target.value));
  $('power').addEventListener('input', e => setPower(+e.target.value));
  $('dirBtn').onclick = () => setDir(-ctrl.dir);
  $('angleVal').addEventListener('change', e => { setAngle(+e.target.value || 0); e.target.value = ctrl.angle; });
  $('powerVal').addEventListener('change', e => { setPower(+e.target.value || 0); e.target.value = ctrl.power; });
  for (const el of [$('angleVal'), $('powerVal')]) el.addEventListener('focus', () => el.select());
  $('fireBtn').onclick = fire;
  for (const b of document.querySelectorAll('.step')) {
    let timer, rep;
    const go = () => {
      const st = +b.dataset.step;
      if (b.dataset.target === 'angle') setAngle(ctrl.angle + st); else setPower(ctrl.power + st);
    };
    const stop = () => { clearTimeout(timer); clearInterval(rep); };
    b.addEventListener('pointerdown', e => {
      e.preventDefault();
      go();
      timer = setTimeout(() => { rep = setInterval(go, 70); }, 380);
    });
    b.addEventListener('pointerup', stop);
    b.addEventListener('pointerleave', stop);
    b.addEventListener('pointercancel', stop);
  }
  function toggleHelp(force) {
    const show = force !== undefined ? force : $('helpOverlay').classList.contains('hidden');
    $('helpOverlay').classList.toggle('hidden', !show);
  }
  window.addEventListener('keydown', e => {
    if (!match || $('game').classList.contains('hidden')) return;
    if (e.target.classList && e.target.classList.contains('num')) {
      if (e.key === 'Enter' || e.key === 'Escape' || e.key === ' ') {
        e.preventDefault();
        e.target.blur(); // commits the typed value
        if (e.key === ' ') fire();
      }
      return; // let the student type a number
    }
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const big = e.shiftKey ? 5 : 1;
    let used = true;
    switch (e.key.length === 1 ? e.key.toLowerCase() : e.key) {
      case 'ArrowUp': case 'w': setAngle(ctrl.angle + big); break;
      case 'ArrowDown': case 's': setAngle(ctrl.angle - big); break;
      case 'ArrowRight': case 'd': setPower(ctrl.power + big); break;
      case 'ArrowLeft': case 'a': setPower(ctrl.power - big); break;
      case ' ': case 'Enter': if (!e.repeat) fire(); break;
      case 'f': setDir(-ctrl.dir); break;
      case 'c': homeView(); break;
      case 'v': fitView(); break;
      case 'm': updateMuteBtn(Sfx.toggleMute()); break;
      case 'h': case '?': toggleHelp(); break;
      case 'Escape': toggleHelp(false); break;
      default: used = false;
    }
    if (used) e.preventDefault();
  });

  // ---------- camera ----------
  const canvas = $('canvas');
  const ctx = canvas.getContext('2d');
  let cw = 0, ch = 0, dpr = 1;
  const cam = { x: 0, y: 0, zoom: 1 };
  function hudH() { return $('hud').classList.contains('hidden') ? 0 : $('hud').offsetHeight; }
  function baseScale() { return Math.max(0.05, (ch - hudH()) / VIEW_H); }
  function scale() { return baseScale() * cam.zoom; }
  function viewW() { return cw / scale(); }
  function viewH() { return (ch - hudH()) / scale(); }
  function fitZoom() { return match ? (cw / (match.width + 300)) / baseScale() : 1; }
  function clampCam() {
    if (!match) return;
    cam.zoom = clamp(cam.zoom, Math.min(1, fitZoom()) * 0.9, 3);
    const vw = viewW(), vh = viewH();
    const minX = -300, maxX = match.width + 300 - vw;
    cam.x = maxX < minX ? (match.width - vw) / 2 : clamp(cam.x, minX, maxX);
    const minY = -700, maxY = VIEW_H - vh;
    cam.y = maxY < minY ? maxY : clamp(cam.y, minY, maxY);
  }
  function centerOn(x) {
    cam.x = x - viewW() / 2;
    cam.y = Math.min(VIEW_H - viewH(), CONFIG.GROUND_BASE - CONFIG.CASTLE_H - viewH() * 0.62);
    clampCam();
  }
  function homeView() {
    const m = myCastle();
    if (!m) return fitView();
    cam.zoom = clamp((cw / 1900) / baseScale(), 1, 2);
    centerOn(m.x + m.lastDir * 250);
  }
  function fitView() {
    if (!match) return;
    cam.zoom = Math.min(1, fitZoom());
    centerOn(match.width / 2);
  }
  function zoomAt(sx, sy, f) {
    const s0 = scale();
    const wx = cam.x + sx / s0, wy = cam.y + sy / s0;
    cam.zoom *= f;
    clampCam();
    const s1 = scale();
    cam.x = wx - sx / s1;
    cam.y = wy - sy / s1;
    clampCam();
  }
  function resize() {
    dpr = window.devicePixelRatio || 1;
    cw = canvas.clientWidth;
    ch = canvas.clientHeight;
    canvas.width = Math.round(cw * dpr);
    canvas.height = Math.round(ch * dpr);
    clampCam();
  }
  window.addEventListener('resize', resize);
  $('zoomIn').onclick = () => zoomAt(cw / 2, (ch - hudH()) / 2, 1.25);
  $('zoomOut').onclick = () => zoomAt(cw / 2, (ch - hudH()) / 2, 0.8);
  $('homeView').onclick = homeView;
  $('fitView').onclick = fitView;
  function updateMuteBtn(muted) { $('muteBtn').textContent = muted ? '🔇' : '🔊'; }
  updateMuteBtn(Sfx.isMuted());
  $('muteBtn').onclick = () => updateMuteBtn(Sfx.toggleMute());
  $('fullBtn').onclick = () => {
    if (document.fullscreenElement) document.exitFullscreen();
    else document.documentElement.requestFullscreen?.().catch(() => {});
  };
  $('helpBtn').onclick = () => toggleHelp();
  $('helpClose').onclick = () => toggleHelp(false);
  // Buttons should not keep keyboard focus (Space would click them again).
  for (const b of document.querySelectorAll('#game button')) b.addEventListener('click', () => b.blur());

  const pointers = new Map();
  let pinch = 0;
  function minimapRect() {
    const w = Math.min(340, cw * 0.5);
    return { x: (cw - w) / 2, y: 46, w, h: 46 };
  }
  function pinchDist() {
    const [a, b] = [...pointers.values()];
    return Math.hypot(a.x - b.x, a.y - b.y);
  }
  let aimingId = null;
  function toWorld(e) { const s = scale(); return { x: cam.x + e.clientX / s, y: cam.y + e.clientY / s }; }
  function nearMyCatapult(e) {
    const m = myCastle();
    if (!m || !m.alive || $('hud').classList.contains('hidden')) return false;
    const w = toWorld(e);
    return Math.abs(w.x - m.x) < 60 && w.y > m.gy - CONFIG.CASTLE_H - 70 && w.y < m.gy - CONFIG.CASTLE_H + 30;
  }
  function aimAt(e) {
    const m = myCastle();
    const w = toWorld(e);
    const lp0 = launchPoint(m, 1);
    const dx = w.x - lp0.x, dy = lp0.y - w.y;
    if (Math.abs(dx) > 8) setDir(dx > 0 ? 1 : -1);
    const lp = launchPoint(m, ctrl.dir);
    const ddx = Math.abs(w.x - lp.x), ddy = lp.y - w.y;
    setAngle(Math.atan2(ddy, Math.max(0.001, ddx)) * 180 / Math.PI);
    setPower((Math.hypot(ddx, ddy) - 30) / 1.1);
  }
  canvas.addEventListener('pointerdown', e => {
    if (!match) return;
    if (e.button === 0 && nearMyCatapult(e)) {
      aimingId = e.pointerId;
      canvas.setPointerCapture(e.pointerId);
      canvas.classList.add('aiming');
      aimAt(e);
      return;
    }
    const r = minimapRect();
    if (e.clientX >= r.x && e.clientX <= r.x + r.w && e.clientY >= r.y && e.clientY <= r.y + r.h) {
      centerOn((e.clientX - r.x) / r.w * (match.width + 400) - 200);
      return;
    }
    canvas.setPointerCapture(e.pointerId);
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.size === 2) pinch = pinchDist();
  });
  canvas.addEventListener('pointermove', e => {
    if (aimingId === e.pointerId) { aimAt(e); return; }
    const p = pointers.get(e.pointerId);
    if (!p) {
      if (match && e.pointerType === 'mouse') canvas.classList.toggle('can-aim', nearMyCatapult(e));
      return;
    }
    if (pointers.size === 1) {
      const s = scale();
      cam.x -= (e.clientX - p.x) / s;
      cam.y -= (e.clientY - p.y) / s;
      clampCam();
      p.x = e.clientX; p.y = e.clientY;
    } else if (pointers.size === 2) {
      p.x = e.clientX; p.y = e.clientY;
      const d = pinchDist();
      const [a, b] = [...pointers.values()];
      if (pinch > 0) zoomAt((a.x + b.x) / 2, (a.y + b.y) / 2, d / pinch);
      pinch = d;
    }
  });
  const endPointer = e => {
    if (aimingId === e.pointerId) { aimingId = null; canvas.classList.remove('aiming'); }
    pointers.delete(e.pointerId); pinch = pointers.size === 2 ? pinchDist() : 0;
  };
  canvas.addEventListener('pointerup', endPointer);
  canvas.addEventListener('pointercancel', endPointer);
  canvas.addEventListener('wheel', e => {
    e.preventDefault();
    zoomAt(e.clientX, e.clientY, e.deltaY < 0 ? 1.12 : 1 / 1.12);
  }, { passive: false });

  // ---------- effects ----------
  function puff(x, y, color, speed) {
    match.particles.push({
      x, y, vx: (Math.random() - 0.5) * speed, vy: -Math.random() * speed * 0.6,
      life: 0.8 + Math.random() * 0.6, max: 1.4, size: 4 + Math.random() * 6, color, grav: -20,
    });
  }
  function explosion(x, y, big) {
    const n = big ? 30 : 16;
    for (let i = 0; i < n; i++) {
      const a = Math.random() * Math.PI * 2, sp = 60 + Math.random() * (big ? 260 : 160);
      match.particles.push({
        x, y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp - 120, life: 0.6 + Math.random() * 0.8, max: 1.4,
        size: 2 + Math.random() * 5, color: ['#8a6b43', '#a0805a', '#777', '#5c5c5c'][i % 4], grav: 500,
      });
    }
    for (let i = 0; i < (big ? 10 : 5); i++) puff(x, y - 5, 'rgba(200,190,170,0.9)', 80);
    match.rings.push({ x, y, life: 0.45, max: 0.45, r: big ? 70 : 45, color: big ? '#ffb347' : '#e8dcc0' });
  }

  // ---------- update ----------
  function update(now, dt) {
    const m = match;
    for (const [id, s] of m.shots) {
      const t = (now - s.recvAt) / 1000;
      if (s.landed) {
        if (now - s.landedAt > 3000) m.shots.delete(id);
        continue;
      }
      const hit = traceShot(s, s.lastT, t, m.castles, m.terrain, m.width);
      if (hit) {
        s.pos = { x: hit.x, y: hit.y };
        s.landed = true;
        s.landedAt = now;
      } else {
        s.pos = posAt(s, t);
        if (t - s.lastPointT > 0.03) { s.points.push(s.pos); s.lastPointT = t; }
      }
      s.heading = Math.atan2(s.vy + CONFIG.G * t, s.vx + s.ax * t);
      s.lastT = t;
    }
    for (const p of m.particles) {
      p.vy += p.grav * dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.life -= dt;
    }
    m.particles = m.particles.filter(p => p.life > 0);
    for (const r of m.rings) r.life -= dt;
    m.rings = m.rings.filter(r => r.life > 0);
    for (const t of m.texts) { t.life -= dt; t.y -= 30 * dt; }
    m.texts = m.texts.filter(t => t.life > 0);
    for (const c of m.castles) {
      c.shake = Math.max(0, c.shake - dt);
      if (!c.alive && !c.gone && Math.random() < dt * 3) puff(c.x + (Math.random() - 0.5) * 60, c.gy - 20, 'rgba(90,90,90,0.6)', 30);
    }
    for (const cl of m.clouds) {
      cl.x += (m.wind * 0.9 + 3) * dt;
      if (cl.x > m.width + 600) cl.x = -500;
      if (cl.x < -600) cl.x = m.width + 500;
    }
  }

  // ---------- drawing ----------
  function seeded(str) {
    let h = 2166136261;
    for (const ch of str) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
    let s = (h >>> 0) % 2147483646 + 1;
    return () => (s = (s * 16807) % 2147483647) / 2147483647;
  }
  function line(g, x1, y1, x2, y2) { g.beginPath(); g.moveTo(x1, y1); g.lineTo(x2, y2); g.stroke(); }

  function drawCatapult(g, type, x, y, angleDeg, dir, loaded) {
    g.save();
    g.translate(x, y);
    g.scale(dir, 1);
    const a = angleDeg * Math.PI / 180;
    const ux = Math.cos(a), uy = -Math.sin(a);
    const wood = '#7a4e24', dark = '#4e3015';
    g.lineCap = 'round';
    const wheels = (xs, r) => {
      g.fillStyle = '#3d2a17';
      for (const wx of xs) { g.beginPath(); g.arc(wx, -r, r, 0, Math.PI * 2); g.fill(); }
    };
    if (type === 'trebuchet') {
      g.fillStyle = wood; g.fillRect(-22, -12, 44, 6);
      wheels([-15, 15], 5);
      g.strokeStyle = wood; g.lineWidth = 4;
      line(g, -15, -10, 0, -44); line(g, 15, -10, 0, -44);
      const px = 0, py = -44;
      const bx = px - ux * 16, by = py - uy * 16, tx = px + ux * 42, ty = py + uy * 42;
      g.strokeStyle = dark; g.lineWidth = 4; line(g, bx, by, tx, ty);
      g.fillStyle = '#5a5a5a'; g.fillRect(bx - 8, by - 2, 16, 14);
      g.strokeStyle = '#2b2118'; g.lineWidth = 1; line(g, tx, ty, tx + 3, ty + 12);
      if (loaded) { g.fillStyle = '#666'; g.beginPath(); g.arc(tx + 3, ty + 14, 5, 0, Math.PI * 2); g.fill(); }
    } else if (type === 'mangonel') {
      g.fillStyle = wood; g.fillRect(-20, -14, 40, 7);
      wheels([-13, 13], 6);
      g.strokeStyle = wood; g.lineWidth = 4; line(g, 10, -12, 10, -30); line(g, 4, -30, 16, -30);
      const px = -10, py = -16;
      const tx = px + ux * 36, ty = py + uy * 36;
      g.strokeStyle = dark; g.lineWidth = 4; line(g, px, py, tx, ty);
      g.fillStyle = dark; g.beginPath(); g.arc(tx, ty, 6, 0, Math.PI); g.fill();
      if (loaded) { g.fillStyle = '#666'; g.beginPath(); g.arc(tx, ty - 3, 5, 0, Math.PI * 2); g.fill(); }
      g.fillStyle = '#a48a6a'; g.beginPath(); g.arc(px, py, 4, 0, Math.PI * 2); g.fill();
    } else if (type === 'onager') {
      g.fillStyle = '#5e3a1a'; g.fillRect(-18, -9, 36, 9);
      g.strokeStyle = '#5e3a1a'; g.lineWidth = 3; line(g, -18, -9, -22, 0); line(g, 18, -9, 22, 0);
      g.strokeStyle = wood; g.lineWidth = 3; line(g, 8, -9, 8, -24);
      const px = -8, py = -11;
      const tx = px + ux * 30, ty = py + uy * 30;
      g.strokeStyle = dark; g.lineWidth = 3.5; line(g, px, py, tx, ty);
      g.strokeStyle = '#2b2118'; g.lineWidth = 1; line(g, tx, ty, tx - 2, ty + 9);
      if (loaded) { g.fillStyle = '#666'; g.beginPath(); g.arc(tx - 2, ty + 11, 4, 0, Math.PI * 2); g.fill(); }
      g.fillStyle = '#c9b38f'; g.beginPath(); g.arc(px, py, 5, 0, Math.PI * 2); g.fill();
    } else if (type === 'ballista') {
      g.strokeStyle = wood; g.lineWidth = 4; line(g, 0, -2, 0, -20);
      g.lineWidth = 3; line(g, -10, 0, 0, -12); line(g, 10, 0, 0, -12);
      g.translate(0, -22);
      g.rotate(-a);
      g.fillStyle = dark; g.fillRect(-16, -3, 40, 6);
      g.strokeStyle = wood; g.lineWidth = 3;
      g.beginPath(); g.moveTo(14, -18); g.quadraticCurveTo(26, 0, 14, 18); g.stroke();
      g.strokeStyle = '#ddd'; g.lineWidth = 1;
      g.beginPath(); g.moveTo(14, -18); g.lineTo(loaded ? -8 : 10, 0); g.lineTo(14, 18); g.stroke();
      if (loaded) { g.strokeStyle = '#333'; g.lineWidth = 2; line(g, -8, 0, 30, 0); }
    }
    g.restore();
  }

  function drawCastle(g, c, now, fontSize) {
    const W = CONFIG.CASTLE_W, H = CONFIG.CASTLE_H;
    const x = c.x + (c.shake > 0 ? Math.sin(now / 18) * c.shake * 8 : 0);
    const gy = c.gy, top = gy - H, L = x - W / 2;
    const rnd = seeded(c.id + c.name);
    if (!c.alive) {
      for (let i = 0; i < 16; i++) {
        g.fillStyle = ['#8f8b84', '#77736c', '#a8a39a'][i % 3];
        const s = 8 + rnd() * 12;
        g.fillRect(L - 10 + rnd() * (W + 10), gy - s * 0.7 - rnd() * 16, s, s * 0.7);
      }
      g.strokeStyle = '#5a4a3a'; g.lineWidth = 2; line(g, L, gy - 6, L + 30, gy - 16);
      drawLabel(g, c, x, top + 40, fontSize, false);
      return;
    }
    const dmg = 1 - c.hp / c.maxHp;
    // towers + wall
    g.fillStyle = '#8f8b84';
    g.fillRect(L - 4, top, 22, H);
    g.fillRect(L + W - 18, top, 22, H);
    for (let k = 0; k < 3; k++) {
      g.fillRect(L - 4 + k * 8.5, top - 7, 5, 7);
      g.fillRect(L + W - 18 + k * 8.5, top - 7, 5, 7);
    }
    g.fillStyle = '#a8a39a';
    g.fillRect(L + 18, top + 18, W - 36, H - 18);
    for (let mx = L + 20; mx < L + W - 22; mx += 9) g.fillRect(mx, top + 11, 5, 7);
    g.strokeStyle = 'rgba(0,0,0,.12)'; g.lineWidth = 1;
    for (let yy = top + 28; yy < gy; yy += 10) line(g, L - 4, yy, L + W + 4, yy);
    g.fillStyle = '#4a2f19';
    g.beginPath(); g.moveTo(x - 10, gy); g.lineTo(x - 10, gy - 20); g.arc(x, gy - 20, 10, Math.PI, 0); g.lineTo(x + 10, gy); g.fill();
    g.fillStyle = '#333';
    g.fillRect(L + 4, top + 22, 5, 11);
    g.fillRect(L + W - 10, top + 22, 5, 11);
    // coloured banner on the wall
    g.fillStyle = c.color;
    g.fillRect(x - 6, top + 30, 12, 18);
    if (dmg > 0) {
      g.fillStyle = `rgba(40,30,20,${dmg * 0.4})`;
      g.fillRect(L - 4, top - 7, W + 8, H + 7);
      g.strokeStyle = 'rgba(25,15,5,.8)'; g.lineWidth = 1.5;
      const n = Math.ceil(dmg * 12);
      for (let i = 0; i < n; i++) {
        let cx = L + rnd() * W, cy = top + 10 + rnd() * (H - 20);
        g.beginPath(); g.moveTo(cx, cy);
        for (let k = 0; k < 3; k++) { cx += (rnd() - 0.5) * 16; cy += 4 + rnd() * 8; g.lineTo(cx, cy); }
        g.stroke();
      }
    }
    // flag waving with the wind
    const fx = L + 7, ftop = top - 38;
    g.strokeStyle = '#3d2a17'; g.lineWidth = 2; line(g, fx, top - 7, fx, ftop);
    const wdir = match.wind >= 0 ? 1 : -1;
    const len = 14 + Math.min(14, Math.abs(match.wind) / 3);
    g.fillStyle = c.color;
    g.beginPath(); g.moveTo(fx, ftop);
    for (let i = 0; i <= 6; i++) {
      const px = fx + wdir * len * i / 6;
      g.lineTo(px, ftop + Math.sin(now / 150 + i) * 2 * (i / 6));
    }
    for (let i = 6; i >= 0; i--) {
      const px = fx + wdir * len * i / 6;
      g.lineTo(px, ftop + 12 + Math.sin(now / 150 + i) * 2 * (i / 6));
    }
    g.fill();
    // siege engine on the wall
    const mine = c.ownerKey === myKey;
    const ang = mine ? ctrl.angle : c.lastAngle;
    const dir = mine ? ctrl.dir : c.lastDir;
    const loaded = mine ? performance.now() >= reloadUntil : !(c.firedAt && now - c.firedAt < 700);
    drawCatapult(g, c.catapult, x, top + 18, ang, dir, loaded);
    drawLabel(g, c, x, ftop - 8, fontSize, true);
  }

  function drawLabel(g, c, x, y, fs, alive) {
    g.font = `bold ${fs}px system-ui, sans-serif`;
    g.textAlign = 'center';
    g.textBaseline = 'bottom';
    const label = c.name + (c.ownerKey === myKey ? ' (you)' : '');
    g.lineWidth = fs / 4; g.strokeStyle = 'rgba(0,0,0,.7)'; g.strokeText(label, x, y - fs * 0.7);
    g.fillStyle = c.ownerKey === myKey ? '#ffe680' : '#fff'; g.fillText(label, x, y - fs * 0.7);
    if (!alive) return;
    const bw = 80, bh = fs * 0.45;
    g.fillStyle = 'rgba(0,0,0,.6)'; g.fillRect(x - bw / 2 - 1, y - bh - 1, bw + 2, bh + 2);
    const r = c.hp / c.maxHp;
    g.fillStyle = r > 0.6 ? '#4caf50' : r > 0.3 ? '#ffc107' : '#f44336';
    g.fillRect(x - bw / 2, y - bh, bw * r, bh);
  }

  function drawCloud(g, x, y, s) {
    g.fillStyle = 'rgba(255,255,255,.85)';
    g.beginPath();
    g.arc(x, y, 30 * s, 0, Math.PI * 2);
    g.arc(x + 32 * s, y - 12 * s, 36 * s, 0, Math.PI * 2);
    g.arc(x + 66 * s, y, 28 * s, 0, Math.PI * 2);
    g.arc(x + 30 * s, y + 10 * s, 30 * s, 0, Math.PI * 2);
    g.fill();
  }

  function draw(now) {
    const m = match, g = ctx;
    const s = scale();
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    const sky = g.createLinearGradient(0, 0, 0, ch);
    sky.addColorStop(0, '#5b9bd5');
    sky.addColorStop(1, '#d6ecf8');
    g.fillStyle = sky;
    g.fillRect(0, 0, cw, ch);

    // distant hills (parallax)
    g.fillStyle = '#a9c8a0';
    g.beginPath();
    g.moveTo(0, ch);
    const horizon = (CONFIG.GROUND_BASE - 120 - cam.y) * s;
    for (let sx = 0; sx <= cw + 20; sx += 20) {
      const wx = cam.x * 0.4 + sx / s * 0.4;
      g.lineTo(sx, horizon - (Math.sin(wx / 90) * 30 + Math.sin(wx / 37) * 12 + 30) * s);
    }
    g.lineTo(cw, ch);
    g.fill();

    g.setTransform(dpr * s, 0, 0, dpr * s, -cam.x * s * dpr, -cam.y * s * dpr);
    for (const cl of m.clouds) drawCloud(g, cl.x, cl.y, cl.s);

    // terrain
    const T = m.terrain, step = CONFIG.TERRAIN_STEP;
    const grd = g.createLinearGradient(0, CONFIG.GROUND_BASE - 150, 0, CONFIG.GROUND_BASE + 200);
    grd.addColorStop(0, '#7fae4f');
    grd.addColorStop(0.45, '#6b8f3e');
    grd.addColorStop(1, '#6b4f2e');
    g.fillStyle = grd;
    g.beginPath();
    g.moveTo(-600, T[0]);
    for (let i = 0; i < T.length; i++) g.lineTo(i * step, T[i]);
    g.lineTo(m.width + 600, T[T.length - 1]);
    g.lineTo(m.width + 600, 2000);
    g.lineTo(-600, 2000);
    g.closePath();
    g.fill();
    g.strokeStyle = '#4e7a2a'; g.lineWidth = 4;
    g.beginPath();
    g.moveTo(-600, T[0]);
    for (let i = 0; i < T.length; i++) g.lineTo(i * step, T[i]);
    g.lineTo(m.width + 600, T[T.length - 1]);
    g.stroke();

    const fs = clamp(14 / s, 13, 48);
    const mine = myCastle();

    // distance markers measured from your castle
    if (mine && mine.alive) {
      g.font = `${fs * 0.8}px system-ui, sans-serif`;
      g.textAlign = 'center';
      g.textBaseline = 'top';
      for (let k = -40; k <= 40; k++) {
        if (k === 0) continue;
        const x = mine.x + k * 100;
        if (x < 0 || x > m.width) continue;
        const gy = window.Shared.groundAt(T, x);
        g.strokeStyle = 'rgba(255,255,255,.55)'; g.lineWidth = k % 2 ? 1.5 : 3;
        line(g, x, gy + 4, x, gy + (k % 2 ? 12 : 20));
        if (k % 2 === 0) {
          g.fillStyle = 'rgba(255,255,255,.8)';
          g.fillText(metres(k * 100) + ' m', x, gy + 24);
        }
      }
    }

    // trails of previous shots
    for (const [cid, list] of Object.entries(m.trails)) {
      const c = m.byId[cid];
      if (!c) continue;
      const isMine = c.ownerKey === myKey;
      list.forEach((tr, i) => {
        g.globalAlpha = isMine ? [0.9, 0.5, 0.3][i] : 0.3;
        g.strokeStyle = isMine ? '#fff' : c.color;
        g.lineWidth = isMine ? 2.5 : 2;
        g.setLineDash([8, 8]);
        g.beginPath();
        tr.points.forEach((p, j) => (j ? g.lineTo(p.x, p.y) : g.moveTo(p.x, p.y)));
        g.stroke();
        g.setLineDash([]);
        g.lineWidth = 3;
        line(g, tr.x - 8, tr.y - 8, tr.x + 8, tr.y + 8);
        line(g, tr.x - 8, tr.y + 8, tr.x + 8, tr.y - 8);
        if (isMine) {
          g.font = `bold ${fs * 0.85}px system-ui, sans-serif`;
          g.textAlign = 'center'; g.textBaseline = 'bottom';
          g.fillStyle = '#fff';
          g.strokeStyle = 'rgba(0,0,0,.6)'; g.lineWidth = fs / 5;
          const label = `${tr.angle}° · ${tr.power}%`;
          g.strokeText(label, tr.x, tr.y - 12 - i * fs);
          g.fillText(label, tr.x, tr.y - 12 - i * fs);
        }
        g.globalAlpha = 1;
      });
    }

    for (const c of m.castles) if (!c.gone) drawCastle(g, c, now, fs);

    // aim arrow
    if (mine && mine.alive) {
      const lp = launchPoint(mine, ctrl.dir);
      const a = ctrl.angle * Math.PI / 180;
      const len = 30 + ctrl.power * 1.1;
      const ex = lp.x + Math.cos(a) * len * ctrl.dir, ey = lp.y - Math.sin(a) * len;
      g.strokeStyle = 'rgba(0,0,0,.5)'; g.lineWidth = 6; line(g, lp.x, lp.y, ex, ey);
      g.strokeStyle = '#ffe680'; g.lineWidth = 3; line(g, lp.x, lp.y, ex, ey);
      const h = Math.atan2(ey - lp.y, ex - lp.x);
      g.fillStyle = '#ffe680';
      g.beginPath();
      g.moveTo(ex + Math.cos(h) * 10, ey + Math.sin(h) * 10);
      g.lineTo(ex + Math.cos(h + 2.5) * 10, ey + Math.sin(h + 2.5) * 10);
      g.lineTo(ex + Math.cos(h - 2.5) * 10, ey + Math.sin(h - 2.5) * 10);
      g.fill();
    }

    // projectiles
    for (const sh of m.shots.values()) {
      const d = CATAPULTS[sh.type];
      const pts = sh.points;
      g.strokeStyle = 'rgba(255,255,255,.5)'; g.lineWidth = 2;
      g.beginPath();
      const from = Math.max(0, pts.length - 8);
      for (let i = from; i < pts.length; i++) (i === from ? g.moveTo(pts[i].x, pts[i].y) : g.lineTo(pts[i].x, pts[i].y));
      g.lineTo(sh.pos.x, sh.pos.y);
      g.stroke();
      if (sh.type === 'ballista') {
        g.save();
        g.translate(sh.pos.x, sh.pos.y);
        g.rotate(sh.heading || 0);
        g.strokeStyle = '#3a2a1a'; g.lineWidth = 3; line(g, -22, 0, 0, 0);
        g.fillStyle = '#555'; g.beginPath(); g.moveTo(6, 0); g.lineTo(-2, -4); g.lineTo(-2, 4); g.fill();
        g.restore();
      } else {
        g.fillStyle = '#5c5c5c'; g.strokeStyle = '#2f2f2f'; g.lineWidth = 2;
        g.beginPath(); g.arc(sh.pos.x, sh.pos.y, d.radius, 0, Math.PI * 2); g.fill(); g.stroke();
      }
    }

    for (const r of m.rings) {
      const k = 1 - r.life / r.max;
      g.globalAlpha = r.life / r.max;
      g.strokeStyle = r.color; g.lineWidth = 5;
      g.beginPath(); g.arc(r.x, r.y, r.r * (0.3 + k), 0, Math.PI * 2); g.stroke();
    }
    for (const p of m.particles) {
      g.globalAlpha = clamp(p.life / p.max * 1.5, 0, 1);
      g.fillStyle = p.color;
      g.beginPath(); g.arc(p.x, p.y, p.size, 0, Math.PI * 2); g.fill();
    }
    g.globalAlpha = 1;
    for (const t of m.texts) {
      g.globalAlpha = clamp(t.life, 0, 1);
      const size = Math.max(t.size, fs * 1.4);
      g.font = `900 ${size}px system-ui, sans-serif`;
      g.textAlign = 'center'; g.textBaseline = 'middle';
      g.lineWidth = size / 5; g.strokeStyle = 'rgba(0,0,0,.75)';
      g.strokeText(t.text, t.x, t.y);
      g.fillStyle = t.color; g.fillText(t.text, t.x, t.y);
    }
    g.globalAlpha = 1;

    // screen-space overlays
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    for (const sh of m.shots.values()) {
      const sx = (sh.pos.x - cam.x) * s, sy = (sh.pos.y - cam.y) * s;
      if (sy < 0 && sx > 0 && sx < cw) {
        g.fillStyle = m.byId[sh.castleId]?.color || '#fff';
        g.beginPath(); g.moveTo(sx, 4); g.lineTo(sx - 7, 16); g.lineTo(sx + 7, 16); g.fill();
      }
    }
    drawMinimap(g);
  }

  function drawMinimap(g) {
    const m = match, r = minimapRect();
    const kx = r.w / (m.width + 400);
    const toX = x => r.x + (x + 200) * kx;
    const toY = y => r.y + r.h - 4 - (CONFIG.GROUND_BASE + 40 - y) * (r.h - 8) / 700;
    g.fillStyle = 'rgba(253,248,239,.85)';
    g.strokeStyle = '#c9b38f'; g.lineWidth = 1;
    g.fillRect(r.x, r.y, r.w, r.h);
    g.strokeRect(r.x, r.y, r.w, r.h);
    g.strokeStyle = '#6b8f3e'; g.lineWidth = 1.5;
    g.beginPath();
    for (let i = 0; i < m.terrain.length; i += 4) {
      const x = toX(i * CONFIG.TERRAIN_STEP), y = toY(m.terrain[i]);
      i ? g.lineTo(x, y) : g.moveTo(x, y);
    }
    g.stroke();
    for (const c of m.castles) {
      if (c.gone) continue;
      g.fillStyle = c.alive ? c.color : '#999';
      const x = toX(c.x), y = toY(c.gy);
      g.fillRect(x - 4, y - 9, 8, 9);
      if (c.ownerKey === myKey) { g.strokeStyle = '#000'; g.strokeRect(x - 5, y - 10, 10, 11); }
    }
    g.fillStyle = '#333';
    for (const sh of m.shots.values()) {
      g.beginPath(); g.arc(toX(sh.pos.x), clamp(toY(sh.pos.y), r.y + 2, r.y + r.h - 2), 2, 0, Math.PI * 2); g.fill();
    }
    g.strokeStyle = 'rgba(181,69,43,.9)'; g.lineWidth = 2;
    g.strokeRect(toX(cam.x), r.y + 1, viewW() * kx, r.h - 2);
  }

  // ---------- HUD ----------
  function windText(w) {
    if (w === 0) return 'calm';
    const n = Math.min(3, Math.ceil(Math.abs(w) / 15));
    return w > 0 ? `${Math.abs(w)} ${'→'.repeat(n)}` : `${'←'.repeat(n)} ${Math.abs(w)}`;
  }
  function updateHud(now) {
    const m = match;
    setText($('windPill'), '🌬️ Wind ' + windText(m.wind));
    if (now < m.startsAt) setText($('timerPill'), 'Get ready…');
    else if (m.endsAt) {
      const rem = Math.max(0, Math.ceil((m.endsAt - now) / 1000));
      setText($('timerPill'), `⏱ ${Math.floor(rem / 60)}:${String(rem % 60).padStart(2, '0')}`);
    } else setText($('timerPill'), '⏱ no limit');
    setText($('alivePill'), `🏰 ${m.castles.filter(c => c.alive).length}/${m.castles.length}`);

    const cd = $('countdown');
    let beep = null;
    if (now < m.startsAt) {
      beep = String(Math.ceil((m.startsAt - now) / 1000));
      cd.classList.remove('hidden');
      setText(cd, m.regroup ? `⚔️ Regroup! ${beep}` : beep);
    }
    else if (now - m.startsAt < 800) { beep = 'FIRE!'; cd.classList.remove('hidden'); setText(cd, beep); }
    else if (m.ceasefire) { cd.classList.remove('hidden'); setText(cd, '✋ Hold fire!'); }
    else cd.classList.add('hidden');
    if (beep && beep !== m.lastBeep && now - m.startsAt < 200) Sfx.countdown(beep === 'FIRE!');
    m.lastBeep = beep;

    const mine = myCastle();
    const playing = room && room.phase === 'playing';
    const showHud = !!(mine && mine.alive && playing);
    const hud = $('hud');
    if (hud.classList.contains('hidden') === showHud) { hud.classList.toggle('hidden', !showHud); clampCam(); }
    const banner = $('spectatorBanner');
    if (!showHud && playing) {
      banner.classList.remove('hidden');
      setText(banner, mine ? '💀 Your castle has fallen! Watch the rest of the battle.' : '👀 Spectating — drag to look around, ⤢ to see everything.');
    } else banner.classList.add('hidden');
    $('stopWrap').classList.toggle('hidden', !(room && room.hostKey === myKey && playing));

    if (showHud) {
      const d = CATAPULTS[mine.catapult];
      setText($('myName'), `${mine.name} · ${d.name}`);
      setText($('myHp'), `Castle: ${mine.hp}/${mine.maxHp} HP`);
      const rem = Math.max(0, reloadUntil - now, m.startsAt - now);
      if (m.wasReloading && rem === 0) Sfx.reloaded();
      m.wasReloading = rem > 0 && now >= m.startsAt;
      const fb = $('fireBtn');
      const blocked = !socket.connected || m.ceasefire;
      fb.disabled = rem > 0 || blocked;
      setText($('fireLabel'), !socket.connected ? 'Reconnecting…' : m.ceasefire ? 'Hold fire…' :
        rem > 0 ? (now < m.startsAt ? 'Wait…' : `Loading ${(rem / 1000).toFixed(1)}s`) : 'FIRE!');
      $('reloadBar').style.width = rem > 0 ? (100 * (1 - clamp(rem / reloadTotal, 0, 1))).toFixed(1) + '%' : '0';
    }
  }

  // For troubleshooting from the browser console.
  window.siegeDebug = () => ({ version: window.SIEGE_VERSION, connected: socket.connected, room, match });

  // ---------- main loop ----------
  let last = performance.now();
  function frame(now) {
    const dt = Math.min(0.05, (now - last) / 1000);
    last = now;
    if (match && !$('game').classList.contains('hidden')) {
      if (canvas.clientWidth !== cw || canvas.clientHeight !== ch) resize();
      update(now, dt);
      updateHud(now);
      draw(now);
    }
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
})();
