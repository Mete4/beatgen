// Compares random-restart hill climbing with 4, 8, 16 and 32 starts per thread, and parallel tempering with the
// evaluation budget of 16 starts, on the same objective.
const L = require('../../src/logic.js');
let evals = 0;
const score = (thread, p, ctx) => { evals++; return L.scorePattern(thread, p, ctx).total; };
function climb(thread, ctx, rng, pat) {
  const S = L.startSearch(thread, ctx, rng); S.starts = 1;
  if (pat) { S.pat = pat; S.score = L.scorePattern(thread, pat, ctx).total; }
  while (!S.done) L.stepSearch(S, ctx, rng);
  evals += S.tried; return S;
}
function restarts(thread, ctx, rng, n) { let best = null; for (let i = 0; i < n; i++) { const S = climb(thread, ctx, rng); if (!best || S.score > best.score) best = S; } return best.score; }
function propose(thread, p, rng, ctx) {
  if (rng() < 0.5) { const ns = thread.neigh(p, ctx); return ns[Math.floor(rng() * ns.length)]; }
  return thread.mutate(thread.mutate(p, rng, ctx), rng, ctx);
}
function tempering(thread, ctx, rng, budget, temps) {
  const start = evals;
  const reps = temps.map(() => { const p = thread.init(rng, ctx); return { p, s: score(thread, p, ctx) }; });
  let best = reps.reduce((a, b) => b.s > a.s ? b : a);
  best = { p: best.p, s: best.s };
  let it = 0;
  while (evals - start < budget) {
    reps.forEach((r, k) => {
      const q = propose(thread, r.p, rng, ctx), s = score(thread, q, ctx);
      if (s >= r.s || rng() < Math.exp((s - r.s) / temps[k])) { r.p = q; r.s = s; }
      if (r.s > best.s) best = { p: r.p, s: r.s };
    });
    if (++it % 5 === 0) for (let k = 0; k + 1 < reps.length; k++) {
      const a = reps[k], b = reps[k + 1];
      if (rng() < Math.exp((b.s - a.s) * (1 / temps[k] - 1 / temps[k + 1]))) { reps[k] = b; reps[k + 1] = a; }
    }
  }
  return climb(thread, ctx, rng, best.p).score;
}
// Typical size of a score change from one random move, to scale the temperatures.
function moveScale(songs) {
  const d = [];
  for (const { thread, ctx, rng } of songs) for (let i = 0; i < 40; i++) { const p = thread.init(rng, ctx), q = propose(thread, p, rng, ctx); d.push(Math.abs(L.scorePattern(thread, q, ctx).total - L.scorePattern(thread, p, ctx).total)); }
  d.sort((a, b) => a - b); return d[Math.floor(d.length / 2)];
}
const cases = [];
let n = 0;
for (const st of L.GENRES) for (let k = 0; k < 3; k++) {
  const seed = 900 + n * 53; n++;
  const G = L.makeGenome(seed, { genreKey: st.key }), threads = L.makeThreads(G), rng = L.rngFrom(seed * 31 + 7);
  const ctx = { G, pat: Array(8).fill(null), pass: 1, F: threads.map(x => L.INSTRUMENTS[x.inst].F0) };
  for (const thread of threads) { cases.push({ thread, ctx: { ...ctx, pat: ctx.pat.slice() }, rng: L.rngFrom(seed * 7 + thread.slot) }); const S = climb(thread, ctx, rng); ctx.pat[thread.slot] = S.pat; }
}
const m = moveScale(cases.slice(0, 40));
console.log('threads', cases.length, 'median score change per move', m.toFixed(4));
const methods = {
  'restarts 4': c => restarts(c.thread, c.ctx, c.rng, 4),
  'restarts 8': c => restarts(c.thread, c.ctx, c.rng, 8),
  'restarts 16': c => restarts(c.thread, c.ctx, c.rng, 16),
  'restarts 32': c => restarts(c.thread, c.ctx, c.rng, 32),
};
for (const ladder of [[0.1, 0.3, 1, 3], [0.03, 0.1, 0.3, 1], [0.05, 0.15, 0.5, 1.5, 5]]) {
  methods['tempering x' + ladder.join('/')] = c => tempering(c.thread, c.ctx, c.rng, c.budget, ladder.map(x => x * m));
}
// The budget of each tempering run matches the evaluations that 16 restarts used on that thread.
const res = {};
for (const name in methods) res[name] = { fit: [], evals: 0, ms: 0 };
for (const c of cases) {
  for (const name in methods) {
    const e0 = evals, t0 = Date.now();
    const s = methods[name](c);
    res[name].fit.push(s); res[name].evals += evals - e0; res[name].ms += Date.now() - t0;
    if (name === 'restarts 16') c.budget = evals - e0;
  }
}
for (const name in res) {
  const f = res[name].fit, avg = 100 * f.reduce((a, b) => a + b, 0) / f.length, low = 100 * f.slice().sort((a, b) => a - b)[Math.floor(f.length * 0.1)];
  console.log(name.padEnd(28), 'average fit', avg.toFixed(1) + '%', ' 10th percentile', low.toFixed(1) + '%', ' evaluations per thread', Math.round(res[name].evals / f.length), ' ms per thread', (res[name].ms / f.length).toFixed(1));
}
