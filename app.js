/* ============================================================
   CHORD WHEEL · 듀얼 휠 코드 연주
   Web Audio polyphonic synth + circle-of-fifths root wheel
   + chord-quality wheel + play-along mode
   ============================================================ */
(() => {
  'use strict';

  const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
  const CIRCLE = ['C', 'G', 'D', 'A', 'E', 'B', 'F#', 'C#', 'G#', 'D#', 'A#', 'F'];

  const QUALITY_DEF = {
    maj: { id: 'maj', label: 'maj', suffix: '', intervals: [0, 4, 7] },
    m: { id: 'm', label: 'm', suffix: 'm', intervals: [0, 3, 7] },
    m7: { id: 'm7', label: 'm7', suffix: 'm7', intervals: [0, 3, 7, 10] },
    7: { id: '7', label: '7', suffix: '7', intervals: [0, 4, 7, 10] },
    M7: { id: 'M7', label: 'M7', suffix: 'M7', intervals: [0, 4, 7, 11] },
    add9: { id: 'add9', label: 'add9', suffix: 'add9', intervals: [0, 4, 7, 14] },
    sus4: { id: 'sus4', label: 'sus4', suffix: 'sus4', intervals: [0, 5, 7] },
    aug: { id: 'aug', label: 'aug', suffix: 'aug', intervals: [0, 4, 8] },
    dim: { id: 'dim', label: 'dim', suffix: 'dim', intervals: [0, 3, 6] },
  };
  const QUALITY_RING = ['m', 'm7', '7', 'M7', 'add9', 'sus4', 'aug', 'dim'];

  const state = {
    mode: 'play',
    root: 'C',
    quality: 'maj',
    sound: 'ep',
    reverb: true,
    sustain: false,
    melodyBoost: false,
    songIndex: 0,
    score: 0,
    combo: 0,
    bestCombo: 0,
    attempts: 0,
    hits: 0,
    playing: false,
    pausedBeat: 0,
    history: [],
    judgedSlot: -1,
    judgedSig: '',
  };

  /* ------------------------------------------------------------
     Audio engine
     ------------------------------------------------------------ */
  const Audio = {
    ctx: null,
    master: null,
    comp: null,
    conv: null,
    wet: null,
    voiceCount: 0,

    init() {
      if (this.ctx) {
        if (this.ctx.state !== 'running') this.ctx.resume().catch(() => {});
        return this.ctx;
      }
      const Ctor = window.AudioContext || window.webkitAudioContext;
      if (!Ctor) return null;
      const ctx = new Ctor({ latencyHint: 'interactive' });

      const master = ctx.createGain();
      master.gain.value = 0.85;

      const comp = ctx.createDynamicsCompressor();
      comp.threshold.value = -15;
      comp.knee.value = 20;
      comp.ratio.value = 3;
      comp.attack.value = 0.004;
      comp.release.value = 0.24;

      master.connect(comp);
      comp.connect(ctx.destination);

      const conv = ctx.createConvolver();
      conv.buffer = this.makeIR(ctx, 2.8, 2.4);
      const wet = ctx.createGain();
      wet.gain.value = state.reverb ? 0.3 : 0;
      conv.connect(wet);
      wet.connect(master);

      this.ctx = ctx;
      this.master = master;
      this.comp = comp;
      this.conv = conv;
      this.wet = wet;
      if (ctx.state !== 'running') ctx.resume().catch(() => {});
      return ctx;
    },

    makeIR(ctx, seconds, decay) {
      const rate = ctx.sampleRate;
      const len = Math.max(1, Math.floor(rate * seconds));
      const buf = ctx.createBuffer(2, len, rate);
      for (let ch = 0; ch < 2; ch++) {
        const data = buf.getChannelData(ch);
        for (let i = 0; i < len; i++) {
          const t = i / len;
          data[i] = (Math.random() * 2 - 1) * Math.pow(1 - t, decay);
        }
      }
      return buf;
    },

    setReverb(on) {
      if (!this.ctx || !this.wet) return;
      this.wet.gain.setTargetAtTime(on ? 0.3 : 0, this.ctx.currentTime, 0.06);
    },

    playVoice(midi, when, dur, opt = {}) {
      const ctx = this.ctx;
      if (!ctx) return;
      const kind = opt.kind || state.sound;
      const f = 440 * Math.pow(2, (midi - 69) / 12);
      const t0 = Math.max(when, ctx.currentTime + 0.002);
      const hold = Math.max(dur, kind === 'pad' ? 0.5 : 0.16);
      const rel = kind === 'pad' ? 0.9 : state.sustain ? 1.25 : 0.42;

      const bus = ctx.createGain();
      bus.gain.value = opt.gain == null ? 0.8 : opt.gain;
      bus.connect(this.master);
      if (state.reverb) bus.connect(this.conv);

      const filt = ctx.createBiquadFilter();
      filt.type = 'lowpass';
      filt.Q.value = 0.7;
      filt.frequency.value = kind === 'pad' ? 1500 : kind === 'piano' ? 5200 : kind === 'lead' ? 4200 : 3400;

      const amp = ctx.createGain();
      amp.gain.value = 0.0001;
      filt.connect(amp);
      amp.connect(bus);

      const oscs = [];

      if (kind === 'piano') {
        const partials = [[1, 0.55], [2, 0.3], [3, 0.16], [4, 0.1], [5, 0.05], [6, 0.03], [8, 0.015]];
        partials.forEach(([h, g]) => {
          const o = ctx.createOscillator();
          o.type = 'sine';
          o.frequency.value = f * h;
          const gN = ctx.createGain();
          gN.gain.value = g;
          o.connect(gN);
          gN.connect(filt);
          oscs.push(o);
        });
      } else if (kind === 'pad') {
        [-8, 8].forEach((cents) => {
          const o = ctx.createOscillator();
          o.type = 'sawtooth';
          o.frequency.value = f;
          o.detune.value = cents;
          const gN = ctx.createGain();
          gN.gain.value = 0.13;
          o.connect(gN);
          gN.connect(filt);
          oscs.push(o);
        });
        const sub = ctx.createOscillator();
        sub.type = 'sine';
        sub.frequency.value = f / 2;
        const sg = ctx.createGain();
        sg.gain.value = 0.2;
        sub.connect(sg);
        sg.connect(filt);
        oscs.push(sub);
        filt.frequency.setValueAtTime(420, t0);
        filt.frequency.linearRampToValueAtTime(2100, t0 + 0.55);
        filt.frequency.linearRampToValueAtTime(1100, t0 + hold + 0.6);
      } else if (kind === 'lead') {
        const o = ctx.createOscillator();
        o.type = 'triangle';
        o.frequency.value = f;
        const o2 = ctx.createOscillator();
        o2.type = 'sine';
        o2.frequency.value = f * 2;
        const g2 = ctx.createGain();
        g2.gain.value = 0.22;
        o.connect(filt);
        o2.connect(g2);
        g2.connect(filt);
        oscs.push(o, o2);
      } else {
        // warm electric piano — 2-op FM + tine
        const car = ctx.createOscillator();
        car.type = 'sine';
        car.frequency.value = f;
        const mod = ctx.createOscillator();
        mod.type = 'sine';
        mod.frequency.value = f * 2;
        const idx = ctx.createGain();
        idx.gain.setValueAtTime(f * 1.5, t0);
        idx.gain.exponentialRampToValueAtTime(Math.max(f * 0.06, 1), t0 + Math.min(0.95, hold * 0.7 + 0.25));
        mod.connect(idx);
        idx.connect(car.frequency);
        car.connect(filt);
        const tine = ctx.createOscillator();
        tine.type = 'sine';
        tine.frequency.value = f * 5.02;
        const tg = ctx.createGain();
        tg.gain.setValueAtTime(0.08, t0);
        tg.gain.exponentialRampToValueAtTime(0.0008, t0 + 0.3);
        tine.connect(tg);
        tg.connect(filt);
        oscs.push(car, mod, tine);
      }

      const peak = 0.34;
      const attack = kind === 'pad' ? 0.17 : kind === 'lead' ? 0.02 : kind === 'piano' ? 0.005 : 0.009;
      amp.gain.setValueAtTime(0.0001, t0);
      amp.gain.exponentialRampToValueAtTime(peak, t0 + attack);
      amp.gain.exponentialRampToValueAtTime(peak * (kind === 'pad' ? 0.85 : 0.32), t0 + attack + Math.min(hold, kind === 'pad' ? 1.2 : 0.45));
      amp.gain.setTargetAtTime(0.0001, t0 + attack + hold, rel / 3);

      const stopAt = t0 + attack + hold + rel * 1.8 + 0.2;
      oscs.forEach((o) => {
        o.start(t0);
        o.stop(stopAt);
      });
      this.voiceCount += 1;
    },
  };

  /* ------------------------------------------------------------
     Chord helpers
     ------------------------------------------------------------ */
  function voicing(rootName, qualityId) {
    const pc = Math.max(0, NOTE_NAMES.indexOf(rootName));
    const q = QUALITY_DEF[qualityId] || QUALITY_DEF.maj;
    const bass = 36 + pc;
    const base = 48 + pc;
    return { bass, notes: q.intervals.map((i) => base + i) };
  }

  function midiName(m) {
    return NOTE_NAMES[((m % 12) + 12) % 12];
  }

  function chordName(root, quality) {
    return root + (QUALITY_DEF[quality] || QUALITY_DEF.maj).suffix;
  }

  function soundChord(rootName, qualityId, when) {
    const ctx = Audio.init();
    if (!ctx) return;
    const { bass, notes } = voicing(rootName, qualityId);
    const t = when == null ? ctx.currentTime + 0.015 : when;
    Audio.playVoice(bass, t, 1.5, { gain: 0.7, kind: state.sound === 'pad' ? 'pad' : 'piano' });
    notes.forEach((m, i) => Audio.playVoice(m, t + i * 0.014, 1.15, { gain: 0.42 }));
  }

  /* ------------------------------------------------------------
     SVG wheel
     ------------------------------------------------------------ */
  const NS = 'http://www.w3.org/2000/svg';
  const svgEl = (tag, attrs) => {
    const n = document.createElementNS(NS, tag);
    for (const k in attrs) n.setAttribute(k, attrs[k]);
    return n;
  };

  function polar(cx, cy, r, deg) {
    const a = ((deg - 90) * Math.PI) / 180;
    return [cx + r * Math.cos(a), cy + r * Math.sin(a)];
  }

  function sector(cx, cy, r1, r2, a0, a1) {
    const [x1, y1] = polar(cx, cy, r1, a0);
    const [x2, y2] = polar(cx, cy, r2, a0);
    const [x3, y3] = polar(cx, cy, r2, a1);
    const [x4, y4] = polar(cx, cy, r1, a1);
    const large = a1 - a0 > 180 ? 1 : 0;
    return `M${x1.toFixed(2)} ${y1.toFixed(2)} L${x2.toFixed(2)} ${y2.toFixed(2)} ` +
      `A${r2} ${r2} 0 ${large} 1 ${x3.toFixed(2)} ${y3.toFixed(2)} ` +
      `L${x4.toFixed(2)} ${y4.toFixed(2)} A${r1} ${r1} 0 ${large} 0 ${x1.toFixed(2)} ${y1.toFixed(2)} Z`;
  }

  class Wheel {
    constructor(svg, opts) {
      this.svg = svg;
      this.opts = opts;
      this.items = opts.items;
      this.step = 360 / opts.items.length;
      this.offset = -this.step / 2;
      this.pointerId = null;
      this.current = null;
      this.paths = {};
      this.labels = {};
      this.onPick = opts.onPick;
      this.build();
      this.bind();
    }

    build() {
      const { inner, outer, labelR, hasCenter, centerLabel } = this.opts;
      const svg = this.svg;
      while (svg.firstChild) svg.removeChild(svg.firstChild);

      svg.appendChild(svgEl('circle', {
        cx: 100, cy: 100, r: outer + 3,
        fill: 'none', stroke: 'rgba(126,152,255,0.16)', 'stroke-width': 0.8,
      }));

      const gap = 1.15;
      this.items.forEach((item, i) => {
        const a0 = this.offset + i * this.step + gap / 2;
        const a1 = this.offset + (i + 1) * this.step - gap / 2;
        const p = svgEl('path', { d: sector(100, 100, inner, outer, a0, a1), class: 'seg' });
        p.dataset.id = item.id;
        svg.appendChild(p);
        this.paths[item.id] = p;

        const mid = this.offset + i * this.step + this.step / 2;
        const [tx, ty] = polar(100, 100, labelR, mid);
        const t = svgEl('text', { x: tx.toFixed(2), y: ty.toFixed(2), class: 'seg-label' });
        t.textContent = item.label;
        svg.appendChild(t);
        this.labels[item.id] = t;
      });

      if (hasCenter) {
        const c = svgEl('circle', {
          cx: 100, cy: 100, r: inner - 14, class: 'center-btn',
        });
        c.dataset.id = 'maj';
        svg.appendChild(c);
        this.paths.maj = c;
        const t = svgEl('text', { x: 100, y: 100, class: 'center-label' });
        t.textContent = centerLabel || 'maj';
        svg.appendChild(t);
        this.labels.maj = t;
        this.centerR = inner - 14;
      }
    }

    bind() {
      const svg = this.svg;
      svg.addEventListener('pointerdown', (e) => {
        if (this.pointerId !== null) return;
        this.pointerId = e.pointerId;
        try { svg.setPointerCapture(e.pointerId); } catch (_) {}
        this.handle(e);
        e.preventDefault();
      });
      svg.addEventListener('pointermove', (e) => {
        if (this.pointerId !== e.pointerId) return;
        this.handle(e);
      });
      const end = (e) => {
        if (this.pointerId !== e.pointerId) return;
        this.pointerId = null;
        try { svg.releasePointerCapture(e.pointerId); } catch (_) {}
        if (this.onRelease) this.onRelease();
      };
      svg.addEventListener('pointerup', end);
      svg.addEventListener('pointercancel', end);
      svg.addEventListener('lostpointercapture', (e) => {
        if (this.pointerId === e.pointerId) {
          this.pointerId = null;
          if (this.onRelease) this.onRelease();
        }
      });
      svg.addEventListener('contextmenu', (e) => e.preventDefault());
    }

    hit(e) {
      const rect = this.svg.getBoundingClientRect();
      const x = ((e.clientX - rect.left) / rect.width) * 200 - 100;
      const y = ((e.clientY - rect.top) / rect.height) * 200 - 100;
      const r = Math.hypot(x, y);
      const { inner, outer, hasCenter } = this.opts;
      if (hasCenter && r <= this.centerR + 2) return { id: 'maj', r };
      if (r < inner - 1.5 || r > outer + 4) return null;
      let ang = (Math.atan2(y, x) * 180) / Math.PI + 90;
      ang = ((ang - this.offset) % 360 + 360) % 360;
      const idx = Math.floor(ang / this.step) % this.items.length;
      return { id: this.items[idx].id, r };
    }

    handle(e) {
      const hit = this.hit(e);
      if (!hit || hit.id === this.current) return;
      this.current = hit.id;
      this.onPick(hit.id);
    }

    setActive(id) {
      Object.keys(this.paths).forEach((key) => {
        const on = key === id;
        this.paths[key].classList.toggle('is-on', on);
        if (on) this.paths[key].classList.remove('is-hint');
        if (key === 'maj' && this.opts.hasCenter) this.labels[key].classList.toggle('is-on', on);
        else if (this.labels[key]) this.labels[key].classList.toggle('is-on', on);
      });
    }

    setHint(id) {
      Object.keys(this.paths).forEach((key) => {
        const hint = key === id && key !== this.current;
        this.paths[key].classList.toggle('is-hint', hint);
      });
    }
  }

  /* ------------------------------------------------------------
     Songs
     ------------------------------------------------------------ */
  const SONGS = [
    {
      title: '위 위시 유 어 메리 크리스마스',
      sub: 'We Wish You a Merry Christmas',
      keyName: 'C major',
      bpm: 132,
      beatsPerBar: 3,
      chords: [
        { root: 'C', quality: 'maj', beats: 3 },
        { root: 'C', quality: 'maj', beats: 3 },
        { root: 'C', quality: 'maj', beats: 3 },
        { root: 'G', quality: '7', beats: 3 },
        { root: 'C', quality: 'maj', beats: 3 },
        { root: 'A', quality: 'm', beats: 3 },
        { root: 'F', quality: 'maj', beats: 3 },
        { root: 'G', quality: '7', beats: 3 },
        { root: 'C', quality: 'maj', beats: 3 },
      ],
      melody: [
        [0, 67, 0.5], [0.5, 67, 0.5], [1, 69, 0.5], [1.5, 67, 0.5], [2, 72, 1],
        [3, 71, 2.6],
        [6, 67, 0.5], [6.5, 67, 0.5], [7, 69, 0.5], [7.5, 67, 0.5], [8, 74, 1],
        [9, 72, 2.6],
        [12, 67, 0.5], [12.5, 67, 0.5], [13, 79, 0.5], [13.5, 76, 0.5], [14, 72, 1],
        [15, 71, 1], [16, 69, 1.6],
        [18, 77, 0.5], [18.5, 77, 0.5], [19, 76, 0.5], [19.5, 72, 0.5], [20, 74, 1],
        [21, 72, 2.6],
      ],
    },
    {
      title: '캐논 변주곡',
      sub: 'Canon in D · Pachelbel',
      keyName: 'D major',
      bpm: 96,
      beatsPerBar: 4,
      chords: [
        { root: 'D', quality: 'maj', beats: 4 },
        { root: 'A', quality: 'maj', beats: 4 },
        { root: 'B', quality: 'm', beats: 4 },
        { root: 'F#', quality: 'm', beats: 4 },
        { root: 'G', quality: 'maj', beats: 4 },
        { root: 'D', quality: 'maj', beats: 4 },
        { root: 'G', quality: 'maj', beats: 4 },
        { root: 'A', quality: 'maj', beats: 4 },
      ],
      melody: [
        [0, 78, 3.6], [4, 76, 3.6], [8, 74, 3.6], [12, 73, 3.6],
        [16, 71, 3.6], [20, 69, 3.6], [24, 71, 3.6], [28, 73, 3.6],
      ],
    },
    {
      title: '생일 축하합니다',
      sub: 'Happy Birthday to You',
      keyName: 'C major',
      bpm: 112,
      beatsPerBar: 4,
      chords: [
        { root: 'C', quality: 'maj', beats: 4 },
        { root: 'G', quality: '7', beats: 4 },
        { root: 'C', quality: 'maj', beats: 4 },
        { root: 'F', quality: 'maj', beats: 2 },
        { root: 'G', quality: '7', beats: 2 },
        { root: 'C', quality: 'maj', beats: 4 },
      ],
      melody: [
        [0, 67, 0.5], [0.5, 67, 0.5], [1, 69, 1], [2, 67, 1], [3, 72, 1],
        [4, 67, 0.5], [4.5, 67, 0.5], [5, 69, 1], [6, 67, 1], [7, 74, 1],
        [8, 67, 0.5], [8.5, 67, 0.5], [9, 79, 1], [10, 76, 1], [11, 72, 1],
        [12, 77, 0.5], [12.5, 77, 0.5], [13, 76, 1], [14, 72, 1], [15, 74, 1],
        [16, 72, 3.4],
      ],
    },
    {
      title: '작은 별',
      sub: 'Twinkle Twinkle Little Star',
      keyName: 'C major',
      bpm: 108,
      beatsPerBar: 4,
      chords: [
        { root: 'C', quality: 'maj', beats: 4 },
        { root: 'C', quality: 'maj', beats: 4 },
        { root: 'F', quality: 'maj', beats: 4 },
        { root: 'C', quality: 'maj', beats: 4 },
        { root: 'F', quality: 'maj', beats: 4 },
        { root: 'C', quality: 'maj', beats: 4 },
        { root: 'G', quality: '7', beats: 4 },
        { root: 'C', quality: 'maj', beats: 4 },
        { root: 'C', quality: 'maj', beats: 4 },
        { root: 'F', quality: 'maj', beats: 4 },
        { root: 'C', quality: 'maj', beats: 4 },
        { root: 'G', quality: '7', beats: 4 },
      ],
      melody: [
        [0, 60, 1], [1, 60, 1], [2, 67, 1], [3, 67, 1], [4, 69, 1], [5, 69, 1], [6, 67, 2],
        [8, 65, 1], [9, 65, 1], [10, 64, 1], [11, 64, 1], [12, 62, 1], [13, 62, 1], [14, 60, 2],
        [16, 67, 1], [17, 67, 1], [18, 65, 1], [19, 65, 1], [20, 64, 1], [21, 64, 1], [22, 62, 2],
        [24, 67, 1], [25, 67, 1], [26, 65, 1], [27, 65, 1], [28, 64, 1], [29, 64, 1], [30, 62, 2],
        [32, 60, 1], [33, 60, 1], [34, 67, 1], [35, 67, 1], [36, 69, 1], [37, 69, 1], [38, 67, 2],
        [40, 65, 1], [41, 65, 1], [42, 64, 1], [43, 64, 1], [44, 62, 1], [45, 62, 1], [46, 60, 2],
      ],
    },
    {
      title: '렛 잇 비 스타일',
      sub: 'Let It Be · I–V–vi–IV',
      keyName: 'C major',
      bpm: 74,
      beatsPerBar: 4,
      chords: [
        { root: 'C', quality: 'maj', beats: 4 },
        { root: 'G', quality: 'maj', beats: 4 },
        { root: 'A', quality: 'm', beats: 4 },
        { root: 'F', quality: 'maj', beats: 4 },
        { root: 'C', quality: 'maj', beats: 4 },
        { root: 'G', quality: 'maj', beats: 4 },
        { root: 'F', quality: 'maj', beats: 4 },
        { root: 'C', quality: 'maj', beats: 4 },
      ],
      melody: [
        [0, 67, 1], [1, 67, 1], [2, 69, 1], [3, 67, 1],
        [4, 67, 1], [5, 64, 1], [6, 64, 1], [7, 62, 1],
        [8, 64, 1], [9, 64, 1], [10, 67, 1], [11, 64, 1],
        [12, 65, 2], [14, 64, 1], [15, 62, 1],
        [16, 60, 1], [17, 64, 1], [18, 67, 1], [19, 67, 1],
        [20, 67, 1], [21, 64, 1], [22, 62, 1], [23, 62, 1],
        [24, 65, 1], [25, 65, 1], [26, 64, 1], [27, 62, 1],
        [28, 60, 3.6],
      ],
    },
  ];

  /* ------------------------------------------------------------
     Player
     ------------------------------------------------------------ */
  let lastProgressionKey = '';
  const player = {
    song: null,
    chords: [],
    events: [],
    totalBeats: 0,
    startTime: 0,
    loopOffset: 0,
    idx: 0,
    timer: null,
  };

  function buildTimeline(song) {
    const chords = [];
    let beat = 0;
    song.chords.forEach((c) => {
      chords.push({ beat, root: c.root, quality: c.quality || 'maj', beats: c.beats });
      beat += c.beats;
    });
    const events = [];
    chords.forEach((c) => events.push({ t: 'chord', beat: c.beat, chord: c }));
    song.melody.forEach((m) => events.push({ t: 'mel', beat: m[0], midi: m[1], dur: m[2] }));
    events.sort((a, b) => a.beat - b.beat || (a.t === 'chord' ? -1 : 1));
    player.song = song;
    player.chords = chords;
    player.totalBeats = beat;
    player.events = events;
  }

  function chordIndexAt(beat) {
    const chords = player.chords;
    if (!chords.length) return 0;
    const b = ((beat % player.totalBeats) + player.totalBeats) % player.totalBeats;
    for (let i = chords.length - 1; i >= 0; i--) {
      if (b >= chords[i].beat) return i;
    }
    return 0;
  }

  function currentBeat() {
    if (!state.playing || !Audio.ctx || !player.song) return state.pausedBeat;
    const spb = 60 / player.song.bpm;
    const elapsed = (Audio.ctx.currentTime - player.startTime) / spb;
    if (elapsed <= 0) return 0;
    return elapsed % player.totalBeats;
  }

  function scheduleTick() {
    const ctx = Audio.ctx;
    if (!ctx || !state.playing || !player.song) return;
    const spb = 60 / player.song.bpm;
    const horizon = ctx.currentTime + 0.26;
    let guard = 0;
    while (guard++ < 400) {
      const ev = player.events[player.idx];
      if (!ev) break;
      const t = player.startTime + player.loopOffset + ev.beat * spb;
      if (t > horizon) break;
      if (ev.t === 'mel' && t > ctx.currentTime - 0.06) {
        const dur = ev.dur * spb * 0.92;
        Audio.playVoice(ev.midi, t, dur, {
          kind: 'lead',
          gain: state.melodyBoost ? 0.4 : 0.22,
        });
      } else if (ev.t === 'chord' && t > ctx.currentTime - 0.06) {
        const v = voicing(ev.chord.root, ev.chord.quality);
        Audio.playVoice(v.bass, t, 1.4, { kind: 'piano', gain: 0.14 });
      }
      player.idx += 1;
      if (player.idx >= player.events.length) {
        player.loopOffset += player.totalBeats * spb;
        player.idx = 0;
        break;
      }
    }
  }

  function startSong() {
    const ctx = Audio.init();
    if (!ctx) return;
    buildTimeline(SONGS[state.songIndex]);
    player.startTime = ctx.currentTime + 0.5;
    player.loopOffset = 0;
    player.idx = 0;
    state.playing = true;
    state.pausedBeat = 0;
    state.judgedSlot = -1;
    lastBeatIdx = -1;
    lastChordIdx = -1;
    if (player.timer) clearInterval(player.timer);
    player.timer = setInterval(scheduleTick, 30);
    scheduleTick();
    updateTransport();
    setFeedback('멜로디에 맞춰 코드를 잡아보세요', '');
    paintHints();
  }

  function pauseSong() {
    if (!state.playing) return;
    state.pausedBeat = currentBeat();
    state.playing = false;
    if (player.timer) {
      clearInterval(player.timer);
      player.timer = null;
    }
    updateTransport();
  }

  function resumeSong() {
    const ctx = Audio.init();
    if (!ctx || !player.song) return;
    const spb = 60 / player.song.bpm;
    player.startTime = ctx.currentTime - state.pausedBeat * spb + 0.02;
    player.loopOffset = 0;
    player.idx = 0;
    state.playing = true;
    state.judgedSlot = -1;
    if (player.timer) clearInterval(player.timer);
    player.timer = setInterval(scheduleTick, 30);
    scheduleTick();
    updateTransport();
  }

  function toggleTransport() {
    if (!state.playing) {
      if (state.pausedBeat > 0 && player.song === SONGS[state.songIndex]) resumeSong();
      else startSong();
    } else {
      pauseSong();
    }
  }

  function selectSong(index, keepPlaying) {
    const wasPlaying = state.playing;
    pauseSong();
    state.songIndex = ((index % SONGS.length) + SONGS.length) % SONGS.length;
    state.combo = 0;
    state.pausedBeat = 0;
    state.judgedSlot = -1;
    state.judgedSig = '';
    buildTimeline(SONGS[state.songIndex]);
    lastBeatIdx = -1;
    lastChordIdx = -1;
    lastProgressionKey = '';
    renderSongHead();
    renderSongList();
    renderProgression(-1);
    renderBeatDots(0);
    updateStats();
    updateTransport();
    paintHints();
    if (keepPlaying && wasPlaying) startSong();
  }

  function nextSong(autoStart) {
    selectSong(state.songIndex + 1, autoStart === true);
  }

  /* ------------------------------------------------------------
     DOM references
     ------------------------------------------------------------ */
  const $ = (id) => document.getElementById(id);
  const dom = {
    app: $('app'),
    svgRoot: $('svgRoot'),
    svgQuality: $('svgQuality'),
    rootCore: $('rootCore'),
    chordDisplay: $('chordDisplay'),
    chordRoot: $('chordRoot'),
    chordQual: $('chordQual'),
    chordNotes: $('chordNotes'),
    progression: $('progression'),
    beatDots: $('beatDots'),
    feedback: $('feedback'),
    songHead: $('songHead'),
    freeHead: $('freeHead'),
    songTitle: $('songTitle'),
    songSub: $('songSub'),
    score: $('score'),
    combo: $('combo'),
    accuracy: $('accuracy'),
    scoreRow: $('scoreRow'),
    transport: $('transport'),
    playBtn: $('playBtn'),
    nextBtn: $('nextBtn'),
    freeControls: $('freeControls'),
    history: $('history'),
    melodyBoost: $('melodyBoost'),
    startScreen: $('startScreen'),
    songList: $('songList'),
    startBtn: $('startBtn'),
    shuffleBtn: $('shuffleBtn'),
    helpBtn: $('helpBtn'),
    helpSheet: $('helpSheet'),
    helpClose: $('helpClose'),
    closeBtn: $('closeBtn'),
    reverbBtn: $('reverbBtn'),
    sustainBtn: $('sustainBtn'),
    soundRow: $('soundRow'),
  };

  /* ------------------------------------------------------------
     Wheels
     ------------------------------------------------------------ */
  const rootWheel = new Wheel(dom.svgRoot, {
    items: CIRCLE.map((n) => ({ id: n, label: n })),
    inner: 58,
    outer: 96,
    labelR: 77,
    onPick: (id) => {
      state.root = id;
      rootWheel.setActive(id);
      dom.rootCore.textContent = id;
      strum();
    },
  });

  const qualityWheel = new Wheel(dom.svgQuality, {
    items: QUALITY_RING.map((q) => ({ id: q, label: q })),
    inner: 52,
    outer: 96,
    labelR: 74,
    hasCenter: true,
    centerLabel: 'maj',
    onPick: (id) => {
      state.quality = id;
      qualityWheel.setActive(id);
      strum();
    },
  });

  /* ------------------------------------------------------------
     Playing
     ------------------------------------------------------------ */
  function strum() {
    Audio.init();
    soundChord(state.root, state.quality);
    updateChordDisplay();
    judge();
    pushHistory();
    if (navigator.vibrate) {
      try { navigator.vibrate(8); } catch (_) {}
    }
  }

  function updateChordDisplay() {
    const q = QUALITY_DEF[state.quality] || QUALITY_DEF.maj;
    dom.chordRoot.textContent = state.root;
    dom.chordQual.textContent = q.suffix;
    const { notes } = voicing(state.root, state.quality);
    dom.chordNotes.textContent = notes.map(midiName).join(' · ');
  }

  function pushHistory() {
    const name = chordName(state.root, state.quality);
    state.history.push(name);
    if (state.history.length > 8) state.history.shift();
    if (state.mode === 'free') renderHistory();
  }

  function renderHistory() {
    dom.history.textContent = '';
    state.history.forEach((n) => {
      const s = document.createElement('span');
      s.textContent = n;
      dom.history.appendChild(s);
    });
  }

  function setFeedback(text, tone) {
    dom.feedback.textContent = text;
    dom.feedback.classList.remove('is-perfect', 'is-near', 'is-miss');
    if (tone) dom.feedback.classList.add('is-' + tone);
    dom.chordDisplay.classList.remove('is-perfect', 'is-near');
    if (tone === 'perfect') dom.chordDisplay.classList.add('is-perfect');
    if (tone === 'near') dom.chordDisplay.classList.add('is-near');
  }

  function judge() {
    if (state.mode !== 'play' || !state.playing || !player.song) return;
    const beat = currentBeat();
    const slot = Math.floor(beat * 2);
    const sig = state.root + '|' + state.quality;
    if (slot === state.judgedSlot && sig === state.judgedSig) return;
    state.judgedSlot = slot;
    state.judgedSig = sig;

    const target = player.chords[chordIndexAt(beat)];
    if (!target) return;
    const want = chordName(target.root, target.quality);

    if (target.root === state.root && target.quality === state.quality) {
      state.attempts += 1;
      state.hits += 1;
      state.combo += 1;
      state.bestCombo = Math.max(state.bestCombo, state.combo);
      state.score += 100 + Math.min(state.combo, 12) * 12;
      const praise = ['Perfect!', '좋아요!', '딱 맞았어요!', '그 코드예요!'][Math.min(3, Math.floor(state.combo / 4))];
      setFeedback(praise, 'perfect');
    } else if (target.root === state.root) {
      // 근음만 맞은 중간 단계 — 실수로 세지 않고 성질을 안내
      setFeedback(`${want} 성질로 바꿔보세요`, 'near');
    } else {
      state.attempts += 1;
      state.combo = 0;
      setFeedback(`지금 ${want}!`, 'miss');
    }
    updateStats();
  }

  function updateStats() {
    dom.score.textContent = String(state.score);
    dom.combo.textContent = String(state.combo);
    dom.accuracy.textContent = state.attempts ? Math.round((state.hits / state.attempts) * 100) + '%' : '—';
  }

  /* ------------------------------------------------------------
     Center panel rendering
     ------------------------------------------------------------ */
  function renderSongHead() {
    const song = SONGS[state.songIndex];
    dom.songTitle.textContent = song.title;
    dom.songSub.textContent = `${song.sub} · ${song.keyName} · ${song.bpm} BPM`;
  }

  function renderSongList() {
    dom.songList.textContent = '';
    SONGS.forEach((song, i) => {
      const li = document.createElement('li');
      li.className = 'song-item' + (i === state.songIndex ? ' is-active' : '');
      li.dataset.index = String(i);
      li.innerHTML = `<span class="song-num">${i + 1}</span>
        <span class="song-meta"><span class="song-name"></span><span class="song-hint"></span></span>`;
      li.querySelector('.song-name').textContent = song.title;
      li.querySelector('.song-hint').textContent = `${song.sub} · ${song.keyName}`;
      li.addEventListener('click', () => selectSong(i, true));
      dom.songList.appendChild(li);
    });
  }

  function renderProgression(ci) {
    if (!player.song) return;
    const chords = player.chords;
    if (!chords.length) return;
    const start = ci < 0 ? 0 : ci;
    const items = [];
    for (let k = 0; k < 4; k++) {
      const idx = (start + k) % chords.length;
      items.push({ idx, name: chordName(chords[idx].root, chords[idx].quality) });
    }
    const key = items.map((it) => it.name + (it.idx === ci ? '*' : '')).join('|') + '#' + ci;
    if (key === lastProgressionKey) return;
    lastProgressionKey = key;

    dom.progression.textContent = '';
    items.forEach((it) => {
      const b = document.createElement('div');
      b.className = 'prog-chip' + (it.idx === ci && ci >= 0 ? ' is-current' : '');
      b.textContent = it.name;
      dom.progression.appendChild(b);
    });
  }

  function renderBeatDots(beat) {
    const song = player.song;
    if (!song) return;
    const per = song.beatsPerBar;
    if (dom.beatDots.childElementCount !== per) {
      dom.beatDots.textContent = '';
      for (let i = 0; i < per; i++) {
        const d = document.createElement('span');
        d.className = 'beat-dot';
        dom.beatDots.appendChild(d);
      }
    }
    const pos = Math.floor(((beat % per) + per) % per);
    Array.from(dom.beatDots.children).forEach((d, i) => {
      d.classList.toggle('is-on', i === pos);
      d.classList.toggle('is-downbeat', i === 0);
    });
  }

  function paintHints() {
    if (state.mode !== 'play' || !state.playing || !player.chords.length) {
      rootWheel.setHint(null);
      qualityWheel.setHint(null);
      return;
    }
    const target = player.chords[chordIndexAt(currentBeat())];
    if (!target) return;
    rootWheel.setHint(target.root);
    qualityWheel.setHint(target.quality);
  }

  /* ------------------------------------------------------------
     Mode / UI wiring
     ------------------------------------------------------------ */
  function setMode(mode) {
    state.mode = mode;
    const isPlay = mode === 'play';
    document.querySelectorAll('.mode-btn').forEach((b) => {
      const on = b.dataset.mode === mode;
      b.classList.toggle('is-active', on);
      b.setAttribute('aria-selected', on ? 'true' : 'false');
    });
    dom.songHead.hidden = !isPlay;
    dom.freeHead.hidden = isPlay;
    dom.progression.hidden = !isPlay;
    dom.beatDots.hidden = !isPlay;
    dom.scoreRow.hidden = !isPlay;
    dom.transport.hidden = !isPlay;
    dom.melodyBoost.hidden = !isPlay;
    dom.freeControls.hidden = isPlay;

    if (!isPlay) {
      pauseSong();
      rootWheel.setHint(null);
      qualityWheel.setHint(null);
      setFeedback('휠을 돌려 자유롭게 코드 진행을 만들어 보세요', '');
      renderHistory();
    } else {
      renderSongHead();
      renderProgression(-1);
      paintHints();
      setFeedback(state.playing ? '멜로디에 맞춰 코드를 잡아보세요' : '시작하기를 눌러 따라 연주해 보세요', '');
    }
    updateTransport();
  }

  function updateTransport() {
    dom.playBtn.textContent = state.playing ? '⏸ 일시정지' : state.pausedBeat > 0 ? '▶ 이어서 연주' : '▶ 시작하기';
  }

  let lastBeatIdx = -1;
  let lastChordIdx = -1;

  function frame() {
    requestAnimationFrame(frame);
    if (state.mode !== 'play' || !state.playing || !Audio.ctx || !player.song) return;
    const beat = currentBeat();
    const bi = Math.floor(beat);
    if (bi !== lastBeatIdx) {
      lastBeatIdx = bi;
      renderBeatDots(beat);
    }
    const ci = chordIndexAt(beat);
    if (ci !== lastChordIdx) {
      lastChordIdx = ci;
      renderProgression(ci);
      paintHints();
    }
  }

  /* events */
  dom.playBtn.addEventListener('click', () => {
    if (state.mode !== 'play') setMode('play');
    toggleTransport();
  });

  dom.nextBtn.addEventListener('click', () => nextSong(true));

  document.querySelectorAll('.mode-btn').forEach((b) => {
    b.addEventListener('click', () => setMode(b.dataset.mode));
  });

  dom.melodyBoost.addEventListener('click', () => {
    state.melodyBoost = !state.melodyBoost;
    dom.melodyBoost.classList.toggle('is-on', state.melodyBoost);
    dom.melodyBoost.setAttribute('aria-pressed', state.melodyBoost ? 'true' : 'false');
  });

  dom.reverbBtn.addEventListener('click', () => {
    state.reverb = !state.reverb;
    dom.reverbBtn.classList.toggle('is-on', state.reverb);
    dom.reverbBtn.setAttribute('aria-pressed', state.reverb ? 'true' : 'false');
    Audio.init();
    Audio.setReverb(state.reverb);
  });

  dom.sustainBtn.addEventListener('click', () => {
    state.sustain = !state.sustain;
    dom.sustainBtn.classList.toggle('is-on', state.sustain);
    dom.sustainBtn.setAttribute('aria-pressed', state.sustain ? 'true' : 'false');
    soundChord(state.root, state.quality);
  });

  dom.soundRow.addEventListener('click', (e) => {
    const btn = e.target.closest('.chip[data-sound]');
    if (!btn) return;
    state.sound = btn.dataset.sound;
    Array.from(dom.soundRow.children).forEach((c) => c.classList.toggle('is-on', c === btn));
    soundChord(state.root, state.quality);
  });

  dom.startBtn.addEventListener('click', () => {
    dom.startScreen.classList.remove('is-open');
    if (state.mode !== 'play') setMode('play');
    state.pausedBeat = 0;
    state.judgedSlot = -1;
    startSong();
  });

  dom.shuffleBtn.addEventListener('click', () => {
    selectSong(state.songIndex + 1, false);
    dom.startBtn.textContent = '시작하기';
  });

  dom.closeBtn.addEventListener('click', () => dom.startScreen.classList.remove('is-open'));
  dom.helpBtn.addEventListener('click', () => dom.helpSheet.classList.add('is-open'));
  dom.helpClose.addEventListener('click', () => dom.helpSheet.classList.remove('is-open'));
  dom.helpSheet.addEventListener('click', (e) => {
    if (e.target === dom.helpSheet) dom.helpSheet.classList.remove('is-open');
  });
  dom.startScreen.addEventListener('click', (e) => {
    if (e.target === dom.startScreen) dom.startScreen.classList.remove('is-open');
  });

  /* keyboard */
  const ROOT_KEYS = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '0', '-', '='];
  const QUAL_KEYS = {
    z: 'maj', x: 'm', c: 'm7', v: '7', b: 'M7', n: 'add9', m: 'sus4', ',': 'aug', '.': 'dim',
  };

  window.addEventListener('keydown', (e) => {
    if (e.target && /input|textarea/i.test(e.target.tagName)) return;

    const rootIdx = ROOT_KEYS.indexOf(e.key);
    if (rootIdx >= 0) {
      state.root = CIRCLE[rootIdx];
      rootWheel.setActive(state.root);
      dom.rootCore.textContent = state.root;
      strum();
      e.preventDefault();
      return;
    }

    const q = QUAL_KEYS[e.key.toLowerCase()];
    if (q) {
      state.quality = q;
      qualityWheel.setActive(q);
      strum();
      e.preventDefault();
      return;
    }

    if (e.code === 'Space') {
      e.preventDefault();
      if (dom.startScreen.classList.contains('is-open')) dom.startScreen.classList.remove('is-open');
      toggleTransport();
    } else if (e.key === 'ArrowRight') {
      e.preventDefault();
      nextSong(true);
    } else if (e.key === 'Escape') {
      dom.helpSheet.classList.remove('is-open');
      dom.startScreen.classList.remove('is-open');
    }
  });

  /* init */
  rootWheel.setActive(state.root);
  qualityWheel.setActive(state.quality);
  dom.rootCore.textContent = state.root;
  updateChordDisplay();
  renderSongHead();
  renderSongList();
  buildTimeline(SONGS[state.songIndex]);
  renderProgression(-1);
  renderBeatDots(0);
  updateStats();
  setMode('play');
  requestAnimationFrame(frame);

  /* test / debug hook (read-only) */
  window.__chordWheel = {
    get state() { return { ...state }; },
    audioState: () => (Audio.ctx ? Audio.ctx.state : null),
    voiceCount: () => Audio.voiceCount,
    chordName: () => chordName(state.root, state.quality),
    beat: currentBeat,
    songCount: SONGS.length,
    songs: () => SONGS.map((s) => s.title),
    currentSong: () => SONGS[state.songIndex].title,
    isPlaying: () => state.playing,
  };
})();
