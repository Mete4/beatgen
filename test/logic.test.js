// Runs the complete search and arrangement for every genre and mood, and asserts musical invariants.
'use strict';
const path = require('path');
const assert = require('assert');
const L = require(path.join(__dirname, '..', 'src', 'logic.js'));

const finite = a => a.every(x => Number.isFinite(x));

function runSong(seed, genreKey, moodKey) {
  const G = L.makeGenome(seed, { genreKey, moodKey });
  const layers = L.makeThreads(G);
  const rng = L.rngFrom(seed * 31 + 7);
  const ctx = { G, pat: Array(8).fill(null), pass: 1, F: layers.map(x => L.INSTRUMENTS[x.inst].F0) };
  const scores = [];
  for (const Ly of layers) { const S = L.startSearch(Ly, ctx, rng); while (!S.done) L.stepSearch(S, ctx, rng); ctx.pat[Ly.slot] = S.pat; scores.push(S.score); }
  ctx.pass = 2;
  for (const s of L.SECOND_PASS_SLOTS) { const S = L.startSearch(layers[s], ctx, rng); L.polish(S, ctx, rng); ctx.pat[s] = S.pat; scores.push(S.score); }
  const V = {
    PB: L.deriveB(ctx.pat[6], G),
    PA2: L.deriveAnswer(ctx.pat[6], G),
    half: L.deriveDrumVariant(G, ctx.pat, 'halftime', seed + 1),
    sw: L.deriveDrumVariant(G, ctx.pat, G.switchMode, seed + 2)
  };
  const plan = L.makePlan(G);
  let counterPrev = null;
  const bars = plan.map((pb, k) => {
    const b = L.renderBar(ctx.pat, V, G, pb, k, { energy: 0.7, switchOn: true, counterPrev, stepSeconds: 15 / G.bpm });
    counterPrev = b.counterEnd; return b;
  });
  return { G, layers, ctx, scores, V, plan, bars };
}

let songs = 0;
const formCount = {}, instUsed = new Set(), lengthError = [], seconds = [];
let ratioOk = 0, ratioAll = 0, counterNotes = 0, keyChanges = 0;
for (const st of L.GENRES) {
  for (const md of L.MOODS) {
    for (let k = 0; k < 4; k++) {
      const seed = 1000 + songs * 37;
      const R = runSong(seed, st.key, md.key);
      const { G, plan, bars, V, scores } = R;
      songs++;
      formCount[G.form] = (formCount[G.form] || 0) + 1;
      G.rack.forEach(id => instUsed.add(id));
      if (G.bed) instUsed.add(G.bed.inst);
      if (G.counterInst) instUsed.add(G.counterInst);

      assert.strictEqual(G.genreKey, st.key);
      assert.strictEqual(G.rack.length, 8);
      G.rack.forEach((id, s) => assert.ok(L.INSTRUMENTS[id].slots.includes(s), id + ' not allowed in slot ' + s));
      assert.strictEqual(new Set(G.rack).size, 8, 'duplicate instrument in rack');
      assert.ok(scores.every(x => x >= 0 && x <= 1), 'score range');
      // Song length: 2 to 4 minutes, sections from the allowed lengths.
      const sec = L.planSeconds(plan, G);
      seconds.push(sec); lengthError.push(Math.abs(sec - G.targetSec));
      assert.ok(G.targetSec >= 120 && G.targetSec <= 240, 'target ' + G.targetSec);
      assert.ok(sec >= 120 && sec <= 240, G.genreKey + ' ' + G.form + ' ' + Math.round(sec) + ' s');
      const lens = []; plan.forEach(pb => { if (pb.first) lens.push(pb.len); });
      lens.forEach(n => assert.ok(L.SECTION_BARS.includes(n), 'section length ' + n));
      for (let i = 1; i < lens.length; i++) { const q = Math.max(lens[i], lens[i - 1]) / Math.min(lens[i], lens[i - 1]); ratioAll++; if (q === 1 || q === 2) ratioOk++; }
      // At most one key change, after the dominant of the new key, at or after 60% of the song.
      const shifts = new Set(plan.map(pb => pb.keyShift));
      assert.ok(shifts.size <= 2);
      const k0 = plan.findIndex(pb => pb.keyShift);
      if (k0 >= 0) { keyChanges++; assert.ok(plan[k0 - 1].prep && k0 >= 0.6 * plan.length); assert.ok(!G.isCalm); }
      if (G.genreKey === 'deep') assert.ok(G.bpm >= 110 && G.bpm <= 125 && G.bed, 'deep house tempo and bed');
      assert.strictEqual(R.ctx.pat[6].roots[0], 0);

      // B progression: off-tonic start, pull chord at the end, no diminished chord.
      assert.notStrictEqual(V.PB.roots[0], 0, 'B starts on tonic');
      assert.ok(V.PB.roots.every(r => r !== G.dim), 'B uses the diminished chord');
      const pull = [4, 6].filter(d => d !== G.dim);
      assert.ok(pull.includes(V.PB.roots[3]) || V.PB.roots[3] === 3, 'B end ' + V.PB.roots[3]);

      if (G.form === 'TerminallyClimactic') {
        const c0 = plan.findIndex(pb => pb.n === 'Anthem Climax');
        plan.forEach((pb, b) => { if (b < c0) assert.ok(!pb.on[7], 'hook before the climax'); });
        assert.ok(plan[c0].on[7], 'hook at the climax');
      }
      if (G.form === 'ColdOpen') assert.ok(plan[0].on[7] && plan[0].on[0], 'cold open starts with hook and beat');

      bars.forEach((b, i) => {
        b.v.forEach(v => { if (v) { assert.strictEqual(v.length, 16); assert.ok(finite(v)); } });
        if (b.bass) assert.ok(b.bass.every(x => x >= -1 && x <= 3));
        if (b.lead) assert.ok(b.lead.every(x => x >= -1 && x <= 9));
        assert.ok(b.gapFrom >= 0 && b.gapFrom <= 16);
        if (plan[i].hook === 'sparse' && b.lead) b.lead.forEach((v, s) => { if (s % 2) assert.strictEqual(v, -1); });
        if (b.counter) {
          const stepSec = 15 / G.bpm, guard = Math.ceil(0.1 / stepSec - 1e-9);
          let cur = null, prev = null;
          const first = b.lead.findIndex(v => v >= 0);
          if (first >= 0) cur = G.hookBase + L.degreeSemitones(b.lead[first], G) + (b.leadShift || 0);
          b.counter.forEach((m, s) => {
            if (b.lead[s] >= 0) cur = G.hookBase + L.degreeSemitones(b.lead[s], G) + (b.leadShift || 0);
            if (m < 0) return;
            counterNotes++;
            assert.ok(m >= 41 && m <= 79, 'counter register ' + m);
            assert.ok(cur - m >= 1 && cur - m <= 12, 'counter below the hook within an octave');
            for (let j = Math.max(0, s - guard + 1); j < Math.min(16, s + guard); j++) assert.ok(b.lead[j] < 0, 'counter onset near a hook onset');
            if (prev != null) assert.ok(Math.abs(m - prev) <= 2, 'counter step ' + (m - prev));
            prev = m;
          });
        }
      });
      if (G.form !== 'Accumulative') assert.ok(plan.some(pb => pb.harm === 'B'), 'no B section in ' + G.form);
      // Answer loop: same opening chords, ends on a dominant-function chord, no diminished chord.
      assert.deepStrictEqual(V.PA2.roots.slice(0, 2), R.ctx.pat[6].roots.slice(0, 2));
      assert.ok([4, 6, 3].includes(V.PA2.roots[3]) && V.PA2.roots.every(r => r !== G.dim), 'answer ' + V.PA2.roots);
      assert.ok(bars.some(b => b.harm === 'A2'), 'no answer bars');

      // Determinism: same seed and options give the same song.
      if (k === 0) {
        const R2 = runSong(seed, st.key, md.key);
        assert.deepStrictEqual(R2.ctx.pat, R.ctx.pat);
        assert.deepStrictEqual(R2.V.PB, R.V.PB);
      }
    }
  }
}

// Drum topology spot checks: the anchor rule prefers the textbook pattern.
function anchorBest(mode, a, b) {
  const G = Object.assign(L.makeGenome(5, { genreKey: 'basshouse' }), { drumMode: mode });
  const rule = L.makeThreads(G)[0].rules[0];
  const c = { G, pat: [] };
  return rule.f(a, c) > rule.f(b, c);
}
const P = cells => { const p = Array(16).fill(0); cells.forEach(i => p[i] = 1); return p; };
assert.ok(anchorBest('four', P([0, 4, 8, 12]), P([0, 6, 10])));
assert.ok(anchorBest('twostep', P([0, 10]), P([0, 4, 8, 12])));
assert.ok(anchorBest('halftime', P([0, 6, 11]), P([0, 8])));
assert.ok(anchorBest('eightbeat', P([0, 8]), P([4, 12])));
assert.ok(anchorBest('boombap', P([0, 7, 10]), P([0, 4, 12])));

// Markov rows sum to 1, and the soul table keeps 90% of its mass on the pentatonic notes.
for (const st of L.GENRES) {
  const G = L.makeGenome(77, { genreKey: st.key });
  G.markov.forEach(row => assert.ok(Math.abs(row.reduce((x, y) => x + y, 0) - 1) < 1e-9));
  if (G.hookFamily === 'soul') {
    const penta = G.hasMinorThird ? [0, 2, 3, 4, 6] : [0, 1, 2, 4, 5];
    G.markov.forEach(row => assert.ok(Math.abs(penta.reduce((s, b) => s + row[b], 0) - 0.9) < 1e-9));
  }
}

// Form weights: a genre with weight 0 for a form never gets it without a mood bonus.
for (let s = 0; s < 400; s++) {
  const G = L.makeGenome(20000 + s, { genreKey: 'lofi', moodKey: 'auto' });
  assert.notStrictEqual(G.form, 'BreakRoutine');
  assert.notStrictEqual(G.form, 'MultiSwitch');
}

console.log('songs:', songs, 'forms:', JSON.stringify(formCount));
seconds.sort((a, b) => a - b);
console.log('song seconds: min', Math.round(seconds[0]), 'median', Math.round(seconds[seconds.length >> 1]), 'max', Math.round(seconds[seconds.length - 1]),
  '· average distance to target', Math.round(lengthError.reduce((a, b) => a + b, 0) / lengthError.length), 's');
console.log('neighbor sections at 1:1 or 2:1:', ratioOk, 'of', ratioAll, '· key changes:', keyChanges, '· counter notes:', counterNotes);
console.log('instruments used:', instUsed.size, 'of', Object.keys(L.INSTRUMENTS).length);
const unused = Object.keys(L.INSTRUMENTS).filter(id => !instUsed.has(id));
if (unused.length) console.log('not used in this run:', unused.join(', '));
// DJ moves: breakdowns in one song use different kinds; build recipes use known keys; filter values are in range.
{
  let breaks = 0, builds = 0, songsWithTwo = 0, brakes = 0;
  const kindsSeen = new Set(), rollsSeen = new Set(), risersSeen = new Set(), endsSeen = new Set();
  for (let n = 0; n < 200; n++) {
    const st = L.GENRES[n % L.GENRES.length];
    const G = L.makeGenome(5000 + n * 13, { genreKey: st.key || st, moodKey: 'auto' });
    const plan = L.makePlan(G), kinds = [];
    plan.forEach(pb => {
      assert(pb.dj, 'bar has dj');
      for (const f of ['lp', 'hp']) if (pb.dj[f]) pb.dj[f].forEach(x => assert(x >= 20 && x <= 20000 && isFinite(x), 'dj ' + f + ' ' + x));
      if (pb.dj.brakeStep >= 0) { brakes++; assert(pb.dj.brakeStep === 10); }
      if (pb.first && pb.breakKind) { kinds.push(pb.breakKind); kindsSeen.add(pb.breakKind); breaks++; }
      if (pb.recipe) {
        assert(pb.recipe.roll in L.BUILD_ROLLS && pb.recipe.riser in L.BUILD_RISERS && pb.recipe.end in L.BUILD_ENDS, 'recipe keys');
        if (pb.first) { builds++; rollsSeen.add(pb.recipe.roll); risersSeen.add(pb.recipe.riser); endsSeen.add(pb.recipe.end); }
      }
    });
    if (kinds.length >= 2) songsWithTwo++;
    if (kinds.length <= Object.keys(L.BREAKDOWN_KINDS).length) assert.strictEqual(new Set(kinds).size, kinds.length, 'breakdown kinds repeat in one song');
  }
  for (let x = 0; x <= 1; x += 0.05) for (const k of ['bloom', 'vacuum']) { const f = L.breakdownCutoff(k, x); assert(f >= 1700 && f <= 20000); }
  console.log('dj: breakdowns ' + breaks + ' (' + [...kindsSeen].join(',') + ') · songs with 2+ breakdowns ' + songsWithTwo +
    ' · builds ' + builds + ' rolls ' + rollsSeen.size + ' risers ' + risersSeen.size + ' ends ' + endsSeen.size + ' · brakes ' + brakes);
  assert(kindsSeen.size === 4 && rollsSeen.size >= 5 && risersSeen.size === Object.keys(L.BUILD_RISERS).length && endsSeen.size === Object.keys(L.BUILD_ENDS).length, 'variety');
}
// Automatic moves: at most one 8-bar bass cut per song; planned loop rolls only on the last build bar; the mix-in filter opens.
{
  let longCuts = 0, rollBars = 0;
  for (let n = 0; n < 200; n++) {
    const st = L.GENRES[n % L.GENRES.length];
    const plan = L.makePlan(L.makeGenome(7000 + n * 11, { genreKey: st.key, moodKey: 'auto' }));
    const cuts = new Set(); plan.forEach((pb, k) => { if (pb.djTags.includes('8-bar bass cut')) cuts.add(k - pb.i); });
    assert(cuts.size <= 1, 'one long bass cut per song');
    longCuts += cuts.size;
    plan.forEach(pb => { if (pb.dj.rolls) { rollBars++; assert(pb.build && pb.i === pb.len - 1, 'roll on the last build bar'); } });
    L.planMixIn(plan);
    const lp = plan.slice(0, 8).filter(b => b.djTags.includes('mix-in filter opens')).map(b => b.dj.lp);
    lp.forEach((x, i) => { assert(x[0] >= 300 && x[1] <= 20000 && x[1] > x[0]); if (i) assert(Math.abs(x[0] - lp[i - 1][1]) < 1e-6, 'mix-in filter is continuous'); });
  }
  console.log('auto moves: songs with an 8-bar bass cut ' + longCuts + ' of 200 · planned loop rolls ' + rollBars);
  assert(longCuts > 0 && rollBars > 0);
}

// Auto Mix: the next song takes a safe Camelot move from the last key and a tempo within the drift.
{
  const SAFE = (a, b) => {
    const minA = L.SCALES[a.mode][2] === 3, minB = L.SCALES[b.mode][2] === 3, d = (b.pc - a.pc - (a.isEnergyBoost ? 2 : 0) + 24) % 12;
    return minA === minB ? (a.isEnergyBoost ? d === 0 : [0, 5, 7].includes(d)) : d === (minB ? 9 : 3);
  };
  let bigJumps = 0, G = L.makeGenome(900, { genreKey: 'auto', moodKey: 'auto' }), keys = new Set(), genres = new Set();
  for (let n = 1; n <= 200; n++) {
    const follow = { pc: G.pc, mode: G.mode, bpm: G.bpm, isEnergyBoost: n % L.ENERGY_BOOST_EVERY === 0 };
    const H = L.makeGenome(900 + n * 17, { genreKey: 'auto', moodKey: 'auto', follow });
    assert(SAFE(follow, H), 'camelot move ' + JSON.stringify(follow) + ' -> ' + H.pc + ' ' + H.mode);
    const jump = Math.abs(H.bpm - follow.bpm) / follow.bpm;
    assert(jump <= L.PITCH_RANGE + 1e-9 || Math.abs(H.bpm - follow.bpm) <= 1, 'tempo jump ' + follow.bpm + ' -> ' + H.bpm);
    if (Math.abs(H.bpm - follow.bpm) > 1) bigJumps++;
    keys.add(H.pc); genres.add(H.genreKey); G = H;
  }
  assert(keys.size >= 6, 'the key moves around the wheel: ' + keys.size);
  console.log('auto mix chain: 200 songs, keys used ' + keys.size + ', genres used ' + genres.size + ', tempo steps over 1 BPM ' + bigJumps);
}
// Beat turn: the shift starts on a beatless breakdown with the hook, covers the drums' return, and lasts 8 groove bars.
{
  let songs = 0, turned = 0;
  for (let n = 0; n < 200; n++) {
    const st = L.GENRES[n % L.GENRES.length];
    const plan = L.makePlan(L.makeGenome(9100 + n * 7, { genreKey: st.key, moodKey: 'auto' }));
    songs++;
    const idx = plan.map((b, k) => b.dj.hookShift ? k : -1).filter(k => k >= 0);
    if (!idx.length) continue;
    turned++;
    const k0 = idx[0], last = idx[idx.length - 1];
    assert(idx.length === last - k0 + 1, 'shift bars are contiguous');
    assert(plan[k0].noKick && plan[k0].breakKind && plan[k0].on[7], 'shift starts on a beatless breakdown with the hook');
    const kickBack = idx.find(k => !plan[k].noKick && !plan[k].build);
    assert(kickBack != null, 'shift covers the return of the kick');
    assert(last - kickBack + 1 <= L.BEAT_TURN_BARS, 'shift ends within 8 groove bars');
    assert(idx.every(k => plan[k].dj.hookShift === L.BEAT_TURN_STEPS), 'one eighth note');
  }
  assert(turned > 10, 'beat turn is used: ' + turned);
  console.log('beat turn: ' + turned + ' of ' + songs + ' songs');
}
// Breakdown end: the cross pulse covers only the last 4 bars of a breakdown, and the bass is off in its last 2 bars.
{
  let ends = 0, drops = 0;
  for (let n = 0; n < 200; n++) {
    const st = L.GENRES[n % L.GENRES.length];
    const plan = L.makePlan(L.makeGenome(9500 + n * 3, { genreKey: st.key, moodKey: 'auto' }));
    plan.forEach((b, k) => {
      if (!b.dj.crossPulse) return;
      let h = k; while (!plan[h].first) h--;
      const head = plan[h], end = h + head.len;
      assert(head.breakKind, 'cross pulse only in a breakdown');
      assert(k >= end - L.CROSS_PULSE_BARS, 'cross pulse only in the last bars');
      if (k === end - 1) { ends++; if (plan.slice(h, end).some(x => x.djTags.includes('bass anchor drops out'))) { drops++; assert(!plan[k].on[5] && !plan[k - 1].on[5], 'bass off in the last 2 bars'); } }
    });
  }
  assert(ends > 20, 'breakdown ends are used: ' + ends);
  console.log('breakdown ends: ' + ends + ' with a cross pulse, ' + drops + ' with the bass anchor drop');
}
// Song length control: for each range from 2 to 7 minutes, songs land inside the range within 30 s, with at most 12 songs outside.
{
  for (const range of [[120, 300], [300, 420], [420, 420], [150, 150]]) {
    let outside = 0;
    for (let s = 1; s <= 120; s++) {
      const G = L.makeGenome(s, { songSeconds: range }), plan = L.makePlan(G), sec = L.planSeconds(plan, G);
      assert.ok(G.targetSec >= range[0] && G.targetSec <= range[1], 'target ' + G.targetSec);
      plan.forEach(pb => { if (pb.first) assert.ok(L.SECTION_BARS.includes(pb.len), 'section length ' + pb.len); });
      if (sec < range[0] - 30 || sec > range[1] + 30) outside++;
    }
    assert.ok(outside <= 12, range + ' outside ' + outside);
  }
  assert.deepStrictEqual(L.songSecondsRange([500, 10]), [60, 420]);
  assert.deepStrictEqual(L.songSecondsRange(null), L.SONG_SECONDS);
  console.log('song length control: ok');
}

{
  // Pedal bass: only in house-family genres, only in full-groove bars with a kick, on the tonic or the dominant.
  let withPedal = 0;
  for (let sd = 1; sd <= 60; sd++) {
    const st = L.PEDAL_GENRES[sd % L.PEDAL_GENRES.length];
    const G = L.makeGenome(sd, { genreKey: st });
    if (G.pedalDegree == null) continue;
    withPedal++;
    assert([0, 4].includes(G.pedalDegree), 'pedal degree is tonic or dominant');
    const plan = L.makePlan(G);
    assert(plan.some(pb => pb.pedal), 'a song with a pedal degree has pedal bars');
    plan.forEach(pb => { if (pb.pedal) assert(pb.climax && !pb.build && pb.on[0], 'pedal bars are full-groove bars'); });
    const notes = new Set([0, 1, 2, 3].map(i => L.pedalBassMidi(i, G) % 12));
    assert(notes.size <= 2, 'pedal notes are the pedal degree and its fifth');
  }
  assert(withPedal > 10, 'some songs get a pedal bass');
  const G2 = L.makeGenome(3, { genreKey: 'trance' });
  assert(G2.pedalDegree == null, 'no pedal outside the house-family genres');
  console.log('pedal bass: ok (' + withPedal + ' of 60 songs)');
}
{
  // Club mix: only for long songs of the club genres; long beatless sections; the main breakdown is the longest one.
  let club = 0;
  const shares = [], mainSeconds = [];
  for (let sd = 1; sd <= 80; sd++) {
    const st = L.CLUB_MIX_GENRES[sd % L.CLUB_MIX_GENRES.length];
    const G = L.makeGenome(sd, { genreKey: st, songSeconds: [330, 420] });
    if (G.form !== 'ClubMix') continue;
    club++;
    const plan = L.makePlan(G), bar = 240 / G.bpm;
    const sec = plan.length * bar;
    assert(sec >= 280 && sec <= 460, 'club mix length ' + sec.toFixed(0) + ' s');
    shares.push(plan.filter(pb => pb.noKick).length / plan.length);
    const lenOf = name => plan.filter(pb => pb.n === name).length;
    assert(lenOf('Main Breakdown') > lenOf('Breakdown 1'), 'the main breakdown is longer than the first');
    mainSeconds.push((lenOf('Main Breakdown') + lenOf('Build')) * bar);
    assert(plan.some(pb => pb.n === 'Filter Dip' && pb.lp[0] < 3000), 'the filter dip lowers the low-pass cutoff');
    let i = 0; while (i < plan.length && plan[i].n !== 'Pad Intro') i++;
    assert(i < plan.length && plan[i].noKick, 'the pad intro has no kick');
  }
  assert(club > 15, 'long club songs use the club mix (' + club + ')');
  const short = L.makeGenome(5, { genreKey: 'deep', songSeconds: [120, 240] });
  assert(short.form !== 'ClubMix', 'short songs do not use the club mix');
  const avg = a => a.reduce((x, y) => x + y, 0) / a.length;
  console.log('club mix: ok (' + club + ' of 80; no-kick share ' + avg(shares).toFixed(2) + ', main breakdown + build ' + avg(mainSeconds).toFixed(0) + ' s)');
}
{
  // Bass climb: the last bars of a build count down to 1, and each note is one scale step above the one before.
  let climbs = 0;
  for (let sd = 1; sd <= 150 && climbs < 20; sd++) {
    const G = L.makeGenome(sd, { genreKey: ['deep', 'trance', 'melodic', 'ukg'][sd % 4] });
    const plan = L.makePlan(G);
    plan.forEach((pb, k) => {
      if (!pb.bassClimb || pb.bassClimb !== Math.min(pb.len, L.BASS_CLIMB_BARS)) return;
      climbs++;
      const n = pb.bassClimb;
      for (let j = 0; j < n; j++) assert(plan[k + j].bassClimb === n - j, 'climb counts down');
      assert(!plan[k + n].build && !plan[k + n].noKick, 'the climb leads into a groove');
      const target = 0, notes = [];
      for (let j = n; j >= 0; j--) notes.push(j ? L.climbBassMidi({ below: j, target }, G) : L.bassMidi(target, 0, G));
      for (let j = 1; j < notes.length; j++) { const d = notes[j] - notes[j - 1]; assert(d >= 1 && d <= 2, 'climb step is one scale step: ' + d); }
      assert(plan[k].hp[1] <= 30, 'no rising low cut under the climb');
    });
  }
  assert(climbs >= 5, 'some builds climb (' + climbs + ')');
  console.log('bass climb: ok (' + climbs + ' climbs)');
}
{
  // Hook development: a planned bar plays the developed hook, not the raw motif bar.
  let checked = 0, developed = 0;
  L.GENRES.forEach((st, g) => {
    const { G, ctx, plan, bars } = runSong(4242 + 101 * g, st.key, 'auto');
    const motif = ctx.pat[7], raw = [motif.slice(0, 16), motif.slice(16, 32)].map(a => JSON.stringify(a));
    plan.forEach((pb, k) => {
      const b = bars[k];
      if (!pb.on[7] || pb.hook !== 'full') return;
      if (pb.treat === 'diminution' && (pb.phrase === 4 || pb.phrase === 5)) return;
      if (pb.treat === 'callResponse' && pb.phrase % 4 >= 2) { assert.strictEqual(b.lead, null, 'call and response rests the hook'); return; }
      const expected = L.developHook(motif, G, pb, b.prog.roots[b.bi]);
      if (!expected.some(v => v >= 0)) return;
      checked++;
      assert.deepStrictEqual(b.lead, expected, G.genreKey + ' bar ' + k + ' plays the developed hook');
      if (!raw.includes(JSON.stringify(b.lead))) developed++;
    });
  });
  assert(checked > 0 && developed > 0.2 * checked, 'developed hook bars ' + developed + ' of ' + checked);
  console.log('hook development: ok (' + developed + ' of ' + checked + ' hook bars differ from the raw motif)');
}
{
  // Layer changes: the bar before a planned add does not have the added layer yet.
  const slotOf = letter => 'KBTCXSHL'.indexOf(letter);
  let adds = 0;
  for (let sd = 1; sd <= 60; sd++) {
    const G = L.makeGenome(sd, { genreKey: L.GENRES[sd % L.GENRES.length].key });
    const plan = L.makePlan(G), secs = L.FORMS[G.form].secs;
    plan.forEach((pb0, start) => {
      // The pulse breakdown turns on the timekeeper and the rhythm color in every bar.
      if (!pb0.first || pb0.breakKind === 'pulse') return;
      const sec = secs[pb0.si];
      const scaled = {};
      for (const key in sec.add || {}) { const i = Math.min(pb0.len - 1, Math.round(+key * pb0.len / sec.len)); scaled[i] = (scaled[i] || '') + sec.add[key]; }
      for (const key in scaled) {
        const a = +key;
        if (a === 0) continue;
        for (const letter of scaled[key]) {
          if (sec.on.includes(letter)) continue;
          if (Object.keys(scaled).some(j => +j < a && scaled[j].includes(letter))) continue;
          adds++;
          assert(!plan[start + a - 1].on[slotOf(letter)], G.form + ' ' + sec.n + ': layer ' + letter + ' shows one bar before bar ' + a);
        }
      }
    });
    plan.forEach(pb => {
      assert.strictEqual(pb.hook === 'off', !pb.on[7], 'hook field agrees with the layers');
      assert.strictEqual(pb.noKick, !pb.on[0], 'noKick field agrees with the layers');
    });
  }
  assert(adds > 20, 'planned layer adds checked (' + adds + ')');
  console.log('layer changes: ok (' + adds + ' planned adds start on their own bar)');
}
console.log('ALL LOGIC TESTS PASSED');
