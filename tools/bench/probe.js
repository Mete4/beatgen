(async () => {
  const wait = ms => new Promise(r => setTimeout(r, ms));
  document.getElementById('play').click(); await wait(1500);
  const configs = { all: [], noHarm: ['harmHit', 'harmBar'], noHook: ['hook'], noBass: ['bass'], noBed: ['bedBar', 'bedPump'],
    noDrums: ['kick', 'back', 'amen', 'time', 'cym', 'color'], noCounter: ['counter'], noFx: ['crash', 'riser', 'impact', 'swell', 'downlift', 'buildRiser', 'throwDelay'] };
  const out = {};
  for (const st of ['deep', 'trance']) {
    __beatgen.startSong(5151, st); await wait(400);
    const p = __beatgen.plan(), k = p.findIndex((b, i) => i > 2 && b.climax && !b.build && !b.noKick);
    out[st] = { rack: __beatgen.genome().rack.join(','), harm: __beatgen.genome().harmPlay, hook: __beatgen.genome().rack[7] };
    for (const [name, skip] of Object.entries(configs)) {
      __beatgen.jump(k); await wait(50);
      const R = __beatgen.render(), orig = R.call.bind(R), S = new Set(skip);
      R.call = (n, a) => S.has(n) ? undefined : orig(n, a);
      await wait(2500); const s0 = { ...R.stats }; await wait(6000); const s1 = R.stats;
      out[st][name] = Math.round((s1.renderMs - s0.renderMs) / (s1.renderedSeconds - s0.renderedSeconds));
    }
  }
  return out;
})()
