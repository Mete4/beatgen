// Sound engine: every instrument is built from native Web Audio nodes. No samples, no libraries.
// createAudio(ac, opts) works with a live AudioContext or with an OfflineAudioContext.
// opts.isMusicRender: an offline context that renders only the music side for the live engine (no meter).
// opts.usesDx7: false skips the DX7 AudioWorklet (default true).
'use strict';

// Noise tables and reverb impulses do not change, so every context with the same sample rate shares one copy
// (an AudioBuffer can play in any context). Building them once keeps each render part quick to set up.
const SHARED_BUFFERS = new Map();
function sharedBuffer(key, make) {
  if (!SHARED_BUFFERS.has(key)) SHARED_BUFFERS.set(key, make());
  return SHARED_BUFFERS.get(key);
}

function createAudio(ac, opts) {
  const isMusicRender = !!(opts && opts.isMusicRender);
  const N = { bus: [], tap: [], mute: [] };
  const A = { ac, N, G: null, energy: 0.7, grit: 0.55, stepDur: 0.12, slotGain: Array(10).fill(1), space: 1 };
  const { mtof } = LOGIC;

  // ---------- Node builders ----------
  // Every scheduled time is at least 1 ms after the context clock, so no event lands in the past.
  const safeTime = when => Math.max(ac.currentTime + 0.001, when);
  const setAt = (param, value, when) => param.setValueAtTime(value, when);
  const rampLinear = (param, value, when) => param.linearRampToValueAtTime(value, when);
  // An exponential ramp cannot reach 0, so the target has a floor of 0.0001.
  const rampExponential = (param, value, when) => param.exponentialRampToValueAtTime(Math.max(0.0001, value), when);
  const dbToGain = db => Math.pow(10, db / 20);

  function makeGain(level) {
    const amp = ac.createGain();
    amp.gain.value = level;
    return amp;
  }
  function makeFilter(type, cutoffHz, resonance) {
    const filter = ac.createBiquadFilter();
    filter.type = type;
    filter.frequency.value = cutoffHz;
    if (resonance != null) filter.Q.value = Math.min(18, resonance);
    return filter;
  }
  function makeOscillator(wave, hz) {
    const source = ac.createOscillator();
    if (wave) source.type = wave;
    if (hz) source.frequency.value = hz;
    return source;
  }
  // Contexts without a stereo panner get a plain gain stage that passes the signal at the center.
  function makePanner(position) {
    const panner = ac.createStereoPanner ? ac.createStereoPanner() : ac.createGain();
    if (panner.pan) panner.pan.value = position;
    return panner;
  }
  // Connects each node to the node after it; returns the last node.
  function connectInSeries(...nodes) {
    return nodes.reduce((from, to) => { from.connect(to); return to; });
  }
  // threshold and knee in dB, attack and release in seconds.
  function makeCompressor(threshold, knee, ratio, attack, release) {
    const limiter = ac.createDynamicsCompressor();
    const settings = { threshold, knee, ratio, attack, release };
    for (const name in settings) limiter[name].value = settings[name];
    return limiter;
  }
  // Linkwitz-Riley 4th order: two Butterworth stages in series, so the low and high bands sum to a flat response.
  function makeLinkwitzRiley(type, cutoffHz) {
    const first = makeFilter(type, cutoffHz, 0.7071), second = makeFilter(type, cutoffHz, 0.7071);
    first.connect(second);
    return { input: first, output: second };
  }
  // Waveshaper table of tanh(drive * x + bias) over x in [-1, 1], shifted so 0 maps to 0 and scaled to a peak of 1.
  function tanhCurve(drive, bias) {
    const size = 2048, shift = bias || 0, center = Math.tanh(shift);
    const top = Math.tanh(drive + shift), bottom = Math.tanh(-drive + shift);
    const scale = Math.max(Math.abs(top - center), Math.abs(bottom - center)) || 1;
    const table = new Float32Array(size);
    table.forEach((_, index) => { table[index] = (Math.tanh(drive * (index / (size - 1) * 2 - 1) + shift) - center) / scale; });
    return table;
  }
  function makeAnalyser(fftSize, smoothing) {
    const analyser = ac.createAnalyser();
    Object.assign(analyser, { fftSize, smoothingTimeConstant: smoothing });
    return analyser;
  }
  function makeShaper(curve, oversample) {
    const shaper = ac.createWaveShaper();
    shaper.curve = curve;
    if (oversample) shaper.oversample = oversample;
    return shaper;
  }
  function startAndStop(sources, startTime, stopTime) {
    sources.forEach(source => { source.start(startTime); source.stop(stopTime); });
  }
  // A send at level 0 or below makes no node.
  // Each thread enters the shared reverb and delays through its own gain, which follows the thread's mute gain,
  // so a muted thread also loses its effect tail. sendSlot is the thread of the running trigger (-1: none).
  const sendEntries = Array.from({ length: 10 }, () => new Map());
  let sendSlot = -1;
  function sendEntry(slot, to) {
    let entry = sendEntries[slot].get(to);
    if (!entry) { entry = makeGain(A.slotGain[slot]); entry.connect(to); sendEntries[slot].set(to, entry); }
    return entry;
  }
  function addSend(from, to, level) {
    if (level > 0) connectInSeries(from, makeGain(level), sendSlot >= 0 ? sendEntry(sendSlot, to) : to);
  }

  // ---------- Noise sources ----------
  const fs = ac.sampleRate;
  // Uniform noise in [-1, 1) times envelope(position), where position runs from 0 to 1 over the buffer.
  // addToChannel(samples) runs on each channel directly after its noise, before the next channel gets its noise.
  function makeNoiseBuffer(seconds, channelCount, envelope, addToChannel) {
    const frames = Math.floor(fs * seconds), buffer = ac.createBuffer(channelCount, frames, fs);
    for (let channel = 0; channel < channelCount; channel++) {
      const samples = buffer.getChannelData(channel);
      for (let frame = 0; frame < frames; frame++) samples[frame] = (Math.random() * 2 - 1) * envelope(frame / frames);
      if (addToChannel) addToChannel(samples, frames);
    }
    return buffer;
  }
  const white = sharedBuffer('white:' + fs, () => makeNoiseBuffer(2, 1, () => 1));
  // 15-bit LFSR noise like a game-console noise chip. Short mode (tap 6) repeats every 93 states: a metallic tone.
  function lfsrBuffer(short, hold) {
    const b = ac.createBuffer(1, Math.floor(fs * 2), fs), d = b.getChannelData(0);
    let reg = 1, v = 1;
    for (let i = 0; i < d.length; i++) {
      if (i % hold === 0) {
        const fb = (reg & 1) ^ ((reg >> (short ? 6 : 1)) & 1);
        reg = (reg >> 1) | (fb << 14);
        v = (reg & 1) ? 1 : -1;
      }
      d[i] = v * 0.8;
    }
    return b;
  }
  const lfsrLong = sharedBuffer('lfsrLong:' + fs, () => lfsrBuffer(false, 2)), lfsrShort = sharedBuffer('lfsrShort:' + fs, () => lfsrBuffer(true, 3));
  // Looped noise (white by default) that starts at a random point in its first 1.4 s.
  function playNoise(when, seconds, buffer) {
    const source = ac.createBufferSource();
    source.buffer = buffer || white;
    source.loop = true;
    source.start(when, Math.random() * 1.4);
    source.stop(when + seconds);
    return source;
  }

  // ---------- Wavetables ----------
  function makeWave(fn, n) {
    const re = new Float32Array(n + 1), im = new Float32Array(n + 1);
    for (let k = 1; k <= n; k++) im[k] = fn(k);
    return ac.createPeriodicWave(re, im);
  }
  const M1_WAVE = makeWave(k => Math.pow(k, -1.15), 12);
  const pulseWave = duty => makeWave(k => (2 / (k * Math.PI)) * Math.sin(k * Math.PI * duty), 48);
  const PULSE25 = pulseWave(0.25), PULSE125 = pulseWave(0.125), PULSE50 = pulseWave(0.5);

  // ---------- Karplus-Strong string ----------
  const karplusStrongCache = new Map();
  function karplusStrongBuffer(midi, rho, bright) {
    const key = midi + ':' + rho + ':' + bright;
    if (karplusStrongCache.has(key)) return karplusStrongCache.get(key);
    const f0 = mtof(midi), L = Math.floor(1.1 * fs);
    const P = Math.max(2, Math.round(fs / f0 - 0.5));
    const buf = ac.createBuffer(1, L, fs), y = buf.getChannelData(0);
    let prev = 0, average = 0;
    for (let i = 0; i < P && i < L; i++) { prev += bright * ((Math.random() * 2 - 1) - prev); y[i] = prev; average += prev; }
    average /= P; for (let i = 0; i < P && i < L; i++) y[i] -= average;
    for (let n = P; n < L; n++) y[n] = rho * 0.5 * (y[n - P] + (n - P - 1 >= 0 ? y[n - P - 1] : 0));
    let pk = 0; for (let i = 0; i < L; i++) pk = Math.max(pk, Math.abs(y[i]));
    if (pk > 0) for (let i = 0; i < L; i++) y[i] *= 0.9 / pk;
    karplusStrongCache.set(key, buf);
    return buf;
  }

  // ---------- Master chain ----------
  N.song = makeGain(1);
  // Tape wow for the lofi texture: a 0.5 Hz modulated delay. 0.3 ms depth gives a peak pitch change of about 0.1%.
  // Rate and depth are chosen defaults. Other genres get a fixed 4 ms delay with no wow.
  N.wowIn = makeGain(1); N.wow = ac.createDelay(0.05); N.wow.delayTime.value = 0.004;
  N.wowDepth = makeGain(0); N.wowLfo = makeOscillator('sine', 0.5); connectInSeries(N.wowLfo, N.wowDepth, N.wow.delayTime); N.wowLfo.start();
  connectInSeries(N.wowIn, N.wow, N.song);
  N.pre = makeGain(0.84);
  // DJ stage between the song and the master: brake, isolator kills, one-knob filter, echo-out.
  // Isolator kills: a 12 dB/oct high-pass at 220 Hz for LO and a 12 dB/oct low-pass at 2.4 kHz for HI
  // (Allen & Heath Xone:92 Mk2: full kill of HI and LO, 220 Hz and 2.4 kHz turning points, 12 dB/oct at full cut).
  // Live stage: the Brake and Loop Roll buttons act here on the live clock, before the planned DJ moves, so they
  // do not cancel planned automation that the render-ahead has already put on the timeline.
  const LIVE = { dry: makeGain(1), brakeIn: makeGain(0), brakeDelay: ac.createDelay(4), out: makeGain(1),
    rollIn: makeGain(0), roll: ac.createDelay(4), rollFb: makeGain(0), rollOut: makeGain(0) };
  connectInSeries(N.song, LIVE.dry, LIVE.out); connectInSeries(N.song, LIVE.brakeDelay, LIVE.brakeIn, LIVE.out);
  connectInSeries(N.song, LIVE.rollIn, LIVE.roll, LIVE.rollOut, LIVE.out); connectInSeries(LIVE.roll, LIVE.rollFb, LIVE.roll);
  N.liveDj = LIVE;
  const DJ = { brakeIn: makeGain(0), dry: makeGain(1), loDry: makeGain(1), loCut: makeGain(0), hiDry: makeGain(1), hiCut: makeGain(0) };
  DJ.brakeDelay = ac.createDelay(4);
  LIVE.out.connect(DJ.dry); connectInSeries(LIVE.out, DJ.brakeDelay, DJ.brakeIn);
  const isoIn = makeGain(1), hiIn = makeGain(1), filtIn = makeGain(1);
  DJ.dry.connect(isoIn); DJ.brakeIn.connect(isoIn);
  isoIn.connect(DJ.loDry); connectInSeries(isoIn, makeFilter('highpass', 220, 0.7071), DJ.loCut);
  DJ.loDry.connect(hiIn); DJ.loCut.connect(hiIn);
  hiIn.connect(DJ.hiDry); connectInSeries(hiIn, makeFilter('lowpass', 2400, 0.7071), DJ.hiCut);
  DJ.hiDry.connect(filtIn); DJ.hiCut.connect(filtIn);
  DJ.hp = makeFilter('highpass', 20, 0.9); DJ.lp = makeFilter('lowpass', 20000, 0.9);
  // Three-band EQ: -26 dB to +6 dB per band (Pioneer DJM-A9 and DJM-900NXS2 manuals); low shelf at 220 Hz,
  // mid bell at 1.8 kHz, high shelf at 2.4 kHz (Allen & Heath Xone:92 Mk2, music channel EQ). The bell Q is a chosen default.
  DJ.eq = { low: makeFilter('lowshelf', 220, 0.7), mid: makeFilter('peaking', 1800, 0.7), high: makeFilter('highshelf', 2400, 0.7) };
  Object.values(DJ.eq).forEach(f => { f.gain.value = 0; });
  connectInSeries(filtIn, DJ.eq.low, DJ.eq.mid, DJ.eq.high, DJ.hp, DJ.lp, N.pre);
  // Echo-out: a beat-synced echo with 50 % feedback, a low cut at 430 Hz and a high cut at 6.6 kHz
  // (Attack, transition FX), fed only while a throw is open.
  DJ.echoIn = makeGain(0); DJ.echo = ac.createDelay(4); DJ.echoFb = makeGain(0.5); DJ.echoOut = makeGain(0.8);
  LIVE.out.connect(DJ.echoIn); connectInSeries(DJ.echoIn, DJ.echo, makeFilter('highpass', 430, 0.7), makeFilter('lowpass', 6600, 0.7), DJ.echoOut, N.pre);
  connectInSeries(DJ.echo, DJ.echoFb, DJ.echo);
  // Loop roll: the music at the press is recorded into a delay line and repeats with a feedback gain of 1
  // (Pioneer DJM-900NXS2 manual, Beat FX ROLL).
  DJ.rollIn = makeGain(0); DJ.roll = ac.createDelay(4); DJ.rollFb = makeGain(0); DJ.rollOut = makeGain(0);
  LIVE.out.connect(DJ.rollIn); connectInSeries(DJ.rollIn, DJ.roll, DJ.rollOut, isoIn);
  connectInSeries(DJ.roll, DJ.rollFb, DJ.roll);
  N.dj = DJ;
  const rumble = makeFilter('highpass', 26, 0.707);
  N.pre.connect(rumble);
  const low = makeLinkwitzRiley('lowpass', 180);
  const midA = makeLinkwitzRiley('highpass', 180), midB = makeLinkwitzRiley('lowpass', 3800);
  const high = makeLinkwitzRiley('highpass', 3800);
  N.lowGain = makeGain(1); N.midGain = makeGain(1); N.highGain = makeGain(1);
  rumble.connect(low.input); connectInSeries(low.output, makeCompressor(-18, 6, 4, 0.008, 0.14), N.lowGain);
  rumble.connect(midA.input); midA.output.connect(midB.input); connectInSeries(midB.output, makeCompressor(-16, 10, 2.5, 0.015, 0.18), N.midGain);
  rumble.connect(high.input); connectInSeries(high.output, makeCompressor(-17, 8, 3, 0.004, 0.09), N.highGain);
  N.sum = makeGain(0.92);
  N.lowGain.connect(N.sum); N.midGain.connect(N.sum); N.highGain.connect(N.sum);
  N.exciterGain = makeGain(0.06);
  connectInSeries(rumble, makeFilter('highpass', 4500, 0.707), makeShaper(tanhCurve(3.5)), makeFilter('highpass', 4500, 0.707), N.exciterGain, N.sum);
  N.clip = makeShaper(tanhCurve(1.4), '2x');
  // Release 100 ms: the low end of the mastering limiter range, 100-400 ms (Peak-Studios).
  N.limit = makeCompressor(-1.5, 0, 20, 0.001, 0.1);
  N.masterAnalyser = makeAnalyser(2048, 0.78);
  // DynamicsCompressorNode adds automatic makeup gain (about +8 dB per band here), so the trim sets the level into the clip.
  N.trim = makeGain(0.5);
  // ?mute in the page address renders everything but sends silence to the speakers (for tests).
  const isMuted = typeof location !== 'undefined' && new URLSearchParams(location.search).has('mute');
  N.speaker = makeGain(isMuted ? 0 : 1);
  // Genre band trim: a 6-band split at the edges of the reference analysis bands (60, 150, 400, 1500, 5000 Hz).
  // Genres without a trim take the direct path, and the split gets no input, so its filters stop processing.
  N.bandDirect = makeGain(1); N.bandPath = makeGain(0); N.bandGains = []; N.bandIn = makeGain(1);
  connectInSeries(N.sum, N.bandDirect, N.trim); N.bandPath.connect(N.trim);
  const bandSplit = { isConnected: false, timer: 0 };
  let rest = N.bandIn;
  [60, 150, 400, 1500, 5000].forEach(fc => {
    const lo = makeLinkwitzRiley('lowpass', fc), hi = makeLinkwitzRiley('highpass', fc), g = makeGain(1);
    rest.connect(lo.input); rest.connect(hi.input);
    connectInSeries(lo.output, g, N.bandPath); N.bandGains.push(g);
    rest = hi.output;
  });
  { const g = makeGain(1); connectInSeries(rest, g, N.bandPath); N.bandGains.push(g); }
  // Song level: the automatic trim of the leveler, before the clipper.
  N.level = makeGain(1);
  connectInSeries(N.trim, N.level, N.clip, N.limit, N.masterAnalyser, N.speaker, ac.destination);

  // Music side sums: N.drum takes the drums direct, N.duck takes the sidechained music. N.drumHighpass and N.musicLowpass feed them.
  N.drum = makeGain(1); N.duck = makeGain(1);
  [N.drum, N.duck].forEach(sum => sum.connect(N.wowIn));
  N.drumHighpass = makeFilter('highpass', 30, 0.7); N.musicLowpass = makeFilter('lowpass', 18000, 0.85);
  N.drumHighpass.connect(N.drum); N.musicLowpass.connect(N.duck);

  // Ten thread buses, each with a mute stage and a tap analyser. Every thread except the kick (0) and the bass (5)
  // has a high-pass, at 20 Hz unless the genre sets a cutoff.
  N.busHP = [];
  const sumOfThread = slot => slot === 5 ? N.duck : slot >= 6 ? N.musicLowpass : N.drumHighpass;
  for (let slot = 0; slot < 10; slot++) {
    N.bus[slot] = makeGain(1); N.mute[slot] = makeGain(1);
    if (slot !== 0 && slot !== 5) N.busHP[slot] = makeFilter('highpass', 20, 0.7071);
    connectInSeries(...[N.bus[slot], N.busHP[slot], N.mute[slot]].filter(Boolean), sumOfThread(slot));
    N.tap[slot] = makeAnalyser(2048, 0);
    N.bus[slot].connect(N.tap[slot]);
  }
  // High shelf on the kick: 0 dB unless the genre asks for a softer top.
  N.kickShelf = makeFilter('highshelf', 2000, 0.7); N.kickShelf.gain.value = 0; N.kickShelf.connect(N.bus[0]);
  N.kickSh = makeShaper(tanhCurve(2.2)); N.kickSh.connect(N.kickShelf);
  N.counterIn = makePanner(-0.2); N.counterIn.connect(N.bus[9]);
  N.bassSh = makeShaper(tanhCurve(1.9)); N.bassSh.connect(N.bus[5]);
  N.hookLP = makeFilter('lowpass', 20000, 0.7); N.hookLP.connect(N.bus[7]);
  N.harmIn = makeGain(1); N.harmSweep = makeFilter('lowpass', 20000, 0.7); connectInSeries(N.harmIn, N.harmSweep, N.bus[6]);
  // Stereo autopanner for the FM keys: a 4.5 Hz LFO moves the pan.
  N.autopan = makePanner(0); N.autopan.connect(N.bus[6]);
  if (N.autopan.pan) {
    const lfo = makeOscillator('sine', 4.5); N.autopanDepth = makeGain(0); N.autopanLfo = lfo;
    connectInSeries(lfo, N.autopanDepth, N.autopan.pan); lfo.start();
  }

  // Stereo impulse responses: independent noise per channel under a decay envelope.
  N.rev = ac.createConvolver(); N.rev.buffer = sharedBuffer('rev:' + fs, () => makeNoiseBuffer(2.6, 2, x => Math.pow(1 - x, 2.5)));
  N.revIn = makeGain(1); N.revOut = makeGain(0.48);
  const pd = ac.createDelay(0.1); pd.delayTime.value = 0.02;
  // Reverb send EQ ("Abbey Road trick": 12 dB/oct high-pass at 600 Hz and low-pass at 10 kHz, -3 dB at 2 kHz; Production Expert).
  const revDip = makeFilter('peaking', 2000, 1); revDip.gain.value = -3;
  connectInSeries(N.revIn, makeFilter('highpass', 600, 0.7071), makeFilter('lowpass', 10000, 0.7071), revDip, pd, N.rev, N.revOut, N.duck);
  // Gated reverb: a dense room tail that a gate cuts off after 280 ms.
  N.gated = ac.createConvolver(); N.gated.buffer = sharedBuffer('gated:' + fs, () => makeNoiseBuffer(0.3, 2, x => x < 0.93 ? 0.8 + 0.2 * (1 - x) : 0));
  N.gatedIn = makeGain(1); connectInSeries(N.gatedIn, makeFilter('highpass', 300, 0.7), N.gated, makeGain(0.5), N.drumHighpass);

  // Ping-pong delay: each side darkens through a 3.6 kHz low-pass and feeds the other side at 0.38.
  N.pingPongIn = makeGain(1);
  [N.pingPongLeft, N.pingPongRight] = [1.5, 1.5].map(maxSeconds => ac.createDelay(maxSeconds));
  const [leftTone, rightTone] = [3600, 3600].map(hz => makeFilter('lowpass', hz));
  N.pingPongOut = makeGain(0.46); N.pingPongOut.connect(N.duck);
  N.throwGain = makeGain(0);
  connectInSeries(N.hookLP, N.throwGain, sendEntry(7, N.pingPongIn));
  connectInSeries(N.counterIn, makeGain(0.25), sendEntry(9, N.revIn));
  connectInSeries(N.pingPongIn, N.pingPongLeft, leftTone, makePanner(-0.75), N.pingPongOut);
  connectInSeries(leftTone, makeGain(0.38), N.pingPongRight, rightTone, makePanner(0.75), N.pingPongOut);
  connectInSeries(rightTone, makeGain(0.38), N.pingPongLeft);

  // Six rectangular oscillators at inharmonic ratios: the metal source for hats and the ride.
  N.metal = makeGain(1);
  // TR-808 oscillator bank: four fixed oscillators and two at their factory trim (Werner, Abel, Smith, ICMC 2014).
  const METAL_OSCILLATOR_HZ = [205.3, 304.4, 369.6, 522.7, 540, 800];
  // Gives the band power above the hat and ride filters that the hat and ride levels are set for.
  const METAL_OSCILLATOR_GAIN = 0.089;
  // Rectangular wave of the HD14584 at 5 V: duty 47.98% (Werner, Abel, Smith 2014, section 3). Amplitudes of a
  // +-1 pulse, not normalized; above the hat and ride filters its band power equals that of a +-1 square.
  const METAL_DUTY = 0.4798, METAL_HARMONICS = 128;
  const metalWave = (() => {
    const re = new Float32Array(METAL_HARMONICS + 1), im = new Float32Array(METAL_HARMONICS + 1);
    for (let k = 1; k <= METAL_HARMONICS; k++) im[k] = 4 / (k * Math.PI) * Math.sin(k * Math.PI * METAL_DUTY);
    return ac.createPeriodicWave(re, im, { disableNormalization: true });
  })();
  N.metalOsc = METAL_OSCILLATOR_HZ.map(hz => {
    const square = makeOscillator(null, hz);
    square.setPeriodicWave(metalWave);
    connectInSeries(square, makeGain(METAL_OSCILLATOR_GAIN), N.metal);
    square.start();
    return square;
  });
  // Feeds the metal source into dest at the given level; the returned function removes that feed.
  function metalTap(dest, level) {
    const feed = makeGain(level);
    connectInSeries(N.metal, feed, dest);
    return () => { try { N.metal.disconnect(feed); } catch (e) {} };
  }

  const COW_CURVE = tanhCurve(2.2), ACID_CURVE_BASE = 3;
  const ORGAN_BASS_PARTIAL_RATIO = Math.pow(2, 19 / 12);
  // Phonk cowbell lead: a longer ring and a harder clip than the drum-machine cowbell. Chosen defaults.
  const COW_LEAD_CURVE = tanhCurve(5), COW_LEAD_DECAY_SECONDS = 0.5;
  let acidCurve = tanhCurve(ACID_CURVE_BASE, 0.35);

  // ---------- Macro controls ----------
  const KICK = {
    kick909: { sweep: 3.6, pt: 0.068, decay: 0.30, click: 'triangle', clickAmt: 0.48, noise: 0.22, drive: 2.2 },
    kick808: { sweep: 2.4, pt: 0.05, decay: 0.62, click: 'sine', clickAmt: 0.2, noise: 0.05, drive: 1.6 },
    kickgabber: { sweep: 5.0, pt: 0.09, decay: 0.36, click: 'sawtooth', clickAmt: 0.6, noise: 0.3, drive: 9 },
    kickwarm: { sweep: 2.6, pt: 0.045, decay: 0.24, click: 'triangle', clickAmt: 0.18, noise: 0.12, drive: 1.4, lp: 2200 },
    kickpunch: { sweep: 4.2, pt: 0.04, decay: 0.20, click: 'triangle', clickAmt: 0.5, noise: 0.25, drive: 2.6 },
    kickhard: { sweep: 4.0, pt: 0.08, decay: 0.34, click: 'square', clickAmt: 0.35, noise: 0.2, drive: 4.5 },
    kicktri: { sweep: 4.0, pt: 0.06, decay: 0.22, tri: true, drive: 1.2 }
  };

  A.applyMacro = function() {
    const G = A.G; if (!G) return;
    const now = ac.currentTime, E = A.energy, g = A.grit;
    N.lowGain.gain.setTargetAtTime(dbToGain(G.tilt.low), now, 0.04);
    N.highGain.gain.setTargetAtTime(dbToGain(G.tilt.high) * (0.92 + 0.16 * E), now, 0.04);
    N.exciterGain.gain.setTargetAtTime(0.02 + 0.13 * Math.pow(E, 1.5), now, 0.05);
    N.clip.curve = tanhCurve(1.15 + 0.5 * g);
    const kp = Object.assign({}, KICK[G.rack[0]] || KICK.kick909, G.kickShape || {});
    N.trim.gain.setTargetAtTime(0.5 * dbToGain(G.masterDriveDb || 0), now, 0.05);
    N.kickSh.curve = tanhCurve(kp.drive * (0.8 + 0.4 * E));
    N.bassSh.curve = tanhCurve(1.2 + 2.4 * g);
    acidCurve = tanhCurve(ACID_CURVE_BASE + 4 * g, 0.35);
    N.revOut.gain.setTargetAtTime((0.32 + 0.25 * E) * G.verb * A.space, now, 0.05);
    N.pingPongOut.gain.setTargetAtTime(0.46 * A.space, now, 0.05);
  };
  // Section space: scales the reverb and delay returns. m: 1 is the base amount.
  A.setSpace = function(t0, m) {
    if (m === A.space) return;
    A.space = m;
    const t = safeTime(t0), E = A.energy, G = A.G;
    N.revOut.gain.setTargetAtTime((0.32 + 0.25 * E) * G.verb * m, t, 0.5);
    N.pingPongOut.gain.setTargetAtTime(0.46 * m, t, 0.5);
  };
  // Opens a send from the hook to the ping-pong delay for one beat, so the delay repeats that beat.
  A.throwDelay = function(t0, seconds) {
    const t = safeTime(t0), g = N.throwGain.gain;
    setAt(g, 0, t); rampLinear(g, 0.5, t + 0.005); setAt(g, 0.5, t + seconds); rampLinear(g, 0, t + seconds + 0.01);
  };

  // ---------- DJ moves ----------
  const KILL_SECONDS = 0.004;
  function swap(a, b, on, t) { a.gain.setTargetAtTime(on ? 0 : 1, t, KILL_SECONDS); b.gain.setTargetAtTime(on ? 1 : 0, t, KILL_SECONDS); }
  A.lowKill = (t0, on) => swap(N.dj.loDry, N.dj.loCut, on, safeTime(t0));
  A.highKill = (t0, on) => swap(N.dj.hiDry, N.dj.hiCut, on, safeTime(t0));
  // One-knob filter: kind 'lp' or 'hp', exponential sweep of the cutoff from f0 to f1 over d seconds.
  A.djFilter = function(t0, kind, f0, f1, d) {
    const t = safeTime(t0), p = (kind === 'hp' ? N.dj.hp : N.dj.lp).frequency;
    p.cancelScheduledValues(t); p.setValueAtTime(f0, t);
    if (f1 !== f0) p.exponentialRampToValueAtTime(f1, t + Math.max(0.01, d));
  };
  // Opens the echo send for `seconds`; the echo time is `echoSeconds` (one beat by default).
  A.echoOut = function(t0, seconds, echoSeconds) {
    const t = safeTime(t0), g = N.dj.echoIn.gain;
    N.dj.echo.delayTime.setValueAtTime(Math.min(3.9, echoSeconds), t);
    setAt(g, 0, t); rampLinear(g, 1, t + 0.005); setAt(g, 1, t + seconds); rampLinear(g, 0, t + seconds + 0.01);
  };
  // Vinyl brake: the delay time grows as (t - t0)^2 / 2d, so the playback speed falls linearly from 1 to 0 in d seconds.
  // stage: N.dj (planned moves; the next djBar restores the dry music) or N.liveDj.
  function scheduleBrake(stage, t, d) {
    const points = 64;
    const curve = Float32Array.from({ length: points }, (_, point) => { const elapsed = d * point / (points - 1); return elapsed * elapsed / (2 * d); });
    const dt = stage.brakeDelay.delayTime;
    dt.cancelScheduledValues(t); dt.setValueAtTime(0, t); dt.setValueCurveAtTime(curve, t + 0.001, d);
    swap(stage.dry, stage.brakeIn, true, t);
    stage.brakeIn.gain.setTargetAtTime(0, t + d * 0.9, 0.02);
  }
  A.brake = (t0, d) => scheduleBrake(N.dj, safeTime(t0), d);
  // Brake button: brakes the live stage from t0 and restores the dry music at t0 + d.
  A.liveBrake = function(t0, d) {
    const t = safeTime(t0), S = N.liveDj;
    scheduleBrake(S, t, d);
    S.dry.gain.setValueAtTime(1, t + d); S.brakeIn.gain.setValueAtTime(0, t + d);
    S.brakeDelay.delayTime.setValueAtTime(0, t + d + 0.002);
  };
  // Applies the mixer state of one bar: undoes a brake from the bar before, sets the kills and filters, opens echo throws.
  A.djBar = function(t0, dj, bd, beatSeconds) {
    const t = safeTime(t0), D = N.dj;
    D.brakeDelay.delayTime.cancelScheduledValues(t); D.brakeDelay.delayTime.setValueAtTime(0, t);
    if (A.rolling && A.rollPlanned) A.rollStop(t);
    if (!A.rolling) [[D.dry, 1], [D.brakeIn, 0]].forEach(([g, v]) => { g.gain.cancelScheduledValues(t); g.gain.setValueAtTime(v, t); });
    A.lowKill(t, !!(dj && dj.loKill));
    A.highKill(t, !!(dj && dj.hiKill));
    const lp = dj && dj.lp, hp = dj && dj.hp;
    A.djFilter(t, 'lp', lp ? lp[0] : 20000, lp ? lp[1] : 20000, bd - 0.005);
    A.djFilter(t, 'hp', hp ? hp[0] : 20, hp ? hp[1] : 20, bd - 0.005);
    if (dj && dj.wash) A.echoOut(t, bd, beatSeconds);
    else if (dj && dj.echoOut) A.echoOut(t + bd * 0.75, bd * 0.25, beatSeconds);
  };

  // ---------- Build risers ----------
  // noise: noise with a low-pass from 1 kHz to 10 kHz over the build, into a long reverb (MusicRadar, build-up and breakdown).
  // pitch: two saws a fifth apart (+7 semitones) rise one octave, through a 400 Hz high-pass (MusicRadar, basic synth riser).
  // shepard: four saws an octave apart rise one octave over the build; the top one fades out and the bottom one fades in
  // (Attack, endless riser).
  A.buildRiser = function(t0, kind, d) {
    const G = A.G, t = safeTime(t0), end = t + d, out = ac.createGain();
    setAt(out.gain, 0.0001, t); rampExponential(out.gain, 0.2, end); setAt(out.gain, 0.0001, end + 0.01);
    out.connect(N.drum); addSend(out, N.revIn, 0.5);
    if (kind === 'noise') {
      const n = playNoise(t, d + 0.05), f = makeFilter('lowpass', 1000, 0.9);
      setAt(f.frequency, 1000, t); rampExponential(f.frequency, 10000, end);
      connectInSeries(n, f, out);
      return;
    }
    const base = mtof(G.low + 36);
    if (kind === 'pitch') {
      const hp = makeFilter('highpass', 400, 0.7), list = [0, 7].map(st => {
        const o = makeOscillator('sawtooth'), g = makeGain(0.25);
        setAt(o.frequency, base * Math.pow(2, st / 12), t); rampExponential(o.frequency, base * Math.pow(2, st / 12 + 1), end);
        connectInSeries(o, g, hp); return o;
      });
      hp.connect(out); startAndStop(list, t, end + 0.05);
      return;
    }
    const lp = makeFilter('lowpass', 3000, 0.7), list = [];
    for (let k = 0; k < 4; k++) {
      const o = makeOscillator('sawtooth'), g = ac.createGain(), f0 = base / 2 * Math.pow(2, k);
      setAt(o.frequency, f0, t); rampExponential(o.frequency, f0 * 2, end);
      const a0 = k === 0 ? 0.0001 : 0.18, a1 = k === 3 ? 0.0001 : 0.18;
      setAt(g.gain, a0, t); rampExponential(g.gain, a1, end);
      connectInSeries(o, g, lp); list.push(o);
    }
    lp.connect(out); startAndStop(list, t, end + 0.05);
  };
  // Reverse cymbal: the crash played backward. The decay becomes an exponential rise over d seconds that stops on the
  // downbeat (MusicRadar, build-up and breakdown). The cymbal is the TR-808 one: the six-oscillator metal bank through
  // band-pass filters at 3440 and 7100 Hz (Werner, Abel, Smith, ICMC 2014, section 4), plus the noise of the crash.
  const REVERSE_CYMBAL_BANDS_HZ = [3440, 7100], REVERSE_CYMBAL_METAL = 1.3, REVERSE_CYMBAL_NOISE = 0.42, CRASH_HIGHPASS_HZ = 4500;
  // REVERSE_CYMBAL_PEAK gives a K-weighted level of -23.5 dB over a half-bar swell.
  const REVERSE_CYMBAL_PEAK = 0.65;
  A.swell = function(t0, d) {
    const t = safeTime(t0), end = t + d, g = ac.createGain(), n = playNoise(t, d + 0.02), hp = makeFilter('highpass', CRASH_HIGHPASS_HZ, 0.7);
    const bands = REVERSE_CYMBAL_BANDS_HZ.map(hz => { const bp = makeFilter('bandpass', hz, 1); bp.connect(g); return bp; });
    const releases = bands.map(bp => metalTap(bp, REVERSE_CYMBAL_METAL));
    connectInSeries(n, makeGain(REVERSE_CYMBAL_NOISE), hp, g);
    // The metal bank runs all the time, so the gain stays at 0 until the swell starts.
    g.gain.value = 0; setAt(g.gain, 0.0001, t); rampExponential(g.gain, REVERSE_CYMBAL_PEAK, end - 0.005); setAt(g.gain, 0, end);
    g.connect(N.drum); addSend(g, N.revIn, 0.6);
    n.onended = () => releases.forEach(release => release());
  };

  // Starts a loop roll at t0 that repeats `seconds` of music; the dry music stops when the repeat starts.
  function scheduleRollStart(stage, t, seconds) {
    const L = Math.max(0.01, Math.min(3.9, seconds));
    // A delay inside a feedback cycle adds one render block (128 frames) to the loop period.
    stage.roll.delayTime.setValueAtTime(L - 128 / ac.sampleRate, t);
    [[stage.rollIn, 1, 0], [stage.rollFb, 0, 1], [stage.rollOut, 0, 1], [stage.dry, 1, 0]].forEach(([g, a, b]) => {
      g.gain.cancelScheduledValues(t); g.gain.setValueAtTime(a, t); g.gain.setValueAtTime(b, t + L);
    });
  }
  function scheduleRollStop(stage, t) {
    [[stage.rollIn, 0], [stage.rollFb, 0], [stage.rollOut, 0], [stage.dry, 1]].forEach(([g, v]) => { g.gain.cancelScheduledValues(t); g.gain.setValueAtTime(v, t); });
  }
  A.rollStart = function(t0, seconds, isPlanned) {
    A.rolling = true; A.rollPlanned = !!isPlanned;
    scheduleRollStart(N.dj, safeTime(t0), seconds);
  };
  A.rollStop = function(t0) {
    A.rolling = false; A.rollPlanned = false;
    scheduleRollStop(N.dj, safeTime(t0));
  };
  // Loop Roll button: the same roll on the live stage.
  A.isLiveRolling = false;
  A.liveRollStart = function(t0, seconds) { A.isLiveRolling = true; scheduleRollStart(N.liveDj, safeTime(t0), seconds); };
  A.liveRollStop = function(t0) { A.isLiveRolling = false; scheduleRollStop(N.liveDj, safeTime(t0)); };

  // Sets one EQ band ('low', 'mid' or 'high') to db decibels, from -26 to +6.
  A.djEq = function(band, db) {
    const g = N.dj.eq[band].gain; g.cancelScheduledValues(ac.currentTime); g.setTargetAtTime(Math.max(-26, Math.min(6, db)), ac.currentTime, 0.02);
  };

  // Stops the dry music at t0; echo tails that are already in the delay keep sounding.
  A.musicCut = function(t0) {
    const t = safeTime(t0), D = N.dj;
    A.rolling = false;
    [D.dry, D.brakeIn, D.rollOut, D.rollFb, D.rollIn].forEach(g => { g.gain.cancelScheduledValues(t); g.gain.setTargetAtTime(0, t, 0.01); });
  };

  A.djReset = function(t0) {
    A.rolling = false; A.isLiveRolling = false;
    const t = safeTime(t0), D = N.dj, S = N.liveDj;
    [[D.dry, 1], [D.brakeIn, 0], [D.rollIn, 0], [D.rollFb, 0], [D.rollOut, 0], [D.loDry, 1], [D.loCut, 0], [D.hiDry, 1], [D.hiCut, 0], [D.echoIn, 0],
      [S.dry, 1], [S.brakeIn, 0], [S.rollIn, 0], [S.rollFb, 0], [S.rollOut, 0]].forEach(([g, v]) => { g.gain.cancelScheduledValues(t); g.gain.setValueAtTime(v, t); });
    [D, S].forEach(stage => { stage.brakeDelay.delayTime.cancelScheduledValues(t); stage.brakeDelay.delayTime.setValueAtTime(0, t); });
    [[D.hp, 20], [D.lp, 20000]].forEach(([f, v]) => { f.frequency.cancelScheduledValues(t); f.frequency.setValueAtTime(v, t); });
  };

  A.setRun = function(G) {
    A.G = G;
    const now = ac.currentTime;
    if (N.autopanDepth) N.autopanDepth.gain.setValueAtTime(G.rack[6] === 'fmrhodes' ? 0.55 : 0, now);
    if (N.autopanLfo) N.autopanLfo.frequency.setValueAtTime(G.autopanHz || 4.5, now);
    N.kickShelf.frequency.setValueAtTime(G.kickShelfHz || 2000, now);
    N.harmSweep.frequency.cancelScheduledValues(now); N.harmSweep.frequency.setValueAtTime(20000, now);
    N.busHP.forEach(h => { if (h) h.frequency.setTargetAtTime(G.hpNonBassHz || 20, now, 0.05); });
    const trim = G.bandTrimDb;
    clearTimeout(bandSplit.timer);
    if (trim && !bandSplit.isConnected) { N.sum.connect(N.bandIn); bandSplit.isConnected = true; }
    if (!trim && bandSplit.isConnected) bandSplit.timer = setTimeout(() => { N.sum.disconnect(N.bandIn); bandSplit.isConnected = false; }, 500);
    N.bandDirect.gain.setTargetAtTime(trim ? 0 : 1, now, 0.05); N.bandPath.gain.setTargetAtTime(trim ? 1 : 0, now, 0.05);
    N.bandGains.forEach((g, j) => g.gain.setTargetAtTime(trim ? dbToGain(trim[j]) : 1, now, 0.05));
    N.kickShelf.gain.setValueAtTime(G.kickShelfHz ? -6 : 0, now);
    setTapeTexture(!isMusicRender && !!G.tapeTexture, now);
    A.space = 1;
    A.dx7Reset();
    A.djReset(now);
    buildBed(G);
    A.resetSection(now);
    A.applyMacro();
  };
  // Lofi texture on the live side only, so render segments join without a jump in the wow phase.
  // Crackle: about 12 clicks per second, high-passed at 600 Hz, with no continuous hiss. Chosen defaults.
  let crackle = null;
  // Each channel: 4 s of silence plus 48 clicks. A click is a 160-sample burst at a random place and level that decays
  // with a time constant of 18 samples and alternates sign.
  function crackleBuffer() {
    const frames = Math.floor(fs * 4), buffer = ac.createBuffer(2, frames, fs);
    for (let channel = 0; channel < 2; channel++) {
      const samples = buffer.getChannelData(channel);
      for (let click = 0; click < 48; click++) {
        const start = Math.floor(Math.random() * (frames - 200));
        const sign = Math.random() < 0.5 ? -1 : 1, level = sign * (0.02 + 0.06 * Math.random() * Math.random());
        for (let offset = 0; offset < 160; offset++) samples[start + offset] += level * Math.exp(-offset / 18) * (offset % 2 ? -0.6 : 1);
      }
    }
    return buffer;
  }
  function setTapeTexture(isOn, now) {
    N.wowDepth.gain.setTargetAtTime(isOn ? 0.0003 : 0, now, 0.1);
    if (isOn && !crackle) {
      const src = ac.createBufferSource(), g = makeGain(0);
      src.buffer = sharedBuffer('crackle:' + fs, crackleBuffer); src.loop = true;
      connectInSeries(src, makeFilter('highpass', 600, 0.7), g, N.song); src.start(now);
      g.gain.setTargetAtTime(1, now, 0.2);
      crackle = { src, g };
    } else if (!isOn && crackle) {
      const fading = crackle; crackle = null;
      fading.g.gain.setTargetAtTime(0, now, 0.1);
      try { fading.src.stop(now + 0.6); } catch (e) {}
    }
  }
  A.setTempo = function(stepDur) {
    A.stepDur = stepDur;
    const d = Math.min(1.4, stepDur * 3);
    N.pingPongLeft.delayTime.setValueAtTime(d, ac.currentTime); N.pingPongRight.delayTime.setValueAtTime(d, ac.currentTime);
  };
  A.resetSection = function(t) {
    const at = Math.max(ac.currentTime, t);
    [[N.duck.gain, 1], [N.musicLowpass.frequency, 18000], [N.drumHighpass.frequency, 30], [N.song.gain, 1], [N.hookLP.frequency, 20000]].forEach(([p, v]) => {
      p.cancelScheduledValues(at); p.setValueAtTime(v, at);
    });
  };
  A.setSlotGains = function(arr) {
    arr.forEach((g, s) => {
      A.slotGain[s] = g; N.mute[s].gain.setTargetAtTime(g, ac.currentTime, 0.015);
      sendEntries[s].forEach(entry => entry.gain.setTargetAtTime(g, ac.currentTime, 0.015));
    });
  };
  A.releaseDuck = function(t) {
    const at = Math.max(ac.currentTime, t);
    N.duck.gain.cancelScheduledValues(at); N.duck.gain.setTargetAtTime(1, at, 0.03);
  };

  // ---------- Drums ----------
  // Rumble kick: the kick through a 400 Hz low-pass, fully wet into a 3 s reverb, then a tanh drive and a 200 Hz low-pass, ducked by each kick.
  // Built on first use. Reverb time, drive and cutoff are chosen defaults.
  let rumbleNode = null, rumbleDuck = null;
  function rumbleIn() {
    if (rumbleNode) return rumbleNode;
    const tail = ac.createConvolver();
    // Mono impulse response: the tail sits below 200 Hz, where stereo width is not wanted, at half the convolution cost.
    tail.buffer = sharedBuffer('rumble:' + fs, () => makeNoiseBuffer(3, 1, x => Math.pow(1 - x, 3)));
    rumbleNode = makeGain(1); rumbleDuck = makeGain(1);
    const darken = makeFilter('lowpass', 400, 0.7), drive = makeShaper(tanhCurve(3)), smooth = makeFilter('lowpass', 200, 0.7);
    connectInSeries(rumbleNode, darken, tail, drive, smooth, rumbleDuck, makeGain(RUMBLE_LEVEL), N.kickShelf);
    return rumbleNode;
  }
  const RUMBLE_LEVEL = 0.35;
  function kick(t0, v) {
    const G = A.G, t = safeTime(t0), P = Object.assign({}, KICK[G.rack[0]] || KICK.kick909, G.kickShape || {}), E = A.energy;
    const dec = P.decay * G.kickDecayMul * (G.isSoft ? 0.92 : 1);
    const o = makeOscillator(P.tri ? 'triangle' : 'sine'), g = ac.createGain();
    const f1 = G.kickHz * P.sweep, f0 = Math.max(28, G.kickHz);
    if (P.tri) { for (let k = 0; k <= 8; k++) setAt(o.frequency, f1 * Math.pow(f0 / f1, k / 8), t + P.pt * k / 8); }
    else { setAt(o.frequency, f1, t); rampExponential(o.frequency, f0, t + P.pt); }
    setAt(g.gain, 0.0001, t); rampLinear(g.gain, v * (0.9 + 0.2 * E), t + 0.003); rampExponential(g.gain, 0.0001, t + dec);
    let dest = N.kickSh;
    if (P.lp) { const lp = makeFilter('lowpass', P.lp, 0.7); lp.connect(N.kickSh); dest = lp; }
    connectInSeries(o, g, dest); o.start(t); o.stop(t + dec + 0.05);
    if (G.rumbleKick) {
      addSend(g, rumbleIn(), 1);
      rumbleDuck.gain.setTargetAtTime(0.15, t, 0.004); rumbleDuck.gain.setTargetAtTime(1, t + 0.06, 0.07);
    }
    if (P.click) {
      const p = makeOscillator(P.click), pg = ac.createGain(), amt = P.clickAmt * (G.isSoft ? 0.5 : 1);
      setAt(p.frequency, G.kickHz * 8.5, t); rampExponential(p.frequency, G.kickHz * 2, t + 0.026);
      setAt(pg.gain, 0.0001, t); rampLinear(pg.gain, amt * v, t + 0.002); rampExponential(pg.gain, 0.0001, t + 0.07);
      connectInSeries(p, pg, dest); p.start(t); p.stop(t + 0.1);
    }
    if (P.noise) {
      const n = playNoise(t, 0.03), f = makeFilter('highpass', 3200), ng = ac.createGain();
      setAt(ng.gain, P.noise * v * (G.isSoft ? 0.5 : 1), t); rampExponential(ng.gain, 0.0001, t + 0.012);
      connectInSeries(n, f, ng, N.bus[0]);
    }
    duckAt(t, v);
  }
  // Sidechain duck of the music bus on a kick.
  function duckAt(t, v) {
    if (A.slotGain[0] > 0 && v > 0) {
      N.duck.gain.setTargetAtTime(A.G.duck, t, 0.004);
      N.duck.gain.setTargetAtTime(1, t + 0.055, 0.065);
    }
  }
  // The duck of a kick with no kick sound (a render part that has the music bus but not the drums).
  A.kickDuck = (t0, v) => duckAt(safeTime(t0), v);

  function noiseHit(t, dur, buf, type, f, q, v, dest, attack) {
    const n = playNoise(t, dur + 0.05, buf), fl = makeFilter(type, f, q), g = ac.createGain();
    setAt(g.gain, 0.0001, t); rampLinear(g.gain, v, t + (attack || 0.001)); rampExponential(g.gain, 0.0001, t + dur);
    connectInSeries(n, fl, g, dest);
    return g;
  }

  function clap(t0, v, isReverbThrow, pitchFactor, dest) {
    const t = safeTime(t0); pitchFactor = pitchFactor || 1; dest = dest || N.bus[1];
    const n = playNoise(t, 0.45), bp = makeFilter('bandpass', Math.min(9000, 1500 * pitchFactor), 1.15);
    const g = makeGain(0), gg = g.gain;
    const bursts = pitchFactor > 1.05 ? 1 : 3;
    for (let i = 0; i < bursts; i++) { const a = t + i * 0.010; setAt(gg, v, a); rampExponential(gg, v * 0.22, a + 0.008); }
    const tailT = t + bursts * 0.010;
    setAt(gg, v, tailT); rampExponential(gg, 0.0001, tailT + 0.16 / pitchFactor);
    connectInSeries(n, bp, g, dest);
    addSend(g, N.revIn, isReverbThrow ? 0.65 : 0.22);
    noiseHit(t + 0.012, 0.10, white, 'highpass', 4200, 0.7, v * 0.38, dest);
  }

  function snare(t0, v, isReverbThrow, pitchFactor, dest, flavor) {
    const t = safeTime(t0); pitchFactor = pitchFactor || 1; dest = dest || N.bus[1];
    const dusty = flavor === 'dusty', chip = flavor === 'chip';
    let out = dest;
    if (dusty) { const lp = makeFilter('lowpass', 3800, 0.7); lp.connect(dest); out = lp; }
    [[185, 0.7], [330, 0.42]].forEach(([f, a]) => {
      const b = makeOscillator(chip ? 'square' : 'triangle'), bg = ac.createGain();
      setAt(b.frequency, Math.min(2400, f * pitchFactor * 1.25), t); rampExponential(b.frequency, Math.min(1800, f * pitchFactor), t + 0.03);
      setAt(bg.gain, 0.0001, t); rampLinear(bg.gain, v * a * (chip ? 0.35 : 1), t + 0.002); rampExponential(bg.gain, 0.0001, t + (chip ? 0.05 : 0.09));
      connectInSeries(b, bg, out); b.start(t); b.stop(t + 0.12);
    });
    const wires = noiseHit(t, (dusty ? 0.2 : 0.16) / pitchFactor, chip ? lfsrLong : white, 'highpass', chip ? 1500 : 2200, 0.7, v * (chip ? 0.5 : 0.62), out);
    if (!chip) noiseHit(t, 0.06, white, 'bandpass', 1800 * pitchFactor, 1.2, v * 0.4, out);
    addSend(wires, N.revIn, isReverbThrow ? 0.6 : (dusty ? 0.3 : 0.18));
    return wires;
  }

  function rim(t0, v, dest) {
    const G = A.G, t = safeTime(t0); dest = dest || N.bus[1];
    const o = makeOscillator('triangle'), g = ac.createGain(), f = mtof(G.low + 48);
    setAt(o.frequency, f * 1.1, t); rampExponential(o.frequency, f, t + 0.02);
    setAt(g.gain, 0.0001, t); rampLinear(g.gain, 0.36 * v, t + 0.002); rampExponential(g.gain, 0.0001, t + 0.045);
    connectInSeries(o, g, dest); o.start(t); o.stop(t + 0.07);
    const c = noiseHit(t, 0.012, white, 'bandpass', 3200, 3, 0.5 * v, dest);
    addSend(c, N.revIn, 0.12);
  }

  // One slice of a synthesized break. Every slice carries a ride tick and a short room, as a recorded break does.
  function amenSlice(t0, slice, v, pitchFactor) {
    const t = safeTime(t0), d = N.bus[1], sd = A.stepDur;
    const ride = noiseHit(t, 0.18, white, 'bandpass', 6600 * Math.sqrt(pitchFactor), 0.6, 0.2 * v, d);
    addSend(ride, N.gatedIn, 0.25);
    if (slice === 1 || slice === 5) {
      const o = makeOscillator('sine'), g = ac.createGain();
      setAt(o.frequency, 150 * pitchFactor, t); rampExponential(o.frequency, 52 * pitchFactor, t + 0.04);
      setAt(g.gain, 0.0001, t); rampLinear(g.gain, 0.95 * v, t + 0.002); rampExponential(g.gain, 0.0001, t + 0.16);
      connectInSeries(o, g, d); o.start(t); o.stop(t + 0.2);
      noiseHit(t, 0.012, white, 'highpass', 2500, 0.7, 0.3 * v, d);
    }
    if (slice === 2 || slice === 5) addSend(snare(t, 0.75 * v, false, pitchFactor, d), N.gatedIn, 0.3);
    if (slice === 3) { snare(t, 0.38 * v, false, pitchFactor * 1.1, d); noiseHit(t + sd / 2, 0.03, white, 'highpass', 8000, 0.7, 0.3 * v, d); }
    if (slice === 4) { snare(t, 0.62 * v, false, pitchFactor, d); snare(t + sd / 2, 0.5 * v, false, pitchFactor * 1.06, d); }
  }

  function back(t, v, isReverbThrow, pitchFactor) {
    const id = A.G.rack[1];
    if (id === 'clap') clap(t, v, isReverbThrow, pitchFactor);
    else if (id === 'rim') rim(t, v);
    else if (id === 'gatedsnare') { const w = snare(t, v, isReverbThrow, pitchFactor); addSend(w, N.gatedIn, 0.9); }
    else if (id === 'noisesnare') snare(t, v, isReverbThrow, pitchFactor, null, 'chip');
    else if (id === 'dustysnare') snare(t, v, isReverbThrow, pitchFactor, null, 'dusty');
    else snare(t, v, isReverbThrow, pitchFactor);
  }

  function metalHat(t0, v, open, panPosition, dest) {
    const G = A.G, t = safeTime(t0), d = open ? 0.22 : 0.042 * (G.isSoft ? 1.2 : 1);
    const g = ac.createGain(), bp = makeFilter('bandpass', open ? 8500 : 10200, 0.7);
    const hp = makeFilter('highpass', open ? G.hatHP * 0.8 : G.hatHP), n = playNoise(t, d + 0.06), ng = makeGain(0.42), p = makePanner(panPosition || 0);
    g.gain.value = 0; setAt(g.gain, 0.0001, t); rampLinear(g.gain, v, t + 0.001); rampExponential(g.gain, 0.0001, t + d);
    const release = metalTap(bp, 1.3);
    bp.connect(hp); connectInSeries(n, ng, hp, g, p, dest);
    n.onended = release;
    return g;
  }

  function shaker(t0, v, dest, panPosition) {
    const t = safeTime(t0), p = makePanner(panPosition || 0); p.connect(dest);
    noiseHit(t, 0.075, white, 'bandpass', 5600, 2, 0.34 * v, p, 0.011);
  }

  function time(t, v, panPosition) {
    const id = A.G.rack[2];
    if (id === 'shaker') shaker(t, v * 1.1, N.bus[2], panPosition);
    else if (id === 'noisehat') { const p = makePanner(panPosition || 0); p.connect(N.bus[2]); noiseHit(safeTime(t), 0.03, lfsrShort, 'highpass', 7000, 0.7, 0.5 * v, p); }
    else metalHat(t, v, false, panPosition, N.bus[2]);
  }

  function cym(t0, v) {
    const id = A.G.rack[3], t = safeTime(t0), d = N.bus[3], sd = A.stepDur;
    if (id === 'ride909') {
      const g = ac.createGain(), bp = makeFilter('bandpass', 6600, 0.6), n = playNoise(t, 0.5), ng = makeGain(0.16), p = makePanner(0.32);
      g.gain.value = 0; setAt(g.gain, 0.0001, t); rampLinear(g.gain, 0.5 * v, t + 0.002); rampExponential(g.gain, 0.0001, t + 0.45);
      const release = metalTap(bp, 1.2);
      connectInSeries(n, ng, bp, g, p, d);
      n.onended = release;
    } else if (id === 'revcym') {
      const peak = t + 2 * sd, n = playNoise(t, 2 * sd + 0.05), hp = makeFilter('highpass', 5000, 0.7), g = ac.createGain();
      setAt(g.gain, 0.0001, t); rampExponential(g.gain, 0.45 * v, peak); rampLinear(g.gain, 0.0001, peak + 0.012);
      connectInSeries(n, hp, g, d); addSend(g, N.revIn, 0.35);
    } else if (id === 'noisecrash') {
      noiseHit(t, 0.9, lfsrLong, 'highpass', 3000, 0.7, 0.32 * v, d);
    } else {
      const g = metalHat(t, 0.85 * v, true, 0.2, d); addSend(g, N.revIn, 0.1);
    }
  }

  // TR-808 cowbell envelope: a first stage to half level in about 50 ms (Baratatronix: the C9 and R28/R29
  // discharge), then -20 dB at 127 ms and -60 dB at 459 ms (a real 808, measured in dfl/faust-examples PR 1).
  const COWBELL_DECAY = [[0.05, 0.5], [0.127, 0.1], [0.459, 0.001], [0.55, 0.0003]];
  const COWBELL_STOP_SECONDS = 0.55;
  // isLead: the phonk cowbell melody, with a longer ring and a harder clip.
  function cowbell(t0, v, dest, hz, isLead) {
    const t = safeTime(t0), f1 = hz || 540, f2 = f1 * 1.4815, end = isLead ? COW_LEAD_DECAY_SECONDS : COWBELL_STOP_SECONDS;
    const bp = makeFilter('bandpass', hz ? Math.max(700, Math.min(3000, hz * 2.2)) : 1100, 3.4), g = ac.createGain(), sh = makeShaper(isLead ? COW_LEAD_CURVE : COW_CURVE);
    [f1, f2].forEach(f => { const o = makeOscillator('square', f), og = makeGain(0.5); connectInSeries(o, og, bp); o.start(t); o.stop(t + end + 0.05); });
    setAt(g.gain, 0.0001, t); rampLinear(g.gain, v, t + 0.001);
    if (isLead) { rampExponential(g.gain, v * 0.35, t + 0.015); rampExponential(g.gain, 0.0001, t + end); }
    else COWBELL_DECAY.forEach(([seconds, level]) => rampExponential(g.gain, v * level, t + seconds));
    connectInSeries(bp, g, sh, dest);
    return sh;
  }

  // Simmons SDS-V tom: a triangle VCO with a pitch bend, plus noise through the SSM2044 4-pole low-pass with a
  // sweep, mixed by a balance control (SyntherJack, SDSV voice board). The noise level, sweep and decay are chosen defaults.
  const SYNTH_TOM_NOISE_LEVEL = 0.35, SYNTH_TOM_NOISE_FROM_HZ = 5000, SYNTH_TOM_NOISE_TO_HZ = 1200, SYNTH_TOM_NOISE_SECONDS = 0.15;
  // Chip tom on the NES triangle channel: f = fCPU / (32 (t + 1)) for an 11-bit timer t (nesdev wiki, APU Triangle),
  // with the pitch set again in steps, as a sound driver does each frame. The level puts the tom at the median
  // K-weighted level of the other percussion voices. The sweep, the steps and the decay are chosen defaults.
  const TRI_TOM_STEPS = 6, TRI_TOM_SWEEP = 1.9, TRI_TOM_SWEEP_SECONDS = 0.1, TRI_TOM_DECAY_SECONDS = 0.28, TRI_TOM_LEVEL = 0.245;
  function nesTriangleHz(hz) {
    const timer = Math.max(2, Math.min(2047, Math.round(NES_CPU_HZ / (32 * hz) - 1)));
    return NES_CPU_HZ / (32 * (timer + 1));
  }
  function color(t0, v, stepLevel) {
    const G = A.G, id = G.rack[4], t = safeTime(t0), d = makePanner(G.colorPan);
    d.connect(N.bus[4]);
    if (id === 'shaker') shaker(t, v, d, 0);
    else if (id === 'rim') rim(t, v, d);
    else if (id === 'cowbell') { const o = cowbell(t, 0.3 * v, d); addSend(o, N.revIn, 0.12); }
    else if (id === 'clave') {
      const o = makeOscillator('sine', 2500), g = ac.createGain();
      setAt(g.gain, 0.0001, t); rampLinear(g.gain, 0.32 * v, t + 0.001); rampExponential(g.gain, 0.0001, t + 0.035);
      connectInSeries(o, g, d); o.start(t); o.stop(t + 0.06); addSend(g, N.revIn, 0.2);
    } else if (id === 'tritom') {
      const f = mtof(G.low + 24 + [0, 0, 7, 12][stepLevel || 1]), o = makeOscillator('triangle'), g = ac.createGain();
      for (let k = 0; k <= TRI_TOM_STEPS; k++) setAt(o.frequency, nesTriangleHz(f * Math.pow(TRI_TOM_SWEEP, 1 - k / TRI_TOM_STEPS)), t + TRI_TOM_SWEEP_SECONDS * k / TRI_TOM_STEPS);
      setAt(g.gain, 0.0001, t); rampLinear(g.gain, TRI_TOM_LEVEL * v, t + 0.002); rampExponential(g.gain, 0.0001, t + TRI_TOM_DECAY_SECONDS);
      connectInSeries(o, g, d); startAndStop([o], t, t + TRI_TOM_DECAY_SECONDS + 0.02);
    } else if (id === 'synthtom') {
      const f = mtof(G.low + 24 + [0, 0, 7, 12][stepLevel || 1]), o = makeOscillator('sine'), o2 = makeOscillator('triangle'), g = ac.createGain();
      const mix = makeGain(1), ng = ac.createGain();
      [o, o2].forEach(x => { setAt(x.frequency, f * 1.9, t); rampExponential(x.frequency, f, t + 0.18); x.connect(g); });
      setAt(g.gain, 0.0001, t); rampLinear(g.gain, 0.4 * v, t + 0.002); rampExponential(g.gain, 0.0001, t + 0.32);
      const hiss = junoFilter(t, SYNTH_TOM_NOISE_FROM_HZ, SYNTH_TOM_NOISE_TO_HZ, SYNTH_TOM_NOISE_SECONDS);
      setAt(ng.gain, 0.0001, t); rampLinear(ng.gain, SYNTH_TOM_NOISE_LEVEL * v, t + 0.002); rampExponential(ng.gain, 0.0001, t + SYNTH_TOM_NOISE_SECONDS);
      playNoise(t, SYNTH_TOM_NOISE_SECONDS + 0.02).connect(hiss.input); connectInSeries(hiss.output, ng, mix);
      g.connect(mix); mix.connect(d); startAndStop([o, o2], t, t + 0.36); addSend(mix, N.revIn, 0.18);
      if (G.rack[1] === 'gatedsnare') addSend(mix, N.gatedIn, 0.5);
    } else if (id === 'logdrum') logDrum(t, 0.4 * v, G.low + 12 + [0, 0, 7, 12][stepLevel || 1], 0.15, d);
    else {
      const o = makeOscillator('sine'), g = ac.createGain(), f = mtof(G.low + 31);
      setAt(o.frequency, f * 1.28, t); rampExponential(o.frequency, f, t + 0.028);
      setAt(g.gain, 0.0001, t); rampLinear(g.gain, 0.36 * v, t + 0.002); rampExponential(g.gain, 0.0001, t + 0.13);
      connectInSeries(o, g, d); o.start(t); o.stop(t + 0.16); addSend(g, N.revIn, 0.16);
    }
  }

  // ---------- Bass ----------
  // Game Boy wave channel (Pan Docs, Audio Registers): 32 4-bit samples per cycle, played at a tone frequency of
  // 65536 / (2048 - period) Hz for an 11-bit period. The ramp in wave RAM is a chosen default. Each sample fills
  // GB_WAVE_STEP_FRAMES frames, so the 4-bit steps stay sharp at any playback rate.
  const GB_WAVE_STEPS = 32, GB_WAVE_STEP_FRAMES = 64, GB_WAVE_BUFFER_FRAMES = GB_WAVE_STEPS * GB_WAVE_STEP_FRAMES;
  // The wave buffer holds one 32-step cycle, so the bass sounds at the MIDI note. The NES triangle bass also sounds at the
  // MIDI note: its 32-step sequence gives one cycle per 32 timer periods (nesdev wiki, APU Triangle).
  // Each level makes the K-weighted level of the bass bus equal to that of the same voice one octave up (measured over MIDI 28 to 40).
  const GB_WAVE_BASS_LEVEL = 0.925, TRI_BASS_LEVEL = 1.02;
  function makeGameBoyWaveBuffer() {
    const buffer = ac.createBuffer(1, GB_WAVE_BUFFER_FRAMES, fs), data = buffer.getChannelData(0);
    for (let i = 0; i < GB_WAVE_BUFFER_FRAMES; i++) { const sample4 = Math.floor(i / GB_WAVE_STEP_FRAMES) >> 1; data[i] = sample4 / 7.5 - 1; }
    return buffer;
  }
  // Nearest tone frequency that the 11-bit period register can make.
  function gameBoyWaveHz(hz) {
    const period = Math.max(0, Math.min(2047, Math.round(2048 - 65536 / hz)));
    return 65536 / (2048 - period);
  }

  // The last 808 voice. A slide that starts within GLIDE_LEGATO_GAP_SECONDS of its release continues it (chosen default).
  // Slide time 70 ms: a chosen default.
  let glide808Voice = null;
  const GLIDE_SECONDS = 0.07, GLIDE_LEGATO_GAP_SECONDS = 0.03;
  function bass(t0, midi, dur, v, info) {
    const G = A.G, id = G.rack[5], t = safeTime(t0), E = A.energy, g = A.grit;
    const hz = mtof(midi), dest = N.bassSh, isAccent = !!info.isAccent, prevHz = info.slideFrom != null ? mtof(info.slideFrom) : null;
    const end = t + dur + 0.25;
    const out = ac.createGain();
    out.connect(dest);

    if (id === 'logdrum') { logDrum(t, v * 1.2, midi < 36 ? midi + 12 : midi, dur, dest); return; }
    if (dx7Of(id) && dx7Play(t, 'bass', { dest }, dx7Of(id), midi, dur, 0.6 * v * DX7_THREAD_TRIM.bass)) return;

    if (id === 'acid303') {
      const o = makeOscillator(G.acidWave), lp1 = makeFilter('lowpass', 300, 6 + 10 * g), lp2 = makeFilter('lowpass', 400, 1.2);
      const drive = makeGain(isAccent ? 1.585 : 1), sh = makeShaper(acidCurve);
      if (prevHz) { setAt(o.frequency, prevHz, t); rampExponential(o.frequency, hz, t + 0.055); } else setAt(o.frequency, hz, t);
      const base = (180 + 700 * E) * (G.isDark ? 0.8 : 1), depth = (3 + 6 * g) * (isAccent ? 2.3 : 1), dec = isAccent ? 0.105 : 0.22;
      [[lp1, 1], [lp2, 1.3]].forEach(([f, k]) => { setAt(f.frequency, Math.min(14000, base * k * (1 + depth)), t); rampExponential(f.frequency, base * k, t + dec); });
      setAt(out.gain, prevHz ? v * 0.8 : 0.0001, t); rampLinear(out.gain, v * 0.8, t + 0.004); out.gain.setTargetAtTime(0.0001, t + dur, 0.015);
      connectInSeries(o, lp1, lp2, drive, sh, out); o.start(t); o.stop(end);
      return;
    }

    if (id === 'glide808') {
      // Mono legato: a slide moves the pitch of the voice that sounds, with no second attack, as in the mono mode of a
      // sampler, where overlapping notes "slide one to another" (FL Studio manual, Channel Settings: Mono, Porta).
      const voice = glide808Voice;
      if (prevHz && voice && voice.G === G && t >= voice.startT && t - voice.releaseAt < GLIDE_LEGATO_GAP_SECONDS) {
        out.disconnect();
        const f = voice.o.frequency, amp = voice.out.gain;
        f.cancelScheduledValues(t); setAt(f, prevHz, t); rampExponential(f, hz, t + GLIDE_SECONDS);
        amp.cancelScheduledValues(t); amp.setTargetAtTime(v * 0.8, t, 0.005); amp.setTargetAtTime(0.0001, t + dur, 0.06);
        voice.o.stop(end + 0.2); voice.releaseAt = t + dur;
        return;
      }
      const o = makeOscillator('sine'), lp = makeFilter('lowpass', 2000, 0.7), sh = makeShaper(tanhCurve(1.5 + 3 * g));
      if (prevHz) { setAt(o.frequency, prevHz, t); rampExponential(o.frequency, hz, t + GLIDE_SECONDS); }
      else { setAt(o.frequency, hz * 1.3, t); rampExponential(o.frequency, hz, t + 0.025); }
      setAt(out.gain, 0.0001, t); rampLinear(out.gain, v * 1.05, t + 0.003);
      out.gain.setTargetAtTime(v * 0.8, t + 0.05, 0.2); out.gain.setTargetAtTime(0.0001, t + dur, 0.06);
      connectInSeries(o, sh, lp, out); o.start(t); o.stop(end + 0.2);
      glide808Voice = { G, o, out, startT: t, releaseAt: t + dur };
      return;
    }

    // M1-style organ bass: a triangle plus a sine 19 semitones up, a 20 ms pitch click from one octave up, and a
    // 250 ms decay to silence. Partial level, click and decay are chosen defaults.
    if (id === 'organbass') {
      const lp = makeFilter('lowpass', Math.min(6000, (900 + 1600 * E) * (G.isDark ? 0.8 : 1)), 0.7), dec = Math.min(dur + 0.05, 0.25);
      const list = [[makeOscillator('triangle'), 1], [makeOscillator('sine'), ORGAN_BASS_PARTIAL_RATIO]].map(([o, k]) => {
        setAt(o.frequency, hz * k * 2, t); rampExponential(o.frequency, hz * k, t + 0.02);
        const og = makeGain(k === 1 ? 0.9 : 0.32); connectInSeries(o, og, lp); return o;
      });
      setAt(out.gain, 0.0001, t); rampLinear(out.gain, v, t + 0.003); rampExponential(out.gain, 0.0001, t + dec);
      lp.connect(out); startAndStop(list, t, t + dec + 0.03);
      return;
    }

    if (id === 'gbwavebass') {
      const src = ac.createBufferSource(), lp = makeFilter('lowpass', 6000, 0.7);
      src.buffer = sharedBuffer('gbwave:' + fs, makeGameBoyWaveBuffer); src.loop = true;
      setAt(src.playbackRate, gameBoyWaveHz(hz) * GB_WAVE_BUFFER_FRAMES / fs, t);
      setAt(out.gain, 0.0001, t); rampLinear(out.gain, v * GB_WAVE_BASS_LEVEL, t + 0.002);
      out.gain.setTargetAtTime(0.0001, t + dur, 0.004);
      connectInSeries(src, lp, out); startAndStop([src], t, t + dur + 0.05);
      return;
    }

    if (id === 'tribass' || id === 'warmsub') {
      const tri = id === 'tribass', o = makeOscillator(tri ? 'triangle' : 'sine', hz);
      const lp = makeFilter('lowpass', tri ? 6000 : 520, 0.7);
      setAt(out.gain, 0.0001, t); rampLinear(out.gain, v * (tri ? TRI_BASS_LEVEL : 1.0), t + (tri ? 0.002 : 0.008));
      out.gain.setTargetAtTime(0.0001, t + dur, tri ? 0.01 : 0.04);
      connectInSeries(o, lp, out);
      const list = [o];
      if (!tri) { const o2 = makeOscillator('triangle', hz), og = makeGain(0.22); connectInSeries(o2, og, lp); list.push(o2); }
      startAndStop(list, t, end);
      return;
    }

    const sub = makeOscillator('sine', hz), subG = makeGain(id === 'rollsaw' ? 0.4 : 0.62);
    connectInSeries(sub, subG, out);
    const list = [sub];
    const baseCut = Math.min(6000, (id === 'reese' ? 700 : 600) * (0.55 + 1.15 * E) * (G.isDark ? 0.85 : 1));
    const f = makeFilter('lowpass', baseCut, (id === 'rollsaw' ? 2 : 1.5) + 2.5 * g);
    f.connect(out);

    if (id === 'fmbass') {
      const car = makeOscillator('sine', hz), mod = makeOscillator('sine', hz * G.fmRatio), mg = ac.createGain();
      const I = (1.5 + 5 * g) * E * (isAccent ? 1.35 : 1) * (G.isSoft ? 0.6 : 1);
      const isWobble = info.wobble && dur > A.stepDur * 1.2;
      setAt(mg.gain, Math.max(1, hz * I), t);
      if (G.fmDonk && !isWobble) rampExponential(mg.gain, Math.max(1, hz * I * 0.1), t + 0.055);
      else rampExponential(mg.gain, Math.max(1, hz * I * 0.4), t + Math.min(0.15, dur * 0.75));
      connectInSeries(mod, mg, car.frequency);
      if (isWobble) {
        const beat = G.bpm / 60, rate = beat * Math.pow(2, Math.round(Math.log2(G.wobbleHz / beat)));
        const lfo = makeOscillator('sine', rate), lg = makeGain(hz * I * 0.6), lf = makeGain(baseCut * 0.7);
        connectInSeries(lfo, lg, mg.gain); connectInSeries(lfo, lf, f.frequency);
        const bp = makeFilter('bandpass', 900, 2.2), bpg = makeGain(0.6); connectInSeries(car, bp, bpg, out);
        const lb = makeGain(500); connectInSeries(lfo, lb, bp.frequency);
        list.push(lfo);
      }
      car.connect(f); list.push(car, mod);
      setAt(f.frequency, Math.min(12000, baseCut * (isAccent ? 4.4 : 3.1) * (0.7 + 0.8 * g)), t); rampExponential(f.frequency, baseCut, t + 0.13);
    } else if (id === 'reese') {
      [-16, 16].forEach(dt => { const o = makeOscillator('sawtooth', hz); o.detune.value = dt; const og = makeGain(0.42); connectInSeries(o, og, f); list.push(o); });
      const notch = makeFilter('notch', 600, 1.4); f.disconnect(); connectInSeries(f, notch, out);
      const l1 = makeOscillator('sine', 0.31), l1g = makeGain(baseCut * 0.5), l2 = makeOscillator('sine', 0.47), l2g = makeGain(450);
      connectInSeries(l1, l1g, f.frequency); connectInSeries(l2, l2g, notch.frequency);
      list.push(l1, l2);
    } else if (id === 'chorusbass') {
      [[-7, -0.3], [7, 0.3]].forEach(([dt, panPosition]) => { const o = makeOscillator('sawtooth', hz); o.detune.value = dt; const og = makeGain(0.36), p = makePanner(panPosition); connectInSeries(o, og, p, f); list.push(o); });
      const o3 = makeOscillator('square', hz / 2), o3g = makeGain(0.18); connectInSeries(o3, o3g, f); list.push(o3);
      const lfo = makeOscillator('sine', 0.6), lg = makeGain(9); lfo.connect(lg); list.push(lfo);
      list.forEach(o => { if (o !== lfo && o !== sub) lg.connect(o.detune); });
      setAt(f.frequency, Math.min(9000, baseCut * 2.6), t); rampExponential(f.frequency, baseCut, t + 0.18);
    } else {
      [-5, 5].forEach(dt => { const o = makeOscillator('sawtooth', hz); o.detune.value = dt; const og = makeGain(0.42); connectInSeries(o, og, f); list.push(o); });
      setAt(f.frequency, Math.min(12000, baseCut * 4 * (0.7 + 0.6 * g)), t); rampExponential(f.frequency, Math.max(120, baseCut * 0.6), t + 0.09);
      dur = Math.min(dur, A.stepDur * 0.9);
    }
    setAt(out.gain, 0.0001, t); rampLinear(out.gain, v, t + 0.005); out.gain.setTargetAtTime(0.0001, t + dur, 0.022);
    startAndStop(list, t, t + dur + 0.25);
  }

  // ---------- FM voices from published recipes ----------
  // Chowning 1973 wood drum: modulator at 0.6875 times the carrier (80 Hz : 55 Hz), an index burst of 25 at
  // the onset that falls fast, so the tone ends as a near-pure sinusoid.
  const WOOD_INDEX_FALL_SECONDS = 0.025;
  function logDrum(t0, v, midi, dur, dest) {
    const t = safeTime(t0), fc = mtof(midi), fm = fc * 0.6875, end = t + Math.max(0.2, dur);
    const car = makeOscillator('sine', fc), mod = makeOscillator('sine', fm), mg = ac.createGain(), g = ac.createGain();
    setAt(mg.gain, 25 * fm, t); rampExponential(mg.gain, 0.01 * fm, t + WOOD_INDEX_FALL_SECONDS);
    setAt(g.gain, 0.0001, t); rampLinear(g.gain, v, t + 0.002); rampExponential(g.gain, v * 0.001, end);
    connectInSeries(mod, mg, car.frequency); connectInSeries(car, g, dest);
    startAndStop([car, mod], t, end + 0.02);
  }

  // DX7 ROM1A voice 11, E.PIANO 1: algorithm 5 (three 2-operator stacks), converted with the msfa formulas.
  // Rates are dB per second at rate scaling 0, from the measured 99 -> 75 segment times.
  const DX7_RATE_DB_PER_SECOND = { 20: 2.02, 25: 4.04, 29: 6.06, 35: 12.1, 50: 64.5, 67: 391, 78: 1241, 95: 6207, 96: 6207 };
  const DX7_ATTACK_SECONDS = 0.0015;
  const DX7_FLOOR_DB = -90;
  const dx7LevelDb = L => L === 0 ? DX7_FLOOR_DB : -(99 - L) * 0.7526;
  // Modulation index of an operator at output level OL (s = OL + 28 for OL >= 20); 4 pi rad at full output.
  const dx7Index = (ol, scaleSteps) => 4 * Math.PI * Math.pow(2, -(127 - (ol + 28) + (scaleSteps || 0)) / 8);
  const EPIANO_OPERATORS = {
    op1: { ratio: 1, detune: 3, R: [96, 25, 25, 67], L: [99, 75, 0, 0] },
    op2: { ratio: 14, detune: 0, ol: 58, R: [95, 50, 35, 78], L: [99, 75, 0, 0] },
    op3: { ratio: 1, detune: 0, R: [95, 20, 20, 50], L: [99, 95, 0, 0] },
    op4: { ratio: 1, detune: 0, ol: 89, R: [95, 29, 20, 50], L: [99, 95, 0, 0] },
    op5: { ratio: 1, detune: -7, R: [95, 20, 20, 50], L: [99, 95, 0, 0] },
    op6: { ratio: 1, detune: 7, ol: 79, R: [95, 29, 20, 50], L: [99, 95, 0, 0] }
  };
  const DX7_RATE_SCALING = 3;
  // Envelope speed factor from keyboard rate scaling: qratedelta = (RS * clamp(midi / 3 - 7, 0, 31)) >> 3.
  // msfa runs about 1.113 times slower than the hardware (49096 Hz clock), so the hardware speed is used.
  const DX7_HARDWARE_SPEED = 1.113;
  const dx7Speed = midi => DX7_HARDWARE_SPEED * Math.pow(2, ((DX7_RATE_SCALING * Math.max(0, Math.min(31, Math.floor(midi / 3) - 7))) >> 3) / 4);
  // Detune in cents per step (Dexed), by MIDI note.
  function dx7DetuneCents(midi, steps) {
    const P = [[36, 1.98], [48, 1.56], [60, 1.20], [72, 0.91], [84, 0.68]];
    let c = P[0][1];
    if (midi >= P[P.length - 1][0]) c = P[P.length - 1][1];
    else for (let k = 0; k < P.length - 1; k++) if (midi >= P[k][0] && midi < P[k + 1][0]) c = P[k][1] + (P[k + 1][1] - P[k][1]) * (midi - P[k][0]) / 12;
    return steps * c;
  }
  // Operator 6 level scaling: break point 41, right depth 19, -LIN curve.
  const dx7Op6ScaleSteps = midi => { const off = midi - 41 - 17; return off >= 0 ? Math.floor(off / 3) * 19 * 329 / 4096 : 0; };

  // Schedules one DX7 envelope on a gain parameter. peak: value at 0 dB. Returns the stop time.
  function dx7Envelope(param, peak, op, t, offT, speed) {
    const pts = [[t + DX7_ATTACK_SECONDS / speed, dx7LevelDb(op.L[0])]];
    for (const k of [1, 2]) {
      const prev = pts[pts.length - 1], target = dx7LevelDb(op.L[k]);
      pts.push([prev[0] + Math.abs(target - prev[1]) / (DX7_RATE_DB_PER_SECOND[op.R[k]] * speed), target]);
    }
    setAt(param, 0.0001 * peak, t);
    rampLinear(param, peak * Math.pow(10, pts[0][1] / 20), pts[0][0]);
    let dbOff = pts[pts.length - 1][1];
    for (let k = 1; k < pts.length; k++) {
      const a = pts[k - 1], b = pts[k];
      if (b[0] <= offT) { rampExponential(param, peak * Math.pow(10, b[1] / 20), b[0]); dbOff = b[1]; continue; }
      dbOff = a[1] + (b[1] - a[1]) * Math.max(0, offT - a[0]) / (b[0] - a[0]);
      rampExponential(param, peak * Math.pow(10, dbOff / 20), Math.max(offT, a[0] + 0.001));
      break;
    }
    const rel = Math.abs(dbOff - dx7LevelDb(op.L[3])) / (DX7_RATE_DB_PER_SECOND[op.R[3]] * speed);
    const stop = Math.max(offT, pts[0][0]) + rel;
    rampExponential(param, peak * Math.pow(10, DX7_FLOOR_DB / 20), stop);
    return stop;
  }

  // Steady-state wave of operator 6 with feedback 6: y[n] = sin(phase + (pi / 2) * g * (y[n-1] + y[n-2])),
  // where g is the operator output share (2.22 / 4 pi). The wave is stored as its derivative, so that a
  // frequency-modulation input gives the same phase modulation as the DX7.
  const OP6_FEEDBACK_WAVE = (function() {
    const N = 2048, g = dx7Index(79) / (4 * Math.PI), y = new Float32Array(N);
    let y1 = 0, y2 = 0;
    for (let pass = 0; pass < 6; pass++) for (let n = 0; n < N; n++) {
      const v = Math.sin(2 * Math.PI * n / N + (Math.PI / 2) * g * (y1 + y2));
      y2 = y1; y1 = v; y[n] = v;
    }
    const H = 24, re = new Float32Array(H + 1), im = new Float32Array(H + 1);
    for (let k = 1; k <= H; k++) {
      let a = 0, b = 0;
      for (let n = 0; n < N; n++) { a += y[n] * Math.cos(2 * Math.PI * k * n / N); b += y[n] * Math.sin(2 * Math.PI * k * n / N); }
      a *= 2 / N; b *= 2 / N;
      re[k] = k * b; im[k] = -k * a;
    }
    return ac.createPeriodicWave(re, im, { disableNormalization: true });
  })();

  // One DX7 E.PIANO 1 note at nominal velocity 100. offT: note-off time.
  function dx7EPiano(t, midi, amp, dest, offT) {
    const hz = mtof(midi), speed = dx7Speed(midi), list = [];
    let stop = offT;
    const opOsc = (op, wave) => {
      const o = ac.createOscillator();
      if (wave) o.setPeriodicWave(wave); else o.type = 'sine';
      o.frequency.value = hz * op.ratio; o.detune.value = dx7DetuneCents(midi, op.detune);
      list.push(o); return o;
    };
    const stack = (carOp, modOp, index, wave) => {
      const car = opOsc(carOp), mod = opOsc(modOp, wave), mg = ac.createGain(), cg = ac.createGain();
      stop = Math.max(stop, dx7Envelope(mg.gain, index * hz * modOp.ratio, modOp, t, offT, speed));
      stop = Math.max(stop, dx7Envelope(cg.gain, amp / 3, carOp, t, offT, speed));
      connectInSeries(mod, mg, car.frequency); connectInSeries(car, cg, dest);
    };
    stack(EPIANO_OPERATORS.op1, EPIANO_OPERATORS.op2, dx7Index(EPIANO_OPERATORS.op2.ol));
    stack(EPIANO_OPERATORS.op3, EPIANO_OPERATORS.op4, dx7Index(EPIANO_OPERATORS.op4.ol));
    stack(EPIANO_OPERATORS.op5, EPIANO_OPERATORS.op6, dx7Index(EPIANO_OPERATORS.op6.ol, dx7Op6ScaleSteps(midi)), OP6_FEEDBACK_WAVE);
    startAndStop(list, t, stop + 0.02);
  }

  // ---------- DX7 factory voices: the msfa port runs in one AudioWorklet node per route ----------
  const dx7 = { routes: new Map(), ready: false };
  A.ready = Promise.resolve();
  const usesDx7 = !(opts && opts.usesDx7 === false);
  if (usesDx7 && ac.audioWorklet && typeof dx7Main === 'function' && typeof AudioWorkletNode === 'function') {
    try {
      const url = URL.createObjectURL(new Blob(['(' + dx7Main.toString() + ')()'], { type: 'application/javascript' }));
      A.ready = ac.audioWorklet.addModule(url).then(() => { dx7.ready = true; }).catch(() => {});
    } catch (e) {}
  }

  // ---------- Loudness meter: K-weighted average of the squared samples per channel (ITU-R BS.1770-4) ----------
  // Native IIR filters apply the K-weighting; the main thread reads each block of samples from an analyser.
  const meter = { analysers: [], buf: null, sum: [0, 0], frames: 0, lastT: 0 };
  if (!isMusicRender && typeof kWeightingCoefficients === 'function' && ac.createIIRFilter) {
    try {
      const split = ac.createChannelSplitter(2);
      N.limit.connect(split);
      const stages = kWeightingCoefficients(ac.sampleRate);
      for (let c = 0; c < 2; c++) {
        let src = split, out = c;
        stages.forEach(st => { const f = ac.createIIRFilter(st.b, st.a); src.connect(f, out); src = f; out = 0; });
        const an = ac.createAnalyser(); an.fftSize = 32768; src.connect(an);
        meter.analysers.push(an);
      }
      meter.buf = new Float32Array(32768);
    } catch (e) { meter.analysers = []; }
  }
  // Adds the samples that arrived since the last poll; the analyser window is longer than the poll interval.
  function pollMeter() {
    const t = ac.currentTime, n = Math.min(meter.buf.length, Math.round((t - meter.lastT) * ac.sampleRate));
    meter.lastT = t;
    if (n <= 0 || ac.state !== 'running') return;
    meter.analysers.forEach((an, c) => {
      an.getFloatTimeDomainData(meter.buf);
      let s = 0;
      for (let i = meter.buf.length - n; i < meter.buf.length; i++) s += meter.buf[i] * meter.buf[i];
      meter.sum[c] += s;
    });
    meter.frames += n;
  }
  if (meter.analysers.length) { meter.lastT = ac.currentTime; setInterval(pollMeter, 200); }
  // Reads the K-weighted average of the squared samples since the last read. Resolves to null when the meter is not available.
  A.readLoudness = () => new Promise(res => {
    if (!meter.analysers.length) { res(null); return; }
    pollMeter();
    const m = { averageSquareLeft: meter.sum[0] / Math.max(1, meter.frames), averageSquareRight: meter.sum[1] / Math.max(1, meter.frames), frames: meter.frames };
    meter.sum = [0, 0]; meter.frames = 0;
    res(m);
  });
  // Sets the song level in dB, reached within about one beat from t0.
  A.setSongLevel = function(t0, db) { N.level.gain.setTargetAtTime(dbToGain(db), safeTime(t0), 0.15); };
  // route: { dest, pan, rev, pp }: destination, pan and sends. Returns false when the worklet is not available.
  function dx7Play(t, routeKey, route, patch, midi, dur, amp) {
    if (!dx7.ready || !DX7_PATCHES[patch]) return false;
    let r = dx7.routes.get(routeKey);
    if (!r) {
      const node = new AudioWorkletNode(ac, 'dx7-player', { numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [1], processorOptions: { patches: DX7_PATCHES } });
      const out = makeGain(1); node.connect(out);
      if (route.pan) { const p = makePanner(route.pan); connectInSeries(out, p, route.dest); } else out.connect(route.dest);
      if (route.rev) addSend(out, N.revIn, route.rev);
      if (route.pp) addSend(out, N.pingPongIn, route.pp);
      r = { node, out }; dx7.routes.set(routeKey, r);
    }
    r.node.port.postMessage({ type: 'note', on: t, off: t + Math.max(0.02, dur), midi, velocity: DX7_VELOCITY[patch] || 100, patch, amp: amp * DX7_LEVEL[patch] });
    return true;
  }
  A.dx7Reset = function() {
    dx7.routes.forEach(r => { r.node.port.postMessage({ type: 'stop' }); r.out.disconnect(); });
    dx7.routes.clear();
  };
  const dx7Of = id => LOGIC.INSTRUMENTS[id] && LOGIC.INSTRUMENTS[id].dx7;
  // DX7 level per thread, in dB: puts the median K-weighted level of the DX7 voices of each thread at the median of
  // the other voices of that thread (measured on offline renders).
  const DX7_THREAD_TRIM = { bass: dbToGain(4.7), harm: dbToGain(-4.9), hook: dbToGain(-6.1), counter: dbToGain(9.5) };
  // Chord notes spread from left to right, so the chords fill the stereo field while kick, bass and hook stay in the center.
  // A reference club track has its 400-1500 Hz side level 3-4 dB under the mid. HARM_SPREAD is a chosen default.
  const HARM_SPREAD = 0.6;
  const notePan = (i, n) => n > 1 ? HARM_SPREAD * (2 * i / (n - 1) - 1) : 0;
  // DX7 chord notes go to one of three voice routes (left, center, right), because each route is one mono worklet.
  // stringSeconds: delay from one note to the next, from low to high, as in a down strum.
  function dx7Chord(t, notes, base, patch, dur, amp, stringSeconds = 0) {
    const order = notes.map((m, i) => [m, i]).sort((a, b) => a[0] - b[0]);
    order.forEach(([m], k) => {
      const side = Math.round(notePan(k, notes.length) / HARM_SPREAD);
      dx7Play(t + k * stringSeconds, 'harm' + side, Object.assign({ pan: side * HARM_SPREAD }, base), patch, m, dur, amp * DX7_THREAD_TRIM.harm);
    });
  }

  // ---------- Counter-melody voices ----------
  // Second NES pulse channel at duty 1 (25%; nesdev wiki, APU Pulse). The level puts it at the median K-weighted
  // level of the other counter voices.
  const LINE_PULSE_LEVEL = 1.26;
  A.counter = function(t0, midi, dur, v) {
    const G = A.G, id = G.counterInst, t = safeTime(t0), dest = N.counterIn;
    if (id === 'lineepiano') { dx7EPiano(t, midi, v * 1.2, dest, t + dur); return; }
    if (id === 'linepulse') {
      const o = ac.createOscillator(), gg = ac.createGain(); o.setPeriodicWave(PULSE25); o.frequency.value = nesPulseHz(mtof(midi));
      setAt(gg.gain, 0.0001, t); rampLinear(gg.gain, LINE_PULSE_LEVEL * v, t + 0.002); gg.gain.setTargetAtTime(0.0001, t + dur, 0.02);
      connectInSeries(o, gg, dest); startAndStop([o], t, t + dur + 0.15);
      return;
    }
    if (dx7Of(id) && dx7Play(t, 'counter', { dest, rev: 0.2 * G.verb }, dx7Of(id), midi, dur, v * 0.5 * DX7_THREAD_TRIM.counter)) return;
    const hz = mtof(midi), lp = makeFilter('lowpass', 1800, 0.7), g = ac.createGain(), list = [];
    [-6, 6].forEach(dt => { const o = makeOscillator('sawtooth', hz); o.detune.value = dt; o.connect(lp); list.push(o); });
    setAt(g.gain, 0.0001, t); rampLinear(g.gain, v * 0.5, t + 0.08); setAt(g.gain, v * 0.5, t + Math.max(0.08, dur));
    rampLinear(g.gain, 0.0001, t + Math.max(0.08, dur) + 0.15);
    connectInSeries(lp, g, dest);
    startAndStop(list, t, t + Math.max(0.08, dur) + 0.2);
  };

  // ---------- Harmony ----------
  // JP-8000 Super Saw (Szabo 2010): side offsets from Table 1 scaled by the 11th-order detune curve at detune 0.7,
  // and gains from the fitted mix curves at mix 0.75 (centre 0.583, sides 0.593), scaled so the seven gains sum to 1.48.
  // Detune 0.7 and mix 0.75 are chosen defaults.
  const SAW7 = [[-39.2, -0.8, 0.212], [-22.3, -0.53, 0.212], [-6.9, -0.27, 0.212], [0, 0, 0.208], [7.0, 0.27, 0.212], [21.7, 0.53, 0.212], [37.4, 0.8, 0.212]];

  function harmOut(t, lpFrom, lpTo, lpT) {
    const E = A.energy, f = makeFilter('lowpass', Math.min(14000, lpFrom * (0.6 + 0.9 * E)), 1.1), hp = makeFilter('highpass', 150, 0.7);
    setAt(f.frequency, Math.min(14000, lpFrom * (0.6 + 0.9 * E)), t);
    if (lpTo) rampExponential(f.frequency, Math.max(250, lpTo * (0.6 + 0.9 * E)), t + lpT);
    hp.connect(f);
    return { input: hp, output: f };
  }

  function m1Note(t, hz, v, dest, end) {
    const car = makeOscillator('sine', hz), mod = makeOscillator('sine', hz * 3), mg = ac.createGain(), hg = ac.createGain();
    setAt(mg.gain, hz * 3 * 2.5, t); rampExponential(mg.gain, 1, t + 0.035);
    connectInSeries(mod, mg, car.frequency);
    setAt(hg.gain, 0.0001, t); rampLinear(hg.gain, 0.3 * v, t + 0.002); rampExponential(hg.gain, 0.0001, t + 0.15);
    connectInSeries(car, hg, dest);
    const bg = ac.createGain();
    setAt(bg.gain, 0.0001, t); rampLinear(bg.gain, v, t + 0.002); rampExponential(bg.gain, 0.0001, t + 0.42);
    bg.connect(dest);
    const list = [car, mod];
    [-6, 6].forEach(dt => { const o = ac.createOscillator(); o.setPeriodicWave(M1_WAVE); o.frequency.value = hz; o.detune.value = dt; o.connect(bg); list.push(o); });
    startAndStop(list, t, Math.min(end, t + 0.5));
  }

  // Detuned saw voices. Voices with the same pan and level share one gain and one panner (the panner is linear,
  // so the sound is the same); pass one buses object for all notes of a chord.
  function sawStack(t, hz, dest, end, voices, buses) {
    const list = [], shared = buses || {};
    (voices || SAW7).forEach(([dt, panPosition, a]) => {
      const key = panPosition + ':' + a;
      if (!shared[key]) { const og = makeGain(a), p = makePanner(panPosition); connectInSeries(og, p, dest); shared[key] = og; }
      const o = makeOscillator('sawtooth', hz);
      o.detune.value = dt; o.connect(shared[key]); list.push(o);
    });
    startAndStop(list, t, end);
    return list;
  }

  // Juno-60 voice. Each note has one DCO with a sawtooth and a sub square at half its frequency (Juno-60 service
  // notes: the square from the counter goes to a flip-flop that divides it in half), into the 4-pole 24 dB/oct IR3109
  // low-pass (Electric Druid; AMSynths). The sub level is a chosen default.
  const JUNO_SAW_LEVEL = 0.5, JUNO_SUB_LEVEL = 0.5;
  // Stab peak set so that the K-weighted level of a stab matches the supersaw stab.
  const JUNO_STAB_PEAK = 1.0;
  // Butterworth Q values of a 4-pole low-pass built from two biquads.
  const JUNO_POLE_Q = [0.5412, 1.3066];
  function junoNote(t, hz, dest, end) {
    const saw = makeOscillator('sawtooth', hz), sub = makeOscillator('square', hz / 2);
    connectInSeries(saw, makeGain(JUNO_SAW_LEVEL), dest);
    connectInSeries(sub, makeGain(JUNO_SAW_LEVEL * JUNO_SUB_LEVEL), dest);
    startAndStop([saw, sub], t, end);
  }
  function junoFilter(t, fromHz, toHz, glideSeconds) {
    const poles = JUNO_POLE_Q.map(q => makeFilter('lowpass', fromHz, q));
    poles.forEach(f => { setAt(f.frequency, fromHz, t); if (toHz) rampExponential(f.frequency, toHz, t + glideSeconds); });
    poles[0].connect(poles[1]);
    return { input: poles[0], output: poles[1] };
  }
  // Juno-60 Chorus I: two delay lines swept by one triangle LFO at 0.513 Hz between 1.66 and 5.35 ms, the right
  // line with the inverted sweep (measured, pendragon-andyh/Juno60; the service notes give 0.5 Hz). The dry and
  // wet levels are equal (a chosen default).
  const JUNO_CHORUS_HZ = 0.513, JUNO_DELAY_MIN_SECONDS = 0.00166, JUNO_DELAY_MAX_SECONDS = 0.00535;
  // Returns the input of a stereo chorus with the Juno-60 delay sweep at rateHz, into dest.
  function makeBbdChorus(dest, rateHz) {
    const input = makeGain(1), center = (JUNO_DELAY_MIN_SECONDS + JUNO_DELAY_MAX_SECONDS) / 2;
    const depth = (JUNO_DELAY_MAX_SECONDS - JUNO_DELAY_MIN_SECONDS) / 2, lfo = makeOscillator('triangle', rateHz);
    connectInSeries(input, makeGain(0.5), dest);
    [[-1, depth], [1, -depth]].forEach(([pan, sweep]) => {
      const line = ac.createDelay(0.01); line.delayTime.value = center;
      connectInSeries(lfo, makeGain(sweep), line.delayTime);
      connectInSeries(input, line, makeGain(0.5), makePanner(pan), dest);
    });
    lfo.start();
    return input;
  }
  let junoChorusNode = null;
  function junoChorusIn() {
    if (!junoChorusNode) junoChorusNode = makeBbdChorus(N.harmIn, JUNO_CHORUS_HZ);
    return junoChorusNode;
  }

  // Time from one string to the next in a strummed guitar chord: the median of three players (11, 13 and 23 ms;
  // Freire et al. 2018, Table 3).
  const STRUM_STRING_SECONDS = 0.013;
  A.harmHit = function(t0, notes, dur, v) {
    const G = A.G, id = G.rack[6], t = safeTime(t0), E = A.energy, soft = G.isSoft ? 0.7 : 1;
    if (id === 'ksguitar') {
      const lp = makeFilter('lowpass', 2500 + 4000 * E, 0.7); lp.connect(N.harmIn);
      notes.forEach((m, i) => {
        const src = ac.createBufferSource(), g = makeGain(0.42 * v * soft), p = makePanner(i % 2 ? 0.25 : -0.25);
        src.buffer = karplusStrongBuffer(m, 0.994, 0.6);
        connectInSeries(src, g, p, lp);
        const st = t + i * STRUM_STRING_SECONDS; g.gain.setValueAtTime(0.42 * v * soft, st); g.gain.setTargetAtTime(0, st + dur + 0.25, 0.08);
        src.start(st); src.stop(st + Math.min(1.1, dur + 0.6));
      });
      addSend(lp, N.revIn, 0.28 * G.verb);
      return;
    }
    if (id === 'junostab') {
      const d = 0.32, lift = 0.6 + 0.9 * E, f = junoFilter(t, Math.min(14000, 3200 * lift), Math.max(250, 560 * lift), d * 0.85);
      const hp = makeFilter('highpass', 150, 0.7), g = ac.createGain(), amp = JUNO_STAB_PEAK * v * soft / Math.sqrt(notes.length);
      setAt(g.gain, 0.0001, t); rampLinear(g.gain, amp, t + 0.004); rampExponential(g.gain, 0.0001, t + d);
      notes.forEach(m => junoNote(t, mtof(m), g, t + d + 0.05));
      connectInSeries(g, hp, f.input); f.output.connect(junoChorusIn());
      addSend(f.output, N.revIn, 0.32 * G.verb); addSend(f.output, N.pingPongIn, 0.22);
      return;
    }
    if (dx7Of(id)) {
      const amp = 0.5 * v * soft / Math.sqrt(notes.length);
      dx7Chord(t, notes, { dest: N.harmIn, rev: 0.3 * G.verb, pp: 0.12 }, dx7Of(id), dur, amp, G.harmPlay === 'strum' ? STRUM_STRING_SECONDS : 0);
      return;
    }
    if (id === 'fmrhodes') {
      const g = makeGain(0.55 * v * soft / Math.sqrt(notes.length)); g.connect(N.autopan);
      notes.forEach(m => dx7EPiano(t, m, 1, g, t + dur));
      addSend(g, N.revIn, 0.3 * G.verb);
      return;
    }
    if (id === 'm1piano') {
      const o = harmOut(t, 3600, 900, 0.3), g = makeGain(0.34 * v * soft / Math.sqrt(notes.length));
      g.connect(o.input); o.output.connect(N.harmIn);
      notes.forEach((m, i) => { const p = makePanner(notePan(i, notes.length)); p.connect(g); m1Note(t, mtof(m), 1, p, t + dur + 0.1); });
      addSend(o.output, N.revIn, 0.24 * G.verb); addSend(o.output, N.pingPongIn, 0.16);
      return;
    }
    const d = 0.32, o = harmOut(t, 3200, 560, d * 0.85), g = ac.createGain(), amp = 0.5 * v * soft / Math.sqrt(notes.length);
    setAt(g.gain, 0.0001, t); rampLinear(g.gain, amp, t + 0.004); rampExponential(g.gain, 0.0001, t + d);
    g.connect(o.input); o.output.connect(N.harmIn);
    const buses = {};
    notes.forEach(m => sawStack(t, mtof(m), g, t + d + 0.05, null, buses));
    addSend(o.output, N.revIn, 0.32 * G.verb); addSend(o.output, N.pingPongIn, 0.22);
  };

  // Sustained harmony for one bar: pad, gated supersaw, chip arpeggio, Juno stab or DX7 voice. pattern: 16 gate steps.
  // Pad: a chord that repeats in the next bar ties over with no second attack, a chord change crossfades at the bar line,
  // and the low-pass opens and closes once over PAD_SWEEP_BARS bars (a reference club track sweeps its pad over 10-18 bars;
  // 16 is a chosen default on the phrase grid).
  const PAD_SWEEP_BARS = 16, PAD_ATTACK_SECONDS = 0.08, PAD_RELEASE_TAU = 0.12, PAD_TAIL_SECONDS = 0.6;
  // The two detuned saws of each pad note pan apart (a chosen default toward the measured width, see HARM_SPREAD).
  // With the equal-power panner, the pad is 1.8 dB lower in a mono sum than at the center.
  const PAD_PAN = 0.8;
  let padHeld = null;
  // info.bar: bar index for the filter cycle.
  A.harmBar = function(t0, notes, barDur, pattern, info) {
    const G = A.G, id = G.rack[6], t = safeTime(t0), E = A.energy, sd = A.stepDur, steps = Math.round(barDur / sd);
    if (G.harmPlay === 'gate') {
      const o = harmOut(t, 5200), gate = ac.createGain(), amp = 0.55 / Math.sqrt(notes.length);
      gate.gain.value = 0; setAt(gate.gain, 0, t);
      for (let s = 0; s < steps; s++) if (pattern[s]) {
        const a = t + s * sd; setAt(gate.gain, 0, a); rampLinear(gate.gain, amp, a + 0.003); setAt(gate.gain, amp, a + sd * 0.7); rampLinear(gate.gain, 0, a + sd * 0.7 + 0.008);
      }
      gate.connect(o.input); o.output.connect(N.harmIn);
      const buses = {};
      notes.forEach(m => sawStack(t, mtof(m), gate, t + barDur + 0.05, null, buses));
      addSend(o.output, N.revIn, 0.3 * G.verb); addSend(o.output, N.pingPongIn, 0.2);
      return;
    }
    if (G.harmPlay === 'arp') {
      const o = ac.createOscillator(), g = ac.createGain(), lp = makeFilter('lowpass', 7000, 0.7);
      o.setPeriodicWave(PULSE25);
      const seq = notes.concat(notes.slice(1, -1).reverse()).map(m => m + 12);
      g.gain.value = 0;
      for (let s = 0; s < steps; s++) {
        const a = t + s * sd; setAt(o.frequency, mtof(seq[s % seq.length]), a);
        setAt(g.gain, 0.0001, a); rampLinear(g.gain, 0.3, a + 0.002); rampExponential(g.gain, 0.0001, a + sd * 0.85);
      }
      connectInSeries(o, g, lp, N.harmIn); o.start(t); o.stop(t + barDur + 0.02);
      addSend(lp, N.pingPongIn, 0.18);
      return;
    }
    if (id === 'junostab') {
      const lift = 0.6 + 0.9 * E, f = junoFilter(t, Math.min(12000, Math.sqrt(650 * 2600) * lift));
      const g = ac.createGain(), amp = 0.42 / Math.sqrt(notes.length), hp = makeFilter('highpass', 150, 0.7), releaseAt = t + barDur * 0.97;
      setAt(g.gain, 0.0001, t); rampLinear(g.gain, amp, t + PAD_ATTACK_SECONDS); setAt(g.gain, amp, releaseAt);
      g.gain.setTargetAtTime(0.0001, releaseAt, PAD_RELEASE_TAU);
      notes.forEach(m => junoNote(t, mtof(m), g, t + barDur + PAD_TAIL_SECONDS));
      connectInSeries(g, hp, f.input); f.output.connect(junoChorusIn());
      addSend(f.output, N.revIn, 0.3 * G.verb);
      return;
    }
    if (dx7Of(id)) {
      const amp = 0.42 / Math.sqrt(notes.length);
      dx7Chord(t, notes, { dest: N.harmIn, rev: 0.3 * G.verb, pp: 0.12 }, dx7Of(id), barDur * 0.97, amp);
      return;
    }
    const dark = id === 'darkpad', amp = 0.42 / Math.sqrt(notes.length), lift = 0.6 + 0.9 * E;
    // The cycle runs from the geometric middle to the top of the pad range, so the average cutoff stays near that of one fast rise per bar.
    const bottom = Math.min(12000, (dark ? 450 : 650) * lift), hi = Math.min(12000, (dark ? 1400 : 2600) * lift), lo = Math.sqrt(bottom * hi);
    const bar = info && info.bar != null ? info.bar : 0, end = t + barDur + PAD_TAIL_SECONDS;
    const key = id + ':' + notes.join(',');
    let held = padHeld;
    if (held && held.key === key && held.G === G && Math.abs(held.releaseAt - t) < 0.002) {
      held.g.gain.cancelScheduledValues(t); setAt(held.g.gain, amp, t);
      held.oscs.forEach(o => o.stop(end));
    } else {
      const o = harmOut(t, dark ? 500 : 650, null), g = ac.createGain();
      setAt(g.gain, 0.0001, t); rampLinear(g.gain, amp, t + PAD_ATTACK_SECONDS);
      let src = g;
      if (dark) {
        const f1 = makeFilter('bandpass', 500, 4), f2 = makeFilter('bandpass', 900, 5), mix = makeGain(2.2);
        g.connect(f1); g.connect(f2); f1.connect(mix); f2.connect(mix); src = mix;
      }
      src.connect(o.input); o.output.connect(N.harmIn);
      const oscs = [], buses = {};
      notes.forEach(m => {
        const hz = mtof(m);
        if (id === 'supersaw') oscs.push(...sawStack(t, hz, g, end, null, buses));
        else {
          const list = [];
          [[-8, -PAD_PAN], [8, PAD_PAN]].forEach(([dt, panPosition]) => { const s = makeOscillator('sawtooth', hz), sg = makeGain(0.5), p = makePanner(panPosition); s.detune.value = dt; connectInSeries(s, sg, p, g); list.push(s); });
          if (!dark) { const sp = makeOscillator('triangle', hz * 2), spg = makeGain(0.15); connectInSeries(sp, spg, g); list.push(sp); }
          startAndStop(list, t, end); oscs.push(...list);
        }
      });
      addSend(o.output, N.revIn, 0.55 * G.verb);
      held = padHeld = { key, G, g, filter: o.output, oscs, releaseAt: 0 };
    }
    const f = held.filter.frequency, n = 4;
    f.cancelScheduledValues(t);
    for (let k = 0; k <= n; k++) {
      const ph = ((bar + k / n) % PAD_SWEEP_BARS) / PAD_SWEEP_BARS, hz = lo * Math.pow(hi / lo, (1 - Math.cos(2 * Math.PI * ph)) / 2);
      if (k === 0) setAt(f, hz, t); else f.linearRampToValueAtTime(hz, t + barDur * k / n);
    }
    held.g.gain.setTargetAtTime(0.0001, t + barDur, PAD_RELEASE_TAU);
    held.releaseAt = t + barDur;
  };

  // ---------- Hook ----------
  // Women's average formants (Peterson & Barney 1952, Table II: heed, head, hod, haw'd, who'd).
  const FORMANT = { a: [850, 1220, 2810], e: [610, 2330, 2990], i: [310, 2790, 3310], o: [590, 920, 2710], u: [370, 950, 2670] };
  const SOFT_CURVE = tanhCurve(1.4);
  const VOCAL_FORMANT_BANDS = [[8, 1], [10, 0.65], [12, 0.35]];
  // RMS of the formant sum into the shaper: no sample reaches the curve's clamp at +-1 over midi 63-99.
  // VOCAL_CHOP_LEVEL puts the K-weighted level of the chop at the median of the other hook voices.
  const VOCAL_DRIVE_RMS = 0.35, VOCAL_CHOP_LEVEL = 0.42;
  // Sopranos raise R1 to f0 when f0 is above the vowel's R1 (Joliveau, Smith & Wolfe 2004), so F1 never sits
  // under the fundamental.
  function vocalFormants(vowel, hz) { const F = FORMANT[vowel].slice(); F[0] = Math.max(F[0], hz); return F; }
  // RMS of two sawtooths at hz through the band-pass formants, from the band-pass response at each harmonic.
  function vocalFormantRms(hz, F) {
    let sum = 0;
    for (let k = 1; k * hz < ac.sampleRate / 2; k++) {
      let h = 0;
      VOCAL_FORMANT_BANDS.forEach(([q, a], j) => { const r = k * hz / F[j] - F[j] / (k * hz); h += a / Math.sqrt(1 + q * q * r * r); });
      sum += (2 / (Math.PI * k) * h) ** 2;
    }
    return Math.sqrt(sum);
  }

  // NES pulse channel (nesdev wiki, APU Pulse): duty 2 is 50%, and the tone is f = fCPU / (16 (t + 1)) for an 11-bit
  // timer t; the NTSC CPU clock is 21.477272 MHz / 12 (nesdev wiki, Cycle reference chart).
  const NES_CPU_HZ = 21477272 / 12, NES_SQUARE_LEVEL = 0.2;
  function nesPulseHz(hz) {
    const timer = Math.max(8, Math.min(2047, Math.round(NES_CPU_HZ / (16 * hz) - 1)));
    return NES_CPU_HZ / (16 * (timer + 1));
  }

  // Hoover after the Alpha Juno "What the" tone: one DCO that mixes the PWM sawtooth (Sawtooth 03: flat parts of
  // LFO-varied width in each ramp) and the PWM pulse (Pulse 03), a sub oscillator, a 24 dB/oct low-pass and the
  // chorus (Alpha Juno-2 manual, DCO and chorus pages). Chosen defaults: the PWM and chorus rates (the manual gives
  // 0-127 values only), the width ranges, the levels, the pitch rise and the sub one octave down, which keeps the
  // hook above the bass line.
  const HOOVER_PWM_HZ = 6, HOOVER_CHORUS_HZ = 1.2, HOOVER_DC_BLOCK_HZ = 20;
  const HOOVER_SAW_MAX_STEEPNESS = 2, HOOVER_PULSE_MAX_THRESHOLD = 0.8;
  const HOOVER_SAW_LEVEL = 0.3, HOOVER_PULSE_LEVEL = 0.3, HOOVER_SUB_LEVEL = 0.25;
  const CLAMP_CURVE = new Float32Array([-1, 1]);
  let hooverChorusNode = null;
  function hooverChorusIn() {
    if (!hooverChorusNode) hooverChorusNode = makeBbdChorus(N.hookLP, HOOVER_CHORUS_HZ);
    return hooverChorusNode;
  }
  // Returns the sources to start. The sawtooth ramp is made k times steeper and clamped at +1, so it holds flat
  // for 1 - 1/k of each period; the pulse is the sawtooth compared against a threshold that the LFO moves.
  function hooverDco(t, hz, out) {
    const saw = makeOscillator('sawtooth'), sub = makeOscillator('square'), lfo = makeOscillator('triangle', HOOVER_PWM_HZ);
    [[saw, hz], [sub, hz / 2]].forEach(([o, f]) => { setAt(o.frequency, f * 0.84, t); rampExponential(o.frequency, f, t + 0.09); });
    const half = (HOOVER_SAW_MAX_STEEPNESS - 1) / 2, steep = makeGain(1 + half), lift = ac.createConstantSource();
    lift.offset.value = half;
    connectInSeries(lfo, makeGain(half), steep.gain); connectInSeries(lfo, makeGain(half), lift.offset);
    const sawClamp = makeShaper(CLAMP_CURVE, '4x');
    saw.connect(steep); steep.connect(sawClamp); lift.connect(sawClamp);
    connectInSeries(sawClamp, makeGain(HOOVER_SAW_LEVEL), out);
    const threshold = ac.createConstantSource(), compare = makeGain(24), pulseClamp = makeShaper(CLAMP_CURVE, '4x');
    threshold.offset.value = -HOOVER_PULSE_MAX_THRESHOLD / 2;
    connectInSeries(lfo, makeGain(-HOOVER_PULSE_MAX_THRESHOLD / 2), threshold.offset);
    saw.connect(compare); threshold.connect(compare);
    connectInSeries(compare, pulseClamp, makeGain(HOOVER_PULSE_LEVEL), out);
    connectInSeries(sub, makeGain(HOOVER_SUB_LEVEL), out);
    return [saw, sub, lfo, lift, threshold];
  }
  A.hook = function(t0, midi, v, dur, info) {
    const G = A.G, id = G.rack[7], t = safeTime(t0), E = A.energy, g = A.grit, hz = mtof(midi), dest = N.hookLP;
    if (id === 'vocalchop') {
      const d = Math.min(dur, 0.32), pair = G.vowels[(info.s >> 1) % 8], V0 = vocalFormants(pair[0], hz), V1 = vocalFormants(pair[1], hz);
      const src = makeGain(1), list = [];
      [0, 6].forEach(dt => {
        const o = makeOscillator('sawtooth'); o.detune.value = dt;
        setAt(o.frequency, hz * 0.94, t); rampExponential(o.frequency, hz, t + 0.022);
        o.connect(src); list.push(o);
      });
      const vib = makeOscillator('sine', 5.8), vg = makeGain(0); setAt(vg.gain, 0, t); setAt(vg.gain, 0, t + 0.12); rampLinear(vg.gain, 18, t + 0.2);
      vib.connect(vg); list.forEach(o => vg.connect(o.detune)); list.push(vib);
      const mix = makeGain(VOCAL_DRIVE_RMS / Math.max(vocalFormantRms(hz, V0), vocalFormantRms(hz, V1)));
      VOCAL_FORMANT_BANDS.forEach(([q, a], k) => {
        const f = makeFilter('bandpass', V0[k], q), fg = makeGain(a);
        setAt(f.frequency, V0[k], t); rampLinear(f.frequency, V1[k], t + 0.045);
        connectInSeries(src, f, fg, mix);
      });
      const env = ac.createGain(), sh = makeShaper(SOFT_CURVE);
      setAt(env.gain, 0.0001, t); rampLinear(env.gain, v * VOCAL_CHOP_LEVEL, t + 0.006); env.gain.setTargetAtTime(0.0001, t + d, 0.03);
      connectInSeries(mix, sh, env, dest);
      addSend(env, N.pingPongIn, 0.36); addSend(env, N.revIn, 0.22 * G.verb);
      startAndStop(list, t, t + d + 0.2);
      return;
    }
    if (id === 'ksguitar') {
      const src = ac.createBufferSource(), gg = makeGain(0.7 * v); src.buffer = karplusStrongBuffer(midi, 0.995, 0.75);
      connectInSeries(src, gg, dest); src.start(t); src.stop(t + Math.min(1.1, dur + 0.8));
      addSend(gg, N.revIn, 0.25 * G.verb); addSend(gg, N.pingPongIn, 0.15);
      return;
    }
    if (dx7Of(id) && dx7Play(t, 'hook', { dest, rev: 0.3 * G.verb, pp: 0.3 }, dx7Of(id), midi, dur, 0.6 * v * DX7_THREAD_TRIM.hook)) return;
    if (id === 'cowlead') { const o = cowbell(t, 0.8 * v, dest, mtof(midi + 12), true); addSend(o, N.pingPongIn, 0.28); addSend(o, N.revIn, 0.2 * G.verb); return; }
    if (id === 'nessquare') {
      const o = ac.createOscillator(), gg = ac.createGain(), lp = makeFilter('lowpass', 9000, 0.7);
      o.setPeriodicWave(PULSE50); o.frequency.value = nesPulseHz(hz);
      setAt(gg.gain, 0.0001, t); rampLinear(gg.gain, NES_SQUARE_LEVEL * v, t + 0.002); gg.gain.setTargetAtTime(0.0001, t + dur, 0.02);
      connectInSeries(o, gg, lp, dest); startAndStop([o], t, t + dur + 0.15);
      addSend(lp, N.pingPongIn, 0.2);
      return;
    }
    if (id === 'pulselead') {
      const o = ac.createOscillator(), gg = ac.createGain(), lp = makeFilter('lowpass', 9000, 0.7);
      o.setPeriodicWave(PULSE125); o.frequency.value = hz;
      const vib = makeOscillator('sine', 5.5), vg = makeGain(0); setAt(vg.gain, 0, t + 0.12); rampLinear(vg.gain, 15, t + 0.2); connectInSeries(vib, vg, o.detune);
      setAt(gg.gain, 0.0001, t); rampLinear(gg.gain, 0.32 * v, t + 0.002); setAt(gg.gain, 0.26 * v, t + 0.03); gg.gain.setTargetAtTime(0.0001, t + dur, 0.02);
      connectInSeries(o, gg, lp, dest); startAndStop([o, vib], t, t + dur + 0.15);
      addSend(lp, N.pingPongIn, 0.2);
      return;
    }
    if (id === 'arp16') {
      const f = makeFilter('lowpass', 5000 * (0.6 + 0.6 * E), 3), gg = ac.createGain(), d = Math.min(dur, 0.12);
      setAt(f.frequency, Math.min(14000, 5000 * (0.6 + 0.6 * E)), t); rampExponential(f.frequency, 800, t + d);
      setAt(gg.gain, 0.0001, t); rampLinear(gg.gain, 0.5 * v, t + 0.002); rampExponential(gg.gain, 0.0001, t + d + 0.04);
      const a = makeOscillator('sawtooth', hz), b = makeOscillator('square', hz); b.detune.value = 7;
      const bg = makeGain(0.4); a.connect(f); connectInSeries(b, bg, f);
      connectInSeries(f, gg, dest); startAndStop([a, b], t, t + d + 0.08);
      addSend(gg, N.pingPongIn, 0.45); addSend(gg, N.revIn, 0.18 * G.verb);
      return;
    }
    if (id === 'hoover') {
      const d = Math.min(dur, 0.45), end = t + d + 0.3, gg = ac.createGain(), sh = makeShaper(tanhCurve(1.6 + 2 * g));
      const vcf = junoFilter(t, 3200 * (0.6 + 0.7 * E)), dcBlock = makeFilter('highpass', HOOVER_DC_BLOCK_HZ, 0.7);
      const list = hooverDco(t, hz, dcBlock);
      dcBlock.connect(vcf.input);
      setAt(gg.gain, 0.0001, t); rampLinear(gg.gain, 0.4 * v, t + 0.01); gg.gain.setTargetAtTime(0.0001, t + d, 0.05);
      connectInSeries(vcf.output, sh, gg, hooverChorusIn());
      startAndStop(list, t, end);
      addSend(gg, N.revIn, 0.3 * G.verb); addSend(gg, N.pingPongIn, 0.2);
      return;
    }
    // sawlead: 7-voice supersaw lead.
    const d = Math.max(0.12, Math.min(dur, 0.5)), f = makeFilter('lowpass', 7200 * (0.65 + 0.85 * E), 1.6), gg = ac.createGain();
    setAt(f.frequency, Math.min(15000, 7200 * (0.65 + 0.85 * E)), t); rampExponential(f.frequency, Math.max(500, 1800 * (0.65 + 0.85 * E)), t + d * 0.7);
    setAt(gg.gain, 0.0001, t); rampLinear(gg.gain, 0.42 * v, t + 0.005); setAt(gg.gain, 0.42 * v, t + d * 0.6); gg.gain.setTargetAtTime(0.0001, t + d * 0.6, 0.06);
    const hp = makeFilter('highpass', 220, 0.7); connectInSeries(hp, f, gg, dest);
    sawStack(t, hz, hp, t + d + 0.3);
    addSend(gg, N.pingPongIn, 0.34); addSend(gg, N.revIn, 0.3 * G.verb);
  };

  // ---------- Effects ----------
  A.crash = function(t0, v) {
    const t = safeTime(t0), g = noiseHit(t, 1.5, white, 'highpass', CRASH_HIGHPASS_HZ, 0.7, v, N.drum);
    addSend(g, N.revIn, 0.32);
  };
  A.riser = function(t0, d, v) {
    const G = A.G, t = safeTime(t0); v = v || 0.22;
    const n = playNoise(t, d + 0.1), f = makeFilter('bandpass', 300, 1.5), g = ac.createGain();
    setAt(f.frequency, 300, t); rampExponential(f.frequency, 9500, t + d);
    setAt(g.gain, 0.0001, t); rampLinear(g.gain, v, t + d); rampLinear(g.gain, 0.0001, t + d + 0.05);
    connectInSeries(n, f, g, N.drum);
    const o = makeOscillator('sawtooth'), og = ac.createGain(), rlp = makeFilter('lowpass', 2400, 1);
    setAt(o.frequency, mtof(G.low + 36), t); rampExponential(o.frequency, mtof(G.low + 60), t + d);
    setAt(og.gain, 0.0001, t); rampLinear(og.gain, v * 0.22, t + d); rampLinear(og.gain, 0.0001, t + d + 0.05);
    connectInSeries(o, rlp, og, N.drum); addSend(og, N.revIn, 0.42);
    o.start(t); o.stop(t + d + 0.1);
  };
  A.downlift = function(t0, d) {
    const t = safeTime(t0), n = playNoise(t, d + 0.1), f = makeFilter('lowpass', 9000, 1), g = ac.createGain();
    setAt(f.frequency, 9000, t); rampExponential(f.frequency, 200, t + d);
    setAt(g.gain, 0.18, t); rampExponential(g.gain, 0.0001, t + d);
    connectInSeries(n, f, g, N.drum); addSend(g, N.revIn, 0.3);
  };
  A.impact = function(t0) {
    const G = A.G, t = safeTime(t0), o = makeOscillator('sine'), g = ac.createGain();
    setAt(o.frequency, G.kickHz * 3.4, t); rampExponential(o.frequency, Math.max(26, G.kickHz * 0.75), t + 0.55);
    setAt(g.gain, 0.0001, t); rampLinear(g.gain, 0.58, t + 0.005); rampExponential(g.gain, 0.0001, t + 1.35);
    connectInSeries(o, g, N.drum); startAndStop([o], t, t + 1.45);
  };

  // ---------- Held bed ----------
  // Persistent voices hold the chord through the bar and glide to the next chord. A gain stage ducks on each beat.
  const BED_WAVE = { sawbed: 'sawtooth' };
  // Pan of the two detuned oscillators of each bed voice (a chosen default toward the width of a reference club track).
  const BED_PAN = 0.6;
  let bed = null;
  function destroyBed() {
    if (!bed) return;
    const t = ac.currentTime;
    bed.amp.gain.cancelScheduledValues(t); bed.amp.gain.setTargetAtTime(0, t, 0.05);
    const fading = bed; bed = null;
    fading.oscs.forEach(o => { try { o.stop(t + 0.4); } catch (e) {} });
    setTimeout(() => { try { fading.pump.disconnect(); } catch (e) {} }, 800);
  }
  function buildBed(G) {
    destroyBed();
    // With rendered music the bed plays in a render part; a live bed would have no output.
    if (!G.bed || renderInput) return;
    const b = G.bed, t = ac.currentTime, wave = BED_WAVE[b.inst] || 'sawtooth';
    const lp = makeFilter('lowpass', b.cutoffLow, b.resonance), hp = makeFilter('highpass', 110, 0.7);
    const amp = makeGain(0), pump = makeGain(1);
    connectInSeries(lp, hp, amp, pump, N.bus[8]);
    addSend(pump, N.revIn, b.reverbSend); addSend(pump, N.pingPongIn, b.delaySend);
    const drift = makeOscillator('sine', b.driftHz), up = makeGain(b.detuneCents * 0.5), down = makeGain(-b.detuneCents * 0.5);
    drift.connect(up); drift.connect(down);
    const voices = [], oscs = [drift];
    for (let v = 0; v < 5; v++) {
      const vg = makeGain(0); vg.connect(lp);
      const pair = [-1, 1].map(sign => {
        const o = makeOscillator(wave, 110); o.detune.value = sign * b.detuneCents;
        (sign < 0 ? up : down).connect(o.detune);
        const panPosition = makePanner(sign * BED_PAN), og = makeGain(0.5); connectInSeries(o, og, panPosition, vg);
        oscs.push(o); return o;
      });
      voices.push({ gain: vg, pair });
    }
    oscs.forEach(o => o.start(t));
    bed = { lp, amp, pump, voices, oscs, G, isFresh: true };
  }
  A.removeBed = () => destroyBed();
  // A render segment that starts at a seam fades its own bed in while the bed of the segment before it fades out.
  const BED_SEAM_SECONDS = 0.03;
  A.isSeamEntry = false;
  // Fades the held bed out at t0 (the segment before a seam).
  A.endHeld = function(t0) {
    if (!bed) return;
    const t = safeTime(t0), g = bed.amp.gain;
    g.cancelScheduledValues(t); g.setValueAtTime(g.value, t); g.linearRampToValueAtTime(0, t + BED_SEAM_SECONDS);
  };
  // Schedules one bar of the bed. notes: MIDI chord or null for silence. info.bar: bar index for the filter cycle.
  A.bedBar = function(t0, notes, barDur, info) {
    if (!bed || bed.G !== A.G) return;
    const b = A.G.bed, t = safeTime(t0), E = A.energy;
    if (!notes) { bed.amp.gain.cancelScheduledValues(t); bed.amp.gain.setTargetAtTime(0, t, 0.25); return; }
    const per = 1 / Math.sqrt(notes.length), isFirst = bed.isFresh;
    bed.isFresh = false;
    bed.voices.forEach((v, k) => {
      const m = notes[k];
      if (isFirst) v.gain.gain.setValueAtTime(m == null ? 0 : per, t);
      else v.gain.gain.setTargetAtTime(m == null ? 0 : per, t, 0.03);
      if (m != null) v.pair.forEach(o => isFirst ? o.frequency.setValueAtTime(mtof(m), t) : o.frequency.setTargetAtTime(mtof(m), t, 0.025));
    });
    bed.amp.gain.cancelScheduledValues(t);
    if (isFirst && A.isSeamEntry && t < BED_SEAM_SECONDS) { bed.amp.gain.setValueAtTime(0, t); bed.amp.gain.linearRampToValueAtTime(b.level, t + BED_SEAM_SECONDS); }
    else bed.amp.gain.setTargetAtTime(b.level, t, 0.12);
    const f = bed.lp.frequency, lift = 0.75 + 0.5 * E, cyc = b.cycleBars, n = 8;
    f.cancelScheduledValues(t);
    for (let k = 0; k <= n; k++) {
      const ph = ((info.bar + k / n) % cyc) / cyc, shape = (1 - Math.cos(2 * Math.PI * ph)) / 2;
      const hz = Math.min(16000, b.cutoffLow * Math.pow(b.cutoffHigh / b.cutoffLow, shape) * lift);
      if (k === 0) f.setValueAtTime(hz, t); else f.linearRampToValueAtTime(hz, t + barDur * k / n);
    }
  };
  // Ducks the bed on one beat: a fast drop, then a release back to full level.
  A.bedPump = function(t0) {
    if (!bed || bed.G !== A.G) return;
    const b = A.G.bed, t = safeTime(t0), rel = b.pumpReleaseSeconds;
    const g = bed.pump.gain;
    g.setTargetAtTime(Math.max(0.0001, 1 - b.pumpDepth), t, 0.003);
    g.setTargetAtTime(1, t + 0.012, rel / 4);
  };

  // ---------- Public triggers ----------
  A.kick = kick;
  A.back = back;
  A.amen = amenSlice;
  A.time = time;
  A.cym = cym;
  A.color = color;
  A.bass = bass;
  // Thread of each trigger, for its effect sends.
  const SEND_SLOT_OF_TRIGGER = { kick: 0, back: 1, amen: 1, time: 2, cym: 3, color: 4, bass: 5, harmHit: 6, harmBar: 6, hook: 7, bedBar: 8, bedPump: 8, counter: 9 };
  Object.entries(SEND_SLOT_OF_TRIGGER).forEach(([name, slot]) => {
    const trigger = A[name];
    A[name] = function(...args) {
      const outerSlot = sendSlot; sendSlot = slot;
      try { return trigger.apply(this, args); } finally { sendSlot = outerSlot; }
    };
  });

  // ---------- Measurement ----------
  // Band (0 to 5, or -1 outside every band) of each bin of the 2048-point tap spectrum.
  const BIN_COUNT = 1024, spectrum = new Float32Array(BIN_COUNT);
  const bandOfBin = Int8Array.from({ length: BIN_COUNT }, (_, bin) => {
    const hz = bin * fs / 2048, edges = LOGIC.BAND_EDGES;
    let band = -1;
    edges.slice(0, 6).forEach((bottom, index) => { if (hz >= bottom && hz < edges[index + 1]) band = index; });
    return band;
  });
  // Live engine with rendered music: stops the always-on music sources and cuts the music side from N.song.
  // Returns one input: channels 0-1 are the music, channels 2-11 feed the thread taps.
  let renderInput = null;
  A.useRenderedMusic = function() {
    if (renderInput) return renderInput;
    N.metalOsc.forEach(o => { try { o.stop(); } catch (e) {} });
    if (N.autopanLfo) try { N.autopanLfo.stop(); } catch (e) {}
    destroyBed();
    N.drum.disconnect(N.wowIn); N.duck.disconnect(N.wowIn);
    renderInput = ac.createChannelSplitter(2 + N.tap.length);
    const merge = ac.createChannelMerger(2);
    renderInput.connect(merge, 0, 0); renderInput.connect(merge, 1, 1); merge.connect(N.wowIn);
    N.tap.forEach((an, s) => { N.bus[s].disconnect(an); renderInput.connect(an, 2 + s); });
    return renderInput;
  };
  // Music render engine: cuts the DJ stage and the master, and returns the music bus and the thread buses.
  A.musicCapture = function() {
    N.song.disconnect(); N.limit.disconnect();
    N.tap.forEach((an, s) => N.bus[s].disconnect(an));
    return { song: N.song, buses: N.bus };
  };
  // Returns the summed linear magnitude per band for each slot tap, or null for a slot with too little signal.
  // Bins below -85 dB and the DC bin do not count.
  A.measure = () => N.tap.map(tap => {
    tap.getFloatFrequencyData(spectrum);
    const magnitude = Array(6).fill(0);
    spectrum.forEach((db, bin) => {
      if (bin > 0 && db > -85 && bandOfBin[bin] >= 0) magnitude[bandOfBin[bin]] += Math.pow(10, db / 20);
    });
    return magnitude.reduce((total, part) => total + part, 0) > 0.02 ? magnitude : null;
  });
  return A;
}

// ---------- Render-ahead of the music ----------
// The music side (voices, thread buses, reverbs, delays, sidechain duck) renders ahead in offline contexts,
// so the live audio thread runs only the DJ stage and the master. Each offline context renders one segment
// in steps; at each pause the step is read from analysers and played into the live engine.
// The next segment starts at a bar line; the previous one renders RENDER_TAIL_SECONDS more for the reverb and delay
// tails, and both play summed.
const RENDER_STEP_FRAMES = 128 * 94;
const RENDER_LEAD_SECONDS = 1.0;
const RENDER_START_SECONDS = 0.4;
// The next renderer starts where the audio of the previous renderer ends, at most RENDER_HANDOFF_MAX_SECONDS ahead
// (chosen default: a longer value gives fewer clock pauses when the song changes, but the next song starts later).
const RENDER_HANDOFF_MAX_SECONDS = 1.0;
const RENDER_SEGMENT_SECONDS = 30;
const RENDER_TAIL_SECONDS = 4;
const RENDER_MARGIN_SECONDS = 24;
// The previous segment fades out over the last part of its tail, so a long delay tail does not stop abruptly.
const RENDER_TAIL_FADE_SECONDS = 1;
// The live clock pauses when less than RENDER_LOW_SECONDS is ready, and goes on at RENDER_RESUME_SECONDS.
const RENDER_LOW_SECONDS = 0.08, RENDER_RESUME_SECONDS = 0.5;

const isRenderAheadSupported = () => typeof OfflineAudioContext === 'function' && typeof OfflineAudioContext.prototype.suspend === 'function'
  && typeof AnalyserNode === 'function' && typeof AnalyserNode.prototype.getFloatTimeDomainData === 'function';

// Render parts: each part is one offline context, and each offline context renders on its own thread, so the
// parts render at the same time. A voice plays only in the part that owns it; calls that change shared nodes
// (space, duck release, section reset) and all state and automation reach every part. Reverb, delay and the
// duck are linear, so the sum of the parts equals one engine with all the voices. A part without the drums
// gets the duck of each kick with no kick sound.
// The hook, the chords, and the bass with the bed are the largest render loads, so each has its own part.
const RENDER_PARTS = [
  ['kick', 'back', 'amen', 'time', 'cym', 'color'],
  ['bass', 'bedBar', 'bedPump'],
  ['harmHit', 'harmBar'],
  ['hook', 'throwDelay'],
  ['counter', 'crash', 'riser', 'impact', 'swell', 'downlift', 'buildRiser']
];
// Chrome renders all offline contexts that load an AudioWorklet on one shared thread, one after another.
// So the voices that play a DX7 instrument in this run all move to one part, and only that part loads the worklet.
const DX7_VOICE_SLOTS = { bass: G => G.rack[5], harmHit: G => G.rack[6], harmBar: G => G.rack[6], hook: G => G.rack[7], counter: G => G.counterInst };
// Returns { parts: [{ names, usesDx7 }], partOf: Map(voice name -> part index) } for run G.
function planRenderParts(G) {
  const isDx7 = n => !!(G && DX7_VOICE_SLOTS[n] && LOGIC.INSTRUMENTS[DX7_VOICE_SLOTS[n](G)] && LOGIC.INSTRUMENTS[DX7_VOICE_SLOTS[n](G)].dx7);
  const dx7Names = RENDER_PARTS.flat().filter(isDx7);
  const parts = RENDER_PARTS.map(names => ({ names: names.filter(n => !isDx7(n)), usesDx7: false })).filter(part => part.names.length);
  if (dx7Names.length) parts.push({ names: dx7Names, usesDx7: true });
  const partOf = new Map();
  parts.forEach((part, p) => part.names.forEach(n => partOf.set(n, p)));
  return { parts, partOf };
}
// The lead grows by RENDER_LEAD_GROWTH_SECONDS after each pause, up to RENDER_LEAD_MAX_SECONDS (chosen defaults).
const RENDER_LEAD_MAX_SECONDS = 3, RENDER_LEAD_GROWTH_SECONDS = 0.5;
const whenIdle = fn => typeof requestIdleCallback === 'function' ? requestIdleCallback(fn, { timeout: 1500 }) : setTimeout(fn, 0);

// liveA: the live engine. opts.scheduleUntil(t): makes the scheduler place every event before live time t.
// opts.isPlaying(): true while the user has not paused.
function createMusicRenderer(liveA, opts) {
  const liveContext = liveA.ac, fs = liveContext.sampleRate, input = liveA.useRenderedMusic(), channels = input.numberOfOutputs;
  const segs = [], stateCalls = new Map(), readerSamples = new Float32Array(32768);
  const { parts: partPlan, partOf } = planRenderParts(liveA.G);
  let isDisposed = false, isBuffering = false, next = null, leadSeconds = RENDER_LEAD_SECONDS;
  // renderMs / renderedSeconds: wall time of the render per second of music (read by tools/bench).
  const stats = { renderMs: 0, renderedSeconds: 0 };
  const alignFrame = t => Math.round(t * fs) / fs;
  // Segment time of live time t; a bar line that rounds to a frame before the segment start maps to 0.
  const toSegment = (seg, t) => Math.max(0, t - seg.startLive);
  const frames = Math.ceil((RENDER_SEGMENT_SECONDS + RENDER_TAIL_SECONDS + RENDER_MARGIN_SECONDS) * fs / RENDER_STEP_FRAMES) * RENDER_STEP_FRAMES;

  function stopMetalSources(partAudio) { partAudio.N.metalOsc.forEach(o => { try { o.stop(); } catch (e) {} }); }
  function makePart(seg, p) {
    const off = new OfflineAudioContext(1, frames, fs);
    const partAudio = createAudio(off, { isMusicRender: true, usesDx7: partPlan[p].usesDx7 }), cap = partAudio.musicCapture();
    if (!partPlan[p].names.includes('time')) stopMetalSources(partAudio);
    const sink = off.createGain(); sink.gain.value = 0; sink.connect(off.destination);
    const split = off.createChannelSplitter(2), readers = [];
    cap.song.connect(split);
    for (let c = 0; c < 2; c++) { const a = off.createAnalyser(); a.fftSize = 32768; split.connect(a, c); a.connect(sink); readers.push(a); }
    cap.buses.forEach(b => { const a = off.createAnalyser(); a.fftSize = 32768; b.connect(a); a.connect(sink); readers.push(a); });
    const part = { off, partAudio, readers, isStarted: false, isBedOwner: partPlan[p].names.includes('bedBar') };
    stateCalls.forEach((a, n) => applyPartState(part, n, a));
    if (seg.isSeamEntry) partAudio.isSeamEntry = true;
    seg.parts[p] = part;
    partAudio.ready.then(() => { seg.readyParts++; if (seg.readyParts === partPlan.length) { seg.isReady = true; pump(); } });
  }
  // isNow: build every part at once (the first segment); otherwise one part per idle slice of the main thread.
  function makeSegment(isNow) {
    const out = liveContext.createGain(); out.connect(input);
    const seg = { parts: [], readyParts: 0, out, startLive: 0, endLive: Infinity, renderedFrames: 0,
      isBusy: false, isReady: false, isDropped: false, isSeamEntry: !isNow, sources: [] };
    if (isNow) partPlan.forEach((x, p) => makePart(seg, p));
    else {
      let p = 0;
      const nextPart = () => { if (isDisposed || seg.isDropped) return; makePart(seg, p++); if (p < partPlan.length) whenIdle(nextPart); };
      whenIdle(nextPart);
    }
    return seg;
  }
  function applyPartState(part, n, a) {
    if (n === 'applyMacro') { part.partAudio.energy = liveA.energy; part.partAudio.grit = liveA.grit; }
    part.partAudio[n].apply(part.partAudio, a);
    // setRun builds the held bed; only the part that plays it keeps its oscillators.
    if (n === 'setRun' && !part.isBedOwner) part.partAudio.removeBed();
  }
  const eachPart = (seg, fn) => seg.parts.forEach(part => part && fn(part));
  const renderedUntil = seg => seg.startLive + seg.renderedFrames / fs;
  const isFinished = seg => renderedUntil(seg) >= seg.endLive + RENDER_TAIL_SECONDS || seg.renderedFrames + RENDER_STEP_FRAMES > frames;

  async function renderStep(seg) {
    seg.isBusy = true;
    const target = seg.renderedFrames + RENDER_STEP_FRAMES;
    try { opts.scheduleUntil(seg.startLive + target / fs + 0.02); } catch (e) { console.error(e); }
    const w0 = performance.now();
    const paused = seg.parts.map(part => {
      const pr = part.off.suspend(target / fs);
      if (!part.isStarted) { part.isStarted = true; part.off.startRendering().catch(() => {}); } else part.off.resume();
      return pr;
    });
    await Promise.all(paused);
    stats.renderMs += performance.now() - w0; stats.renderedSeconds += RENDER_STEP_FRAMES / fs;
    if (isDisposed || seg.isDropped) return;
    const buf = liveContext.createBuffer(channels, RENDER_STEP_FRAMES, fs), from = readerSamples.length - RENDER_STEP_FRAMES;
    for (let c = 0; c < channels; c++) {
      const d = buf.getChannelData(c);
      seg.parts.forEach(part => { part.readers[c].getFloatTimeDomainData(readerSamples); for (let i = 0; i < RENDER_STEP_FRAMES; i++) d[i] += readerSamples[from + i]; });
    }
    const src = liveContext.createBufferSource(); src.buffer = buf; src.connect(seg.out);
    src.start(renderedUntil(seg));
    // The end of each step also keeps the render going, so it does not depend only on the timer.
    src.onended = () => { const i = seg.sources.indexOf(src); if (i >= 0) seg.sources.splice(i, 1); pump(); };
    seg.sources.push(src);
    seg.renderedFrames = target;
    seg.isBusy = false;
  }

  // Keeps every segment leadSeconds ahead of the live clock, and pauses the live clock if it is not.
  function pump() {
    if (isDisposed) return;
    const now = liveContext.currentTime;
    for (let i = segs.length - 1; i >= 0; i--) if (segs[i].endLive < Infinity && isFinished(segs[i]) && renderedUntil(segs[i]) < now) segs.splice(i, 1);
    let readyMin = Infinity;
    segs.forEach(seg => {
      if (isFinished(seg)) return;
      readyMin = Math.min(readyMin, renderedUntil(seg) - now);
      if (seg.isReady && !seg.isBusy && renderedUntil(seg) < now + leadSeconds) renderStep(seg).then(pump);
    });
    if (!isBuffering && readyMin < RENDER_LOW_SECONDS && liveContext.state === 'running') {
      isBuffering = true; liveContext.suspend();
      leadSeconds = Math.min(RENDER_LEAD_MAX_SECONDS, leadSeconds + RENDER_LEAD_GROWTH_SECONDS);
    } else if (isBuffering && readyMin >= Math.max(RENDER_RESUME_SECONDS, leadSeconds * 0.5)) { isBuffering = false; if (opts.isPlaying()) liveContext.resume(); }
    // The clock must run whenever the user plays and enough is ready, also when a previous renderer paused it.
    else if (!isBuffering && liveContext.state === 'suspended' && opts.isPlaying() && readyMin >= RENDER_RESUME_SECONDS) liveContext.resume();
  }

  const first = makeSegment(true);
  const earliest = liveContext.currentTime + RENDER_START_SECONDS;
  first.startLive = alignFrame(Math.max(earliest, Math.min(opts.startAt || 0, liveContext.currentTime + RENDER_HANDOFF_MAX_SECONDS)));
  segs.push(first);
  const timer = setInterval(pump, 40);

  const segmentAt = t => { for (let i = segs.length - 1; i >= 0; i--) if (t >= segs[i].startLive - 1e-6) return segs[i]; return segs[0]; };
  return {
    startLive: first.startLive,
    // Live time up to which the segment that plays last has rendered audio.
    get readyUntil() { return renderedUntil(segs[segs.length - 1]); },
    stats,
    // A timed music call: the first argument is a live time.
    call(n, a) {
      const seg = segmentAt(a[0]), b = a.slice(); b[0] = toSegment(seg, a[0]);
      const owner = partOf.get(n);
      if (owner == null) { let r; eachPart(seg, part => { r = part.partAudio[n].apply(part.partAudio, b); }); return r; }
      if (n === 'kick') eachPart(seg, part => { if (part !== seg.parts[owner]) part.partAudio.kickDuck(b[0], b[1]); });
      const part = seg.parts[owner];
      return part ? part.partAudio[n].apply(part.partAudio, b) : undefined;
    },
    // A state call (no time): every part of every segment, and every later segment, gets it.
    state(n, a) { stateCalls.set(n, a); segs.concat(next ? [next] : []).forEach(seg => eachPart(seg, part => applyPartState(part, n, a))); },
    // fn(N, toSegmentTime) automates music nodes of every part of the segment that plays at live time t.
    automate(t, fn) { const seg = segmentAt(t); eachPart(seg, part => fn(part.partAudio.N, x => toSegment(seg, x))); },
    // Called at the start of each bar: starts the next segment at this bar line when the current one is long enough.
    barStart(t) {
      const cur = segs[segs.length - 1], age = t - cur.startLive;
      if (!next && age >= RENDER_SEGMENT_SECONDS - 8) next = makeSegment(false);
      if (next && next.isReady && age >= RENDER_SEGMENT_SECONDS) {
        next.startLive = alignFrame(t); cur.endLive = next.startLive;
        eachPart(cur, part => part.partAudio.endHeld(cur.endLive - cur.startLive));
        const tailEnd = cur.endLive + RENDER_TAIL_SECONDS;
        cur.out.gain.setValueAtTime(1, tailEnd - RENDER_TAIL_FADE_SECONDS); cur.out.gain.linearRampToValueAtTime(0, tailEnd);
        segs.push(next); next = null; pump();
      }
    },
    // Stops the render at once; the audio already rendered plays until live time endAt (default: the current time), then fades out.
    dispose(endAt) {
      isDisposed = true; clearInterval(timer);
      const now = liveContext.currentTime, end = Math.max(now, endAt || now);
      segs.concat(next ? [next] : []).forEach(seg => {
        seg.isDropped = true;
        seg.out.gain.setTargetAtTime(0, end, 0.01);
        seg.sources.forEach(s => { try { s.stop(end + 0.08); } catch (e) {} });
        setTimeout(() => seg.out.disconnect(), (end - now) * 1000 + 200);
      });
      if (isBuffering && opts.isPlaying()) liveContext.resume();
    }
  };
}
if (typeof module !== 'undefined' && module.exports) module.exports = createAudio;
