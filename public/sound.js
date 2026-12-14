// Sound effects, synthesized with the Web Audio API (no audio files needed).
(() => {
  'use strict';
  let ac = null, master = null, noiseBuf = null;
  let muted = localStorage.getItem('siegeMuted') === '1';
  const VOLUME = 0.55;

  function ensure() {
    if (!ac) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return null;
      ac = new AC();
      master = ac.createGain();
      const comp = ac.createDynamicsCompressor();
      master.connect(comp);
      comp.connect(ac.destination);
      noiseBuf = ac.createBuffer(1, ac.sampleRate * 2, ac.sampleRate);
      const d = noiseBuf.getChannelData(0);
      for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
      applyVolume();
    }
    if (ac.state === 'suspended') ac.resume();
    return ac;
  }
  // Browsers only allow audio after the user has clicked or pressed a key.
  window.addEventListener('pointerdown', ensure, true);
  window.addEventListener('keydown', ensure, true);

  function applyVolume() { if (master) master.gain.value = muted ? 0 : VOLUME; }
  function ready() { return ac && ac.state === 'running' && !muted; }

  function env(g, t, peak, attack, dur) {
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(Math.max(0.0002, peak), t + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  }

  function noise({ dur = 0.3, type = 'lowpass', f0 = 1000, f1 = f0, q = 1, gain = 0.5, attack = 0.005, delay = 0 }) {
    const t = ac.currentTime + delay;
    const src = ac.createBufferSource();
    src.buffer = noiseBuf;
    const f = ac.createBiquadFilter();
    f.type = type;
    f.Q.value = q;
    f.frequency.setValueAtTime(f0, t);
    f.frequency.exponentialRampToValueAtTime(Math.max(20, f1), t + dur);
    const g = ac.createGain();
    env(g, t, gain, attack, dur);
    src.connect(f); f.connect(g); g.connect(master);
    src.start(t, Math.random());
    src.stop(t + dur + 0.05);
  }

  function tone({ f0 = 440, f1 = f0, dur = 0.2, type = 'sine', gain = 0.3, attack = 0.005, delay = 0 }) {
    const t = ac.currentTime + delay;
    const o = ac.createOscillator();
    o.type = type;
    o.frequency.setValueAtTime(f0, t);
    o.frequency.exponentialRampToValueAtTime(Math.max(20, f1), t + dur);
    const g = ac.createGain();
    env(g, t, gain, attack, dur);
    o.connect(g); g.connect(master);
    o.start(t);
    o.stop(t + dur + 0.05);
  }

  const Sfx = {
    launch(kind, v = 1) {
      if (!ready()) return;
      if (kind === 'ballista') {
        tone({ f0: 260, f1: 180, dur: 0.35, type: 'triangle', gain: 0.35 * v });
        tone({ f0: 520, f1: 300, dur: 0.15, type: 'sawtooth', gain: 0.08 * v });
        noise({ dur: 0.25, type: 'bandpass', f0: 3000, f1: 1200, q: 2, gain: 0.25 * v, delay: 0.02 });
      } else if (kind === 'trebuchet') {
        noise({ dur: 0.25, type: 'bandpass', f0: 500, f1: 300, q: 6, gain: 0.25 * v }); // creak
        tone({ f0: 110, f1: 45, dur: 0.4, gain: 0.45 * v, delay: 0.12 });              // thump
        noise({ dur: 0.7, type: 'bandpass', f0: 300, f1: 1400, q: 1.5, gain: 0.3 * v, attack: 0.15, delay: 0.15 });
      } else {
        const small = kind === 'onager';
        tone({ f0: small ? 220 : 170, f1: 60, dur: 0.18, type: 'square', gain: 0.18 * v }); // thwack
        noise({ dur: 0.12, type: 'highpass', f0: 1500, gain: 0.25 * v });
        noise({ dur: 0.5, type: 'bandpass', f0: 400, f1: 1600, q: 1.5, gain: 0.22 * v, attack: 0.1, delay: 0.05 });
      }
    },
    impact(direct, v = 1) {
      if (!ready()) return;
      noise({ dur: 0.5, type: 'lowpass', f0: 900, f1: 80, gain: 0.6 * v });
      tone({ f0: 90, f1: 35, dur: 0.35, gain: 0.5 * v });
      if (direct) { // stone crunch
        for (let i = 0; i < 5; i++) {
          noise({ dur: 0.06, type: 'bandpass', f0: 1500 + Math.random() * 2000, q: 3, gain: 0.35 * v, delay: 0.03 + i * 0.045 + Math.random() * 0.02 });
        }
      }
    },
    destroyed(v = 1) {
      if (!ready()) return;
      noise({ dur: 1.8, type: 'lowpass', f0: 600, f1: 60, gain: 0.8 * v, attack: 0.02 });
      tone({ f0: 70, f1: 28, dur: 1.4, gain: 0.5 * v });
      for (let i = 0; i < 10; i++) {
        noise({ dur: 0.08, type: 'bandpass', f0: 800 + Math.random() * 2500, q: 3, gain: 0.3 * v, delay: 0.1 + Math.random() * 1.2 });
      }
    },
    wind() {
      if (!ready()) return;
      noise({ dur: 1.6, type: 'bandpass', f0: 250, f1: 900, q: 3, gain: 0.15, attack: 0.6 });
    },
    countdown(final) {
      if (!ready()) return;
      tone({ f0: final ? 880 : 520, dur: final ? 0.4 : 0.15, type: 'square', gain: 0.12 });
    },
    reloaded() {
      if (!ready()) return;
      tone({ f0: 1300, f1: 1100, dur: 0.05, type: 'square', gain: 0.08 });
      tone({ f0: 1700, dur: 0.06, type: 'square', gain: 0.06, delay: 0.06 });
    },
    victory() {
      if (!ready()) return;
      [523, 659, 784, 1047].forEach((f, i) => tone({ f0: f, dur: i === 3 ? 0.8 : 0.18, type: 'triangle', gain: 0.25, delay: i * 0.16 }));
      [659, 784].forEach((f, i) => tone({ f0: f, dur: 0.8, type: 'triangle', gain: 0.15, delay: 0.48 + i * 0.001 }));
    },
    defeat() {
      if (!ready()) return;
      [392, 349, 311, 262].forEach((f, i) => tone({ f0: f, dur: i === 3 ? 0.9 : 0.25, type: 'triangle', gain: 0.22, delay: i * 0.25 }));
    },
    toggleMute() {
      muted = !muted;
      localStorage.setItem('siegeMuted', muted ? '1' : '0');
      ensure();
      applyVolume();
      return muted;
    },
    isMuted() { return muted; },
  };
  window.Sfx = Sfx;
})();
