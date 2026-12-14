// Shared game rules and physics, used by BOTH the server (Node) and the browser.
// Change the numbers here to rebalance the game.
(function (root) {
  const CONFIG = {
    G: 300,               // gravity (world units / s²)
    WORLD_HEIGHT: 1000,
    GROUND_BASE: 820,     // y of flat ground (y grows downward)
    SPACING: 600,         // distance between neighbouring castles
    MARGIN: 380,          // empty land before the first / after the last castle
    CASTLE_W: 84,
    CASTLE_H: 96,
    CASTLE_HP: 100,
    TERRAIN_STEP: 10,
    MAX_CASTLES: 8,       // players with a castle per room (spectators unlimited)
    WIND_MAX: 45,         // max sideways push (world units / s²)
    WIND_MIN_MS: 12000,   // wind changes every 12–22 seconds
    WIND_MAX_MS: 22000,
    COUNTDOWN_MS: 3000,
    SHOT_MAX_TIME: 20,
  };

  // maxSpeed = launch speed at 100% power. spread = random wobble (accuracy).
  // windFactor = how much the wind pushes this projectile.
  const CATAPULTS = {
    trebuchet: {
      name: 'Trebuchet',
      blurb: 'Huge range and heavy stones, but very slow to reload.',
      maxSpeed: 640, reloadMs: 7000, damage: 30, spread: 0.02,
      minAngle: 20, maxAngle: 75, splash: 55, radius: 9, windFactor: 1.0,
    },
    mangonel: {
      name: 'Mangonel',
      blurb: 'The all-rounder: decent range, damage and reload time.',
      maxSpeed: 530, reloadMs: 4000, damage: 18, spread: 0.035,
      minAngle: 15, maxAngle: 70, splash: 45, radius: 7, windFactor: 1.0,
    },
    onager: {
      name: 'Onager',
      blurb: 'Reloads very fast, but has short range and wobbly aim.',
      maxSpeed: 470, reloadMs: 2200, damage: 11, spread: 0.055,
      minAngle: 20, maxAngle: 80, splash: 40, radius: 6, windFactor: 1.15,
    },
    ballista: {
      name: 'Ballista',
      blurb: 'Fast, flat, very accurate bolts that ignore most wind. Low damage, and hills block its low shots.',
      maxSpeed: 620, reloadMs: 3200, damage: 10, spread: 0.012,
      minAngle: 0, maxAngle: 35, splash: 20, radius: 4, windFactor: 0.45,
    },
  };

  function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }

  // Theoretical range on flat ground (used for the stat bars in the lobby).
  function flatRange(def) {
    const a = Math.min(45, def.maxAngle) * Math.PI / 180;
    return def.maxSpeed * def.maxSpeed * Math.sin(2 * a) / CONFIG.G;
  }

  function launchPoint(castle, dir) {
    return { x: castle.x + dir * 18, y: castle.gy - CONFIG.CASTLE_H - 14 };
  }

  function posAt(shot, t) {
    return {
      x: shot.x0 + shot.vx * t + 0.5 * shot.ax * t * t,
      y: shot.y0 + shot.vy * t + 0.5 * CONFIG.G * t * t,
    };
  }

  function groundAt(terrain, x) {
    const f = x / CONFIG.TERRAIN_STEP;
    const i = clamp(Math.floor(f), 0, terrain.length - 2);
    const k = clamp(f - i, 0, 1);
    return terrain[i] * (1 - k) + terrain[i + 1] * k;
  }

  function castleHit(c, x, y) {
    return Math.abs(x - c.x) <= CONFIG.CASTLE_W / 2 &&
      y >= c.gy - CONFIG.CASTLE_H && y <= c.gy + 5;
  }

  // Step a projectile from time t0 to t1 and report the first thing it hits.
  function traceShot(shot, t0, t1, castles, terrain, width) {
    const sub = 1 / 240;
    for (let t = t0 + sub; t <= t1 + 1e-9; t += sub) {
      const p = posAt(shot, t);
      for (const c of castles) {
        if (!c.alive || c.id === shot.castleId) continue;
        if (castleHit(c, p.x, p.y)) return { t, x: p.x, y: p.y, castle: c };
      }
      if (p.x < -300 || p.x > width + 300 || t > CONFIG.SHOT_MAX_TIME) {
        return { t, x: p.x, y: p.y, out: true };
      }
      const g = groundAt(terrain, p.x);
      if (p.y >= g) return { t, x: p.x, y: g, ground: true };
    }
    return null;
  }

  const api = { CONFIG, CATAPULTS, clamp, flatRange, launchPoint, posAt, groundAt, castleHit, traceShot };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.Shared = api;
})(typeof window !== 'undefined' ? window : globalThis);
