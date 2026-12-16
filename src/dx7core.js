// Six-operator FM voice engine: a JavaScript port of the DX7 emulation in msfa
// (music-synthesizer-for-android, Copyright 2012 Google Inc., Apache License 2.0,
// https://www.apache.org/licenses/LICENSE-2.0; text in licenses/msfa-LICENSE.txt).
// Ported: envelopes, output-level and key scaling, velocity, rate scaling, the 32 algorithms,
// operator feedback, the pitch envelope and the pitch LFO. Not in msfa, so not here: amplitude LFO.
// dx7Main runs in an AudioWorkletGlobalScope (it registers the processor) and in Node (it returns the core).
'use strict';

function dx7Main() {
  const LG_N = 6, NB = 1 << LG_N;
  // The DX7 envelope clock: msfa at 44100 Hz runs 49096 / 44100 times slower than the hardware.
  const HARDWARE_RATE_HZ = 49096;
  const LEVEL_THRESHOLD = 1120 / (1 << 24);
  const levellut = [0, 5, 9, 13, 17, 20, 23, 25, 27, 29, 31, 33, 35, 37, 39, 41, 42, 43, 45, 46];
  const scaleoutlevel = ol => ol >= 20 ? 28 + ol : levellut[ol];
  const velocityData = [0, 70, 86, 97, 106, 114, 121, 126, 132, 138, 142, 148, 152, 156, 160, 163, 166, 170, 173, 174, 178,
    181, 184, 186, 189, 190, 194, 196, 198, 200, 202, 205, 206, 209, 211, 214, 216, 218, 220, 222, 224, 225, 227, 229, 230,
    232, 233, 235, 237, 238, 240, 241, 242, 243, 244, 246, 246, 248, 249, 250, 251, 252, 253, 254];
  const expScaleData = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 11, 14, 16, 19, 23, 27, 33, 39, 47, 56, 66, 80, 94, 110, 126, 142, 158,
    174, 190, 206, 222, 238, 250];
  const coarsemul = [-16777216, 0, 16777216, 26591258, 33554432, 38955489, 43368474, 47099600, 50331648, 53182516, 55732705,
    58039632, 60145690, 62083076, 63876816, 65546747, 67108864, 68576247, 69959732, 71268397, 72509921, 73690858, 74816848,
    75892776, 76922906, 77910978, 78860292, 79773775, 80654032, 81503396, 82323963, 83117622];
  // Operator flags per algorithm, OP6 first: bits 0-1 output bus, bit 2 add, bits 4-5 input bus, 0xc0 self-feedback.
  const ALGORITHMS = [
    [0xc1, 0x11, 0x11, 0x14, 0x01, 0x14], [0x01, 0x11, 0x11, 0x14, 0xc1, 0x14], [0xc1, 0x11, 0x14, 0x01, 0x11, 0x14],
    [0x41, 0x11, 0x94, 0x01, 0x11, 0x14], [0xc1, 0x14, 0x01, 0x14, 0x01, 0x14], [0x41, 0x94, 0x01, 0x14, 0x01, 0x14],
    [0xc1, 0x11, 0x05, 0x14, 0x01, 0x14], [0x01, 0x11, 0xc5, 0x14, 0x01, 0x14], [0x01, 0x11, 0x05, 0x14, 0xc1, 0x14],
    [0x01, 0x05, 0x14, 0xc1, 0x11, 0x14], [0xc1, 0x05, 0x14, 0x01, 0x11, 0x14], [0x01, 0x05, 0x05, 0x14, 0xc1, 0x14],
    [0xc1, 0x05, 0x05, 0x14, 0x01, 0x14], [0xc1, 0x05, 0x11, 0x14, 0x01, 0x14], [0x01, 0x05, 0x11, 0x14, 0xc1, 0x14],
    [0xc1, 0x11, 0x02, 0x25, 0x05, 0x14], [0x01, 0x11, 0x02, 0x25, 0xc5, 0x14], [0x01, 0x11, 0x11, 0xc5, 0x05, 0x14],
    [0xc1, 0x14, 0x14, 0x01, 0x11, 0x14], [0x01, 0x05, 0x14, 0xc1, 0x14, 0x14], [0x01, 0x14, 0x14, 0xc1, 0x14, 0x14],
    [0xc1, 0x14, 0x14, 0x14, 0x01, 0x14], [0xc1, 0x14, 0x14, 0x01, 0x14, 0x04], [0xc1, 0x14, 0x14, 0x14, 0x04, 0x04],
    [0xc1, 0x14, 0x14, 0x04, 0x04, 0x04], [0xc1, 0x05, 0x14, 0x01, 0x14, 0x04], [0x01, 0x05, 0x14, 0xc1, 0x14, 0x04],
    [0x04, 0xc1, 0x11, 0x14, 0x01, 0x14], [0xc1, 0x14, 0x01, 0x14, 0x04, 0x04], [0x04, 0xc1, 0x11, 0x14, 0x04, 0x04],
    [0xc1, 0x14, 0x04, 0x04, 0x04, 0x04], [0xc4, 0x04, 0x04, 0x04, 0x04, 0x04]
  ];
  const pitchmodsenstab = [0, 10, 20, 33, 55, 92, 153, 255];
  const pitchRateTab = [1, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13, 14, 14, 15, 16, 16, 17,
    18, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 30, 31, 33, 34, 36, 37, 38, 39, 41, 42, 44, 46, 47, 49, 51, 53, 54, 56, 58,
    60, 62, 64, 66, 68, 70, 72, 74, 76, 79, 82, 85, 88, 91, 94, 98, 102, 106, 110, 115, 120, 125, 130, 135, 141, 147, 153, 159,
    165, 171, 178, 185, 193, 202, 211, 232, 243, 254, 255];
  const pitchTab = [-128, -116, -104, -95, -85, -76, -68, -61, -56, -52, -49, -46, -43, -41, -39, -37, -35, -33, -32, -31, -30,
    -29, -28, -27, -26, -25, -24, -23, -22, -21, -20, -19, -18, -17, -16, -15, -14, -13, -12, -11, -10, -9, -8, -7, -6, -5, -4,
    -3, -2, -1, 0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30,
    31, 32, 33, 34, 35, 38, 40, 43, 46, 49, 53, 58, 65, 73, 82, 92, 103, 115, 127];
  const TWO_PI = 2 * Math.PI, Q24 = 1 << 24;

  function scaleVelocity(velocity, sensitivity) {
    const v = velocityData[Math.max(0, Math.min(127, velocity)) >> 1] - 239;
    return ((sensitivity * v + 7) >> 3) << 4;
  }
  function scaleRate(midi, sensitivity) { return (sensitivity * Math.min(31, Math.max(0, Math.floor(midi / 3) - 7))) >> 3; }
  function scaleCurve(group, depth, curve) {
    let s = curve === 0 || curve === 3 ? (group * depth * 329) >> 12 : (expScaleData[Math.min(group, expScaleData.length - 1)] * depth * 329) >> 15;
    return curve < 2 ? -s : s;
  }
  function scaleLevel(midi, bp, ld, rd, lc, rc) {
    const off = midi - bp - 17;
    return off >= 0 ? scaleCurve(Math.floor(off / 3), rd, rc) : scaleCurve(Math.floor(-off / 3), ld, lc);
  }
  function oscLogFreq(midi, mode, coarse, fine, detune) {
    if (mode === 0) {
      let lf = 50857777 + (Q24 / 12) * midi + coarsemul[coarse & 31];
      if (fine) lf += Math.floor(24204406.323123 * Math.log(1 + 0.01 * fine) + 0.5);
      return lf + 12606 * (detune - 7);
    }
    return Math.floor(4458616 * ((coarse & 3) * 100 + fine) / 8) + (detune > 7 ? 13457 * (detune - 7) : 0);
  }

  class Env {
    constructor(rates, levels, outlevel, rateScaling, incScale) {
      this.rates = rates; this.levels = levels; this.outlevel = outlevel; this.rateScaling = rateScaling;
      this.incScale = incScale; this.level = 0; this.isKeyDown = true; this.advance(0);
    }
    advance(ix) {
      this.ix = ix;
      if (ix < 4) {
        let actual = ((scaleoutlevel(this.levels[ix]) >> 1) << 6) + this.outlevel - 4256;
        actual = actual < 16 ? 16 : actual;
        this.target = actual * 65536;
        this.isRising = this.target > this.level;
        const q = Math.min(63, ((this.rates[ix] * 41) >> 6) + this.rateScaling);
        this.inc = (4 + (q & 3)) * Math.pow(2, 2 + LG_N + (q >> 2)) * this.incScale;
      }
    }
    sample() {
      if (this.ix < 3 || (this.ix < 4 && !this.isKeyDown)) {
        if (this.isRising) {
          const jump = 1716 * 65536;
          if (this.level < jump) this.level = jump;
          this.level += Math.floor((17 * Q24 - this.level) / Q24) * this.inc;
          if (this.level >= this.target) { this.level = this.target; this.advance(this.ix + 1); }
        } else {
          this.level -= this.inc;
          if (this.level <= this.target) { this.level = this.target; this.advance(this.ix + 1); }
        }
      }
      return this.level;
    }
    keyUp() { if (this.isKeyDown) { this.isKeyDown = false; this.advance(3); } }
  }

  class PitchEnv {
    constructor(rates, levels, sampleRate) {
      this.unit = NB * Q24 / (21.3 * sampleRate) + 0.5;
      this.rates = rates; this.levels = levels; this.level = pitchTab[levels[3]] * 524288; this.isKeyDown = true; this.advance(0);
    }
    advance(ix) {
      this.ix = ix;
      if (ix < 4) {
        this.target = pitchTab[this.levels[ix]] * 524288;
        this.isRising = this.target > this.level;
        this.inc = pitchRateTab[this.rates[ix]] * this.unit;
      }
    }
    sample() {
      if (this.ix < 3 || (this.ix < 4 && !this.isKeyDown)) {
        if (this.isRising) { this.level += this.inc; if (this.level >= this.target) { this.level = this.target; this.advance(this.ix + 1); } }
        else { this.level -= this.inc; if (this.level <= this.target) { this.level = this.target; this.advance(this.ix + 1); } }
      }
      return this.level;
    }
    keyUp() { if (this.isKeyDown) { this.isKeyDown = false; this.advance(3); } }
  }

  class Lfo {
    constructor(p, sampleRate) {
      this.unit = Math.floor(NB * 25190424 / sampleRate + 0.5);
      const rate = p[137];
      let sr = rate === 0 ? 1 : (165 * rate) >> 6;
      sr *= sr < 160 ? 11 : 11 + ((sr - 160) >> 4);
      this.delta = (this.unit * sr) >>> 0;
      let a = 99 - p[138];
      if (a === 99) { this.delayInc = 0xffffffff; this.delayInc2 = 0xffffffff; }
      else {
        a = (16 + (a & 15)) << (1 + (a >> 4));
        this.delayInc = (this.unit * a) >>> 0;
        a &= 0xff80; a = Math.max(0x80, a);
        this.delayInc2 = (this.unit * a) >>> 0;
      }
      this.wave = p[142]; this.sync = p[141] !== 0; this.phase = 0; this.delayState = 0; this.rand = 0;
    }
    keyDown() { if (this.sync) this.phase = 0x7fffffff; this.delayState = 0; }
    sample() {
      this.phase = (this.phase + this.delta) >>> 0;
      const ph = this.phase;
      switch (this.wave) {
        case 0: { let x = ph >>> 7; if (ph >>> 31) x = ~x; return x & 0xffffff; }
        case 1: return ((~ph ^ 0x80000000) >>> 0) >>> 8;
        case 2: return ((ph ^ 0x80000000) >>> 0) >>> 8;
        case 3: return ((~ph) >>> 7) & Q24;
        case 4: return (1 << 23) + Math.floor(Math.sin(TWO_PI * (ph >>> 8) / Q24) * Q24 / 2);
        case 5: if (ph < this.delta) this.rand = (this.rand * 179 + 17) & 0xff; return ((this.rand ^ 0x80) + 1) << 16;
      }
      return 1 << 23;
    }
    delay() {
      const delta = this.delayState < 0x80000000 ? this.delayInc : this.delayInc2;
      const d = (this.delayState + delta) >>> 0;
      if (d < this.delayInc) return Q24;
      this.delayState = d;
      return d < 0x80000000 ? 0 : (d >>> 7) & 0xffffff;
    }
  }

  // One note of one voice. p: the first 145 VCED bytes. Renders blocks of 64 samples; out is mono float.
  class Note {
    constructor(p, midi, velocity, sampleRate, amp) {
      const incScale = HARDWARE_RATE_HZ / sampleRate;
      this.env = []; this.basePitch = []; this.phase = new Float64Array(6); this.gain = new Float64Array(6); this.amp = amp;
      for (let op = 0; op < 6; op++) {
        const o = op * 21;
        let ol = scaleoutlevel(p[o + 16]) + scaleLevel(midi, p[o + 8], p[o + 9], p[o + 10], p[o + 11], p[o + 12]);
        ol = Math.min(127, ol) << 5;
        ol = Math.max(0, ol + scaleVelocity(velocity, p[o + 15]));
        this.env.push(new Env([p[o], p[o + 1], p[o + 2], p[o + 3]], [p[o + 4], p[o + 5], p[o + 6], p[o + 7]], ol, scaleRate(midi, p[o + 13]), incScale));
        this.basePitch.push(oscLogFreq(midi, p[o + 17], p[o + 18], p[o + 19], p[o + 20]));
      }
      this.pitchEnv = new PitchEnv([p[126], p[127], p[128], p[129]], [p[130], p[131], p[132], p[133]], sampleRate);
      this.alg = ALGORITHMS[p[134]];
      this.fbShift = p[135] !== 0 ? 8 - p[135] : 16;
      this.pmDepth = (p[139] * 165) >> 6;
      this.pmSens = pitchmodsenstab[p[143] & 7];
      this.sampleRate = sampleRate;
      this.fb = [0, 0];
      this.bus = [new Float64Array(NB), new Float64Array(NB)];
      this.block = new Float32Array(NB); this.pos = NB;
      this.released = false; this.done = false;
    }
    keyUp() { this.released = true; this.env.forEach(e => e.keyUp()); this.pitchEnv.keyUp(); }
    computeBlock(lfoValue, lfoDelay) {
      const out = this.block, sr = this.sampleRate;
      let pitchMod = this.pitchEnv.sample();
      pitchMod += Math.floor(this.pmDepth * lfoDelay * this.pmSens * (lfoValue - (1 << 23)) / 549755813888);
      const has = [true, false, false];
      out.fill(0);
      let carrierGain = 0;
      for (let op = 0; op < 6; op++) {
        const flags = this.alg[op], g1 = this.gain[op], g2 = Math.pow(2, this.env[op].sample() / Q24 - 14);
        this.gain[op] = g2;
        const freq = Math.pow(2, (this.basePitch[op] + pitchMod) / Q24) / sr;
        const inbus = (flags >> 4) & 3, outbus = flags & 3;
        if (outbus === 0) carrierGain = Math.max(carrierGain, g2);
        let add = (flags & 4) !== 0;
        const dst = outbus === 0 ? out : this.bus[outbus - 1];
        if (g1 >= LEVEL_THRESHOLD || g2 >= LEVEL_THRESHOLD) {
          if (!has[outbus]) add = false;
          const dg = (g2 - g1) / NB;
          let gain = g1, ph = this.phase[op];
          if (inbus === 0 || !has[inbus]) {
            if ((flags & 0xc0) === 0xc0 && this.fbShift < 16) {
              const div = Math.pow(2, this.fbShift + 1);
              let y0 = this.fb[0], y = this.fb[1];
              for (let i = 0; i < NB; i++) {
                gain += dg;
                const s = (y0 + y) / div;
                y0 = y; y = Math.sin(TWO_PI * (ph + s)) * gain;
                dst[i] = add ? dst[i] + y : y; ph += freq;
              }
              this.fb[0] = y0; this.fb[1] = y;
            } else {
              for (let i = 0; i < NB; i++) { gain += dg; const y = Math.sin(TWO_PI * ph) * gain; dst[i] = add ? dst[i] + y : y; ph += freq; }
            }
          } else {
            const src = this.bus[inbus - 1];
            for (let i = 0; i < NB; i++) { gain += dg; const y = Math.sin(TWO_PI * (ph + src[i])) * gain; dst[i] = add ? dst[i] + y : y; ph += freq; }
          }
          has[outbus] = true;
        } else if (!add) has[outbus] = false;
        this.phase[op] = (this.phase[op] + freq * NB) % 1;
      }
      // msfa output scale: a 16-bit sample is the bus value shifted right by 13 bits.
      const k = this.amp / 16;
      for (let i = 0; i < NB; i++) out[i] *= k;
      if (this.released && carrierGain < 1e-4) this.done = true;
    }
  }

  // Polyphonic player: notes start on their exact frame; key-up acts at the next 64-sample block.
  class Player {
    constructor(patches, sampleRate, maxNotes) {
      this.patches = patches; this.sampleRate = sampleRate; this.maxNotes = maxNotes || 24;
      this.pending = []; this.active = []; this.lfo = {}; this.keyShift = {};
    }
    lfoFor(patchKey) {
      if (!this.lfo[patchKey]) this.lfo[patchKey] = { lfo: new Lfo(this.patches[patchKey], this.sampleRate), value: 1 << 23, delay: 0 };
      return this.lfo[patchKey];
    }
    schedule(ev) { this.pending.push(ev); this.pending.sort((a, b) => a.onFrame - b.onFrame); }
    render(out, frame0) {
      const n = out.length;
      while (this.pending.length && this.pending[0].onFrame < frame0 + n) {
        const ev = this.pending.shift(), p = this.patches[ev.patch];
        if (!p) continue;
        const L = this.lfoFor(ev.patch); L.lfo.keyDown();
        if (!(ev.patch in this.keyShift)) this.keyShift[ev.patch] = keyOffset(p);
        const note = new Note(p, ev.midi + this.keyShift[ev.patch], ev.velocity, this.sampleRate, ev.amp);
        note.patch = ev.patch; note.startFrame = Math.max(frame0, ev.onFrame); note.offFrame = ev.offFrame; note.frame = note.startFrame;
        if (this.active.length >= this.maxNotes) this.active.shift();
        this.active.push(note);
      }
      for (const note of this.active) {
        let i = Math.max(0, note.startFrame - frame0);
        while (i < n && !note.done) {
          if (note.pos >= NB) {
            if (!note.released && note.frame >= note.offFrame) note.keyUp();
            const L = this.lfo[note.patch];
            L.value = L.lfo.sample(); L.delay = L.lfo.delay();
            note.computeBlock(L.value, L.delay); note.pos = 0;
          }
          const c = Math.min(n - i, NB - note.pos);
          for (let j = 0; j < c; j++) out[i + j] += note.block[note.pos + j];
          note.pos += c; i += c; note.frame += c;
        }
      }
      this.active = this.active.filter(x => !x.done);
    }
  }

  // Key that makes the lowest carrier sound at the requested pitch (a carrier at ratio 0.5 sounds an octave low).
  function keyOffset(p) {
    const alg = ALGORITHMS[p[134]];
    let low = Infinity;
    for (let op = 0; op < 6; op++) if ((alg[op] & 3) === 0 && p[op * 21 + 17] === 0) low = Math.min(low, p[op * 21 + 18] === 0 ? 0.5 : p[op * 21 + 18]);
    const oct = Math.log2(low);
    return Number.isFinite(oct) && Math.abs(oct - Math.round(oct)) < 1e-9 ? -12 * Math.round(oct) : 0;
  }

  const hexToBytes = h => { const a = new Uint8Array(h.length / 2); for (let i = 0; i < a.length; i++) a[i] = parseInt(h.substr(2 * i, 2), 16); return a; };
  const core = { Note, Player, hexToBytes, keyOffset, NB };

  if (typeof registerProcessor === 'function') {
    class Dx7Processor extends AudioWorkletProcessor {
      constructor(options) {
        super();
        const pat = {};
        for (const [k, h] of Object.entries(options.processorOptions.patches)) pat[k] = hexToBytes(h);
        this.player = new Player(pat, sampleRate, 24);
        this.port.onmessage = e => {
          const m = e.data;
          if (m.type === 'note') this.player.schedule({
            patch: m.patch, midi: m.midi, velocity: m.velocity, amp: m.amp,
            onFrame: Math.round(m.on * sampleRate), offFrame: Math.round(m.off * sampleRate)
          });
          else if (m.type === 'stop') { this.player.pending = []; this.player.active = []; }
        };
      }
      process(inputs, outputs) {
        const out = outputs[0][0];
        if (out) this.player.render(out, currentFrame);
        return true;
      }
    }
    registerProcessor('dx7-player', Dx7Processor);
  }
  return core;
}

// Factory voices of the DX7 ROM1A cartridge (Yamaha 1983): the first 145 bytes of each 155-byte VCED voice.
const DX7_PATCHES = {
    BRASS1: '31631c4462625b00273632010104000252000100074d24294763626200270000030300000262000100084d24294763626200270000030300000263000100074d4c524763626200270000030300000263000100053e331d47525f60001b00070301000000560000000e484c63476358600027000e0303000000620000000e545f5f3c323232321507012500050000040318',
    STRINGS1: '35131436635c5600000000000002000235000e000735131436565c56000000000000020002540003000760131436635c560000000000000200024d000100072c2d143663555200380061000000000756000100074b471131525c3e00360000000001000053000100072d18142963554600000000000002000363000100075e435f3c323232320107011e00080000000218',
    GUITAR1: '6339634b63000000273514000000030639000c00075157164b635c000000000f000004000763000300075157164b635c000000000e000004000459000300074e57164b635c0000220900000003000763000100075b19273c6356000000004100000200075d000300074a551b46635f0000000000000004000563000100074b504b3c323232320707002300010300040318',
    SYNLEAD1: '63463c006363610020001500000300002f001100076363610063413c0020000000000100002b00030005635c1c3c635a000030003c00000600004700020009635700005d5a000020001500000300005200010007635f0000636059002000000000030000470001000663000c46635f5f00200000000001000063000100080000000032323232110700252a006300040424',
    BASS1: '5e3818375d1c0000000000000001000755000900076300000063000000344b0000000700033e000000075a2a07375a1e000000000000000500055d000500075860201e4f410000000000000006000363000000076314000063000000290000000007000050000000075f3e113a635f200024390e030007000063000000075e435f3c323232320f0701230000000000030c',
    BASS2: '19321837606100000000000000030007570000000863330000634a000022002000000400024b0001010750271c355d390000000000000003000263000000074919201e614e00000000000000030003440001000e1c252a3263000000290023000001000250000003074b25123f63460000300020000003000263000001075e435f3c323232321007001f2100000004020c',
    EORGAN1: '6336165a6300000000000000000000005e000300076350165a6363630000000000000000005e000100096350165a6363630000000000000000005e0000000c635036526363630000000000000000005e0001320b6314165a6363610000000a00000000005e000101016350165a6363630000000000000000005e000000054b504b3c323232321f00012300000000000418',
    HARPSICH1: '5f48476363615b62400037000001000057000600075f1c1b2f635a0000310000000003000353000400065f48476363615b6240002e000001000063000300075f1c1b2f635a0000310000000003000255000100065f48476363615b62310000000001000063000000075f1c1b2f635a00003100000000030002590004000700000000323232320401012300000000000218',
    CLAV1: '625700005756000020001500000300074e000800075f5f000063605900200000000003000663000000055f5c1c3c635a0000200000000003000263000200076257000057560000200015000003000147000432075f5f000063605900200000000003000163000000065f5c1c3c635a00002000000000030003630000000800000000323232320205011e00000000040218',
    VIBE1: '6330633263200000270c0c000305000739000e000750551832635a2a000900000101030005630001000e50551832635a00000900000101030001630001000050552b32634a0000270c0c0003040004480003000750551832635a000027040c00030200016300010007631c633263190000270c0c0003020007320004000763624b3c323232321605011a00000001000218',
    MARIMBA: '003f37004e4e000029000000000000026300040d07634b00085230000036002e00000000025d00003207634b00525230000036002e000000000255000500075f213129635c000000000000000300016300000007634800005230000036002e000000000260000300075f283137635c000000000000000300005f000000075e435f3c323232320600012300000001000318',
    KOTO: '5235253063510000000005000006000151000300075b251d1d635a0000000005000006000153000400075a1c1127634c00000a0011000106000152000100075e401e21635c00000000000000050003630001000763441c306353000000000a000006000063000400075e3e3a22635c000000000000000600035a0001000755634b00313232320107011e28110f01040218',
    FLUTE1: '6340623d634334002e00000003000002530001350b4126003d6300000035002b000000000038000200073d19193c636361003c0a0a0000030000000002000735264b3d582c18002e000003000001004c0001000463613e3663635a0000000000000400024b0001000b3d4346415d596200290000000000000262000100055e435f3c323232320f05001e17080d00000118',
    STEELDRUM: '63311c0c5b52000000000000000300003101023c07632826005b52000000000000000300004000042107632c32155b5200000000000000030001580002000e631e232a635c00000000000000030003630001000763131409635700003900470200020002400001460763282126635c00000000000000040000630001000732323232323232320e050119000a6300040218',
};
// Level factor per voice: gives the maximum 50 ms RMS of E.PIANO 1 at peak 1 (measured offline, midi 60; basses at midi 40).
const DX7_LEVEL = { BRASS1: 2.672, STRINGS1: 6.246, GUITAR1: 7.254, SYNLEAD1: 4.909, BASS1: 8.834, BASS2: 5.571,
  EORGAN1: 3.28, HARPSICH1: 9.942, CLAV1: 7.841, VIBE1: 3.622, MARIMBA: 3.866, KOTO: 9.336, FLUTE1: 5.162,
  STEELDRUM: 3.496 };

// Key velocity per voice (100 when not listed). GUITAR1 at 90 puts its attack centroid at midi 60 at 1311 Hz, near the
// 1321 Hz of E.PIANO 1 at 100 (GUITAR1 at 100: 1982 Hz). Its DX7_LEVEL is measured at this velocity.
const DX7_VELOCITY = { GUITAR1: 90 };

if (typeof module !== 'undefined') module.exports = Object.assign(dx7Main(), { DX7_PATCHES, DX7_LEVEL, DX7_VELOCITY });
