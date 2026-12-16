// Prints the pattern fit of the search that the app uses, on six seeds for each genre.
const L = require('../../src/logic.js');
let n = 0, all = [], worst = [], ms = 0;
for (const st of L.GENRES) for (let k = 0; k < 6; k++) {
  const seed = 500 + n * 41; n++;
  const t0 = Date.now();
  const G = L.makeGenome(seed, { genreKey: st.key }), threads = L.makeThreads(G), rng = L.rngFrom(seed * 31 + 7);
  const ctx = { G, pat: Array(8).fill(null), pass: 1, F: threads.map(x => L.INSTRUMENTS[x.inst].F0) };
  const sc = [];
  for (const thread of threads) { const S = L.startSearch(thread, ctx, rng); while (!S.done) L.stepSearch(S, ctx, rng); ctx.pat[thread.slot] = S.pat; sc.push(S.score); }
  ms += Date.now() - t0; all.push(...sc); worst.push(Math.min(...sc));
}
const avg = a => 100 * a.reduce((x, y) => x + y, 0) / a.length;
console.log('starts', L.SEARCH_STARTS, 'average fit', avg(all).toFixed(1) + '%', 'average worst thread', avg(worst).toFixed(1) + '%', 'ms per song', (ms / n).toFixed(0));
