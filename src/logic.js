// Pure logic: genres, moods, instrument registry, genome, rules, search, song forms, bar rendering.
// No DOM and no Web Audio here, so Node can load this file for tests.
'use strict';

// Metrical weight of each 16th step: downbeat 5, half bar 4, other beats 3, eighths 2, sixteenths 1.
const METRIC_WEIGHT = Array.from({ length: 16 }, (_, step) => step === 0 ? 5 : step === 8 ? 4 : step % 4 === 0 ? 3 : step % 2 === 0 ? 2 : 1);
const LEVEL_VELOCITY = [0, 0.35, 0.7, 1];
// Analysis bands with their lower edge in Hz; the top edge of Air is 20 kHz.
const BAND_TABLE = [['Sub', 20], ['Bass', 80], ['Low mid', 250], ['Mid', 800], ['High', 2500], ['Air', 7000]];
const BANDS = BAND_TABLE.map(band => band[0]);
const BAND_EDGES = BAND_TABLE.map(band => band[1]).concat([20000]);
// Pitch-class names: flats for the black keys, except F sharp.
const NATURAL_NAMES = { 0: 'C', 2: 'D', 4: 'E', 5: 'F', 7: 'G', 9: 'A', 11: 'B' };
const NOTE = Array.from({ length: 12 }, (_, pc) => NATURAL_NAMES[pc] || (pc === 6 ? 'F♯' : NATURAL_NAMES[pc + 1] + '♭'));
// Whole and half steps of the major scale. Each mode starts this cycle on another degree.
const MAJOR_STEPS = [2, 2, 1, 2, 2, 2, 1];
function modeDegrees(startDegree) {
  const degrees = [0];
  for (let k = 0; k < 6; k++) degrees.push(degrees[k] + MAJOR_STEPS[(startDegree + k) % 7]);
  return degrees;
}
const MAJOR_DEGREES = modeDegrees(0);
const SCALES = { minor: modeDegrees(5), Dorian: modeDegrees(1), Phrygian: modeDegrees(2), major: modeDegrees(0), Lydian: modeDegrees(3) };
// DIMINISHED_DEGREE: the degree whose triad has a diminished fifth (6 semitones), so it is left out of the chord choice.
const DIMINISHED_DEGREE = {};
for (const mode in SCALES) {
  const degrees = SCALES[mode];
  DIMINISHED_DEGREE[mode] = [0, 1, 2, 3, 4, 5, 6].find(d => degrees[(d + 4) % 7] + (d >= 3 ? 12 : 0) - degrees[d] === 6);
}
const BASS_OFFSETS = [0, 4, 7, 2]; // bass offsets in scale degrees: root, fifth, octave, third
const SLOT_COUNT = 8;
const SLOT_ROLE = ['Low pulse', 'Backbeat', 'Timekeeper', 'Cymbal lift', 'Rhythm color', 'Bass', 'Harmony', 'Hook'];
const SECOND_PASS_SLOTS = [2, 4, 5, 6, 7];
// Letter of each slot in the section strings of FORMS.
const SLOT_OF_LETTER = {};
'KBTCXSHL'.split('').forEach((letter, slot) => { SLOT_OF_LETTER[letter] = slot; });
// Thread 8 is the held bed and thread 9 the counter-melody. Both follow the plan bar by bar and are not part of the step search.
const THREAD_COUNT = 10;
const BED_SLOT = 8;
const COUNTER_SLOT = 9;

// Seeded generator: the mulberry32 algorithm (Tommy Ettinger), uniform numbers in [0, 1).
function rngFrom(seed) {
  let state = seed;
  return () => {
    state = ((state | 0) + 0x6D2B79F5) | 0;
    let z = Math.imul(state ^ (state >>> 15), state | 1);
    z ^= z + Math.imul(z ^ (z >>> 7), z | 61);
    return ((z ^ (z >>> 14)) >>> 0) / 4294967296;
  };
}
// Integer from low to high, both included.
const randomInt = (rng, low, high) => low + Math.floor(rng() * (high - low + 1));
const randomReal = (rng, low, high) => low + rng() * (high - low);
const pick = (rng, list) => list[Math.floor(rng() * list.length)];
// Key drawn with a chance in proportion to its weight; negative weights count as zero.
function pickWeighted(rng, weights) {
  const keys = Object.keys(weights);
  let sum = 0;
  for (const key of keys) sum += Math.max(0, weights[key]);
  let left = rng() * sum;
  for (const key of keys) {
    left -= Math.max(0, weights[key]);
    if (left <= 0) return key;
  }
  return keys[0];
}
const clamp01 = value => value > 1 ? 1 : value < 0 ? 0 : value;
// Bell-shaped score for how near value is to target: 1 at the target and 0.5 at half the width away.
const near = (value, target, width) => { const half = width / 2, z = (value - target) / half; return 1 / (1 + z * z); };
const mtof = midi => 440 * Math.pow(2, (midi - 69) / 12);
const countOn = list => { let count = 0; for (const x of list) if (x) count++; return count; };
const hitAt = (pattern, step) => +(pattern[step] > 0);
const bin = notes => notes.map(note => +(note >= 0));
const share = (p, cells) => { const n = countOn(p); if (!n) return 0; let k = 0; for (const i of cells) if (p[i]) k++; return k / n; };
const cover = (p, cells) => { let k = 0; for (const i of cells) if (p[i]) k++; return k / cells.length; };
const plural = (n, w) => n + ' ' + w + (n === 1 ? '' : 's');

// Steps of a 16-step pattern that are on, in order.
function listOnsets(pattern) {
  const onsets = [];
  for (let step = 0; step < 16; step++) if (pattern[step]) onsets.push(step);
  return onsets;
}

// Syncopation after Longuet-Higgins and Lee: each onset adds the amount by which the strongest
// silent step before the next onset outweighs the onset itself.
function syncopation(bits) {
  let total = 0;
  for (let step = 0; step < 16; step++) {
    if (!bits[step]) continue;
    let strongestRest = 0;
    for (let next = (step + 1) % 16; next !== step && !bits[next]; next = (next + 1) % 16) strongestRest = Math.max(strongestRest, METRIC_WEIGHT[next]);
    if (strongestRest > METRIC_WEIGHT[step]) total += strongestRest - METRIC_WEIGHT[step];
  }
  return total;
}

// 1 when the onsets divide the bar into equal gaps, lower as the gaps differ from 16 / onset count.
function gapRegularity(bits) {
  const onsets = listOnsets(bits), count = onsets.length;
  if (count < 2) return count === 1 ? 1 : 0;
  const idealGap = 16 / count;
  let deviation = 0;
  onsets.forEach((step, k) => {
    const gap = (onsets[(k + 1) % count] - step + 16) % 16 || 16;
    deviation += Math.abs(gap - idealGap);
  });
  return clamp01(1 - deviation / count / idealGap);
}

// Semitones above the tonic of a scale degree; degrees past 6 go up by octaves.
function degreeSemitones(degree, G) {
  const octave = Math.floor(degree / 7);
  return 12 * octave + G.scale[degree - 7 * octave];
}

function chordDegrees(root, G) {
  const degrees = [0, 2, 4].map(step => root + step);
  if (G.chordExtension >= 4) degrees.push(root + 6);
  // The ninth joins only when it is a major ninth (14 semitones) above the root.
  if (G.chordExtension >= 5 && degreeSemitones(root + 8, G) - degreeSemitones(root, G) === 14) degrees.push(root + 8);
  return degrees;
}

// MIDI notes of the chord on `root`, with `inv` lower notes raised an octave (none when G.parallelShape), centred near MIDI 62.
function voicing(root, inv, G) {
  const notes = chordDegrees(root, G).map(degree => G.chordTonic + degreeSemitones(degree, G));
  const raised = G.parallelShape ? 0 : inv;
  if (G.seventhBottom && notes.length >= 4) notes[3] -= 12;
  for (let k = 0; k < raised; k++) notes[k % notes.length] += 12;
  let sum = 0;
  for (const note of notes) sum += note;
  const octaves = Math.round((62 - sum / notes.length) / 12);
  return notes.map(note => note + 12 * octaves).sort((low, high) => low - high);
}

// Voice-leading distance: the average gap from each note to the nearest note of the other chord.
function voiceLeadingDistance(A, B) {
  const gapToChord = (note, chord) => chord.reduce((least, other) => Math.min(least, Math.abs(note - other)), 99);
  let total = 0;
  for (const note of A) total += gapToChord(note, B);
  for (const note of B) total += gapToChord(note, A);
  return total / (A.length + B.length);
}

// Pedal bass: in the full-groove sections the bass holds one scale degree while the chords move.
// Tonic and dominant pedals are the usual ones (piano.org, "Pedal points"). A reference club track holds one bass
// note for 14 bars under moving chords. PEDAL_GENRES and PEDAL_CHANCE are chosen defaults.
const PEDAL_GENRES = ['deep', 'melodic', 'ukg'];
const PEDAL_CHANCE = 0.5;
// The minor second over a dominant pedal in Phrygian is too harsh for these genres.
const PEDAL_MODES_EXCLUDED = ['Phrygian'];
function pickPedalDegree(G, r) {
  if (!PEDAL_GENRES.includes(G.genreKey) || PEDAL_MODES_EXCLUDED.includes(G.mode) || r() >= PEDAL_CHANCE) return null;
  return r() < 0.6 ? 0 : 4;
}
// Bass note over a pedal: root, fifth or octave of the pedal degree (its third would clash with the moving chords).
function pedalBassMidi(idx, G) { return bassMidi(G.pedalDegree, idx === 3 ? 0 : idx, G); }

// Bass note of a climb bar: `below` scale steps under the root bass note of degree `target`.
function climbBassMidi(climb, G) { return bassMidi(climb.target, 0, G) + degreeSemitones(climb.target - climb.below, G) - degreeSemitones(climb.target, G); }

// Bass MIDI note for chord degree `rootDegree`; `offsetIndex` selects root, fifth, octave or third (BASS_OFFSETS).
// The root sits below MIDI 41.
function bassMidi(rootDegree, offsetIndex, G) {
  const rootNote = G.low + G.scale[rootDegree];
  const lowered = rootNote >= 41 ? rootNote - 12 : rootNote;
  return lowered + degreeSemitones(rootDegree + BASS_OFFSETS[offsetIndex], G) - degreeSemitones(rootDegree, G);
}

// Roman numeral and chord symbol of the chord on `root`, for the UI.
function chordInfo(root, G) {
  const above = step => degreeSemitones(root + step, G) - degreeSemitones(root, G);
  const isMinor = above(2) === 3, isDiminished = above(4) === 6, size = chordDegrees(root, G).length;
  const numeral = 'I II III IV V VI VII'.split(' ')[root];
  const alteration = G.scale[root] - MAJOR_DEGREES[root];
  let rom = (alteration < 0 ? '♭' : alteration > 0 ? '♯' : '') + (isMinor ? numeral.toLowerCase() : numeral) + (isDiminished ? '°' : '');
  let name = NOTE[(G.pc + G.scale[root]) % 12] + (isMinor ? 'm' : '');
  if (size >= 4) {
    const extension = size === 4 ? '7' : '9';
    name += (above(6) === 11 ? 'maj' : '') + extension;
    rom += extension;
  }
  return { rom, name };
}

// ---------- Instrument registry ----------
// F0: spectral prior across the six bands. The second pass uses it until the live taps have enough frames.
const INSTRUMENTS = {};
function registerInstrument(id, name, short, slots, F0, desc, src, extra) {
  INSTRUMENTS[id] = Object.assign({ id, name, short, slots, F0, desc, src: src || null }, extra || {});
}
registerInstrument('kick909', '909 Club Kick', '909 Kick', [0], [1.0, 0.52, 0.16, 0.05, 0.03, 0.01], 'A sine drum that drops fast in pitch, with a short click on top.');
registerInstrument('kick808', '808 Sub Kick', '808 Kick', [0], [1.0, 0.40, 0.08, 0.02, 0.01, 0.0], 'A long, deep boom tuned to the key of the song.');
registerInstrument('kickgabber', 'Gabber Distorted Kick', 'Gabber', [0], [0.9, 0.70, 0.45, 0.30, 0.14, 0.04], 'A kick pushed hard into distortion so it rings like a hammer.');
registerInstrument('kickwarm', 'Warm Acoustic Kick', 'Warm Kick', [0], [0.85, 0.60, 0.18, 0.06, 0.02, 0.0], 'A soft, round kick with a felt beater and no hard click.');
registerInstrument('kickpunch', 'Punch Kick', 'Punch Kick', [0], [0.9, 0.62, 0.22, 0.10, 0.04, 0.01], 'A short, tight kick that leaves room for fast drums.');
registerInstrument('kickhard', 'Hard Techno Kick', 'Hard Kick', [0], [1.0, 0.66, 0.26, 0.10, 0.04, 0.01], 'A heavy warehouse kick with a driven low end.');
registerInstrument('kicktri', '8-Bit Triangle Kick', 'Tri Kick', [0], [0.7, 0.62, 0.30, 0.10, 0.04, 0.01], 'A game-console kick: a triangle wave that falls in pitch in steps.', null);

registerInstrument('clap', 'Layered Clap', 'Clap', [1], [0.0, 0.03, 0.18, 0.52, 0.32, 0.12], 'Three quick noise bursts and a short room tail, like many hands.');
registerInstrument('snare', 'Dual-Body Snare', 'Snare', [1], [0.0, 0.12, 0.34, 0.42, 0.30, 0.12], 'Two tuned drum bodies plus bright noise for the snare wires.');
registerInstrument('rim', 'Dusty Rimshot', 'Rimshot', [1, 4], [0.0, 0.0, 0.10, 0.48, 0.22, 0.05], 'A short wooden knock on the edge of a drum.');
registerInstrument('amen', 'Amen Break Chopper', 'Amen Chop', [1], [0.25, 0.25, 0.30, 0.40, 0.30, 0.12], 'Cuts a drum break into slices and plays them in a new order at new pitches.', 'roads', { chop: true });
registerInstrument('gatedsnare', 'Gated-Reverb Snare', 'Gated Snr', [1], [0.0, 0.10, 0.36, 0.46, 0.30, 0.10], 'A big snare with a room echo that stops suddenly, an 80s sound.', null);
registerInstrument('noisesnare', '16-Bit Noise Snare', 'Noise Snr', [1], [0.0, 0.08, 0.20, 0.40, 0.34, 0.16], 'A game-console snare made from a noise chip.', null);
registerInstrument('dustysnare', 'Dusty Snare', 'Dusty Snr', [1], [0.0, 0.10, 0.36, 0.40, 0.16, 0.03], 'A snare with the high end rolled off, like an old record.', null);

registerInstrument('metalhat', '6-Osc Metal Hat', 'Metal Hat', [2], [0.0, 0.0, 0.0, 0.01, 0.08, 0.24], 'Six square waves at odd ratios make a metal hi-hat sound.', 'werner');
registerInstrument('shaker', 'Velvet Shaker', 'Shaker', [2, 4], [0.0, 0.0, 0.01, 0.04, 0.16, 0.14], 'A soft shaker with a slow attack.');
registerInstrument('noisehat', '16-Bit Noise Hat', 'Noise Hat', [2], [0.0, 0.0, 0.0, 0.03, 0.12, 0.22], 'A short metallic tick from a game-console noise chip.', null);

registerInstrument('openhat', 'House Open Hat', 'Open Hat', [3], [0.0, 0.0, 0.0, 0.01, 0.10, 0.24], 'An open hi-hat that rings between the kicks.');
registerInstrument('ride909', '909 Ride Cymbal', 'Ride', [3], [0.0, 0.0, 0.01, 0.04, 0.16, 0.22], 'A shimmering ride cymbal for a steady lift.');
registerInstrument('revcym', 'Reverse Cymbal Swell', 'Swell', [3], [0.0, 0.0, 0.0, 0.03, 0.14, 0.22], 'A cymbal played backward, so it swells into the next beat.', 'solberg');
registerInstrument('noisecrash', '16-Bit Noise Crash', 'Crash', [3], [0.0, 0.0, 0.01, 0.06, 0.16, 0.20], 'A game-console crash cymbal from a noise chip.', null);

registerInstrument('conga', 'Tuned Conga', 'Conga', [4], [0.0, 0.04, 0.25, 0.16, 0.07, 0.02], 'A hand drum tuned to the key.', 'toussaint');
registerInstrument('cowbell', '808 Drift Cowbell', 'Cowbell', [4], [0.0, 0.0, 0.62, 0.37, 0.01, 0.0], 'Two square waves through a band filter: the classic drum-machine cowbell, with a short snap and a half-second ring.', 'cowbell808');
registerInstrument('clave', 'Wood Clave', 'Clave', [4], [0.0, 0.0, 0.02, 0.18, 0.30, 0.06], 'Two hard wood sticks that click together.', 'toussaint');
registerInstrument('tritom', 'Triangle Tom', 'Tri Tom', [4], [0.0, 0.0, 0.97, 0.01, 0.02, 0.0], 'A chip tom on the triangle channel: the pitch falls in steps, tuned to the key.', 'nesdev');
registerInstrument('synthtom', '80s Synth Tom', 'Synth Tom', [4], [0.0, 0.0, 0.97, 0.01, 0.02, 0.0], 'A drum-machine tom that falls in pitch, with a short filtered hiss, tuned to the key.', 'sdsv');
registerInstrument('logdrum', 'Amapiano Log Drum', 'Log Drum', [4, 5], [0.62, 0.66, 0.30, 0.10, 0.03, 0.0], 'The FM wood drum of Chowning 1973 (modulator at 0.6875 times the pitch): a bright knock that falls fast to a pure, deep tone.', 'chowning');

registerInstrument('fmbass', '2-Op FM Donk/Wobble', 'FM Bass', [5], [0.52, 0.65, 0.34, 0.14, 0.04, 0.0], 'Two-operator FM bass: one sine bends another to make a bark or a wobble.', 'chowning');
registerInstrument('acid303', 'TB-303 Acid Squelch', '303 Acid', [5], [0.30, 0.60, 0.46, 0.26, 0.08, 0.01], 'A saw wave through a resonant filter, with accents and slides.', null);
registerInstrument('reese', 'Neuro Reese Bass', 'Reese', [5], [0.50, 0.66, 0.40, 0.20, 0.05, 0.0], 'Two detuned saws that phase against each other over a solid sub.', null);
registerInstrument('glide808', '808 Glide Sub', '808 Glide', [5], [0.90, 0.50, 0.12, 0.03, 0.0, 0.0], 'A deep 808 bass that slides from note to note.', null);
registerInstrument('chorusbass', 'Analog Chorus Bass', 'Chorus Bs', [5], [0.40, 0.66, 0.40, 0.16, 0.04, 0.0], 'A warm synth bass with slow chorus movement.', null);
registerInstrument('organbass', 'M1-Style Organ Bass', 'Organ Bass', [5], [0.70, 0.60, 0.30, 0.10, 0.03, 0.0], 'A short organ bass: a triangle wave with a sine 19 semitones above it and a click at the start of each note.', null);
registerInstrument('warmsub', 'Warm Sub Bass', 'Warm Sub', [5], [0.80, 0.50, 0.10, 0.02, 0.0, 0.0], 'A soft, round sub bass.', null);
registerInstrument('tribass', '8-Bit Triangle Bass', 'Tri Bass', [5], [1.03, 0.32, 0.06, 0.02, 0.0, 0.0], 'A game-console triangle-wave bass.', null);
registerInstrument('gbwavebass', 'Game Boy Wave Bass', 'GB Wave', [5], [0.27, 0.29, 0.29, 0.28, 0.26, 0.09], 'The Game Boy wave channel: a 32-step, 4-bit wave, tuned with the 11-bit period of the chip.', 'pandocs');
registerInstrument('rollsaw', 'Rolling Saw Bass', 'Roll Saw', [5], [0.36, 0.66, 0.40, 0.18, 0.05, 0.0], 'Short saw bass notes that roll on the off-beats.', 'szabo');

registerInstrument('m1piano', 'M1-Style House Piano', 'M1 Piano', [6], [0.0, 0.10, 0.38, 0.38, 0.16, 0.04], 'A bright house piano: an FM hammer strike plus a decaying organ-like tone.', 'chowning', { play: 'stab' });
registerInstrument('fmrhodes', 'DX7-Style E. Piano', 'E. Piano', [6], [0.0, 0.12, 0.42, 0.30, 0.10, 0.02], 'Three FM pairs from the DX7 E.PIANO 1 voice: a glassy tine at 14 times the pitch and two warm body pairs, with the envelopes, detune and key scaling of the original data.', 'dx7', { play: 'comp' });
registerInstrument('supersaw', 'JP-8000 Supersaw', 'Supersaw', [6], [0.0, 0.08, 0.36, 0.36, 0.18, 0.05], 'Seven detuned saw waves stacked into one wide chord.', 'szabo', { play: 'stab' });
registerInstrument('junostab', 'Juno-60 Chords', 'Juno', [6], [0.0, 0.14, 0.40, 0.32, 0.12, 0.03], 'A saw and a sub square one octave down for each note, a 24 dB low-pass, and the Juno-60 Chorus I.', 'juno60', { play: 'stab' });
registerInstrument('trancegate', 'Rhythmic Trance Gate', 'Gate Saw', [6], [0.0, 0.08, 0.34, 0.36, 0.18, 0.05], 'A held supersaw chord that a 16-step gate chops into a rhythm.', 'szabo', { play: 'gate' });
registerInstrument('ksguitar', 'Karplus-Strong Guitar/Harp', 'KS Guitar', [6, 7], [0.0, 0.08, 0.34, 0.34, 0.14, 0.03], 'A plucked string made from a short burst of noise that loops and fades.', 'karplus', { play: 'strum' });
registerInstrument('shimmer', 'Lush Shimmer Pad', 'Pad', [6], [0.0, 0.06, 0.30, 0.30, 0.16, 0.08], 'A slow, wide pad with a quiet octave sparkle on top.', 'szabo', { play: 'pad' });
registerInstrument('darkpad', 'Dark Choir Pad', 'Dark Pad', [6], [0.0, 0.10, 0.40, 0.26, 0.06, 0.01], 'A dark pad with a vowel-like filter, like a distant choir.', 'peterson', { play: 'pad' });
registerInstrument('pulsearp', 'Pulse-Wave Chord Arp', 'Pulse Arp', [6], [0.0, 0.04, 0.30, 0.38, 0.20, 0.06], 'A game-console chip that plays the chord one note at a time, very fast.', null, { play: 'arp' });

registerInstrument('vocalchop', 'Vowel Vocal Chop', 'Vox Chop', [7], [0.0, 0.0, 0.66, 0.33, 0.01, 0.0], 'A synthetic voice: three formant filters slide from one vowel to another. At high notes the lowest formant follows the pitch, as a soprano does.', 'peterson');
registerInstrument('hoover', 'Hoover Rave Brass', 'Hoover', [7], [0.0, 0.30, 0.48, 0.17, 0.04, 0.0], 'A rave synth: a sawtooth and a pulse with swept widths, a sub an octave down and a chorus. It swoops up into each note.', 'alphajuno');
registerInstrument('sawlead', 'Supersaw Anthem Lead', 'Saw Lead', [7], [0.0, 0.02, 0.18, 0.36, 0.22, 0.07], 'Seven detuned saws in one big lead line.', 'szabo');
registerInstrument('arp16', '16th-Note Arpeggiator', 'Arp', [7], [0.0, 0.02, 0.18, 0.36, 0.20, 0.05], 'Short plucked notes that run in fast sixteenths.', null, { dense: true });

registerInstrument('sawbed', 'Filtered Saw Bed', 'Saw Bed', [8], [0.0, 0.10, 0.42, 0.32, 0.12, 0.03], 'Detuned saws that hold each chord, through a 12 dB low-pass that slowly opens and narrows again, ducked on every beat.', 'deepbed');

registerInstrument('linepulse', 'Pulse Line', 'Pulse', [9], [0.0, 0.02, 0.28, 0.38, 0.22, 0.06], 'The second NES pulse channel at a 25% duty cycle, played as one line.', 'nesdev');
registerInstrument('linestring', 'Soft String Line', 'Strings', [9], [0.0, 0.04, 0.34, 0.38, 0.18, 0.05], 'Two detuned saws through a soft low-pass with a slow attack, played as one legato line.', null);
registerInstrument('lineepiano', 'E. Piano Line', 'E. Piano', [9], [0.0, 0.08, 0.40, 0.34, 0.12, 0.03], 'The DX7-style electric piano, played as one line.', 'dx7');
registerInstrument('cowlead', 'Pitched 808 Cowbell Lead', 'Cowbell', [7], [0.0, 0.0, 0.14, 0.42, 0.16, 0.03], 'The 808 cowbell, tuned to play the melody.', null);
registerInstrument('pulselead', '8-Bit Pulse Lead', 'Pulse Lead', [7], [0.0, 0.02, 0.20, 0.38, 0.22, 0.06], 'A game-console square-wave lead with a little vibrato.', null);
registerInstrument('nessquare', 'NES Square Lead', 'NES Square', [7], [0.0, 0.04, 0.28, 0.38, 0.18, 0.04], 'The NES pulse channel at a 50% duty cycle, tuned with the 11-bit timer of the chip.', 'nesdev');

// DX7 ROM1A factory voices, played by the msfa port in dx7core.js. F0: measured band shares of one
// note at the register of the slot (hook midi 72, chords and lines midi 60, bass midi 40).
const dx7 = (id, name, short, slots, patch, F0, desc, extra) => registerInstrument(id, name, short, slots, F0, desc, 'dx7', Object.assign({ dx7: patch }, extra || {}));
dx7('dx7brass', 'DX7 Brass 1', 'Brass', [6], 'BRASS1', [0.0, 0.01, 0.47, 0.34, 0.07, 0.12], 'The DX7 factory brass: six operators with feedback, a slow swell and a bright edge.', { play: 'stab' });
dx7('dx7strings', 'DX7 Strings 1', 'Strings', [6], 'STRINGS1', [0.0, 0.04, 0.81, 0.12, 0.01, 0.03], 'The DX7 factory string section: a slow attack and a long release.', { play: 'pad' });
dx7('dx7organ', 'DX7 E. Organ 1', 'Organ', [6], 'EORGAN1', [0.0, 0.03, 0.95, 0.03, 0.0, 0.0], 'The DX7 factory organ: six sine operators side by side, like drawbars.', { play: 'comp' });
dx7('dx7clav', 'DX7 Clav 1', 'Clav', [6], 'CLAV1', [0.0, 0.01, 0.20, 0.10, 0.21, 0.49], 'The DX7 factory clavinet: a bright, short, funky pluck.', { play: 'comp' });
dx7('dx7harpsi', 'DX7 Harpsichord 1', 'Harpsi', [6], 'HARPSICH1', [0.0, 0.01, 0.24, 0.17, 0.28, 0.30], 'The DX7 factory harpsichord: a hard pluck with a bright buzz.', { play: 'strum' });
dx7('dx7guitar', 'DX7 Guitar 1', 'FM Guitar', [6], 'GUITAR1', [0.0, 0.04, 0.77, 0.17, 0.01, 0.01], 'The DX7 factory guitar: a soft pluck that fades.', { play: 'strum' });
dx7('dx7marimba', 'DX7 Marimba', 'Marimba', [7], 'MARIMBA', [0.0, 0.0, 0.99, 0.0, 0.0, 0.0], 'The DX7 factory marimba: a short wooden mallet tone.');
dx7('dx7vibe', 'DX7 Vibe 1', 'Vibes', [7], 'VIBE1', [0.0, 0.0, 0.83, 0.17, 0.0, 0.0], 'The DX7 factory vibraphone: a soft metal bar that rings.');
dx7('dx7flute', 'DX7 Flute 1', 'Flute', [7], 'FLUTE1', [0.0, 0.0, 0.80, 0.20, 0.0, 0.01], 'The DX7 factory flute: a breathy tone with a slow vibrato.');
dx7('dx7steel', 'DX7 Steel Drum', 'Steel Pan', [7], 'STEELDRUM', [0.0, 0.0, 0.87, 0.08, 0.02, 0.03], 'The DX7 factory steel pan: a bright metal note that falls fast.');
dx7('dx7koto', 'DX7 Koto', 'Koto', [7], 'KOTO', [0.0, 0.0, 0.21, 0.44, 0.12, 0.23], 'The DX7 factory koto: a plucked string with a sharp attack.');
dx7('dx7synlead', 'DX7 Syn-Lead 1', 'FM Lead', [7], 'SYNLEAD1', [0.0, 0.0, 0.51, 0.47, 0.0, 0.01], 'The DX7 factory synth lead: a hollow, held tone.');
dx7('dx7bass1', 'DX7 Bass 1', 'FM Bass 1', [5], 'BASS1', [0.04, 0.78, 0.08, 0.08, 0.01, 0.02], 'The DX7 factory bass: a hard, slap-like attack over a round low tone.');
dx7('dx7bass2', 'DX7 Bass 2', 'FM Bass 2', [5], 'BASS2', [0.30, 0.61, 0.08, 0.01, 0.0, 0.0], 'The DX7 factory bass 2: a deep, soft bass with a short pluck.');
dx7('lineflute', 'Flute Line', 'Flute', [9], 'FLUTE1', [0.0, 0.05, 0.94, 0.01, 0.0, 0.0], 'The DX7 factory flute, played as one line.');
dx7('linevibe', 'Vibe Line', 'Vibes', [9], 'VIBE1', [0.0, 0.06, 0.94, 0.0, 0.0, 0.0], 'The DX7 factory vibraphone, played as one line.');
dx7('linemarimba', 'Marimba Line', 'Marimba', [9], 'MARIMBA', [0.0, 0.06, 0.94, 0.0, 0.0, 0.0], 'The DX7 factory marimba, played as one line.');

// Short labels for the UI of the source keys that logic.js uses and app.js does not list.
const SOURCE_LABELS = {
  dx7: 'DX7 ROM1A; msfa; Dexed', deepbed: 'Attack; MusicRadar; Hyperbits; Rainey; Cymatics', housearr: 'Melodics; MusicRadar 2023', clubmix: 'MusicRadar; Attack; Solberg & Dibben 2019; one measured club track',
  fux: 'Fux/Mann 1965', sloboda: 'Sloboda 1991', stroud: 'Stroud 2022', turrell: 'Turrell et al. 2025', schoenberg: 'Schoenberg 1967',
  keychange: 'MusicRadar, modulation', grewe: 'Grewe et al. 2007', stabs: 'Attack, chord stabs', tempo: 'Attack; MusicRadar; RA'
};
const BED_SOURCES = ['deepbed', 'stabs'];

// ---------- Genres ----------
const FORM_KEYS = ['BreakRoutine', 'VerseChorusBridge', 'Accumulative', 'TerminallyClimactic', 'ColdOpen', 'MultiSwitch', 'HouseDJ'];
// The club mix form is not in the genre weights: it is chosen only for long songs (see isClubMixWanted).
const formWeights = a => { const o = {}; FORM_KEYS.forEach((k, i) => o[k] = a[i] || 0); return o; };

const GENRES = [
  {
    key: 'deep', name: 'Deep House',
    desc: 'Warm late-night house in four feels: soulful, rolling, dusted and tech. Minor 7th and 9th chords over a held, pumping saw bed.',
    bpm: [110, 126], swing: [0.0, 0.60],
    sub: [
      { name: 'Soulful', bpm: [110, 115], swingPercent: [55, 60] },
      { name: 'Rolling', bpm: [125, 125], swingPercent: [60, 70] },
      { name: 'Dusted', bpm: [120, 125], swingPercent: [70, 80] },
      // Straight deep tech house: a 124 BPM reference club track has no 16th swing, and Attack gives 60-65% for the
      // genre, so this feel is one of four. chance: share of songs, drawn apart from the other feels (a chosen default).
      { name: 'Tech', bpm: [123, 126], swingPercent: [50, 54], chance: 0.25 }
    ],
    isCalm: true, parallelShape: true, seventhBottom: true, kickShelfHz: 2000,
    bed: {
      inst: 'sawbed', pumpDepthDb: [8, 10], pumpReleaseSeconds: [0.20, 0.35], cycleBars: [4], ghostPump: true,
      cutoffLow: [350, 500], cutoffHigh: [1800, 2600], resonance: 1.2, level: 0.2, octave: 0,
      detuneCents: 7, driftHz: 0.07, delaySend: 0.12, reverbSend: 0.3
    }, drum: 'four', modes: ['Dorian', 'minor'], hook: 'soul',
    rack: ['kick909', 'clap', 'metalhat', 'openhat', 'conga', 'warmsub', 'fmrhodes', 'vocalchop'],
    alts: { 0: ['kickwarm'], 1: ['rim'], 4: ['shaker', 'clave'], 5: ['chorusbass'], 6: ['m1piano', 'shimmer', 'dx7organ', 'junostab'], 7: ['dx7vibe', 'ksguitar', 'dx7marimba', 'dx7flute'] },
    chordExtension: [4, 5], variety: [2, 4], kickX: [0, 0], backX: [0, 1], timeN: [6, 10], cymN: [2, 4], colorN: [3, 5], colorSync: [3, 6],
    bassN: [4, 6], bassSync: [5, 8], chordN: [2, 3], chordSync: [3, 6], hookN: [4, 7], hookSync: [3, 7],
    form: formWeights([0.10, 0.10, 0.25, 0.05, 0.05, 0.00, 0.45]), tilt: { low: 0, high: -0.5 }, duck: [0.30, 0.50], hatAccent: 'off'
  },
  {
    // Tempo 122-125 BPM (Beatportal, melodic house and techno guide); 120-126 BPM (The Producer School, Bedouin).
    // Kick on every beat, clap on 2 and 4, open hat on the offbeats, congas and shakers (The Producer School).
    // Bass on the chord roots in 1/8 and 1/16 notes (Beatportal); an arpeggio in the key with delay and reverb (Beatportal).
    key: 'melodic', name: 'Melodic House',
    desc: 'Melodic and afro house. A pulsing root-note bass, deep pads, congas, and a hypnotic arpeggio in a long delay.',
    bpm: [122, 125], swing: [0.0, 0.08], drum: 'four', modes: ['minor', 'Dorian'], hook: 'soul',
    rack: ['kick909', 'clap', 'metalhat', 'openhat', 'conga', 'rollsaw', 'darkpad', 'arp16'],
    alts: { 4: ['shaker'], 5: ['warmsub', 'dx7bass1'], 6: ['shimmer', 'dx7strings'], 7: ['dx7marimba', 'dx7vibe', 'dx7koto'] },
    chordExtension: [4, 5], variety: [2, 4], kickX: [0, 0], backX: [0, 1], timeN: [6, 10], cymN: [2, 4], colorN: [4, 6], colorSync: [4, 8],
    bassN: [8, 12], bassSync: [2, 5], chordN: [1, 2], chordSync: [0, 2], hookN: [8, 12], hookSync: [3, 6],
    form: formWeights([0.10, 0.00, 0.30, 0.00, 0.00, 0.00, 0.60]), tilt: { low: 0, high: 0 }, duck: [0.30, 0.50], hatAccent: 'off', verb: 1.3, necklace: true,
    // Pad filter that evolves over 16 bars (Beatportal). The range and the triangle shape are chosen defaults.
    padSweep: { bars: 16, hz: [1200, 8000] },
    // Band trim in dB for sub, bass, low-mid, mid, presence, air: moves the drop balance to the average of the three
    // drops of a 122 BPM melodic house reference track (docs/evidence.md, Melodic House band trim).
    bandTrimDb: [0, -8.8, -12.1, 2.1, -0.2, 6.7],
    // "High-pass everything except the kick and bass (~120Hz)" (Beatportal).
    hpNonBassHz: 120,
    // Kick and bass root from MIDI 25 to 36 (35 to 65 Hz), centred on the low-end peak (43-56 Hz) of the reference drop.
    lowMidiMin: 25,
    // Kick pitch time, decay and drive, calibrated so the drop low end matches the reference (docs/evidence.md).
    kickShape: { pt: 0.03, decay: 0.5, drive: 1.4 },
    // Share of songs with the rumble kick (kick into a long dark reverb, driven and low-passed). Chosen default.
    rumbleKick: 0.5,
    // Master drive into the clipper, calibrated to the reference drop RMS of -10.5 dB (docs/evidence.md).
    masterDriveDb: -3.5
  },
  {
    key: 'basshouse', name: 'Bass House',
    desc: 'Club house. A barking FM bass, a house piano, and vocal chops over a four-on-the-floor kick.',
    // Swing 55-65% (Attack, Beat Dissected: Naughty Tech House, 123-126 BPM; tech house is the nearest genre with a number).
    bpm: [126, 130], swing: [0.10, 0.30], drum: 'four', modes: ['Phrygian', 'minor'], hook: 'rave',
    rack: ['kick909', 'clap', 'metalhat', 'openhat', 'conga', 'fmbass', 'm1piano', 'vocalchop'],
    alts: { 1: ['snare'], 3: ['ride909'], 4: ['cowbell', 'rim', 'shaker'], 5: ['organbass'], 6: ['supersaw', 'dx7organ'], 7: ['hoover', 'cowlead'] },
    chordExtension: [3, 4], variety: [1, 3], kickX: [0, 2], backX: [1, 2], timeN: [8, 12], cymN: [4, 4], colorN: [4, 7], colorSync: [5, 9],
    bassN: [7, 11], bassSync: [6, 10], chordN: [2, 4], chordSync: [4, 8], hookN: [6, 10], hookSync: [5, 9],
    form: formWeights([0.30, 0.05, 0.00, 0.05, 0.15, 0.10, 0.35]), tilt: { low: 1.2, high: 0 }, duck: [0.22, 0.40], hatAccent: 'off', fmDonk: true
  },
  {
    key: 'acid', name: 'Acid Techno',
    desc: 'Warehouse techno. A squelching 303 line, a hard kick, and a chopped trance chord.',
    bpm: [132, 138], swing: [0.0, 0.03], drum: 'four', modes: ['Phrygian', 'minor'], hook: 'rave',
    rack: ['kickhard', 'clap', 'metalhat', 'ride909', 'synthtom', 'acid303', 'trancegate', 'hoover'],
    alts: { 0: ['kick909', 'kickgabber'], 3: ['openhat'], 4: ['rim', 'cowbell', 'clave'], 6: ['darkpad', 'supersaw', 'junostab'], 7: ['arp16', 'vocalchop', 'dx7synlead'] },
    chordExtension: [3, 3], variety: [1, 2], kickX: [0, 1], backX: [0, 1], timeN: [6, 10], cymN: [4, 6], colorN: [3, 6], colorSync: [4, 8],
    bassN: [10, 13], bassSync: [8, 11], chordN: [1, 3], chordSync: [3, 7], hookN: [5, 8], hookSync: [4, 8],
    form: formWeights([0.25, 0.00, 0.30, 0.10, 0.00, 0.05, 0.30]), tilt: { low: 0, high: 0 }, duck: [0.24, 0.40], hatAccent: 'off'
  },
  {
    key: 'ukg', name: 'Piano House · UKG',
    desc: 'Swung garage with an MPC swing of 60–69%. A skipping two-step beat, house piano chords, and chopped vocals.',
    bpm: [124, 132], swing: [0.20, 0.38], drum: 'twostep', kick2: 9, modes: ['Dorian', 'minor'], hook: 'soul',
    rack: ['kick909', 'rim', 'metalhat', 'openhat', 'shaker', 'organbass', 'm1piano', 'vocalchop'],
    alts: { 1: ['snare', 'clap'], 5: ['glide808', 'fmbass', 'warmsub', 'dx7bass1'], 6: ['fmrhodes', 'dx7organ'], 7: ['dx7vibe'] },
    chordExtension: [4, 5], variety: [3, 4], kickX: [0, 2], backX: [1, 3], timeN: [7, 11], cymN: [2, 4], colorN: [4, 7], colorSync: [5, 8],
    bassN: [5, 8], bassSync: [6, 9], chordN: [2, 4], chordSync: [5, 9], hookN: [4, 8], hookSync: [4, 8],
    form: formWeights([0.15, 0.30, 0.10, 0.05, 0.15, 0.00, 0.25]), tilt: { low: 0, high: 0 }, duck: [0.35, 0.55], hatAccent: 'off'
  },
  {
    key: 'trance', name: 'Euphoric Trance',
    desc: 'Big-room trance at about 140 BPM. Wide supersaw chords, a rolling bass, and a soaring lead.',
    bpm: [138, 142], swing: [0.0, 0.02], drum: 'four', modes: ['minor', 'Lydian'], hook: 'anthem',
    rack: ['kick909', 'clap', 'metalhat', 'openhat', 'shaker', 'rollsaw', 'trancegate', 'sawlead'],
    alts: { 3: ['ride909'], 4: ['rim', 'clave'], 6: ['supersaw', 'shimmer', 'dx7strings'], 7: ['arp16', 'vocalchop', 'hoover', 'dx7vibe', 'dx7synlead'] },
    chordExtension: [3, 4], variety: [3, 4], kickX: [0, 0], backX: [0, 1], timeN: [8, 14], cymN: [4, 4], colorN: [3, 5], colorSync: [3, 6],
    bassN: [10, 12], bassSync: [8, 11], chordN: [2, 4], chordSync: [3, 6], hookN: [8, 13], hookSync: [4, 7],
    form: formWeights([0.40, 0.15, 0.15, 0.30, 0.00, 0.00]), tilt: { low: 0, high: 1.0 }, duck: [0.22, 0.40], hatAccent: 'off'
  },
  {
    key: 'dnb', name: 'Drum & Bass',
    desc: 'Fast breakbeat at 170–176 BPM. A two-step beat, a growling Reese bass, and a wide pad.',
    bpm: [170, 176], swing: [0.0, 0.04], drum: 'twostep', kick2: 10, modes: ['minor', 'Dorian'], hook: 'soul',
    rack: ['kickpunch', 'snare', 'metalhat', 'ride909', 'shaker', 'reese', 'shimmer', 'vocalchop'],
    alts: { 4: ['rim', 'conga'], 5: ['fmbass'], 6: ['fmrhodes', 'supersaw', 'dx7strings'], 7: ['sawlead', 'dx7vibe', 'dx7flute'] },
    chordExtension: [4, 5], variety: [2, 4], kickX: [0, 1], backX: [1, 3], timeN: [10, 14], cymN: [3, 6], colorN: [5, 8], colorSync: [5, 9],
    bassN: [4, 8], bassSync: [5, 9], chordN: [1, 3], chordSync: [3, 7], hookN: [5, 9], hookSync: [4, 8],
    form: formWeights([0.40, 0.10, 0.10, 0.10, 0.10, 0.20]), tilt: { low: 1.2, high: 0 }, duck: [0.35, 0.55], hatAccent: 'on'
  },
  {
    key: 'breakcore', name: 'Breakcore · Glitch',
    // High-pass the break at 100-150 Hz and keep the low end for the kick (RIPPLES, "How to chop a breakbeat").
    hpNonBassHz: 120,
    desc: 'Controlled chaos at 182–198 BPM. A chopped drum break, a distorted kick, and a soft pad under a bell melody.',
    bpm: [182, 198], swing: [0.0, 0.03], drum: 'breakcore', modes: ['minor', 'Phrygian'], hook: 'anthem',
    rack: ['kickgabber', 'amen', 'metalhat', 'revcym', 'rim', 'fmbass', 'shimmer', 'dx7vibe'],
    alts: { 2: ['noisehat'], 4: ['synthtom', 'cowbell'], 5: ['reese'], 6: ['supersaw', 'dx7harpsi'], 7: ['vocalchop', 'arp16', 'sawlead', 'dx7koto'] },
    chordExtension: [4, 5], variety: [3, 4], kickX: [5, 9], backX: [8, 12], timeN: [10, 15], cymN: [1, 2], colorN: [5, 9], colorSync: [6, 10],
    bassN: [5, 9], bassSync: [6, 10], chordN: [1, 2], chordSync: [2, 5], hookN: [7, 12], hookSync: [4, 8],
    form: formWeights([0.10, 0.00, 0.05, 0.15, 0.20, 0.50]), tilt: { low: 0, high: 0 }, duck: [0.30, 0.50], hatAccent: 'on'
  },
  {
    key: 'lofi', name: 'Lo-Fi Chillhop',
    desc: 'Slow, warm beats at 65–80 BPM. A swung boom-bap groove, electric piano, and a plucked guitar.',
    bpm: [65, 80], swing: [0.14, 0.18], drum: 'boombap', modes: ['Dorian', 'major'], hook: 'soul',
    rack: ['kickwarm', 'dustysnare', 'shaker', 'openhat', 'clave', 'warmsub', 'fmrhodes', 'ksguitar'],
    alts: { 1: ['rim'], 3: ['ride909'], 4: ['conga'], 6: ['dx7guitar'], 7: ['dx7vibe', 'vocalchop', 'dx7flute'] },
    chordExtension: [4, 5], variety: [2, 4], kickX: [0, 1], backX: [1, 2], timeN: [6, 9], cymN: [1, 2], colorN: [2, 4], colorSync: [3, 6],
    bassN: [3, 6], bassSync: [3, 7], chordN: [1, 3], chordSync: [2, 6], hookN: [3, 6], hookSync: [3, 7],
    form: formWeights([0.00, 0.35, 0.45, 0.10, 0.10, 0.00]), tilt: { low: -1.0, high: -1.5 }, duck: [0.55, 0.75], hatAccent: 'on', backLate: 0.008,
    // Vinyl crackle and tape wow on the live output.
    tapeTexture: true,
    // Bass level: puts the long sub notes 6 dB over the kick (K-weighted), the house kick-to-bass balance
    // after the slower kick rate is counted (docs/evidence.md, Lo-Fi bass level).
    bassLevel: 0.36
  },
  {
    key: 'synthwave', name: '80s Synthwave',
    desc: 'Retro synth pop at 95–115 BPM with no swing. A gated snare, a chorus bass, and a fast arpeggio.',
    bpm: [95, 115], swing: [0.0, 0.0], drum: 'eightbeat', modes: ['minor', 'Lydian'], hook: 'anthem',
    rack: ['kickpunch', 'gatedsnare', 'metalhat', 'ride909', 'synthtom', 'chorusbass', 'shimmer', 'arp16'],
    alts: { 3: ['openhat'], 5: ['dx7bass1', 'dx7bass2'], 6: ['supersaw', 'fmrhodes', 'dx7brass', 'dx7strings', 'junostab'], 7: ['sawlead', 'hoover', 'pulselead', 'dx7marimba', 'dx7vibe'] },
    chordExtension: [3, 4], variety: [3, 4], kickX: [0, 1], backX: [0, 1], timeN: [8, 8], cymN: [2, 4], colorN: [2, 4], colorSync: [2, 6],
    bassN: [8, 12], bassSync: [2, 6], chordN: [1, 2], chordSync: [0, 4], hookN: [11, 15], hookSync: [2, 6],
    form: formWeights([0.05, 0.55, 0.10, 0.20, 0.10, 0.00]), tilt: { low: 0, high: 0 }, duck: [0.40, 0.60], hatAccent: 'on'
  },
  {
    key: 'phonk', name: 'Drift Phonk',
    desc: 'Dark drift music at 140–160 BPM, the trap range. A half-time beat, a sliding 808, and a cowbell melody.',
    bpm: [140, 160], swing: [0.0, 0.04], drum: 'halftime', modes: ['Phrygian', 'minor'], hook: 'rave',
    rack: ['kick808', 'snare', 'metalhat', 'openhat', 'rim', 'glide808', 'darkpad', 'cowlead'],
    alts: { 1: ['clap'], 4: ['cowbell', 'clave'], 7: ['vocalchop'] },
    chordExtension: [3, 3], variety: [1, 3], kickX: [0, 1], backX: [0, 2], timeN: [10, 14], cymN: [1, 3], colorN: [2, 4], colorSync: [4, 8],
    bassN: [3, 6], bassSync: [4, 8], chordN: [1, 1], chordSync: [0, 0], hookN: [8, 12], hookSync: [5, 9],
    form: formWeights([0.20, 0.15, 0.00, 0.05, 0.45, 0.15]), tilt: { low: 1.2, high: 0 }, duck: [0.55, 0.75], hatAccent: 'on', bassLock: true
  },
  {
    key: 'afro', name: 'Afrobeats · Amapiano',
    desc: 'Laid-back groove at 108–115 BPM, inside the amapiano range. A tresillo rhythm, an FM log-drum bass, and electric piano.',
    bpm: [108, 115], swing: [0.10, 0.14], drum: 'tresillo', modes: ['Dorian', 'major'], hook: 'soul',
    rack: ['kickwarm', 'rim', 'shaker', 'openhat', 'clave', 'logdrum', 'fmrhodes', 'ksguitar'],
    alts: { 4: ['conga', 'cowbell'], 6: ['m1piano', 'shimmer', 'dx7guitar', 'dx7clav'], 7: ['dx7vibe', 'vocalchop', 'dx7marimba', 'dx7steel', 'dx7flute', 'dx7koto'] },
    chordExtension: [4, 5], variety: [2, 4], kickX: [0, 0], backX: [0, 2], timeN: [8, 12], cymN: [2, 4], colorN: [4, 6], colorSync: [5, 9],
    bassN: [4, 7], bassSync: [6, 10], chordN: [2, 3], chordSync: [3, 7], hookN: [4, 8], hookSync: [4, 8],
    form: formWeights([0.05, 0.40, 0.40, 0.05, 0.10, 0.00]), tilt: { low: 0, high: 0 }, duck: [0.55, 0.75], hatAccent: 'off'
  },
  {
    key: 'chiptune', name: '16-Bit Arcade',
    desc: 'Video-game music at 140–156 BPM. Noise-chip drums, a triangle bass, and pulse-wave leads.',
    bpm: [140, 156], swing: [0.0, 0.0], drum: 'eightbeat', modes: ['minor', 'major'], hook: 'anthem',
    rack: ['kicktri', 'noisesnare', 'noisehat', 'noisecrash', 'tritom', 'tribass', 'pulsearp', 'pulselead'],
    alts: { 5: ['gbwavebass'], 7: ['arp16', 'nessquare'] }, counterPool: ['linepulse'],
    chordExtension: [3, 3], variety: [3, 4], kickX: [0, 1], backX: [0, 1], timeN: [8, 8], cymN: [1, 1], colorN: [2, 4], colorSync: [2, 6],
    bassN: [8, 12], bassSync: [2, 6], chordN: [1, 1], chordSync: [0, 0], hookN: [8, 12], hookSync: [3, 7],
    form: formWeights([0.05, 0.50, 0.05, 0.10, 0.20, 0.10]), tilt: { low: -1.0, high: 0 }, duck: [0.65, 0.85], hatAccent: 'on'
  }
];

// Rated happiness of each mode (Temperley & Tan 2013, Fig. 10).
const MODE_HAPPINESS = { major: 0.83, Lydian: 0.58, Dorian: 0.40, minor: 0.34, Phrygian: 0.21 };

const MOODS = [
  { key: 'auto', name: 'Auto', modes: null },
  { key: 'hype', name: 'Hype', modes: null },
  { key: 'dark', name: 'Dark', modes: ['Phrygian', 'minor'] },
  // Uplifting takes the happiest mode of the genre (see MODE_HAPPINESS).
  { key: 'uplift', name: 'Uplifting', modes: null, happiestMode: true },
  { key: 'dreamy', name: 'Dreamy', modes: ['Lydian', 'Dorian'] },
  { key: 'chill', name: 'Chill', modes: null }
];

const DRUM_LABEL = {
  four: 'Four on the floor', twostep: 'Two-step', breakcore: 'Chopped break', boombap: 'Boom bap',
  halftime: 'Half-time', tresillo: 'Tresillo (3+3+2)', eightbeat: 'Eight-beat'
};
// First silent step of the bar before the beat switch: the last half bar (the short end of the Loopcloud range).
const SWITCH_GAP_FROM_STEP = 8;
const SWITCH_MODE = { four: 'halftime', twostep: 'halftime', breakcore: 'halftime', boombap: 'halftime', halftime: 'twostep', tresillo: 'halftime', eightbeat: 'halftime' };
const GATES = [
  [1, 0, 1, 1, 0, 1, 1, 0, 1, 0, 1, 1, 0, 1, 0, 1],
  [1, 1, 0, 1, 1, 0, 1, 0, 1, 1, 0, 1, 1, 0, 1, 0],
  [1, 0, 1, 0, 1, 1, 0, 1, 1, 0, 1, 0, 1, 1, 0, 1]
];
const VOWELS = ['a', 'e', 'i', 'o', 'u'];
// Break slices are pitched by a fourth, a fifth or an octave (MusicRadar, Akaizer method), on 2 or 3 steps per bar.
const AMEN_PITCH_SEMITONES = [5, 7, 12];
function makeAmenPitch(r) {
  const pitch = Array(16).fill(1), count = randomInt(r, 2, 3);
  for (let n = 0; n < count;) { const s = randomInt(r, 0, 15); if (pitch[s] === 1) { pitch[s] = Math.pow(2, pick(r, AMEN_PITCH_SEMITONES) / 12); n++; } }
  return pitch;
}

// The club mix form needs room for beatless sections of about a minute, so only long songs of the club genres use it.
// CLUB_MIX_MIN_SECONDS and CLUB_MIX_CHANCE are chosen defaults.
const CLUB_MIX_GENRES = ['deep', 'melodic', 'basshouse', 'acid', 'ukg', 'trance'];
const CLUB_MIX_MIN_SECONDS = 300, CLUB_MIX_CHANCE = 0.6;
function isClubMixWanted(G, r) {
  return CLUB_MIX_GENRES.includes(G.genreKey) && G.targetSec >= CLUB_MIX_MIN_SECONDS && r() < CLUB_MIX_CHANCE;
}

function chooseForm(st, moodKey, r) {
  const w = Object.assign({}, st.form);
  if (moodKey === 'chill' || moodKey === 'dreamy') w.Accumulative += 0.30;
  if (moodKey === 'hype') { w.ColdOpen += 0.25; w.BreakRoutine += 0.25; }
  return pickWeighted(r, w);
}

function chooseRack(st, r) {
  const rack = st.rack.slice();
  for (let s = 0; s < SLOT_COUNT; s++) {
    const alts = (st.alts[s] || []).filter(id => !rack.includes(id));
    if (alts.length && r() < 0.35) rack[s] = pick(r, alts);
  }
  return rack;
}

// Pitch fader range of a Technics SL-1200 turntable: a DJ can match tempos that differ by up to 8%.
const PITCH_RANGE = 0.08;
// Tempo change from one song to the next in an automatic mix, in BPM (chosen default).
const MIX_TEMPO_DRIFT_BPM = 1;
const isMinorMode = m => SCALES[m][2] === 3;
// The four safe moves of the Camelot wheel (Mixed In Key): the same key, one number either way (a fifth down or up),
// or the relative key of the other letter. Returns the tonic choices for a song in mode m after a song in prev.
// prev.isEnergyBoost: the Energy Boost move, two numbers up with the same letter, a whole tone up (same source).
function camelotTonics(prev, m) {
  const base = prev.isEnergyBoost ? (prev.pc + 2) % 12 : prev.pc;
  if (isMinorMode(prev.mode) === isMinorMode(m)) return prev.isEnergyBoost ? [base] : [base, (base + 7) % 12, (base + 5) % 12];
  return [isMinorMode(m) ? (base + 9) % 12 : (base + 3) % 12];
}
// Every ENERGY_BOOST_EVERY-th song change of an automatic mix is an Energy Boost ("use it in moderation": Mixed In Key).
// The count is a chosen default.
const ENERGY_BOOST_EVERY = 4;
// Genres that a DJ can mix in after a song at bpm: the tempo range is within the pitch range.
function mixableGenres(bpm) {
  const ok = GENRES.filter(s => s.bpm[0] <= bpm * (1 + PITCH_RANGE) && s.bpm[1] >= bpm * (1 - PITCH_RANGE));
  return ok.length ? ok : GENRES;
}

// opts.follow: the previous song { pc, mode, bpm, isEnergyBoost } of an automatic mix; this song takes a compatible key and tempo.
function makeGenome(seed, opts) {
  opts = opts || {};
  const r = rngFrom(seed * 7919 + 13), follow = opts.follow;
  const st = (opts.genreKey && opts.genreKey !== 'auto' && GENRES.find(s => s.key === opts.genreKey)) || pick(r, follow ? mixableGenres(follow.bpm) : GENRES);
  const mood = MOODS.find(m => m.key === opts.moodKey) || MOODS[0];
  let pool = st.modes;
  if (mood.modes) { const both = mood.modes.filter(m => st.modes.includes(m)); pool = both.length ? both : mood.modes; }
  if (mood.happiestMode) { const top = Math.max(...st.modes.map(m => MODE_HAPPINESS[m])); pool = st.modes.filter(m => MODE_HAPPINESS[m] === top); }
  const mode = pick(r, pool);
  let pc = randomInt(r, 0, 11);
  if (follow) { const c = camelotTonics(follow, mode); pc = c[pc % c.length]; }
  const drawInt = key => randomInt(r, st[key][0], st[key][1]);
  const drawReal = key => randomReal(r, st[key][0], st[key][1]);
  const scale = SCALES[mode];
  const rack = chooseRack(st, r);
  const form = chooseForm(st, mood.key, r);

  const G = {
    seed, genreKey: st.key, genre: st.name, moodKey: mood.key, moodName: mood.name,
    drumMode: st.drum, kick2: st.kick2 || 10, hookFamily: st.hook, rack, form,
    mode, scale, pc, dim: DIMINISHED_DEGREE[mode],
    bpm: drawInt('bpm'), swing: drawReal('swing'), chordExtension: drawInt('chordExtension'), variety: drawInt('variety'),
    kickX: drawInt('kickX'), backX: drawInt('backX'), timeN: drawInt('timeN'), cymN: drawInt('cymN'),
    colorN: drawInt('colorN'), colorSync: drawInt('colorSync'), bassN: drawInt('bassN'), bassSync: drawInt('bassSync'),
    chordN: drawInt('chordN'), chordSync: drawInt('chordSync'), hookN: drawInt('hookN'), hookSync: drawInt('hookSync'),
    bassRootShare: randomReal(r, 0.58, 0.88),
    taste: Array.from({ length: 7 }, () => randomReal(r, 0.4, 1)),
    move: [0.4, 0.82, 0.72, 1.0, 0.88, 0.85, 0.9].map(v => v * randomReal(r, 0.72, 1)),
    duck: drawReal('duck'), hatAccent: st.hatAccent, colorGhost: randomReal(r, 0.25, 0.52),
    crowd: st.key === 'breakcore' ? 5 : 4,
    hasLateHook: r() < 0.45, colorPan: (r() < 0.5 ? -1 : 1) * randomReal(r, 0.2, 0.45),
    fmRatio: pick(r, [1, 1.5, 2, 3]), fmDonk: !!st.fmDonk, wobbleHz: randomReal(r, 4, 8),
    acidWave: r() < 0.7 ? 'sawtooth' : 'square',
    gate: pick(r, GATES), sparseMode: r() < 0.5 ? 'down' : 'lowpass',
    vowels: Array.from({ length: 8 }, () => [pick(r, VOWELS), pick(r, VOWELS)]),
    amenPitch: makeAmenPitch(r),
    kickDecayMul: randomReal(r, 0.9, 1.1), hatHP: randomReal(r, 6500, 9500),
    tilt: st.tilt, bassLock: !!st.bassLock,
    feel: {
      hat: randomReal(r, 0.003, 0.010),
      back: st.backLate ? st.backLate : randomReal(r, -0.007, -0.002),
      color: randomReal(r, 0, 0.009), bass: randomReal(r, 0, 0.005)
    },
    isSoft: false, verb: 1, contour: null, hookOctAlways: false, isDark: false
  };

  // Song-level choices use their own stream so that they do not change the draws above.
  const rp = rngFrom(seed * 4099 + 7);
  let tempoRange = st.bpm;
  if (st.sub) {
    const fits = x => x.bpm[0] <= follow.bpm * (1 + PITCH_RANGE) && x.bpm[1] >= follow.bpm * (1 - PITCH_RANGE);
    const regular = st.sub.filter(x => !x.chance), subs = follow ? regular.filter(fits) : [];
    let sb = pick(rp, subs.length ? subs : regular);
    const rs = rngFrom(seed * 7333 + 3);
    const extra = st.sub.find(x => x.chance && rs() < x.chance && (!follow || fits(x)));
    if (extra) sb = extra;
    G.subgenre = sb.name; tempoRange = sb.bpm;
    G.bpm = randomInt(rp, sb.bpm[0], sb.bpm[1]);
    G.swing = 2 * (randomReal(rp, sb.swingPercent[0], sb.swingPercent[1]) - 50) / 100;
  }
  G.songSeconds = songSecondsRange(opts.songSeconds);
  G.targetSec = randomReal(rp, G.songSeconds[0], G.songSeconds[1]);
  if (isClubMixWanted(G, rngFrom(seed * 6151 + 41))) G.form = 'ClubMix';
  G.phraseForm = rp() < 0.5 ? 'sentence' : 'period';
  G.sequenceStep = pick(rp, [1, -1, 2]);
  G.slowChorusHarmony = rp() < 0.5;
  G.drumCutOnEntry = rp() < 0.5;
  G.keyChangeWanted = rp() < 0.5;
  // null: chooseCounterInst draws from the whole pool.
  G.counterInst = pick(rp, ['linestring', 'lineepiano', null]);
  G.pedalDegree = pickPedalDegree(G, rngFrom(seed * 4013 + 29));
  G.padSweep = st.padSweep || null;
  G.bandTrimDb = st.bandTrimDb || null;
  G.hpNonBassHz = st.hpNonBassHz || 0;
  G.kickShape = st.kickShape || null;
  G.rumbleKick = !!st.rumbleKick && rngFrom(seed * 5281 + 17)() < st.rumbleKick;
  G.tapeTexture = !!st.tapeTexture;
  G.masterDriveDb = st.masterDriveDb || 0;
  if (st.necklace) {
    G.necklace = pick(rngFrom(seed * 131 + 5), Object.keys(NECKLACES));
    G.colorN = NECKLACES[G.necklace].k;
  }

  if (st.verb) G.verb = st.verb;
  if (mood.key === 'dreamy') { G.chordExtension = 5; G.verb = Math.max(G.verb, 1.4); }
  else if (mood.key === 'hype') {
    G.colorSync += 1; G.bassSync += 1; G.hookSync += 1; G.hookN = Math.min(15, G.hookN + 1);
    G.hookOctAlways = true; G.bpm = Math.min(200, G.bpm + 2);
  } else if (mood.key === 'dark') { G.chordExtension = Math.min(4, G.chordExtension); G.isDark = true; }
  else if (mood.key === 'uplift') { G.contour = 'rise'; }
  else if (mood.key === 'chill') { G.bpm = Math.round(G.bpm * 0.95); G.isSoft = true; G.verb = Math.max(G.verb, 1.2); }
  if (mode === 'Phrygian') G.chordExtension = Math.min(4, G.chordExtension);
  if (follow) G.bpm = follow.bpm + randomInt(rngFrom(seed * 61 + 3), -MIX_TEMPO_DRIFT_BPM, MIX_TEMPO_DRIFT_BPM);
  G.bpm = Math.max(tempoRange[0], Math.min(tempoRange[1], G.bpm));

  const harm = INSTRUMENTS[rack[6]];
  G.harmPlay = harm.play || 'stab';
  if (G.harmPlay === 'stab' && (rack[6] === 'supersaw' || rack[6] === 'junostab') && (mood.key === 'dreamy' || mood.key === 'chill' || st.key === 'synthwave')) G.harmPlay = 'pad';
  if (G.harmPlay === 'pad' || G.harmPlay === 'gate' || G.harmPlay === 'arp') { G.chordN = 1; G.chordSync = 0; }
  if (G.harmPlay === 'comp' || G.harmPlay === 'strum') { G.chordN = Math.max(2, Math.min(3, G.chordN)); }
  if (INSTRUMENTS[rack[7]].dense) { G.hookN = Math.max(G.hookN, 12); G.hookSync = Math.min(G.hookSync, 4); }
  if (st.drum === 'breakcore' && !INSTRUMENTS[rack[1]].chop) G.backX = Math.min(G.backX, 3);

  G.taste[0] = 1; G.taste[G.dim] = 0;
  G.allowed = [0, 1, 2, 3, 4, 5, 6].filter(d => d !== G.dim);
  // Kick and bass root: the lowest MIDI note of the key in a one-octave window that starts at st.lowMidiMin (28 by default).
  const lowMin = st.lowMidiMin || 28;
  G.low = lowMin + ((pc - lowMin % 12 + 12) % 12);
  G.kickHz = mtof(G.low);
  G.chordTonic = 48 + pc;
  G.hookBase = pc <= 5 ? 60 + pc : 48 + pc;
  G.bassGate = G.bassN >= 10 ? 0.88 : randomReal(r, 1.0, 2.0);
  G.keyName = NOTE[pc] + ' ' + mode;
  G.hasMinorThird = G.scale[2] === 3;
  G.markov = markovMatrix(G);
  G.switchMode = SWITCH_MODE[G.drumMode];
  G.isCalm = !!st.isCalm;
  G.musicLPMax = 18000;
  G.bassHoldSteps = 0;
  G.hatLevel = 1;
  G.bassLevel = st.bassLevel || 1;
  G.backLevel = 1;
  G.bed = st.bed ? makeBed(st.bed, rp) : null;
  G.parallelShape = !!st.parallelShape;
  G.seventhBottom = !!st.seventhBottom;
  G.kickShelfHz = st.kickShelfHz || 0;
  G.keyChange = G.keyChangeWanted && !G.isCalm;
  G.counterInst = chooseCounterInst(G, rp);
  return G;
}

// Picks a counter-melody timbre that no other pitched part of the song uses. Every timbre has harmonic partials,
// so each note of the line is heard at its pitch.
function chooseCounterInst(G, r) {
  const taken = { fmrhodes: 'lineepiano', dx7strings: 'linestring', dx7flute: 'lineflute', dx7vibe: 'linevibe', dx7marimba: 'linemarimba' };
  const genre = GENRES.find(st => st.key === G.genreKey);
  const pool = ((genre && genre.counterPool) || ['linestring', 'lineepiano', 'lineflute', 'linevibe', 'linemarimba']).filter(id => id !== taken[G.rack[6]] && id !== taken[G.rack[7]]);
  return pool.includes(G.counterInst) ? G.counterInst : pick(r, pool);
}

// Draws the held-bed settings for one song from the genre ranges.
function makeBed(b, r) {
  return {
    inst: b.inst,
    pumpDepth: 1 - Math.pow(10, -randomReal(r, b.pumpDepthDb[0], b.pumpDepthDb[1]) / 20),
    pumpReleaseSeconds: randomReal(r, b.pumpReleaseSeconds[0], b.pumpReleaseSeconds[1]),
    cycleBars: pick(r, b.cycleBars),
    cutoffLow: randomReal(r, b.cutoffLow[0], b.cutoffLow[1]),
    cutoffHigh: randomReal(r, b.cutoffHigh[0], b.cutoffHigh[1]),
    resonance: b.resonance,
    level: b.level,
    octave: b.octave,
    ghostPump: !!b.ghostPump,
    detuneCents: b.detuneCents,
    driftHz: b.driftHz,
    delaySend: b.delaySend,
    reverbSend: b.reverbSend
  };
}

// The held bed as a thread for the UI, or null when the genre has no bed.
function makeBedThread(G) {
  if (!G.bed) return null;
  const I = INSTRUMENTS[G.bed.inst], b = G.bed;
  const pumpDb = Math.round(20 * Math.log10(Math.max(0.01, 1 - b.pumpDepth)));
  const releaseMs = Math.round(b.pumpReleaseSeconds * 1000);
  return {
    slot: BED_SLOT, inst: b.inst, name: I.short, long: I.name, role: 'Held bed', rules: [],
    why: 'The search does not touch this thread. It holds each chord for the whole bar, ducks on every beat, and a low-pass filter slowly opens and narrows again across ' + b.cycleBars + ' bars.',
    src: BED_SOURCES,
    params: [
      ['Duck on each beat', pumpDb + ' dB'],
      ['Duck release', releaseMs + ' ms'],
      ['Filter cycle', b.cycleBars + ' bars'],
      ['Filter range', Math.round(b.cutoffLow) + '–' + Math.round(b.cutoffHigh) + ' Hz'],
      ['Duck without a kick', b.ghostPump ? 'yes' : 'no']
    ]
  };
}

// The dominant seventh chord of the key that lies `shift` semitones above the home key, as
// { chord: MIDI notes near the harmony register, bass: MIDI root in the bass register, pcs: pitch classes }.
function dominantOfShift(G, shift) {
  const rootPc = (G.pc + shift + 7) % 12;
  const pcs = [0, 4, 7, 10].map(x => (rootPc + x) % 12);
  const base = 48 + rootPc, chord = [0, 4, 7, 10].map(x => base + x);
  const sh = Math.round((62 - (base + 5.25)) / 12) * 12;
  let bass = G.low + ((rootPc - (G.low % 12)) + 12) % 12;
  if (bass >= 41) bass -= 12;
  return { chord: chord.map(x => x + sh), bass, pcs };
}

// Chord voicing for the held bed: the harmony voicing moved by the bed octave offset.
function bedVoicing(root, inv, G) {
  return voicing(root, inv, G).map(m => m + G.bed.octave);
}

// ---------- Markov hook matrix ----------
// Rows: scale degree a (mod 7). Columns: next degree b. Each row sums to 1.
function markovMatrix(G) {
  const M = [];
  const fam = G.hookFamily;
  const penta = G.hasMinorThird ? [0, 2, 3, 4, 6] : [0, 1, 2, 4, 5];
  for (let a = 0; a < 7; a++) {
    const row = [];
    for (let b = 0; b < 7; b++) {
      const d = Math.min((b - a + 7) % 7, (a - b + 7) % 7);
      let w = [0.9, 1.0, 0.75, 0.45, 0.0, 0.0, 0.0][d];
      if (fam === 'rave') {
        if (a === b) w = 1.2;
        if ((a === 0 && b === 1) || (a === 1 && b === 0)) w = 1.6;
        if ((a === 0 && b === 4) || (a === 4 && b === 0)) w = 1.3;
      } else if (fam === 'anthem') {
        if ((a === 0 && b === 2) || (a === 2 && b === 4) || (a === 4 && b === 0)) w = 1.5;
        if (a === 6 && b === 0) w = 1.6;
        if (a === b) w = 0.5;
      }
      row.push(w);
    }
    if (fam === 'soul') {
      let inP = 0, out = 0;
      for (let b = 0; b < 7; b++) { if (penta.includes(b)) inP += row[b]; else out += row[b]; }
      for (let b = 0; b < 7; b++) row[b] = penta.includes(b) ? 0.9 * row[b] / (inP || 1) : 0.1 * row[b] / (out || 1);
    }
    const s = row.reduce((x, y) => x + y, 0) || 1;
    M.push(row.map(x => x / s));
  }
  return M;
}

// ---------- Pattern helpers ----------
// Binary pattern with n different random steps on. It stops after 200 draws.
function randomBinary(r, n) {
  const bits = Array(16).fill(0);
  let placed = 0;
  for (let draws = 0; placed < n && draws < 200; draws++) {
    const step = randomInt(r, 0, 15);
    if (!bits[step]) { bits[step] = 1; placed++; }
  }
  return bits;
}
// Level pattern: the steps of a random binary pattern get random levels from 1 to `top`.
function randomLevels(r, n, top) {
  const bits = randomBinary(r, n);
  return bits.map(bit => bit ? randomInt(r, 1, top) : 0);
}
// Step one place earlier or later, chosen at random.
const nextDoorStep = (step, r) => (step + (r() < 0.5 ? 1 : 15)) % 16;

// Random edit of a binary pattern: toggle one step (50%), move one onset (35%) or toggle two steps (15%).
function flip(p, r) {
  const q = p.slice(), choice = r();
  const toggle = step => { q[step] = q[step] ? 0 : 1; };
  if (choice >= 0.85) {
    const first = randomInt(r, 0, 15), second = randomInt(r, 0, 15);
    toggle(first); toggle(second);
  } else if (choice >= 0.5) {
    const onsets = listOnsets(q);
    if (!onsets.length) q[randomInt(r, 0, 15)] = 1;
    else { const from = pick(r, onsets), to = nextDoorStep(from, r); q[from] = 0; q[to] = 1; }
  } else toggle(randomInt(r, 0, 15));
  return q;
}

// The same edits for a level pattern; a step that turns on gets a random level from 1 to `top`.
function flipLevels(p, r, top) {
  const q = p.slice(), choice = r();
  const toggle = step => { q[step] = q[step] ? 0 : randomInt(r, 1, top); };
  if (choice >= 0.85) { toggle(randomInt(r, 0, 15)); toggle(randomInt(r, 0, 15)); }
  else if (choice >= 0.5) {
    const onsets = listOnsets(q);
    if (!onsets.length) q[randomInt(r, 0, 15)] = randomInt(r, 1, top);
    else {
      const from = pick(r, onsets), to = nextDoorStep(from, r);
      if (q[to]) q[from] = randomInt(r, 1, top);
      else { q[to] = q[from]; q[from] = 0; }
    }
  } else toggle(randomInt(r, 0, 15));
  return q;
}

// Adds to `out` each copy of p in which the note at `step` moves to a free step next door.
function addNoteMoves(out, p, step, restValue, isFree) {
  for (const shift of [1, 15]) {
    const to = (step + shift) % 16;
    if (!isFree(p[to])) continue;
    const moved = p.slice();
    moved[to] = p[step];
    moved[step] = restValue;
    out.push(moved);
  }
}
const isOff = value => !value;

// All binary patterns one edit away: each step toggled, then each onset moved next door.
function binaryNeighbours(p) {
  const out = [];
  for (let step = 0; step < 16; step++) {
    const toggled = p.slice();
    toggled[step] = p[step] ? 0 : 1;
    out.push(toggled);
    if (p[step]) addNoteMoves(out, p, step, 0, isOff);
  }
  return out;
}

// All level patterns one edit away: each step set to every other level, then each onset moved next door.
function levelNeighbours(p, top) {
  const out = [];
  for (let step = 0; step < 16; step++) {
    for (let level = 0; level <= top; level++) {
      if (level === p[step]) continue;
      const changed = p.slice();
      changed[step] = level;
      out.push(changed);
    }
    if (p[step]) addNoteMoves(out, p, step, 0, isOff);
  }
  return out;
}

const SYNC_WHY = 'Syncopation puts notes on weak steps and keeps the strong step after them silent. A medium level makes the largest urge to move.';

// Chord hits that the harmony instrument really plays in one bar.
function harmHits(p, G) {
  if (G.harmPlay === 'gate') return G.gate;
  if (G.harmPlay === 'arp') return METRIC_WEIGHT.map(() => 1);
  return p.hit;
}

function velocityAt(slot, p, s, G) {
  const i = s % 16;
  switch (slot) {
    case 0: case 3: return p[i] ? 1 : 0;
    case 1: return INSTRUMENTS[G.rack[1]].chop ? (p[i] ? 0.8 : 0) : LEVEL_VELOCITY[p[i]];
    case 2: case 4: return LEVEL_VELOCITY[p[i]];
    case 5: return p[i] >= 0 ? 1 : 0;
    case 6: return harmHits(p, G)[i] ? 1 : (G.harmPlay === 'pad' ? 0.5 : 0);
    default: return p[s % 32] >= 0 ? 1 : 0;
  }
}

// Masking: the share of this part's band energy that the other parts (and the held bed) already fill on its steps.
// c.F holds the spectrum of each slot over the six bands.
function clash(slot, p, c) {
  const spectra = c.F, own = spectra[slot];
  let ownEnergy = 0;
  for (const level of own) ownEnergy += level;
  if (!ownEnergy) return 0;
  const steps = slot === 7 ? 32 : 16;
  let masked = 0, played = 0;
  for (let step = 0; step < steps; step++) {
    const vel = velocityAt(slot, p, step, c.G);
    if (vel <= 0) continue;
    played += vel;
    const others = [];
    for (let k = 0; k < SLOT_COUNT; k++) {
      if (k === slot || !c.pat[k]) continue;
      const otherVel = velocityAt(k, c.pat[k], step, c.G);
      if (otherVel > 0) others.push({ vel: otherVel, spectrum: spectra[k] });
    }
    for (let band = 0; band < 6; band++) {
      let filled = 0;
      for (const other of others) filled += other.vel * other.spectrum[band];
      if (c.bedF) filled += c.bedF[band];
      masked += Math.min(vel * own[band], filled);
    }
  }
  return played ? masked / (played * ownEnergy) : 0;
}

// Share of this part's hits on steps where G.crowd or more other parts also hit.
function crowdShare(slot, p, c) {
  const isHit = (k, pattern, step) => k === 6 ? harmHits(pattern, c.G)[step % 16] : velocityAt(k, pattern, step, c.G) > 0;
  const steps = slot === 7 ? 32 : 16;
  let hits = 0, crowded = 0;
  for (let step = 0; step < steps; step++) {
    if (!isHit(slot, p, step)) continue;
    hits++;
    let together = 0;
    for (let k = 0; k < SLOT_COUNT; k++) if (k !== slot && c.pat[k] && isHit(k, c.pat[k], step)) together++;
    if (together >= c.G.crowd) crowded++;
  }
  return hits ? crowded / hits : 0;
}

// Rule objects. Fields: n label, w weight, two (second pass only), src source key, why text, f score from 0 to 1.
const makeRule = (n, w, src, why, f) => src ? { n, w, src, why, f } : { n, w, why, f };
const makeMixRule = (n, w, src, why, f) => src ? { n, w, two: true, src, why, f } : { n, w, two: true, why, f };

const MIX = makeMixRule('Clear mix', 2, 'plomp',
  'The live sound gives the spectrum of each part. A hit gets a lower score when another part fills its frequency band on that step.',
  (p, c, L) => 1 - clash(L.slot, p, c));
const CROWD = makeMixRule('Not too crowded', 2, null,
  G => 'Too many parts on one step make the sound unclear. Steps where ' + G.crowd + ' or more other parts also play get a lower score.',
  (p, c, L) => 1 - crowdShare(L.slot, p, c));
const ANSWER = makeMixRule('Answers the chords', 1.6, 'butler',
  'The hook plays in the spaces between the chord hits, so that the two parts call and reply.',
  (p, c) => {
    const chordSteps = harmHits(c.pat[6], c.G);
    if (countOn(chordSteps) >= 14) return 1;
    let notes = 0, onChord = 0;
    p.forEach((note, step) => { if (note >= 0) { notes++; if (chordSteps[step % 16]) onChord++; } });
    return notes ? 1 - onChord / notes : 0;
  });

// ---------- Rules for each slot ----------
const KICK_BASE = { four: 4, twostep: 2, breakcore: 0, boombap: 3, halftime: 3, tresillo: 4, eightbeat: 2 };
const BACK_MAIN = { four: [4, 12], twostep: [4, 12], boombap: [4, 12], eightbeat: [4, 12], halftime: [8], tresillo: [3, 6, 11, 14], breakcore: [4, 12] };

// Sum of the pattern values at the listed steps.
const sumAt = (p, steps) => { let total = 0; for (const step of steps) total += p[step]; return total; };
// Share of the listed steps that pass `test`, or `whenEmpty` for an empty list.
function shareWhere(steps, test, whenEmpty) {
  if (!steps.length) return whenEmpty;
  let passed = 0;
  for (const step of steps) if (test(step)) passed++;
  return passed / steps.length;
}
// Share of the listed steps that do not pass `test`; 0 for an empty list.
const freeShare = (steps, test) => steps.length ? 1 - shareWhere(steps, test, 0) : 0;
// True when the kick or the backbeat plays on this step.
const hitsKickOrBack = (c, step) => (c.pat[0] && c.pat[0][step]) || (c.pat[1] && c.pat[1][step]);

// How well a kick pattern holds the anchor steps of the drum mode, from 0 to 1.
function kickAnchor(p, G) {
  const mode = G.drumMode;
  if (mode === 'four') return sumAt(p, [0, 4, 8, 12]) / 4;
  if (mode === 'twostep') {
    const late = G.kick2, other = late === 9 ? 10 : 9;
    const pocket = Math.max(p[late], 0.8 * Math.max(p[other], p[11], p[6]));
    return 0.42 * p[0] + 0.36 * pocket + 0.22 * (1 - (p[4] + p[8] + p[12]) / 3);
  }
  if (mode === 'breakcore') return 0.6 * p[0] + 0.4 * near(syncopation(p), 8, 6);
  if (mode === 'boombap') return 0.45 * p[0] + 0.35 * near(p[7] + p[8] + p[10], 2, 2) + 0.2 * (1 - (p[4] + p[12]) / 2);
  if (mode === 'halftime') return 0.45 * p[0] + 0.35 * Math.max((p[6] + p[11]) / 2, (p[10] + p[14]) / 2) + 0.2 * (1 - p[8]);
  if (mode === 'tresillo') return Math.max(sumAt(p, [0, 4, 8, 12]), sumAt(p, [0, 6, 8, 12])) / 4;
  return 0.4 * p[0] + 0.4 * p[8] + 0.2 * (1 - (p[4] + p[12]) / 2);
}
const KICK_WHY = {
  four: 'Four on the floor: a kick on each of the four beats. House, techno and trance rest on this pulse.',
  twostep: 'Two-step: a kick on beat 1 and on one late step. Beats 2, 3 and 4 stay free for the snare.',
  breakcore: 'Chopped break: a kick on beat 1, with fast syncopated bursts near it.',
  boombap: 'Boom bap: a kick on beat 1 and a swung kick near beat 3. The snare beats stay free.',
  halftime: 'Half-time: a heavy kick on beat 1 and two late pickups. The big snare gets beat 3 alone.',
  tresillo: 'Afro pulse: a soft kick on the four beats, or the 1, 2-and, 3, 4 shape below the tresillo.',
  eightbeat: 'Eight-beat: kicks on beats 1 and 3 drive the bar, sometimes with a pickup before beat 4.'
};

function kickTarget(G) { return KICK_BASE[G.drumMode] + G.kickX; }

function kickRules() {
  return [
    makeRule('Genre pulse anchor', 4.2, 'butler', G => KICK_WHY[G.drumMode], (p, c) => clamp01(kickAnchor(p, c.G))),
    makeRule('Kick count', 2, null,
      G => 'The target is near ' + plural(kickTarget(G), 'kick') + ' in each bar. This keeps the low end tight.',
      (p, c) => near(countOn(p), kickTarget(c.G), 2.2)),
    makeRule('Room to ring', 1.5, null,
      'Two kicks on adjacent steps get a lower score (fast breakcore is exempt). Each low tail then has time to fade.',
      (p, c) => c.G.drumMode === 'breakcore' ? 1 : freeShare(listOnsets(p), step => p[(step + 15) % 16])),
    makeRule('Pickup push', 1, null,
      'An added kick sounds best late in its beat, as a pickup that drives into the next strong beat.',
      p => shareWhere(listOnsets(p).filter(step => step % 4), step => step % 4 >= 2, 1))
  ];
}

function backRules(G) {
  if (INSTRUMENTS[G.rack[1]].chop) {
    return [
      makeRule('Break anchor', 3, 'butler',
        'The chopped break puts a snare slice near beats 2 and 4 and a kick slice on beat 1. The listener can then still find the beat.',
        p => {
          const snareSlice = step => [2, 4, 5].includes(p[step]) ? 1 : p[step] ? 0.4 : 0;
          const kickOnOne = p[0] === 1 || p[0] === 5 ? 1 : 0;
          return 0.35 * snareSlice(4) + 0.35 * Math.max(snareSlice(12), 0.8 * snareSlice(10)) + 0.3 * kickOnOne;
        }),
      makeRule('Chopped syncopation', 2.5, 'witek',
        'The target is high syncopation (6 to 12 points): the sound of a break that is cut again. ' + SYNC_WHY,
        p => countOn(p) ? near(syncopation(p), 9, 6) : 0),
      makeRule('Slice variety', 2, 'roads',
        'Four or five different slices play, and one slice does not play three times in a row.',
        p => {
          const slices = p.filter(slice => slice > 0);
          if (!slices.length) return 0;
          let repeats = 0, tripled = 0;
          slices.forEach((slice, k) => {
            if (k === 0) return;
            repeats = slice === slices[k - 1] ? repeats + 1 : 0;
            if (repeats >= 2) tripled++;
          });
          return 0.7 * near(new Set(slices).size, 4.5, 2.5) + 0.3 * (1 - tripled / slices.length);
        }),
      makeRule('Busy but breathing', 1.5, null,
        G2 => 'The target is near ' + plural(G2.backX, 'slice') + ' in each bar, with some gaps kept open.',
        (p, c) => near(countOn(p), c.G.backX, 4))
    ];
  }
  const mainWhy = {
    four: 'Loud hits on beats 2 and 4 push the groove forward.',
    twostep: 'The snare holds beats 2 and 4, and the kick skips between them.',
    boombap: 'A heavy snare on beats 2 and 4, a little late, for a relaxed feel.',
    eightbeat: 'A very large snare on beats 2 and 4, the base of 80s pop.',
    halftime: 'One big snare on beat 3 makes the tempo feel half as fast.',
    tresillo: 'The rim holds the off-beat parts of the 3+3+2 tresillo cell (Toussaint 2005 finds this spread of 3 hits in 8 steps in music all over the world).',
    breakcore: 'Snare accents on beats 2 and 4, and added hits off the beat.'
  };
  return [
    makeRule('Backbeat', 4, G.drumMode === 'tresillo' ? 'toussaint' : 'butler',
      G2 => mainWhy[G2.drumMode],
      (p, c) => {
        const mode = c.G.drumMode, cells = BACK_MAIN[mode];
        let main = sumAt(p, cells) / (3 * cells.length);
        if (mode === 'halftime') main *= 1 - 0.5 * (hitAt(p, 4) + hitAt(p, 12)) / 2;
        return main;
      }),
    makeRule('Clear of beat 1', 2, null, 'The downbeat stays free, because the kick plays there.',
      (p, c) => {
        const hits = countOn(p);
        if (!hits) return 0;
        const halfBar = c.G.drumMode === 'halftime' ? 0 : 0.5 * hitAt(p, 8);
        return 1 - (hitAt(p, 0) + halfBar) / hits;
      }),
    makeRule('Ghost hits', 1.5, null,
      G2 => 'The target is ' + plural(G2.backX, 'quiet extra hit') + ' in each bar, for bounce.',
      (p, c) => near(countOn(p) - BACK_MAIN[c.G.drumMode].filter(step => p[step] > 0).length, c.G.backX, 2)),
    makeRule('Ghosts stay soft', 1.2, 'witek',
      'Added hits go on weak sixteenth steps and play quietly. This gives a rolling groove.',
      (p, c) => {
        const cells = BACK_MAIN[c.G.drumMode];
        const ghosts = listOnsets(p).filter(step => !cells.includes(step));
        if (!ghosts.length) return 1;
        let softness = 0;
        for (const step of ghosts) softness += (step % 2 ? 0.5 : 0) + (p[step] === 1 ? 0.5 : 0);
        return softness / ghosts.length;
      })
  ];
}

const EIGHTH_STEPS = METRIC_WEIGHT.map((_, step) => step).filter(step => step % 2 === 0);
const OFFBEAT_STEPS = EIGHTH_STEPS.filter(step => step % 4 === 2);
const isEighthFeel = mode => mode === 'eightbeat' || mode === 'boombap';
const isHalfFeel = mode => mode === 'halftime' || mode === 'breakcore';
// Steps that the timekeeper must cover in each drum mode.
function pulseSteps(mode) {
  if (isEighthFeel(mode)) return EIGHTH_STEPS;
  if (isHalfFeel(mode)) return EIGHTH_STEPS.concat(OFFBEAT_STEPS.map(step => step + 1));
  return OFFBEAT_STEPS;
}

function timeRules() {
  return [
    makeRule('Steady pulse', 3, 'butler',
      G => isEighthFeel(G.drumMode) ? 'Regular eighth notes keep the time, like the right hand of a drummer.'
        : isHalfFeel(G.drumMode) ? 'Fast eighths and sixteenths fill the space that the slow snare leaves open.'
        : 'Eighths on the off-beats sit between the kicks and drive the tempo.',
      (p, c) => cover(p, pulseSteps(c.G.drumMode))),
    makeRule('Hit count', 2, null,
      G => 'The target for this genre is near ' + plural(G.timeN, 'hit') + ' in each bar.',
      (p, c) => near(countOn(p), c.G.timeN, 5)),
    makeRule('Equal gaps', 2, 'toussaint', 'The gaps between hits are as equal as the 16-step grid lets them be.', p => gapRegularity(p)),
    makeRule('Half-bar repeat', 1, 'butler', 'A short cell that comes back each half bar helps the listener lock on at fast tempos.',
      p => {
        let same = 0;
        for (let step = 0; step < 8; step++) if (hitAt(p, step) === hitAt(p, step + 8)) same++;
        return same / 8;
      }),
    makeRule('Accent pattern', 2, null,
      G => 'The loud hits go on the ' + (G.hatAccent === 'on' ? 'beats' : 'off-beats') + ', and quieter ticks fill the steps between.',
      (p, c) => {
        const accentOnBeat = c.G.hatAccent === 'on', onsets = listOnsets(p);
        if (!onsets.length) return 0;
        let fit = 0;
        for (const step of onsets) {
          const target = step % 2 ? 1 : (step % 4 === 0) === accentOnBeat ? 3 : 2;
          fit += 1 - Math.abs(p[step] - target) / 2;
        }
        return fit / onsets.length;
      })
  ];
}

function cymRules(G) {
  const clearRule = makeRule('Clear of kick and snare', 2, null,
    'The cymbal does not play with the kick or the snare, so that each cymbal hit can ring.',
    (p, c) => freeShare(listOnsets(p), step => hitsKickOrBack(c, step)));
  const countRule = makeRule('Hit count', 2, null,
    G2 => 'The target is ' + plural(G2.cymN, 'cymbal hit') + ' in each bar.',
    (p, c) => near(countOn(p), c.G.cymN, 2));
  switch (G.rack[3]) {
    case 'revcym':
      return [makeRule('Swells into the beat', 3, 'solberg',
        'Each swell starts two steps early and reaches its peak on beat 1 or beat 3. A rising sound adds tension before a strong beat.',
        p => share(p, [6, 14])), countRule];
    case 'noisecrash':
      return [makeRule('Crash on the one', 3, null, 'A crash shows where a bar starts, or where its second half starts.', p => share(p, [0, 8])), countRule];
    case 'ride909':
      return [makeRule('Ride pulse', 3, 'butler', 'The ride gives a constant shimmer on the eighth notes.',
        p => share(p, EIGHTH_STEPS) * (0.6 + 0.4 * cover(p, OFFBEAT_STEPS))), countRule, clearRule];
    default:
      return [makeRule('Upbeat lift', 3, 'butler', 'The open hat rings on the upbeats, at the midpoint between two kicks.', p => share(p, OFFBEAT_STEPS)), countRule, clearRule];
  }
}

// 16-step rhythm necklaces from Toussaint 2005 (any rotation counts): E(5,16) the bossa-nova necklace of Brazil,
// E(7,16) a samba necklace of Brazil, E(9,16) a necklace of the Central African Republic.
const NECKLACES = {
  bossa: { k: 5, name: 'bossa-nova necklace E(5,16)' },
  samba: { k: 7, name: 'samba necklace E(7,16)' },
  central: { k: 9, name: 'Central African necklace E(9,16)' }
};
// Euclidean rhythm: k onsets over n steps, with gaps as equal as possible (one rotation of E(k,n)).
function euclidRhythm(k, n) {
  const o = [];
  for (let i = 0; i < n; i++) o.push(Math.floor(i * k / n) !== Math.floor((i - 1) * k / n) ? 1 : 0);
  return o;
}
// Best overlap (hits in common / hits in either) of pattern p with any rotation of E(k,16).
function necklaceMatch(p, k) {
  const e = euclidRhythm(k, 16);
  let best = 0;
  for (let r = 0; r < 16; r++) {
    let both = 0, any = 0;
    for (let i = 0; i < 16; i++) { const a = p[i] ? 1 : 0, b = e[(i + r) % 16]; both += a & b; any += a | b; }
    if (any) best = Math.max(best, both / any);
  }
  return best;
}

function colorRules(G) {
  const rules = [
    makeRule('Equal gaps', 2, 'toussaint', 'The syncopated hits are spread with equal gaps across the bar.', p => gapRegularity(p)),
    makeRule('Medium syncopation', 2.2, 'witek', SYNC_WHY, (p, c) => countOn(p) ? near(syncopation(p), c.G.colorSync, 4) : 0),
    makeRule('Fills the gaps', 2, 'butler', 'The hits go into the gaps where the kick and the backbeat do not play.',
      (p, c) => freeShare(listOnsets(p), step => hitsKickOrBack(c, step))),
    makeRule('Hit count', 1.5, null,
      G2 => 'The target is near ' + plural(G2.colorN, 'hit') + ' in each bar.',
      (p, c) => near(countOn(p), c.G.colorN, 2.2)),
    makeRule('Ghost-note bounce', 1.5, null,
      G2 => 'Near ' + Math.round(G2.colorGhost * 100) + '% of the hits are quiet ghost notes.',
      (p, c) => {
        const onsets = listOnsets(p);
        return onsets.length ? near(shareWhere(onsets, step => p[step] === 1, 0), c.G.colorGhost, 0.6) : 0;
      })
  ];
  if (G.necklace) {
    const necklace = NECKLACES[G.necklace];
    rules.push(makeRule('Rhythm necklace', 5, 'toussaint', 'The percussion plays the ' + necklace.name + ', at any rotation.', p => necklaceMatch(p, necklace.k)));
  }
  if (G.drumMode === 'tresillo') {
    rules.push(makeRule('Tresillo cell', 1.8, 'toussaint', 'Hits on the 3+3+2 cell (steps 1, 4 and 7 of each half bar) give the Afro groove its swing.', p => share(p, [0, 3, 6, 8, 11, 14])));
  }
  return rules;
}

// Steps 0 to 15 that hold a note (a value of 0 or more).
function listNotes(p) {
  const steps = [];
  for (let step = 0; step < 16; step++) if (p[step] >= 0) steps.push(step);
  return steps;
}
const isRootOrOctave = offsetIndex => offsetIndex === 0 || offsetIndex === 2;

function bassRules(G) {
  const kickAt = (c, step) => c.pat[0] && c.pat[0][step];
  const rules = [
    G.bassLock
      ? makeRule('Moves with the kick', 3, 'plomp',
        'In the half-time genres the 808 bass plays with the kick, and the two become one deep hit.',
        (p, c) => { const notes = listNotes(p); return notes.length ? near(shareWhere(notes, step => kickAt(c, step), 0), 0.75, 0.6) : 0; })
      : makeRule('Leaves room for the kick', 3, 'plomp',
        'The kick and the bass use the lowest critical band, so the bass notes play in the gaps between the kicks.',
        (p, c) => freeShare(listNotes(p), step => kickAt(c, step))),
    makeRule('Root and octave jumps', 2.5, 'chowning',
      'Most notes are on the chord root. Jumps to the octave and the fifth add bounce.',
      (p, c) => {
        const notes = listNotes(p);
        if (!notes.length) return 0;
        const rootShare = shareWhere(notes, step => isRootOrOctave(p[step]), 0);
        return near(rootShare, c.G.bassRootShare, 0.4) * (isRootOrOctave(p[notes[0]]) ? 1 : 0.72);
      }),
    makeRule('Note count', 2, null,
      G2 => 'The target is near ' + plural(G2.bassN, 'bass note') + ' in each bar.',
      (p, c) => near(listNotes(p).length, c.G.bassN, 4)),
    makeRule('Elastic syncopation', 2.2, 'witek', SYNC_WHY,
      (p, c) => listNotes(p).length ? near(syncopation(bin(p)), c.G.bassSync, 5) : 0)
  ];
  if (G.rack[5] === 'acid303') {
    rules.push(makeRule('Accents and slides', 1.5, null,
      'Near one third of the notes slide from the note before. Near one third go up an octave with a hard accent.',
      p => {
        const notes = listNotes(p);
        if (!notes.length) return 0;
        const slid = shareWhere(notes, step => p[(step + 15) % 16] >= 0, 0);
        const accented = shareWhere(notes, step => p[step] === 2, 0);
        return 0.5 * near(slid, 0.35, 0.5) + 0.5 * near(accented, 0.3, 0.5);
      }));
  }
  return rules;
}

const CHORD_RHYTHM_WHY = {
  pad: G => 'One wide chord starts on each bar and holds.',
  gate: G => 'One chord holds for each bar, and a 16-step gate cuts it into a pulse.',
  arp: G => 'One chord holds for each bar, and the chip plays its notes one by one.',
  comp: G => G.chordN + ' soft, relaxed chord hits play in each bar.',
  strum: G => 'The chord is strummed ' + G.chordN + ' times in each bar, mostly on the beat.',
  stab: G => G.chordN + ' short syncopated chord stabs play in each bar.'
};
const isHeldPlay = play => play === 'pad' || play === 'gate' || play === 'arp';

function harmRules() {
  return [
    makeRule('Starts at home', 3, 'krumhansl', 'Bar 1 plays the tonic chord, so that the key is clear.', p => p.roots[0] === 0 ? 1 : 0),
    makeRule('Strong root moves', 2.5, 'tymoczko', 'Root moves by fourths, steps and thirds get the best score, with weights from the genre and mood.',
      (p, c) => {
        let sum = 0, moves = 0;
        p.roots.forEach((from, k) => {
          const to = p.roots[(k + 1) % 4];
          if (from !== to) { sum += c.G.move[(to - from + 7) % 7]; moves++; }
        });
        return moves ? sum / moves : 1;
      }),
    makeRule('Smooth voice leading', 2.5, 'tymoczko', 'The chord inversions are chosen so that each voice moves the shortest distance into the next chord.',
      (p, c) => {
        const chords = p.roots.map((root, k) => voicing(root, p.inv[k], c.G));
        let distance = 0, changes = 0;
        for (let k = 0; k < 4; k++) {
          const next = (k + 1) % 4;
          if (p.roots[k] === p.roots[next] && p.inv[k] === p.inv[next]) continue;
          distance += voiceLeadingDistance(chords[k], chords[next]);
          changes++;
        }
        return changes ? clamp01(1 - (distance / changes - 1) / 3) : 1;
      }),
    makeRule('Chord variety', 2, null,
      G => 'The target is ' + plural(G.variety, 'different chord') + ' in the loop of 4 bars.',
      (p, c) => near(new Set(p.roots).size, c.G.variety, 2)),
    makeRule('Mood color', 1.5, null, 'The chord choice moves toward the selected mood, and stays inside the scale.',
      (p, c) => { const taste = c.G.taste, roots = p.roots; return (taste[roots[1]] + taste[roots[2]] + taste[roots[3]]) / 3; }),
    makeRule('Chord rhythm', 2, 'szabo',
      G => CHORD_RHYTHM_WHY[G.harmPlay](G),
      (p, c) => {
        const play = c.G.harmPlay, hits = countOn(p.hit), chordN = c.G.chordN;
        if (isHeldPlay(play)) return p.hit[0] && hits === 1 ? 1 : 0.3 * near(hits, 1, 2);
        if (!hits) return 0;
        switch (play) {
          case 'strum': return 0.5 * near(hits, chordN, 2) + 0.3 * (p.hit[0] ? 1 : 0) + 0.2 * share(p.hit, [0, 4, 8, 12, 6, 14]);
          case 'comp': return 0.5 * near(hits, chordN, 2) + 0.5 * near(syncopation(p.hit), 3, 4);
          default: return 0.5 * near(hits, chordN, 3) + 0.5 * near(syncopation(p.hit), c.G.chordSync, 5);
        }
      })
  ];
}

function hookRules(G) {
  const familyWhy = {
    rave: 'The rave table of moves: repeated notes, tense half steps between degrees 1 and 2, and jumps between the root and the fifth.',
    anthem: 'The anthem table of moves: leaps up through the chord (1, 3, 5, octave) and the strong pull from degree 7 to degree 1.',
    soul: 'The soul table of moves: 90% of the moves stay on the five pentatonic notes, which are easy to sing.'
  };
  const notesOf = p => p.filter(degree => degree >= 0);
  const average = list => list.reduce((sum, x) => sum + x, 0) / list.length;
  const rules = [
    makeRule('Fits the chords', 3, 'plomp', 'Hook notes on strong beats are chord tones, and they do not clash a half step from a chord tone.',
      (p, c) => {
        const G2 = c.G, roots = c.pat[6] ? c.pat[6].roots : Array(4).fill(0);
        let fitSum = 0, weightSum = 0;
        for (let bar = 0; bar < 4; bar++) {
          const chordPcs = chordDegrees(roots[bar], G2).map(d => ((degreeSemitones(d, G2) % 12) + 12) % 12), offset = (bar % 2) * 16;
          const isHalfStepOff = pc => chordPcs.some(x => (pc - x + 12) % 12 === 1 || (x - pc + 12) % 12 === 1);
          for (let step = 0; step < 16; step++) {
            const degree = p[offset + step];
            if (degree < 0) continue;
            const pc = G2.scale[degree % 7];
            const fit = chordPcs.includes(pc) ? 1 : isHalfStepOff(pc) ? 0.1 : 0.62;
            fitSum += fit * METRIC_WEIGHT[step];
            weightSum += METRIC_WEIGHT[step];
          }
        }
        return weightSum ? fitSum / weightSum : 0;
      }),
    makeRule('Small steps', 1.8, 'huron',
      'Most moves go one or two scale notes. After a large leap, the melody turns in the opposite direction. Small steps keep the hook in one stream.',
      p => {
        const notes = notesOf(p);
        if (notes.length < 2) return 0;
        let small = 0, leaps = 0, recovered = 0;
        for (let k = 1; k < notes.length; k++) {
          const move = notes[k] - notes[k - 1];
          if (Math.abs(move) <= 2) small++;
          if (Math.abs(move) < 4 || k + 1 >= notes.length) continue;
          leaps++;
          const after = notes[k + 1] - notes[k];
          if (after !== 0 && Math.sign(after) !== Math.sign(move)) recovered++;
        }
        return 0.7 * near(small / (notes.length - 1), 0.8, 0.6) + 0.3 * (leaps ? recovered / leaps : 1);
      }),
    makeRule('Genre hook flow', 2.2, null,
      G2 => familyWhy[G2.hookFamily] + ' The score of each move is its probability in the 7 by 7 Markov table of this genre.',
      (p, c) => {
        const notes = notesOf(p);
        if (notes.length < 2) return 0;
        const table = c.G.markov;
        let sum = 0;
        notes.forEach((degree, k) => {
          const row = table[degree % 7];
          sum += row[notes[(k + 1) % notes.length] % 7] / Math.max(...row);
        });
        return sum / notes.length;
      }),
    makeRule('Question and answer', 2.4, 'caplin', 'A hook of two bars: bar 1 stops open, on tension. Bar 2 uses the same rhythm and goes home.',
      p => {
        let sameRhythm = 0, questionEnd = -1, answerEnd = -1;
        for (let step = 0; step < 16; step++) {
          const question = p[step], answer = p[step + 16];
          if ((question >= 0) === (answer >= 0)) sameRhythm++;
          if (question >= 0) questionEnd = question;
          if (answer >= 0) answerEnd = answer;
        }
        const openScore = questionEnd < 0 ? 0 : questionEnd % 7 === 0 ? 0.3 : 1;
        const answerDegree = answerEnd % 7;
        const homeScore = answerEnd < 0 ? 0 : answerDegree === 0 ? 1 : answerDegree === 2 || answerDegree === 4 ? 0.65 : 0.2;
        return 0.4 * near(sameRhythm / 16, 0.82, 0.55) + 0.3 * openScore + 0.3 * homeScore;
      }),
    makeRule('Note count', 1.5, null,
      G2 => 'The target is near ' + plural(G2.hookN, 'hook note') + ' in each bar.',
      (p, c) => near(notesOf(p).length / 2, c.G.hookN, 4)),
    makeRule('Syncopated bounce', 1.5, 'witek', SYNC_WHY,
      (p, c) => {
        let sum = 0;
        for (const offset of [0, 16]) {
          const bits = bin(p.slice(offset, offset + 16));
          sum += countOn(bits) ? near(syncopation(bits), c.G.hookSync, 5) : 0;
        }
        return sum / 2;
      })
  ];
  // Ascending scales are rated happier than descending ones (Collier & Hubbard 2001).
  if (G.contour === 'rise') {
    rules.push(makeRule('Rising lift', 1.2, 'collier', 'For an uplifting mood, each bar of the hook goes up: its second half is higher than its first half.',
      p => {
        let sum = 0;
        for (const offset of [0, 16]) {
          const early = [], late = [];
          for (let step = 0; step < 16; step++) {
            const degree = p[offset + step];
            if (degree >= 0) (step < 8 ? early : late).push(degree);
          }
          if (early.length && late.length) sum += clamp01(0.5 + (average(late) - average(early)) / 4);
        }
        return sum / 2;
      }));
  }
  return rules;
}

// Search shape of each slot: [K, rounds, minBars, maxBars]. K: random double edits per round;
// rounds: climb rounds per bar; minBars and maxBars: the bar range of the first pass.
const SEARCH_SHAPE = [[6, 2, 3, 6], [6, 2, 3, 5], [8, 2, 3, 6], [6, 2, 3, 5], [8, 2, 3, 6], [8, 2, 3, 7], [8, 2, 4, 8], [8, 3, 4, 8]];

// Builds the layer of one slot: the instrument, the search shape, the moves and the rules of both passes.
function assembleLayer(G, slot, moves, rules, rules2) {
  const instrument = INSTRUMENTS[G.rack[slot]], shape = SEARCH_SHAPE[slot];
  const layer = { slot, inst: instrument.id, name: instrument.short, long: instrument.name, role: SLOT_ROLE[slot] };
  if (moves.pitch) layer.pitch = true;
  [layer.K, layer.rounds, layer.minBars, layer.maxBars] = shape;
  layer.init = moves.init;
  layer.mutate = moves.mutate;
  layer.neigh = moves.neigh;
  layer.rules = rules;
  if (rules2) layer.rules2 = rules2;
  return layer;
}

// Moves for a binary pattern; `startCount` draws the onset count of a random start.
function binaryMoves(startCount) {
  return { init: r => randomBinary(r, startCount(r)), mutate: (p, r) => flip(p, r), neigh: p => binaryNeighbours(p) };
}
// Moves for a level pattern with levels 1 to `top` and a random start of `low` to `high` onsets.
function levelMoves(top, low, high) {
  return { init: r => randomLevels(r, randomInt(r, low, high), top), mutate: (p, r) => flipLevels(p, r, top), neigh: p => levelNeighbours(p, top) };
}

// Bass patterns: 16 steps, -1 for a rest, else an index into BASS_OFFSETS.
const isRest = value => value < 0;
const randomBassOffset = (r, rootChance) => r() < rootChance ? 0 : randomInt(r, 1, 3);
function bassMoves() {
  return {
    pitch: true,
    init: r => {
      const p = Array(16).fill(-1), count = randomInt(r, 4, 9);
      for (let k = 0; k < count; k++) {
        const step = randomInt(r, 0, 15);
        p[step] = randomBassOffset(r, 0.6);
      }
      return p;
    },
    mutate: (p, r) => {
      const q = p.slice(), step = randomInt(r, 0, 15), choice = r();
      if (isRest(q[step])) q[step] = randomBassOffset(r, 0.6);
      else if (choice < 0.45) q[step] = -1;
      else if (choice < 0.75) q[step] = randomBassOffset(r, 0.5);
      else {
        const to = nextDoorStep(step, r);
        if (isRest(q[to])) q[to] = q[step];
        q[step] = -1;
      }
      return q;
    },
    neigh: p => {
      const out = [];
      for (let step = 0; step < 16; step++) {
        for (const offset of [-1, 0, 1, 2, 3]) {
          if (offset === p[step]) continue;
          const changed = p.slice();
          changed[step] = offset;
          out.push(changed);
        }
        if (!isRest(p[step])) addNoteMoves(out, p, step, -1, isRest);
      }
      return out;
    }
  };
}

// Chord loops: four roots (scale degrees), four inversions and one 16-step hit pattern.
const chordLoop = (roots, inv, hit) => ({ roots, inv, hit });
function chordMoves() {
  return {
    init: (r, c) => {
      const roots = Array.from({ length: 4 }, () => pick(r, c.G.allowed));
      const inv = Array.from({ length: 4 }, () => randomInt(r, 0, 2));
      return chordLoop(roots, inv, randomBinary(r, randomInt(r, 1, 4)));
    },
    mutate: (p, r, c) => {
      const q = chordLoop(p.roots.slice(), p.inv.slice(), p.hit), choice = r();
      if (choice < 0.35) q.hit = flip(p.hit, r);
      else if (choice < 0.72) { const bar = randomInt(r, 0, 3); q.roots[bar] = pick(r, c.G.allowed); }
      else if (choice < 0.84) { const bar = randomInt(r, 1, 3); q.roots[bar] = q.roots[bar - 1]; q.inv[bar] = q.inv[bar - 1]; }
      else { const bar = randomInt(r, 0, 3); q.inv[bar] = randomInt(r, 0, 2); }
      return q;
    },
    neigh: (p, c) => {
      const allowed = c.G.allowed;
      const out = binaryNeighbours(p.hit).map(hit => chordLoop(p.roots, p.inv, hit));
      for (let bar = 0; bar < 4; bar++) {
        for (const degree of allowed) {
          if (degree === p.roots[bar]) continue;
          const roots = p.roots.slice();
          roots[bar] = degree;
          out.push(chordLoop(roots, p.inv, p.hit));
        }
        for (let turn = 0; turn < 3; turn++) {
          if (turn === p.inv[bar]) continue;
          const inv = p.inv.slice();
          inv[bar] = turn;
          out.push(chordLoop(p.roots, inv, p.hit));
        }
        if (bar === 0 || p.roots[bar] === p.roots[bar - 1]) continue;
        const roots = p.roots.slice(), inv = p.inv.slice();
        roots[bar] = roots[bar - 1];
        inv[bar] = inv[bar - 1];
        out.push(chordLoop(roots, inv, p.hit));
      }
      for (const from of new Set(p.roots)) {
        for (const to of allowed) if (to !== from) out.push(chordLoop(p.roots.map(d => d === from ? to : d), p.inv, p.hit));
      }
      for (let shift = 1; shift < 4; shift++) {
        const rotate = list => list.map((_, k) => list[(k + shift) % 4]);
        out.push(chordLoop(rotate(p.roots), rotate(p.inv), p.hit));
      }
      return out;
    }
  };
}

// Hook patterns: 32 steps (two bars), -1 for a rest, else a scale degree from 0 to 9.
const HOOK_START_DEGREES = [0, 2, 4, 7];
const clampHookDegree = degree => Math.max(0, Math.min(9, degree));
// Nearest note before `step` in the 32-step loop, or -1 when there is no other note.
function previousNote(q, step) {
  for (let back = 1; back < 32; back++) {
    const degree = q[(step - back + 32) % 32];
    if (degree >= 0) return degree;
  }
  return -1;
}
function hookMoves() {
  return {
    pitch: true,
    init: r => {
      const p = Array(32).fill(-1), count = randomInt(r, 6, 15);
      let degree = pick(r, HOOK_START_DEGREES);
      for (let k = 0; k < count; k++) {
        degree = clampHookDegree(degree + randomInt(r, -2, 2));
        p[randomInt(r, 0, 31)] = degree;
      }
      return p;
    },
    mutate: (p, r) => {
      const q = p.slice(), step = randomInt(r, 0, 31), choice = r();
      if (choice < 0.16) {
        const source = randomInt(r, 0, 15);
        q[source + 16] = q[source];
      } else if (!isRest(q[step])) {
        q[step] = choice < 0.5 ? -1 : clampHookDegree(q[step] + pick(r, [-2, -1, 1, 2, 4]));
      } else {
        const before = previousNote(q, step);
        q[step] = before < 0 ? pick(r, HOOK_START_DEGREES) : clampHookDegree(before + randomInt(r, -2, 2));
      }
      return q;
    },
    neigh: p => {
      const out = [];
      for (let step = 0; step < 32; step++) {
        for (let degree = -1; degree < 10; degree++) {
          if (degree === p[step]) continue;
          const changed = p.slice();
          changed[step] = degree;
          out.push(changed);
        }
      }
      for (let step = 0; step < 16; step++) {
        if (p[step] === p[step + 16]) continue;
        const toSecondBar = p.slice();
        toSecondBar[step + 16] = p[step];
        out.push(toSecondBar);
        const toFirstBar = p.slice();
        toFirstBar[step] = p[step + 16];
        out.push(toFirstBar);
      }
      return out;
    }
  };
}

function makeThreads(G) {
  const backMoves = INSTRUMENTS[G.rack[1]].chop ? levelMoves(5, 6, 11) : levelMoves(3, 2, 5);
  const kickStartCount = r => G.drumMode === 'breakcore' ? randomInt(r, 4, 8) : randomInt(r, 2, 6);
  return [
    assembleLayer(G, 0, binaryMoves(kickStartCount), kickRules()),
    assembleLayer(G, 1, backMoves, backRules(G)),
    assembleLayer(G, 2, levelMoves(3, 5, 11), timeRules(), [MIX, CROWD]),
    assembleLayer(G, 3, binaryMoves(r => randomInt(r, 1, 4)), cymRules(G)),
    assembleLayer(G, 4, levelMoves(3, 3, 7), colorRules(G), [MIX, CROWD]),
    assembleLayer(G, 5, bassMoves(), bassRules(G), [MIX]),
    assembleLayer(G, 6, chordMoves(), harmRules(), [MIX, CROWD]),
    assembleLayer(G, 7, hookMoves(), hookRules(G), [MIX, CROWD, ANSWER])
  ];
}

// ---------- Search ----------
// The second pass adds the mix rules (rules2) to the rules of the layer.
function rulesOf(L, pass) {
  if (pass !== 2 || !L.rules2) return L.rules;
  return L.rules.concat(L.rules2);
}
// Weighted average of the rule scores for pattern p, with the score of each rule in `parts`.
function scorePattern(L, p, ctx) {
  const rules = rulesOf(L, ctx.pass);
  const parts = rules.map(rule => clamp01(rule.f(p, ctx, L)));
  let weighted = 0, weightSum = 0;
  for (let k = 0; k < rules.length; k++) {
    weighted += rules[k].w * parts[k];
    weightSum += rules[k].w;
  }
  return { total: weighted / weightSum, parts };
}
// Random-restart hill climbing: the first pass climbs from SEARCH_STARTS random patterns and keeps
// the best local peak. The second pass climbs once from the locked pattern.
const SEARCH_STARTS = 8;
// Smallest score gain that counts as better; smaller differences count as a tie.
const SCORE_EPSILON = 1e-9;
function startSearch(L, ctx, rng) {
  const isRefine = ctx.pass === 2;
  const pat = isRefine ? ctx.pat[L.slot] : L.init(rng, ctx);
  const first = scorePattern(L, pat, ctx);
  return {
    L, slot: L.slot, pass: isRefine ? 2 : 1, pat, score: first.total, parts: first.parts,
    start: 1, starts: isRefine ? 1 : SEARCH_STARTS, best: null, tried: 1, candidateScores: [],
    bars: 1, stale: 0, min: isRefine ? 1 : L.minBars, max: isRefine ? 4 : L.maxBars, done: false
  };
}
// One climb step: scores every neighbour and K random double edits, and moves to the best one if it is
// better. Ties go to a random candidate (reservoir choice). Returns true when the pattern changed.
function climbStep(S, ctx, rng) {
  const L = S.L, candidates = L.neigh(S.pat, ctx);
  for (let k = 0; k < L.K; k++) candidates.push(L.mutate(L.mutate(S.pat, rng, ctx), rng, ctx));
  let winner = null, winnerScore = null, topScore = -1, tieCount = 0;
  for (const candidate of candidates) {
    const scored = scorePattern(L, candidate, ctx);
    S.candidateScores.push(scored.total);
    S.tried++;
    if (scored.total > topScore + SCORE_EPSILON) {
      winner = candidate; winnerScore = scored; topScore = scored.total; tieCount = 1;
    } else if (scored.total > topScore - SCORE_EPSILON) {
      tieCount++;
      if (rng() < 1 / tieCount) { winner = candidate; winnerScore = scored; }
    }
  }
  if (topScore <= S.score + SCORE_EPSILON) return false;
  S.pat = winner;
  S.score = topScore;
  S.parts = winnerScore.parts;
  return true;
}
function climbToLocalBest(S, ctx, rng) {
  for (let step = 0; step < 40; step++) if (!climbStep(S, ctx, rng)) return;
}
// Ends one start: keeps the best pattern so far, then begins the next start or ends the search with the best.
function finishStart(S, ctx, rng) {
  if (!S.best || S.score > S.best.score + SCORE_EPSILON) S.best = { pat: S.pat, score: S.score, parts: S.parts };
  if (S.start >= S.starts) {
    Object.assign(S, { pat: S.best.pat, score: S.best.score, parts: S.best.parts, done: true });
    return;
  }
  S.start++;
  S.pat = S.L.init(rng, ctx);
  const fresh = scorePattern(S.L, S.pat, ctx);
  S.score = fresh.total;
  S.parts = fresh.parts;
  S.tried++;
  S.bars = 1;
  S.stale = 0;
}
function polish(S, ctx, rng) {
  while (!S.done) {
    climbToLocalBest(S, ctx, rng);
    finishStart(S, ctx, rng);
  }
}
// One bar of the audible search: up to L.rounds climb steps, then the start ends when it stalls or reaches max bars.
function stepSearch(S, ctx, rng) {
  S.candidateScores = [];
  let isImproved = false;
  for (let k = 0; k < S.L.rounds && climbStep(S, ctx, rng); k++) isImproved = true;
  S.bars++;
  S.stale = isImproved ? 0 : S.stale + 1;
  if (S.bars >= S.min && S.stale >= 1) finishStart(S, ctx, rng);
  else if (S.bars >= S.max) { climbToLocalBest(S, ctx, rng); finishStart(S, ctx, rng); }
  // Only the first start plays bar by bar; the other starts run at once, so the weave keeps its length.
  if (!S.done && S.start > 1) polish(S, ctx, rng);
}

// ---------- Contrasting B-section progression ----------
// Exhaustive search over 4-chord loops: start off the tonic, end on a chord that pulls back home (V or VII),
// move by strong root steps, lead voices smoothly, and differ from the main loop.
function deriveB(PA, G) {
  const allowed = G.allowed, moveWeight = G.move;
  const pull = [4, 6].filter(d => allowed.includes(d));
  const starts = [3, 5].filter(d => allowed.includes(d));
  let best = null, bestScore = -1;
  const lastA = voicing(PA.roots[3], PA.inv[3], G);
  for (const a of allowed) for (const b of allowed) for (const c of allowed) for (const d of allowed) {
    const R = [a, b, c, d];
    if (a === 0) continue;
    let score = 0;
    score += starts.includes(a) ? 1.5 : 0.6;
    score += pull.includes(d) ? 2 : (d === 3 ? 0.8 : 0);
    score -= 0.9 * R.filter(x => x === 0).length;
    let moveSum = 0, moveCount = 0;
    for (let i = 0; i < 3; i++) if (R[i] !== R[i + 1]) { moveSum += moveWeight[(R[i + 1] - R[i] + 7) % 7]; moveCount++; }
    moveSum += moveWeight[(0 - d + 7) % 7]; moveCount++;
    score += 1.5 * (moveCount ? moveSum / moveCount : 0);
    score += 1.2 * near(new Set(R).size, 3, 2);
    let diff = 0; for (let i = 0; i < 4; i++) if (R[i] !== PA.roots[i]) diff++;
    score += 0.5 * diff / 4;
    score += 0.6 * (G.taste[b] + G.taste[c]) / 2;
    if (score > bestScore + 1e-9) { bestScore = score; best = R; }
  }
  const inv = [];
  let prev = lastA;
  for (let i = 0; i < 4; i++) {
    let bestInv = 0, bestDistance = 1e9;
    for (let v = 0; v < 3; v++) { const distance = voiceLeadingDistance(prev, voicing(best[i], v, G)); if (distance < bestDistance - 1e-9) { bestDistance = distance; bestInv = v; } }
    inv.push(bestInv); prev = voicing(best[i], bestInv, G);
  }
  return { roots: best, inv, hit: PA.hit };
}

// ---------- Answer loop: bars 5-8 of an 8-bar phrase ----------
// Keeps chords 1-2 of the main loop and ends with a pre-dominant and a dominant, so the phrase ends
// with a cadence into the tonic of the next phrase (Caplin 1998: pre-dominant, dominant, tonic).
function deriveAnswer(PA, G) {
  const allowed = G.allowed;
  const pre = [3, 1, 5].filter(d => allowed.includes(d)), dom = [4, 6].filter(d => allowed.includes(d));
  let best = null, bestScore = -Infinity;
  const v1 = voicing(PA.roots[1], PA.inv[1], G);
  for (const a of pre) for (const b of dom) {
    if (a === b) continue;
    let score = 0;
    if (a !== PA.roots[2] || b !== PA.roots[3]) score += 2;
    score += a === 3 || a === 1 ? 1 : 0.4;
    score += b === 4 ? 1 : 0.5;
    score += 0.6 * G.taste[a] + 0.6 * G.taste[b];
    if (a === PA.roots[1]) score -= 1;
    if (score > bestScore + 1e-9) { bestScore = score; best = [a, b]; }
  }
  const roots = [PA.roots[0], PA.roots[1], best[0], best[1]], inv = PA.inv.slice(0, 2);
  let prev = v1;
  for (let i = 2; i < 4; i++) {
    let bestInv = 0, bestDistance = 1e9;
    for (let v = 0; v < 3; v++) { const distance = voiceLeadingDistance(prev, voicing(roots[i], v, G)); if (distance < bestDistance - 1e-9) { bestDistance = distance; bestInv = v; } }
    inv.push(bestInv); prev = voicing(roots[i], bestInv, G);
  }
  return { roots, inv, hit: PA.hit };
}

// Moves hook notes on strong beats to the nearest chord tone when the B progression plays.
function adaptHook(notes, root, G) {
  const pcs = chordDegrees(root, G).map(d => ((degreeSemitones(d, G) % 12) + 12) % 12);
  return notes.map((v, i) => {
    if (v < 0 || METRIC_WEIGHT[i] < 3) return v;
    if (pcs.includes(G.scale[v % 7])) return v;
    for (const d of [1, -1, 2, -2]) { const u = v + d; if (u >= 0 && u <= 9 && pcs.includes(G.scale[u % 7])) return u; }
    return v;
  });
}

// Alternative kick and backbeat patterns for another drum topology (beat switch, half-time sections).
function deriveDrumVariant(G, pat, mode, seed) {
  if (mode === G.drumMode) return { k: pat[0], b: pat[1] };
  const G2 = Object.assign({}, G, { drumMode: mode });
  const layers = makeThreads(G2), rng = rngFrom(seed);
  const ctx = { G: G2, pat: pat.slice(), pass: 1, F: null };
  const out = {};
  [0, 1].forEach(s => {
    const S = startSearch(layers[s], ctx, rng);
    polish(S, ctx, rng);
    ctx.pat[s] = S.pat; out[s === 0 ? 'k' : 'b'] = S.pat;
  });
  return out;
}

// ---------- Song forms ----------
const FORMS = {
  BreakRoutine: {
    name: 'Club break routine', src: 'solberg', fills: 'roll',
    desc: 'Intro, groove, a first climax, a breakdown, a rising build with one beat of silence, a second climax with the beat switch, and an outro.',
    secs: [
      { n: 'Intro', len: 8, max: 32, on: 'KT', add: { 4: 'X' } },
      { n: 'Groove', len: 8, on: 'KTXBCS', entry: 'crash' },
      { n: 'Climax A', len: 16, on: 'KBTCXSHL', climax: true, entry: 'impact', hasLateHook: true },
      { n: 'Breakdown', len: 8, on: 'HL', add: { 4: 'X' }, harm: 'B', hook: 'sparse', lp: [950, 5200], entry: 'downlift', noKick: true, breakPart: true },
      { n: 'Rising Build', len: 8, on: 'HLXT', build: true, lp: [5200, 18000], hp: [30, 480], breathEnd: true, breakPart: true },
      { n: 'Climax B', len: 16, on: 'KBTCXSHL', climax: true, entry: 'impact', final: true },
      { n: 'Outro', len: 8, on: 'KTXBS', cut: { 4: 'BS' }, entry: 'crash' }
    ]
  },
  VerseChorusBridge: {
    name: 'Verse, chorus, bridge', src: 'nobile', fills: 'turn',
    desc: 'Verses, pre-choruses and choruses take turns, then a contrasting bridge leads to a longer final chorus. Drum fills and chord turnarounds join the sections.',
    secs: [
      { n: 'Intro', len: 4, max: 32, on: 'HTC' },
      { n: 'Verse 1', len: 8, on: 'KBTSHL', hook: 'sparse' },
      { n: 'Pre-Chorus', len: 4, on: 'KBTSHXL', harm: 'B', hook: 'sparse' },
      { n: 'Chorus 1', len: 8, on: 'KBTCXSHL', climax: true, entry: 'crash' },
      { n: 'Verse 2', len: 8, on: 'KBTSHXL', hook: 'sparse' },
      { n: 'Pre-Chorus', len: 4, on: 'KBTSHXL', harm: 'B', hook: 'sparse' },
      { n: 'Chorus 2', len: 8, on: 'KBTCXSHL', climax: true, entry: 'crash' },
      { n: 'Bridge', len: 8, on: 'HSXCL', harm: 'B', hook: 'sparse', lp: [3000, 9000], entry: 'downlift', noKick: true },
      { n: 'Final Chorus', len: 12, on: 'KBTCXSHL', climax: true, entry: 'impact', final: true },
      { n: 'Outro', len: 4, on: 'HTSL', hook: 'sparse', fade: true }
    ]
  },
  Accumulative: {
    name: 'Slow-burn build', src: 'spicer', fills: 'turn',
    desc: 'One instrument joins at a time, so the layers lock together step by step. No sudden drops. The peak has all eight parts, then the song fades out.',
    secs: [
      { n: 'Seed Pulse', len: 8, on: 'KT' },
      { n: 'Bass Enters', len: 8, on: 'KTS' },
      { n: 'Harmony Enters', len: 8, on: 'KTSH' },
      { n: 'Counter-Rhythm', len: 8, on: 'KTSHXB' },
      { n: 'Main Motif', len: 8, on: 'KTSHXBL' },
      { n: 'Full Peak', len: 16, on: 'KBTCXSHL', climax: true, entry: 'crash', noSwitch: true },
      { n: 'Gentle Fade', len: 8, on: 'KBTCXSHL', cut: { 0: 'C', 2: 'X', 4: 'BL', 6: 'K' }, fade: true }
    ]
  },
  HouseDJ: {
    name: 'DJ house arrangement', src: 'housearr', fills: 'turn',
    desc: 'A drums-only intro for the DJ to mix in, groove A, a short first breakdown, groove B with a new counter-line, a longer second breakdown, a build, the drop, and a drums-only outro. A new layer joins every 8 or 16 bars.',
    secs: [
      { n: 'Drum Intro', len: 16, min: 16, max: 32, on: 'KT', add: { 8: 'CX' } },
      { n: 'Groove A', len: 16, on: 'KTCXS', add: { 8: 'BH' }, entry: 'crash' },
      { n: 'Breakdown 1', len: 8, on: 'HL', harm: 'B', hook: 'sparse', lp: [1400, 6000], entry: 'downlift', noKick: true },
      { n: 'Groove B', len: 16, on: 'KBTCXSHL', climax: true, entry: 'impact', counter: true },
      { n: 'Breakdown 2', len: 16, on: 'HL', harm: 'B', hook: 'sparse', hp: [30, 260], entry: 'downlift', noKick: true, breakPart: true, longerThan: 2 },
      { n: 'Build', len: 8, on: 'HLXT', build: true, lp: [5200, 18000], hp: [30, 480], breathEnd: true, breakPart: true },
      { n: 'Drop', len: 16, on: 'KBTCXSHL', climax: true, entry: 'impact', final: true, counter: true },
      { n: 'Drum Outro', len: 16, min: 16, on: 'KTXC', cut: { 8: 'C' }, entry: 'crash' }
    ]
  },
  // Long club form. A drums-only intro and outro for the DJ (Attack, Mr G "Daily Prayer": 16-bar drum intro), an intro of
  // about one minute (MusicRadar, club intros), a second breakdown that is longer than the first (MusicRadar 2023),
  // removal and return of kick and bass (Solberg & Dibben 2019), and a low-pass dip inside a groove ("the filter washes out the
  // groove", MusicRadar 2023). The proportions follow a 7-minute reference club track: 39% of its bars have no kick,
  // and its main breakdown is 66 s long. The section lengths and the dip cutoff are chosen defaults.
  ClubMix: {
    name: 'Club mix', src: 'clubmix', fills: 'turn', breakSeconds: 66,
    desc: 'A long mix for a club: a drums-only intro, a long pad intro with no kick, three full grooves, a short and a long breakdown, a filter dip inside two grooves, and a drums-only outro.',
    secs: [
      // Intro caps: a 16-bar drum intro (Attack) and an intro of about one minute (MusicRadar; 32 bars = 63 s at 122 BPM).
      { n: 'Drum Intro', len: 16, min: 16, max: 16, on: 'KT', add: { 8: 'CX' } },
      { n: 'Pad Intro', len: 32, min: 16, max: 32, on: 'HTC', add: { 16: 'X' }, lp: [900, 9000], noKick: true, intro: true },
      { n: 'Groove 1', len: 24, min: 16, on: 'KBTCXSH', add: { 8: 'L' }, climax: true, entry: 'impact' },
      { n: 'Breakdown 1', len: 16, on: 'HL', harm: 'B', hook: 'sparse', lp: [1400, 6000], entry: 'downlift', noKick: true },
      { n: 'Groove 2', len: 16, on: 'KBTCXSHL', climax: true, entry: 'impact', counter: true },
      { n: 'Filter Dip', len: 16, on: 'KBTCXSHL', climax: true, lp: [2000, 1400], noSwitch: true, counter: true },
      { n: 'Main Breakdown', len: 32, min: 16, on: 'HSL', harm: 'B', hook: 'sparse', hp: [30, 200], entry: 'downlift', noKick: true, breakPart: true, longerThan: 3 },
      { n: 'Build', len: 8, on: 'HLXT', build: true, lp: [5200, 18000], hp: [30, 480], breathEnd: true, breakPart: true },
      { n: 'Drop', len: 32, on: 'KBTCXSHL', climax: true, entry: 'impact', final: true, counter: true },
      { n: 'Last Dip', len: 16, on: 'KBTCXSHL', climax: true, lp: [2000, 1400], noSwitch: true },
      { n: 'Drum Outro', len: 16, min: 16, on: 'KTXC', cut: { 8: 'C' }, entry: 'crash' }
    ]
  },
  TerminallyClimactic: {
    name: 'One big climax', src: 'osborn', fills: 'roll',
    desc: 'The song grows toward one single peak. The main hook stays silent until the climax, so the climax has the most effect.',
    secs: [
      { n: 'Opening', len: 8, on: 'HC', add: { 4: 'T' }, lp: [1400, 6000], ambient: true },
      { n: 'Developing Groove', len: 12, on: 'KBTSHX', entry: 'crash' },
      { n: 'Harmonic Shift', len: 8, on: 'KBTSHXC', harm: 'B' },
      { n: 'Suspense Bridge', len: 8, on: 'HTXS', harm: 'B', build: true, hp: [30, 380], breathEnd: true, noKick: true, breakPart: true },
      { n: 'Anthem Climax', len: 16, on: 'KBTCXSHL', climax: true, entry: 'impact', final: true, counter: true },
      { n: 'Afterglow', len: 8, on: 'HLC', hook: 'sparse', lp: [6000, 1200], fade: true, noKick: true }
    ]
  },
  ColdOpen: {
    name: 'Hook first', src: null, fills: 'roll',
    desc: 'The song starts on bar 1 with the hook and the beat, then strips down, lifts, and returns to the hook twice.',
    secs: [
      { n: 'Instant Hook', len: 8, on: 'KBTSHL', entry: 'impact' },
      { n: 'Pocket Verse', len: 12, on: 'KBTSXL', hook: 'sparse' },
      { n: 'Lift', len: 4, on: 'HTXSL', harm: 'B', hook: 'sparse', build: true, hp: [30, 300], breathEnd: true },
      { n: 'Main Hook', len: 12, on: 'KBTCXSHL', climax: true, entry: 'impact' },
      { n: 'Half-Time Breakdown', len: 8, on: 'KBTSHL', harm: 'B', hook: 'sparse', half: true, lp: [2600, 9000] },
      { n: 'Grand Finale', len: 12, on: 'KBTCXSHL', climax: true, entry: 'impact', final: true },
      { n: 'Tag Outro', len: 4, on: 'HLS', cutEnd: true }
    ]
  },
  MultiSwitch: {
    name: 'Plot twist', src: 'cobb', fills: 'roll',
    desc: 'Three chapters with different feels: a groove, a half-time chapter, and a hybrid finale that swaps between the two. A glitch joins chapter 1 and 2, and a calm eye joins chapter 2 and 3.',
    secs: [
      { n: 'Chapter I', len: 16, on: 'KBTSX', add: { 8: 'HL' }, hook: 'sparse' },
      { n: 'Glitch', len: 4, on: 'KBTS', glitch: true },
      { n: 'Chapter II', len: 16, on: 'KBTCXSHL', half: true, climax: true, entry: 'impact' },
      { n: 'Ambient Eye', len: 8, on: 'HLC', harm: 'B', hook: 'sparse', ambient: true, lp: [1600, 3200], entry: 'downlift', noKick: true },
      { n: 'Chapter III', len: 16, on: 'KBTCXSHL', climax: true, entry: 'impact', hybrid: true, final: true },
      { n: 'Cut Ending', len: 4, on: 'KBTSH', cutEnd: true }
    ]
  }
};

const toSlots = s => { const on = Array(SLOT_COUNT).fill(false); if (s) for (const ch of s) on[SLOT_OF_LETTER[ch]] = true; return on; };

// Allowed section lengths in bars: multiples of 4, mostly 8 and 16 (Stroud 2022; de Clercq 2012).
// 48 and 64 bars let long songs keep the form's proportions.
const SECTION_BARS = [4, 8, 12, 16, 24, 32, 48, 64];
// Default song length range in seconds (2 to 4 minutes; a chosen default).
const SONG_SECONDS = [120, 240];
// Limits of the song length control in seconds (1 to 7 minutes).
const SONG_SECONDS_LIMITS = [60, 420];

// Returns a valid [low, high] length range in seconds, inside the control limits.
function songSecondsRange(range) {
  if (!range || !isFinite(range[0]) || !isFinite(range[1])) return SONG_SECONDS.slice();
  const clamp = x => Math.min(SONG_SECONDS_LIMITS[1], Math.max(SONG_SECONDS_LIMITS[0], x));
  const a = clamp(range[0]), b = clamp(range[1]);
  return [Math.min(a, b), Math.max(a, b)];
}
// Average length of a breakdown plus build-up (Turrell et al. 2025).
const BREAK_ROUTINE_SECONDS = 20;
// The key change waits until this share of the song has passed ("about two-thirds through").
const KEY_CHANGE_EARLIEST = 0.6;
const KEY_CHANGE_SEMITONES = 2;

const nearestOf = (list, x) => list.reduce((a, b) => Math.abs(b - x) < Math.abs(a - x) ? b : a);

// Returns one length in bars for each section of the form, so the song lands near G.targetSec.
// Cost terms: distance to the target length, neighbor lengths that are not 1:1 or 2:1,
// distance from the form's base length scaled to the target, and a break routine far from form.breakSeconds (default BREAK_ROUTINE_SECONDS).
function fitSectionLengths(form, G) {
  const secs = form.secs, n = secs.length, barSeconds = 240 / G.bpm;
  const targetBars = G.targetSec / barSeconds, breakBars = (form.breakSeconds || BREAK_ROUTINE_SECONDS) / barSeconds;
  const range = G.songSeconds || SONG_SECONDS;
  const scale = targetBars / secs.reduce((t, sec) => t + sec.len, 0);
  // The base lengths scale up for a target longer than the form, and down only below 0.4 of it.
  const factor = scale > 1 || scale < 0.4 ? scale : 1;
  const base = secs.map(sec => sec.len * factor);
  const cands = secs.map((sec, i) => {
    const ok = SECTION_BARS.filter(x => x >= (sec.min || 4) && x <= (sec.max || 64));
    return Array.from(new Set([base[i] / 2, base[i], base[i] * 2].map(x => nearestOf(ok, x))));
  });
  let best = secs.map(sec => nearestOf(SECTION_BARS, sec.len)), bestCost = Infinity;
  const lens = Array(n);
  (function walk(k, total, cost) {
    if (cost >= bestCost) return;
    if (k === n) {
      let c = cost + Math.abs(total - targetBars) / 4, run = 0;
      const sec = total * barSeconds;
      const outside = Math.max(0, range[0] - sec, sec - range[1]);
      if (outside > 0) c += 50 + outside;
      for (let i = 0; i <= n; i++) {
        if (i < n && secs[i].breakPart) run += lens[i];
        else if (run) { c += 0.5 * Math.abs(run - breakBars) / 4; run = 0; }
      }
      secs.forEach((sec, i) => { if (sec.longerThan != null && lens[i] <= lens[sec.longerThan]) c += 4; });
      if (c < bestCost) { bestCost = c; best = lens.slice(); }
      return;
    }
    for (const L of cands[k]) {
      lens[k] = L;
      let c = 1.5 * Math.abs(Math.log2(L / base[k]));
      if (k > 0) { const q = Math.max(L, lens[k - 1]) / Math.min(L, lens[k - 1]); if (q !== 1 && q !== 2) c += 2; }
      walk(k + 1, total + L, cost + c);
    }
  })(0, 0, 0);
  return best;
}

// Moves the bar indexes of layer changes from the base length to the fitted length.
function scaleBarMap(map, factor, len) {
  const out = {};
  for (const k in map) { const i = Math.min(len - 1, Math.round(+k * factor)); out[i] = (out[i] || '') + map[k]; }
  return out;
}

// Hook development for a section: liquidation in builds, augmentation in breakdowns,
// inversion over the B progression, and sentence or period phrasing elsewhere (Schoenberg; Caplin).
function hookDevelopment(sec) {
  if (sec.build) return 'liquidate';
  if (sec.noKick) return 'augment';
  if (sec.harm === 'B') return 'invert';
  return 'phrase';
}

// Section treatments: one audible change of texture per groove, verse or peak, so that sections
// with the same layers still differ. Breakdowns and builds keep their own development.
const TREATMENTS = {
  registerLift: 'hook up an octave in the second half',
  callResponse: 'hook and chords take turns',
  filterMotion: 'filter opens across each phrase',
  stabShift: 'offbeat chord stabs',
  layerSwap: 'a new layer joins half-way',
  octaveBass: 'octave bass in the second half',
  diminution: 'hook at double speed in bars 5–6',
  delayWash: 'delay throws every 2 bars'
};
const TREATMENTS_NO_HOOK = ['filterMotion', 'layerSwap', 'octaveBass', 'delayWash'];

function chooseTreatment(sec, G, r, previous) {
  if (sec.noKick || sec.build || sec.glitch || sec.fade || sec.ambient) return null;
  let pool = sec.on.includes('L') ? Object.keys(TREATMENTS) : TREATMENTS_NO_HOOK.slice();
  if (!(G.harmPlay === 'stab' || G.harmPlay === 'comp' || G.harmPlay === 'strum')) pool = pool.filter(t => t !== 'stabShift' && t !== 'callResponse');
  if (G.hookBase + 12 > 76) pool = pool.filter(t => t !== 'registerLift');
  pool = pool.filter(t => !previous.includes(t));
  return pool.length ? pick(r, pool) : null;
}

function makePlan(G) {
  const form = FORMS[G.form], r = rngFrom(G.seed * 131 + 5), rt = rngFrom(G.seed * 577 + 11);
  const lens = fitSectionLengths(form, G);
  const plan = [];
  let climaxCount = 0;
  const usedTreatments = [];
  form.secs.forEach((sec, si) => {
    const len = lens[si], factor = len / sec.len;
    let onStr = sec.on;
    let add = Object.assign({}, sec.add || {});
    if (sec.hasLateHook && G.hasLateHook && G.form === 'BreakRoutine') { onStr = onStr.replace('L', ''); add[8] = (add[8] || '') + 'L'; }
    add = scaleBarMap(add, factor, len);
    const cut = scaleBarMap(sec.cut || {}, factor, len);
    const treat = chooseTreatment(sec, G, rt, usedTreatments.slice(-2));
    if (treat) usedTreatments.push(treat);
    if (treat === 'layerSwap') {
      const half = Math.floor(len / 2), missing = ['X', 'C', 'T'].find(ch => !onStr.includes(ch) && !(add[half] || '').includes(ch));
      if (missing) add[half] = (add[half] || '') + missing;
      else { onStr = onStr.replace('T', ''); add[Math.min(4, half)] = (add[Math.min(4, half)] || '') + 'T'; }
    }
    let on = toSlots(onStr);
    const next = form.secs[si + 1];
    const swLen = sec.final && !sec.hybrid && !sec.noSwitch ? Math.min(8, len - 4) : 0;
    const f = (a, k) => a[0] * Math.pow(a[1] / a[0], k / len);
    const counter = !!(G.counterInst && (sec.counter || (sec.climax && climaxCount >= 1)));
    if (sec.climax) climaxCount++;
    const dev = hookDevelopment(sec);
    const space = (sec.noKick ? 1.4 : sec.build ? 1.2 : sec.climax ? 1.1 : 0.8) + (treat === 'delayWash' ? 0.2 : 0);
    const drumCut = G.drumCutOnEntry && G.drumMode === 'halftime' && si > 0 && !sec.build && r() < 0.5;
    for (let i = 0; i < len; i++) {
      // A new array for each bar, so the change of bar i does not reach the array stored in bar i-1.
      on = on.slice();
      if (add[i]) for (const ch of add[i]) on[SLOT_OF_LETTER[ch]] = true;
      if (cut[i]) for (const ch of cut[i]) on[SLOT_OF_LETTER[ch]] = false;
      const last = i === len - 1, drums = on[0] || on[1];
      let fill = 0, gapFrom = 16;
      if (drums) {
        if (i % 4 === 3) fill = 1;
        if (i % 8 === 7 || (last && next)) fill = 2;
      }
      if (last && sec.breathEnd) { gapFrom = 12; fill = 0; }
      else if (fill === 2 && !last && r() < 0.25) { gapFrom = 12; fill = 0; }
      if (last && sec.cutEnd) { gapFrom = 1; fill = 0; }
      const hook = on[7] ? (sec.hook || 'full') : 'off';
      plan.push({
        si, n: sec.n, i, len, on,
        first: i === 0, last, phrase: i % 8,
        harm: sec.harm || 'A',
        hook, dev,
        climax: !!sec.climax, build: !!sec.build, half: !!sec.half, glitch: !!sec.glitch, intro: !!sec.intro,
        final: !!sec.final, hybrid: !!sec.hybrid, entry: i === 0 ? (sec.entry || null) : null,
        sw: i < swLen, swSection: swLen > 0 || !!sec.hybrid,
        fade: sec.fade ? [1 - i / len, 1 - (i + 1) / len] : null,
        cutEnd: last && !!sec.cutEnd, fill, gapFrom,
        noKick: !on[0],
        // The bed rests under the counter-melody, so that at most three independent lines (bass, hook, counter)
        // play over one chord stream (Huron 2001 p. 46, limited density; the held bed and the syncopated stabs
        // do not fuse, p. 39).
        bed: !!G.bed && (on[5] || on[6]) && !(counter && hook === 'full'),
        counter: counter && hook === 'full',
        slowHarm: !!(G.slowChorusHarmony && sec.final && sec.climax),
        pedal: G.pedalDegree != null && !!sec.climax && !sec.build && !!on[0],
        drumCut: drumCut && i === 0 && drums,
        throwBeat: (treat === 'delayWash' ? i % 2 === 0 : i % 4 === 0) && hook !== 'off',
        treat, secondHalf: i >= len / 2,
        space, lift: sec.final && sec.climax ? 1.06 : 1,
        keyShift: 0, prep: false,
        lp: sec.lp ? [f(sec.lp, i), f(sec.lp, i + 1)] : treat === 'filterMotion' ? phraseFilter(i, len) : [18000, 18000],
        hp: sec.hp ? [f(sec.hp, i), f(sec.hp, i + 1)] : [30, 30],
        nextClimax: !!(last && next && next.climax)
      });
    }
  });
  const switchStart = plan.findIndex(pb => pb.sw);
  if (switchStart > 0) plan[switchStart - 1].preSwitch = true;
  // One key change at the final climax, prepared by the dominant of the target key (MusicRadar, modulation).
  const k0 = plan.findIndex(pb => pb.final && pb.first);
  if (G.keyChange && k0 > 0 && k0 >= KEY_CHANGE_EARLIEST * plan.length) {
    for (let k = k0; k < plan.length; k++) plan[k].keyShift = KEY_CHANGE_SEMITONES;
    plan[k0 - 1].prep = true;
  }
  return planDjMoves(plan, G);
}

// ---------- DJ moves and build recipes ----------
// Breakdown kinds. bloom and vacuum follow the two breakdowns of a melodic house reference track
// (122 BPM): a low cut and a slow low-pass opening; vacuum starts with one line for its first third.
const BREAKDOWN_KINDS = {
  bloom: 'low cut, the filter opens slowly',
  vacuum: 'one line alone, then the filter opens late',
  classic: 'sparse hook over the breakdown chords',
  pulse: 'hats and percussion keep the pulse'
};
const BUILD_ROLLS = {
  accel: 'snare roll 1/4, 1/8, 1/16, 1/32', ramp: '16th snare roll that grows louder', thirds: 'snare roll 1/4, 1/8, 1/16 in two bars',
  kick: 'kick roll 1/4 to 1/8', triplet: 'triplet snare roll that falls in pitch', five: 'five syncopated snare hits'
};
const BUILD_RISERS = { noise: 'noise sweep 1 to 10 kHz', pitch: 'pitch riser, one octave', shepard: 'endless Shepard riser', open: 'filter opens from 200 Hz', lowCut: 'low end cut away', bassClimb: 'bass climbs into the drop', none: '' };
// Bass climb: in the last bars of a build the bass plays one note per bar and climbs by scale steps to the first bass
// note of the drop (a reference club track climbs one step per bar for 6 bars into its first groove).
const BASS_CLIMB_BARS = 6;
const BUILD_ENDS = { loopRoll: 'loop roll 1/2 then 1/4 beat', gapBar: 'one bar of silence', gap2: 'two beats of silence', gap1: 'one beat of silence', brake: 'vinyl brake', stutter: '1/32 stutter', wash: 'echo wash', swell: 'reverse swell' };
// Cutoff shapes of the reference breakdowns (fraction x of the breakdown -> Hz). bloom: log-linear from 1.7 kHz, open at 85 %.
// vacuum: 2.2 to 3.3 kHz for the first 67 %, then open by 80 %.
function breakdownCutoff(kind, x) {
  if (kind === 'bloom') return 1700 * Math.pow(20000 / 1700, Math.min(1, x / 0.85));
  if (x < 0.67) return 2200 * Math.pow(3300 / 2200, x / 0.67);
  return x < 0.8 ? 3300 * Math.pow(20000 / 3300, (x - 0.67) / 0.13) : 20000;
}
// Length of the bass cut at the end of a 16-bar groove (MusicRadar, DJ EQ tricks: one or two bars).
const BASS_CUT_BARS = [1, 2];
// An 8-bar bass cut before the next groove works as a short breakdown; it works better when it is rare (same source).
const LONG_BASS_CUT_BARS = 8;
// Loop roll at the end of a build: 1/2 beat on beat 3, then 1/4 beat on beat 4. The beat values are ROLL values of the
// Pioneer DJM-900NXS2 manual (1/16 to 16 beats); the halving order is a chosen default.
const BUILD_LOOP_ROLL = [{ step: 8, beats: 0.5 }, { step: 12, beats: 0.25 }];
// The next song in an automatic mix comes in under a low-pass that opens slowly (MusicRadar, DJ EQ and filter tricks).
// Start cutoff and length are chosen defaults.
const MIX_IN_CUTOFF_HZ = 300, MIX_IN_BARS = 8;
// Outro: the music low-pass moves down to this cutoff while the drums stay (calibrated to the reference outro).
const OUTRO_CUTOFF_HZ = 1000;
// Vinyl brake length in beats (MusicRadar, tape stop: power down 1/4D).
const BRAKE_BEATS = 1.5;

function chooseFresh(r, pool, used) {
  const fresh = pool.filter(k => !used.includes(k));
  const k = pick(r, fresh.length ? fresh : pool);
  used.push(k);
  return k;
}

// Adds pb.dj (mixer moves), pb.breakKind and pb.recipe to the plan bars.
function planDjMoves(plan, G) {
  const r = rngFrom(G.seed * 7919 + 23), heads = [];
  plan.forEach((pb, k) => {
    pb.dj = { loKill: false, lp: null, hp: null, echoOut: false, wash: false, brakeStep: -1, stutterFrom: 16, swell: false, rolls: null };
    pb.djTags = [];
    if (pb.first) heads.push(k);
  });
  const usedBreak = [], usedRoll = [], usedRiser = [], usedEnd = [];
  let longCutDone = false;
  heads.forEach((k0, j) => {
    const pb0 = plan[k0], len = pb0.len, bars = plan.slice(k0, k0 + len), next = plan[k0 + len] || null;
    // An intro without a kick is not a breakdown: it keeps its own layers and filter.
    const isBreak = pb0.noKick && !pb0.build && !pb0.fade && !pb0.intro && j > 0 && !bars.some(b => b.cutEnd);
    if (isBreak) {
      const pool = Object.keys(BREAKDOWN_KINDS).filter(k => len >= 8 || k !== 'vacuum');
      const kind = chooseFresh(r, pool, usedBreak);
      const soloSlot = [7, 6, 4].find(s => pb0.on[s]);
      bars.forEach((b, i) => {
        b.breakKind = kind;
        if (kind === 'bloom' || kind === 'vacuum') {
          b.dj.loKill = true; b.lp = [18000, 18000];
          b.dj.lp = [breakdownCutoff(kind, i / len), breakdownCutoff(kind, (i + 1) / len)];
        }
        if (kind === 'vacuum' && i < Math.round(len / 3) && soloSlot != null) {
          b.on = b.on.map((v, s) => s === soloSlot && v); b.bed = false; b.counter = false;
        }
        if (kind === 'pulse') { b.on = b.on.slice(); b.on[2] = true; b.on[4] = true; }
      });
      pb0.djTags.push(BREAKDOWN_KINDS[kind]);
    }
    if (next && next.noKick && !next.build && !pb0.noKick && r() < 0.6) {
      bars[len - 1].dj.echoOut = true; bars[len - 1].djTags.push('echo out');
    }
    const nextGroove = next && !next.noKick && !next.build;
    if (!longCutDone && nextGroove && !pb0.noKick && !pb0.build && len >= 16 && r() < 0.3) {
      longCutDone = true;
      for (let i = len - LONG_BASS_CUT_BARS; i < len; i++) { bars[i].dj.loKill = true; bars[i].djTags.push('8-bar bass cut'); }
    } else if (!pb0.noKick && !pb0.build && len >= 16 && r() < 0.5) {
      const n = pick(r, BASS_CUT_BARS);
      for (let i = len - n; i < len; i++) { bars[i].dj.loKill = true; bars[i].djTags.push('bass cut'); }
    }
    if (pb0.build) {
      const genre = G.genreKey;
      const rolls = ['accel', 'ramp', 'thirds', 'five'];
      if (G.drumMode === 'four' && genre !== 'trance') rolls.push('kick');
      if (genre === 'phonk') rolls.push('triplet');
      const roll = chooseFresh(r, rolls, usedRoll);
      const riser = chooseFresh(r, G.isCalm ? ['open', 'none', 'bassClimb'] : ['noise', 'pitch', 'shepard', 'open', 'lowCut', 'bassClimb'], usedRiser);
      const climbBars = Math.min(len, BASS_CLIMB_BARS);
      const ends = ['gap2', 'gap1', 'brake', 'stutter', 'wash', 'swell', 'loopRoll'].concat(len >= 8 ? ['gapBar'] : []);
      const end = chooseFresh(r, ends, usedEnd);
      const lastBar = bars[len - 1];
      bars.forEach((b, i) => {
        b.recipe = { roll, riser, end };
        if (riser === 'open') b.lp = [200 * Math.pow(100, i / len), 200 * Math.pow(100, (i + 1) / len)];
        if (riser === 'lowCut') b.dj.hp = [20 * Math.pow(20, i / len), 20 * Math.pow(20, (i + 1) / len)];
        // The rising low cut of the build would remove the climbing bass, so it stays open.
        if (riser === 'bassClimb' && next) { b.hp = [30, 30]; if (i >= len - climbBars) { b.bassClimb = len - i; b.bassClimbToPedal = !!next.pedal; } }
        if (end === 'wash' && i >= len - 3) b.dj.wash = true;
      });
      lastBar.gapFrom = end === 'gapBar' ? 0 : end === 'gap2' ? 8 : end === 'gap1' || end === 'wash' ? 12 : 16;
      lastBar.fill = 0;
      if (end === 'brake') lastBar.dj.brakeStep = 16 - BRAKE_BEATS * 4;
      if (end === 'stutter') lastBar.dj.stutterFrom = 8;
      if (end === 'loopRoll') lastBar.dj.rolls = BUILD_LOOP_ROLL;
      if (end === 'swell') lastBar.dj.swell = true;
      pb0.djTags.push([BUILD_ROLLS[roll], BUILD_RISERS[riser], BUILD_ENDS[end]].filter(Boolean).join(' · '));
    }
    if (!next && !pb0.noKick && !pb0.fade && !bars.some(b => b.cutEnd) && j > 0) {
      bars.forEach((b, i) => { b.lp = [18000 * Math.pow(OUTRO_CUTOFF_HZ / 18000, i / len), 18000 * Math.pow(OUTRO_CUTOFF_HZ / 18000, (i + 1) / len)]; });
      pb0.djTags.push('music filter goes down, drums stay');
    }
  });
  planBeatTurn(plan, G);
  planBreakdownEnds(plan, G);
  return plan;
}

// Pad filter cutoff at bar position x (in bars): a triangle in log frequency over sw.bars, lowest at x = 0.
function padSweepCutoff(sw, x) {
  const ph = (x % sw.bars) / sw.bars, tri = ph < 0.5 ? 2 * ph : 2 - 2 * ph;
  return sw.hz[0] * Math.pow(sw.hz[1] / sw.hz[0], tri);
}

// "Turning the beat around" (Butler 2001, Music Theory Online 7.6, par. 9 and 14): the drum enters one eighth note
// away from a pattern heard without drums, so the listener hears the pattern on the offbeats; eight bars later the
// pattern comes back into line with the drum. Here the hook of one beatless breakdown plays one eighth note late through
// the breakdown and the build, and for the first BEAT_TURN_BARS bars of the groove after it.
const BEAT_TURN_STEPS = 2, BEAT_TURN_BARS = 8;
// Chance per song (chosen default).
const BEAT_TURN_CHANCE = 0.35;
function planBeatTurn(plan, G) {
  const r = rngFrom(G.seed * 263 + 71);
  if (r() >= BEAT_TURN_CHANCE) return plan;
  const k0 = plan.findIndex((b, k) => b.first && b.breakKind && b.on[7] && k > 0);
  if (k0 < 0) return plan;
  let k = k0;
  while (k < plan.length && (plan[k].noKick || plan[k].build)) k++;
  if (k >= plan.length) return plan;
  const end = Math.min(plan.length, k + BEAT_TURN_BARS);
  for (let i = k0; i < end; i++) plan[i].dj.hookShift = BEAT_TURN_STEPS;
  plan[k0].djTags.push('hook turned one eighth late');
  plan[k].djTags.push('kick turns the beat around');
  if (end < plan.length) plan[end].djTags.push('hook back in line');
  return plan;
}

// K-weighting filter of ITU-R BS.1770-4 at sample rate fs: a high shelf (+4 dB, head model) and a high-pass (RLB curve).
// The analog prototypes are the ones that give the published 48 kHz coefficients. Returns two biquads { b, a }.
function kWeightingCoefficients(fs) {
  const G = 3.999843853973347, f0 = 1681.974450955533, Q = 0.7071752369554196;
  let K = Math.tan(Math.PI * f0 / fs);
  const Vh = Math.pow(10, G / 20), Vb = Math.pow(Vh, 0.4996667741545416), a0 = 1 + K / Q + K * K;
  const shelf = { b: [(Vh + Vb * K / Q + K * K) / a0, 2 * (K * K - Vh) / a0, (Vh - Vb * K / Q + K * K) / a0], a: [1, 2 * (K * K - 1) / a0, (1 - K / Q + K * K) / a0] };
  const f1 = 38.13547087602444, Q1 = 0.5003270373238773;
  K = Math.tan(Math.PI * f1 / fs);
  const d = 1 + K / Q1 + K * K;
  const highpass = { b: [1, -2, 1], a: [1, 2 * (K * K - 1) / d, (1 - K / Q1 + K * K) / d] };
  return [shelf, highpass];
}
// Loudness in LUFS from the average squared K-weighted signal of the left and right channels (BS.1770-4, channel weights 1).
const loudnessLufs = (averageSquareLeft, averageSquareRight) => -0.691 + 10 * Math.log10(Math.max(1e-12, averageSquareLeft + averageSquareRight));

// Breakdown end from Smith 2024 (Twentieth-Century Music 21/3, the breakdown of deadmau5, "Everything Before"): the bass
// that marks each two-bar group "does not repeat for the last two bars", and a sharp offbeat sound plays a
// "three-semiquaver pulse that is dissonant with the beat" before the drums come back ("disorientation followed by
// clarification").
const ANCHOR_DROP_BARS = 2, CROSS_PULSE_BARS = 4, CROSS_PULSE_STEPS = 3;
// Chance per breakdown (chosen default).
const BREAKDOWN_END_CHANCE = 0.5;
function planBreakdownEnds(plan, G) {
  const r = rngFrom(G.seed * 977 + 41);
  plan.forEach((b, k) => {
    if (!b.first || !b.breakKind || b.len < 8) return;
    if (r() >= BREAKDOWN_END_CHANCE) return;
    const end = k + b.len;
    for (let i = end - CROSS_PULSE_BARS; i < end; i++) plan[i].dj.crossPulse = true;
    plan[end - CROSS_PULSE_BARS].djTags.push('dotted-eighth cross pulse');
    if (plan.slice(k, end).some(x => x.on[5])) {
      for (let i = end - ANCHOR_DROP_BARS; i < end; i++) { plan[i].on = plan[i].on.slice(); plan[i].on[5] = false; }
      plan[end - ANCHOR_DROP_BARS].djTags.push('bass anchor drops out');
    }
  });
  return plan;
}

// Adds the mix-in filter to the first bars of a song that an automatic mix starts. The mix-in ends at the
// first bar that has its own filter move, so the two filters do not stack and the cutoff never jumps.
function planMixIn(plan) {
  for (let i = 0; i < Math.min(MIX_IN_BARS, plan.length); i++) {
    const b = plan[i];
    if (b.dj.lp || Math.min(b.lp[0], b.lp[1]) < 18000) break;
    b.dj.lp = [MIX_IN_CUTOFF_HZ * Math.pow(20000 / MIX_IN_CUTOFF_HZ, i / MIX_IN_BARS), MIX_IN_CUTOFF_HZ * Math.pow(20000 / MIX_IN_CUTOFF_HZ, (i + 1) / MIX_IN_BARS)];
    b.djTags.push('mix-in filter opens');
  }
  return plan;
}

// Low-pass cutoff for the filterMotion treatment: lowest at the start of each 8-bar phrase,
// fully open by its last bar.
function phraseFilter(i, len) {
  const span = Math.min(8, len), p = i % span, f = k => 1200 * Math.pow(18000 / 1200, Math.min(1, k / (span - 1)));
  return [f(p), f(p + 1)];
}

function planSeconds(plan, G) { return plan.length * 240 / G.bpm; }

// Snare (or kick) roll for one build bar. Returns 16 velocities or null; may set L.stutter, L.v[0], L.tuplet.
// accel: 1/4, 1/8, 1/16 and 1/32 for a quarter of the build each (MusicRadar, 8 classic drop recipes).
// ramp: 16ths with the velocity rising from 16/127 to 0.85 (MusicRadar, ultimate snare roll).
// thirds: four 1/4 notes, four 1/8 notes, eight 1/16 notes in the last two bars (Attack, 10 snare rolls).
// kick: the kick goes from 1/4 to 1/8 notes in the last four bars (Attack, recipe for a breakdown).
// triplet: 12 eighth-note triplets in the last bar, each one semitone lower (MusicRadar, trap build).
// five: five syncopated snare hits in the last bar (Solberg & Dibben 2019).
function buildRoll(pb, L) {
  const n = pb.len, d = n - pb.i, progress = (pb.i + 1) / n, roll = pb.recipe ? pb.recipe.roll : 'accel';
  const c = Array(16).fill(0), vel = 0.3 + 0.5 * progress;
  if (roll === 'accel') {
    const q = Math.min(3, Math.floor(pb.i / Math.max(1, n / 4))), every = [4, 2, 1, 1][q];
    for (let s = 0; s < 16; s += every) c[s] = vel;
    if (q === 3) for (let s = 0; s < 16; s++) L.stutter[s] = 2;
    return c;
  }
  if (roll === 'ramp') {
    for (let s = 0; s < 16; s++) c[s] = 0.85 * (16 / 127 + (1 - 16 / 127) * (pb.i * 16 + s) / (n * 16));
    return c;
  }
  if (roll === 'thirds') {
    if (d > 2) return null;
    if (d === 2) for (let s = 0; s < 16; s += 4) c[s] = 0.5;
    else { for (let s = 0; s < 8; s += 2) c[s] = 0.58; for (let s = 8; s < 16; s++) c[s] = 0.66 + 0.02 * (s - 8); }
    return c;
  }
  if (roll === 'kick') {
    const k = Array(16).fill(0), every = d <= 4 ? 2 : 4;
    for (let s = 0; s < 16; s += every) k[s] = 0.7 + 0.2 * progress;
    L.v[0] = k;
    return null;
  }
  if (roll === 'triplet') {
    if (d === 1) { L.tuplet = { count: 12, semitoneStep: -1, velocity: 0.62 }; return null; }
    if (d <= 3) for (let s = 0; s < 16; s += 4) c[s] = 0.5;
    return d <= 3 ? c : null;
  }
  if (d === 1) { for (const s of [0, 3, 6, 10, 13]) c[s] = 0.7; return c; }
  if (d <= 3) { for (let s = 0; s < 16; s += 4) c[s] = 0.45; return c; }
  return null;
}

// ---------- Motif development ----------
const foldDegree = d => { while (d > 9) d -= 7; while (d < 0) d += 7; return d; };

// Returns the 16 hook steps for one plan bar. P7 is the 2-bar motif (32 steps of scale degrees, -1 = rest).
// Operations: sequence, fragmentation, liquidation, cadence, inversion, augmentation (Schoenberg FMC; Caplin).
function developHook(P7, G, pb, root) {
  const bar = k => P7.slice((k % 2) * 16, (k % 2) * 16 + 16);
  const shift = (a, d) => a.map(v => v < 0 ? v : foldDegree(v + d));
  const keepStrong = (a, w) => a.map((v, s) => METRIC_WEIGHT[s] >= w ? v : -1);
  const cadence = (a, deg) => {
    const out = a.slice();
    for (let s = 15; s >= 0; s--) if (out[s] >= 0) { out[s] = deg === 0 ? (out[s] >= 4 ? 7 : 0) : deg; break; }
    return out;
  };
  const i = pb.i, p = pb.phrase, q = G.sequenceStep;
  let notes;
  if (pb.dev === 'liquidate') {
    notes = keepStrong(bar(i), Math.min(5, 1 + Math.floor(5 * i / pb.len)));
  } else if (pb.dev === 'augment') {
    const b = i % 4;
    notes = Array(16).fill(-1);
    for (let j = 0; j < 8; j++) notes[2 * j] = P7[b * 8 + j];
  } else if (pb.dev === 'invert') {
    const first = P7.find(v => v >= 0), axis = first == null ? 0 : first;
    notes = bar(i).map(v => v < 0 ? v : foldDegree(2 * axis - v));
  } else if (G.phraseForm === 'period') {
    if (p === 0 || p === 1 || p === 4 || p === 5) notes = bar(p);
    else if (p === 2 || p === 6) notes = shift(bar(0), q);
    else notes = cadence(bar(1), p === 3 ? 4 : 0);
  } else {
    if (p === 0 || p === 1) notes = bar(p);
    else if (p === 2 || p === 3) notes = shift(bar(p), q);
    else if (p === 4) { const fr = bar(0).slice(0, 8); notes = fr.concat(fr); }
    else if (p === 5) { const fr = bar(0).slice(0, 8); notes = shift(fr, q).concat(shift(fr, 2 * q)); }
    else if (p === 6) notes = keepStrong(bar(0), 2);
    else notes = cadence(keepStrong(bar(1), 2), 0);
  }
  const untouched = pb.dev === 'phrase' && (p === 0 || p === 1 || (G.phraseForm === 'period' && (p === 4 || p === 5)));
  return untouched && !pb.slowHarm && pb.harm !== 'B' ? notes : adaptHook(notes, root, G);
}

// ---------- Counter-melody ----------
const COUNTER_LOW = 41;   // F2 (Huron 2001 p. 5)
const COUNTER_HIGH = 79;  // G5
const PERFECT = [0, 7];
const IMPERFECT = [3, 4, 8, 9];

// Builds one bar of counter-melody below the hook. Returns { notes: 16 MIDI numbers or -1, last }.
// Rules: onsets at least 100 ms from hook onsets, legato line, steps of 2 semitones or less after the first note of the bar (chord tones on
// strong beats), 3rds and 6ths preferred, no parallel perfect intervals, at most 3 parallel imperfect
// intervals in a row, perfect intervals reached by contrary motion, within an octave below the hook
// (Huron 2001 pp. 5, 18, 24, 40; Fux/Mann pp. 20-30).
function counterLine(L, G, root, prevMidi, stepSeconds) {
  const notes = Array(16).fill(-1), lead = L.lead;
  const hookAt = Array(16).fill(null);
  let cur = null;
  const firstOnset = lead.findIndex(v => v >= 0);
  if (firstOnset >= 0) cur = G.hookBase + degreeSemitones(lead[firstOnset], G) + (L.leadShift || 0);
  for (let s = 0; s < 16; s++) { if (lead[s] >= 0) cur = G.hookBase + degreeSemitones(lead[s], G) + (L.leadShift || 0); hookAt[s] = cur; }
  if (cur == null) return { notes, last: prevMidi };
  const guard = Math.ceil(0.1 / stepSeconds - 1e-9);
  const nearHookOnset = s => { for (let j = Math.max(0, s - guard + 1); j < Math.min(16, s + guard); j++) if (lead[j] >= 0) return true; return false; };
  const windowSteps = 4 * stepSeconds <= 0.8 ? 4 : 2;
  const scalePcs = G.scale.map(x => (G.pc + x) % 12);
  const chordPcs = chordDegrees(root, G).map(d => (G.pc + degreeSemitones(d, G)) % 12);
  let prev = prevMidi, prevHook = null, run = 0, runInterval = -1;
  for (let w = 0; w < 16; w += windowSteps) {
    const s = [w, w + 2].find(x => x < w + windowSteps && x < 16 && !nearHookOnset(x));
    if (s == null) continue;
    const h = hookAt[s], strong = METRIC_WEIGHT[s] >= 4;
    let best = null, bestScore = -Infinity;
    for (let m = Math.max(COUNTER_LOW, h - 12); m <= Math.min(COUNTER_HIGH, h - 1); m++) {
      const pc = ((m % 12) + 12) % 12;
      if (!scalePcs.includes(pc)) continue;
      if (strong && !chordPcs.includes(pc)) continue;
      const leap = prev == null ? 0 : Math.abs(m - prev);
      if (prev != null && leap > (s === 0 ? 5 : 2)) continue;
      const iv = (h - m) % 12;
      let sc = 0;
      if (IMPERFECT.includes(iv)) sc += 2; else if (PERFECT.includes(iv)) sc -= 1; else sc -= strong ? 3 : 1;
      if (prev != null && prevHook != null) {
        const mv = Math.sign(m - prev), hv = Math.sign(h - prevHook), piv = (prevHook - prev) % 12;
        if (PERFECT.includes(iv) && iv === piv && mv !== 0 && hv !== 0) continue;
        if (PERFECT.includes(iv) && IMPERFECT.includes(piv) && !(mv !== 0 && hv !== 0 && mv === -hv)) continue;
        if (IMPERFECT.includes(iv) && iv === runInterval && mv === hv && mv !== 0 && run >= 3) continue;
        sc += mv !== 0 && hv !== 0 && mv === -hv ? 1 : (mv === 0 || hv === 0 ? 0.5 : 0);
      }
      if (m < 55 && h - m < 7) sc -= 1;
      sc -= 0.3 * leap;
      if (sc > bestScore) { bestScore = sc; best = m; }
    }
    if (best == null) continue;
    const iv = (h - best) % 12;
    if (prev != null && prevHook != null && IMPERFECT.includes(iv) && iv === runInterval && Math.sign(best - prev) === Math.sign(h - prevHook)) run++;
    else run = 1;
    runInterval = iv;
    notes[s] = best; prev = best; prevHook = h;
  }
  return { notes, last: prev };
}

// The counter-melody as a thread for the UI, or null when the song has none.
function makeCounterThread(G) {
  if (!G.counterInst) return null;
  const I = INSTRUMENTS[G.counterInst];
  return {
    slot: COUNTER_SLOT, inst: G.counterInst, name: I.short, long: I.name, role: 'Counter-melody', rules: [],
    why: 'The search does not touch this thread. Rules build it bar by bar under the hook, and it enters only in later peaks: the entry of a new voice is one of the measured causes of chills.',
    src: ['huron', 'fux', 'sloboda'],
    params: [
      ['Onsets', 'at least 100 ms from hook onsets'],
      ['Steps', '2 semitones or less (5 into the first note of a bar), chord tones on strong beats'],
      ['Intervals', '3rds and 6ths preferred; no parallel 5ths or octaves'],
      ['Register', 'F2–G5, within one octave below the hook']
    ]
  };
}

// ---------- One bar of music ----------
// P: locked patterns by slot. V: derived variants { PB, PA2, half, sw }. pb: plan bar or null in the search phase.
function renderBar(P, V, G, pb, cb, opts) {
  opts = opts || {};
  const E = opts.energy == null ? 0.7 : opts.energy;
  const on = s => P[s] && (!pb || pb.on[s]);
  const fillKind = (pb && FORMS[G.form].fills) || 'roll';
  const fill = pb ? pb.fill : 0;
  const swOn = !!(pb && pb.sw && opts.switchOn);
  // Before the switch the music stops for the last half bar (Loopcloud, transition techniques: "half a bar or even a
  // full bar before the chorus"; Cobb 2025 [0.1], [2.7]: a silence before the beat switch).
  const isPreSwitch = !!(pb && pb.preSwitch && opts.switchOn);
  let variant = null;
  if (pb && V) {
    if (pb.half) variant = V.half;
    else if (swOn) variant = V.sw;
    else if (pb.hybrid && pb.i % 4 >= 2) variant = V.half;
  }
  const bi = pb ? (pb.slowHarm ? Math.floor(pb.i / 2) % 4 : pb.i % 4) : cb % 4;
  const answer = !!(pb && pb.harm === 'A' && pb.len >= 8 && pb.phrase >= 4 && !pb.slowHarm && V && V.PA2);
  const harm = pb ? (answer ? 'A2' : pb.harm) : 'A';
  const prog = harm === 'B' && V && V.PB ? V.PB : answer ? V.PA2 : (P[6] || { roots: [0, 0, 0, 0], inv: [0, 0, 0, 0], hit: [1].concat(Array(15).fill(0)) });
  const rb = rngFrom((G.seed * 977 + cb * 131) | 0);
  const chop = INSTRUMENTS[G.rack[1]].chop;
  const L = {
    bi, harm, prog, v: [null, null, null, null, null], amen: null, stutter: Array(16).fill(0),
    bass: null, chordHit: null, lead: null, hookMode: 'off', isOctaveDoubled: false, leadShift: 0, leadLP: false,
    gapFrom: pb ? (isPreSwitch ? Math.min(pb.gapFrom, SWITCH_GAP_FROM_STEP) : pb.gapFrom) : 16, preSwitch: isPreSwitch, sw: swOn || !!variant, isReverbThrow: false, glitch: !!(pb && pb.glitch), fade: pb ? pb.fade : null,
    entry: pb ? pb.entry : null, noKick: pb ? pb.noKick : false, roll: false,
    bed: pb ? pb.bed : !!opts.bedOn,
    keyShift: pb ? pb.keyShift : 0, prep: !!(pb && pb.prep), throwBeat: !!(pb && pb.throwBeat), pedal: !!(pb && pb.pedal),
    // below: scale steps under the target degree (the first bass note of the next drop).
    bassClimb: pb && pb.bassClimb ? { below: pb.bassClimb, target: pb.bassClimbToPedal && G.pedalDegree != null ? G.pedalDegree : (P[6] ? P[6].roots[0] : 0) } : null,
    space: pb ? pb.space : 1, lift: pb ? pb.lift : 1,
    counter: null, counterEnd: opts.counterPrev == null ? null : opts.counterPrev
  };

  if (on(0)) {
    const k = variant ? variant.k : P[0];
    L.v[0] = k.map((x, i) => x ? (i % 4 === 0 ? 1 : 0.82) : 0);
    if (fill === 2) {
      if (fillKind === 'roll') for (let s = 12; s < 16; s++) L.v[0][s] = 0;
      else { L.v[0][14] = 0.8; L.v[0][15] = 0; }
    }
  }

  if (on(1)) {
    const b = variant ? variant.b : P[1];
    if (chop) { L.amen = b.slice(); L.v[1] = b.map(x => x ? 0.8 : 0); }
    else L.v[1] = b.map(x => LEVEL_VELOCITY[x]);
    if (!chop && E > 0.35 && !G.isCalm) {
      const pg = 0.35 * (E - 0.35);
      for (let s = 1; s < 16; s += 2) if (!L.v[1][s] && METRIC_WEIGHT[s] === 1 && rb() < pg) L.v[1][s] = 0.22;
    }
    if (fill === 1 && !L.v[1][15]) L.v[1][15] = 0.4;
    if (fill === 2) {
      if (fillKind === 'roll') {
        for (let k = 0; k < 4; k++) { L.v[1][12 + k] = Math.max(L.v[1][12 + k], 0.45 + 0.17 * k); if (k >= 2) L.stutter[12 + k] = k >= 3 ? 4 : 2; }
        if (chop) for (let k = 0; k < 4; k++) L.amen[12 + k] = k >= 2 ? 4 : 2;
      } else {
        L.v[1][13] = Math.max(L.v[1][13], 0.5); L.v[1][14] = Math.max(L.v[1][14], 0.68); L.v[1][15] = Math.max(L.v[1][15], 0.85);
        if (chop) { L.amen[13] = 2; L.amen[14] = 3; L.amen[15] = 2; }
      }
    }
    if (G.drumMode === 'breakcore' && chop && (cb % 2 === 1 || E > 0.75)) {
      if (L.amen[7]) L.amen[7] = 4;
      if (cb % 4 === 3) L.amen[15] = 4;
    }
  }

  if (pb && pb.drumCut) {
    for (const k of [0, 1, 2]) if (L.v[k]) for (let s = 0; s < 8; s++) L.v[k][s] = 0;
    if (L.amen) for (let s = 0; s < 8; s++) L.amen[s] = 0;
  }

  if (pb && pb.build) {
    const roll = buildRoll(pb, L);
    if (roll) { L.v[1] = roll; if (chop) L.amen = roll.map(x => x ? 2 : 0); }
  }
  if (pb && pb.dj && pb.dj.stutterFrom < 16) for (let s = pb.dj.stutterFrom; s < 16; s++) L.stutter[s] = 2;

  if (on(2)) {
    L.v[2] = P[2].map(x => LEVEL_VELOCITY[x]);
    if ((pb && pb.climax) && E > 0.78 && !G.isCalm) for (let s = 1; s < 16; s += 2) if (!L.v[2][s]) L.v[2][s] = 0.3 * E;
    if (fill >= 1) { L.v[2][13] = Math.max(L.v[2][13], 0.55); L.v[2][15] = Math.max(L.v[2][15], 0.65); }
  }

  if (on(3)) {
    L.v[3] = P[3].map(x => x ? 1 : 0);
    if (fill >= 1 && G.rack[3] === 'openhat' && !(L.v[0] && L.v[0][14])) L.v[3][14] = 1;
  }
  if (L.v[2] && L.v[3] && G.rack[3] === 'openhat') for (let s = 0; s < 16; s++) if (L.v[3][s]) L.v[2][s] = 0;

  if (on(4)) {
    L.v[4] = P[4].map(x => LEVEL_VELOCITY[x]);
    if (E > 0.35 && !G.isCalm) { const pg = 0.25 * (E - 0.35); for (let s = 1; s < 16; s += 2) if (!L.v[4][s] && rb() < pg) L.v[4][s] = 0.25; }
    if (fill === 1) { if (!L.v[4][14]) L.v[4][14] = 0.3; if (!L.v[4][15]) L.v[4][15] = 0.42; }
    if (fill === 2 && fillKind === 'turn') { for (let k = 0; k < 3; k++) L.v[4][12 + k] = Math.max(L.v[4][12 + k], 0.55 + 0.15 * k); }
    else if (fill === 2) for (let k = 0; k < 4; k++) L.v[4][12 + k] = Math.max(L.v[4][12 + k], 0.5 + 0.15 * k);
  }

  if (on(5)) {
    L.bass = P[5].slice();
    if (swOn) L.bass = L.bass.map(x => x === 0 ? 2 : x === 2 ? 0 : x);
    if (pb && pb.treat === 'octaveBass' && pb.secondHalf) L.bass = L.bass.map((x, s) => s % 4 === 2 ? 2 : x);
    if (fill >= 1) {
      if (L.bass[14] < 0 && !(L.v[0] && L.v[0][14])) L.bass[14] = 2;
      if (L.bass[15] < 0 && !(L.v[0] && L.v[0][15])) L.bass[15] = 1;
    }
  }

  if (on(6)) {
    L.chordHit = harmHits(prog, G).slice();
    // Bar 4 of each phrase varies the rhythm, bar 8 has a second variation (Attack, chord stabs).
    if (pb && (G.harmPlay === 'stab' || G.harmPlay === 'comp' || G.harmPlay === 'strum')) {
      if (pb.treat === 'stabShift') L.chordHit = METRIC_WEIGHT.map((_, s) => s % 4 === 2 ? 1 : 0);
      if (pb.treat === 'callResponse' && pb.phrase % 4 >= 2) { L.chordHit[6] = 1; L.chordHit[14] = 1; }
      if (pb.phrase === 3 && !L.chordHit[14]) L.chordHit[14] = 1;
      if (pb.phrase === 7) { for (let s = 8; s < 16; s++) L.chordHit[s] = 0; L.chordHit[10] = 1; L.chordHit[13] = 1; }
    }
  }

  if (on(7) && P[7]) {
    let notes;
    if (pb) notes = developHook(P[7], G, pb, prog.roots[bi]);
    if (pb && pb.treat === 'diminution' && (pb.phrase === 4 || pb.phrase === 5)) notes = adaptHook(METRIC_WEIGHT.map((_, s) => P[7][2 * s]), prog.roots[bi], G);
    if (pb && pb.treat === 'callResponse' && pb.phrase % 4 >= 2) notes = notes.map(() => -1);
    if (!pb) { const o = (cb % 2) * 16; notes = P[7].slice(o, o + 16); }
    L.hookMode = pb ? pb.hook : 'full';
    if (L.hookMode === 'sparse') {
      notes = notes.map((v, i) => METRIC_WEIGHT[i] >= 2 ? v : -1);
      if (G.sparseMode === 'down' && G.hookBase - 12 >= 48) L.leadShift = -12; else L.leadLP = true;
    }
    L.lead = notes;
    L.isOctaveDoubled = !G.isCalm && L.hookMode === 'full' && ((pb && pb.climax && (E > 0.5 || G.hookOctAlways)) || E > 0.85);
    if (pb && pb.treat === 'registerLift' && pb.secondHalf) { L.leadShift += 12; L.isOctaveDoubled = false; }
    if (!notes.some(v => v >= 0)) L.lead = null;
  }

  if (pb && pb.counter && L.lead && !pb.prep) {
    const c = counterLine(L, G, prog.roots[bi], opts.counterPrev, opts.stepSeconds || 15 / G.bpm);
    L.counter = c.notes; L.counterEnd = c.last;
  }

  if (L.glitch && pb) {
    const rep = pb.i % 2 ? 4 : 8;
    for (const s of [0, 1, 2, 4]) if (L.v[s]) for (let k = rep; k < 16; k++) L.v[s][k] = L.v[s][k % rep];
    if (L.bass) for (let k = rep; k < 16; k++) L.bass[k] = L.bass[k % rep];
    for (let s = 12; s < 16; s++) L.stutter[s] = pb.i === pb.len - 1 ? 4 : 2;
  }
  if (pb && pb.cutEnd) L.entry = 'impact';
  L.isReverbThrow = fill === 2;
  return L;
}

// Applies the "Drum Roll!" button to the last beat of a rendered bar.
function applyDrumRoll(L, G) {
  L.v[1] = (L.v[1] || Array(16).fill(0)).slice();
  for (let k = 0; k < 4; k++) { L.v[1][12 + k] = 0.5 + 0.15 * k; L.stutter[12 + k] = k >= 2 ? 4 : 2; }
  if (INSTRUMENTS[G.rack[1]].chop) { L.amen = (L.amen || Array(16).fill(0)).slice(); for (let k = 0; k < 4; k++) L.amen[12 + k] = 4; }
  if (L.v[0]) { L.v[0] = L.v[0].slice(); for (let s = 12; s < 16; s++) L.v[0][s] = 0; }
  L.gapFrom = 16; L.roll = true; L.isReverbThrow = true;
  return L;
}

const LOGIC = {
  BAND_EDGES, SCALES, SECOND_PASS_SLOTS, INSTRUMENTS, GENRES, MOODS, FORMS, rngFrom, mtof, degreeSemitones, bassMidi,
  pedalBassMidi, climbBassMidi, BASS_CLIMB_BARS, PEDAL_GENRES, CLUB_MIX_GENRES, makeGenome, PITCH_RANGE,
  ENERGY_BOOST_EVERY, makeThreads, scorePattern, startSearch, polish, stepSearch, SEARCH_STARTS, deriveB, deriveAnswer,
  deriveDrumVariant, makePlan, renderBar, BREAKDOWN_KINDS, BUILD_ROLLS, BUILD_RISERS, BUILD_ENDS, planMixIn,
  CROSS_PULSE_BARS, BEAT_TURN_STEPS, BEAT_TURN_BARS, breakdownCutoff, planSeconds, SONG_SECONDS, songSecondsRange,
  developHook, SECTION_BARS
};
if (typeof module !== 'undefined' && module.exports) module.exports = LOGIC;
