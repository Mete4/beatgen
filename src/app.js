// UI controller: vibe controls, step sequencer, threads, arrangement, inspector, lookahead scheduler, search and song phases.
(function() {
  'use strict';
  const APP_NAME = 'BeatGen';
  const elementById = id => document.getElementById(id);
  // Creates an element with an optional class list and text.
  function newElement(tagName, className, text) {
    const node = document.createElement(tagName);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = text;
    return node;
  }
  const THREAD_COLORS = ['#ff7a5c', '#ffb547', '#f2e05a', '#8fe388', '#3fe0c5', '#5fb4ff', '#a98bff', '#ff6fb5', '#7ef0ff', '#d9f27a'];
  const ABSENT_LABEL = { 8: ['Held bed', 'Not in this genre', 'This genre has no held bed'], 9: ['Counter-melody', 'Not in this song', 'This song has no counter-melody'] };
  // Short citation labels by source key; logic.js adds its own labels to this table.
  const SRC = Object.assign(Object.fromEntries([
    ['caplin', 'Caplin 1998'], ['collier', 'Collier & Hubbard 2001'], ['chowning', 'Chowning 1973'], ['davies', 'Davies et al. 2013'], ['huron', 'Huron 2001'],
    ['karplus', 'Karplus & Strong 1983'], ['krumhansl', 'Krumhansl & Kessler 1982'], ['nobile', 'Summach 2011; Nobile 2020'],
    ['osborn', 'Osborn 2013'], ['peterson', 'Peterson & Barney 1952'], ['plomp', 'Plomp & Levelt 1965'], ['roads', 'Roads 2004'],
    ['solberg', 'Solberg & Dibben 2019'], ['spicer', 'Spicer 2004; Attas 2015'], ['szabo', 'Szabo 2010'], ['tymoczko', 'Tymoczko 2011'],
    ['werner', 'Werner et al. 2014'], ['witek', 'Witek et al. 2014'], ['wilson', 'Wilson 2013'], ['butler', 'Butler 2006'], ['toussaint', 'Toussaint 2005'],
    ['pandocs', 'Pan Docs'], ['cobb', 'Cobb 2025'], ['nesdev', 'NESdev wiki'], ['juno60', 'Juno-60 service notes'], ['cowbell808', 'TR-808 cowbell'], ['alphajuno', 'Alpha Juno-2 manual'], ['sdsv', 'Simmons SDS-V']
  ]), SOURCE_LABELS || {});
  // The progression before the harmony thread is locked: the home chord in root position, one hit on step 1.
  const HOME = { hit: [1, ...new Array(15).fill(0)], roots: new Array(4).fill(0), inv: new Array(4).fill(0) };
  // Bass step values 0 to 3 as semitones above the root, for the dot height on the step sequencer.
  const BSEM = [0, 7, 12, 3.5];
  // A bar with no notes, shown before the first scheduled bar.
  const EMPTY = { harm: 'A', bi: 0, gapFrom: 16, keyShift: 0, bed: false, v: new Array(5).fill(null), stutter: [], amen: null, bass: null, chordHit: null, lead: null, counter: null };
  const reduced = typeof window.matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
  const randSeed = () => ((Math.random() * 90000) | 0) + 1000;
  const SURPRISE = { key: 'auto', name: 'Surprise Me', desc: 'Selects one of the ' + GENRES.length + ' genres at random. Each genre has its own instruments and song shape.', bpm: null };

  // Menu order of the genres. GENRES keeps its own order, because Surprise Me picks from it by index and a song address must give the same song.
  const GENRE_MENU_FIRST = ['deep', 'melodic', 'basshouse', 'ukg', 'dnb', 'lofi', 'synthwave', 'afro', 'chiptune'];
  const menuRank = st => { const i = GENRE_MENU_FIRST.indexOf(st.key); return i < 0 ? GENRE_MENU_FIRST.length : i; };
  const GENRE_MENU = [SURPRISE].concat(GENRES.slice().sort((a, b) => menuRank(a) - menuRank(b)));
  let songMinutes = [2, 4];
  let userGenre = 'auto', userMood = 'auto', energy = 0.70, grit = 0.55, switchOn = true, drumRollArmed = false;
  // Song address: the page address holds the inputs that rebuild the song that plays, so the address opens it again.
  const SONG_ADDRESS_FLAGS = ['mute', 'liveSynth'];
  const LENGTH_MINUTES_RANGE = [1, 7];
  let songAddress = null;
  // Reads a song from the page address. Returns null when the address has no valid song; a missing optional value takes its default.
  function readSongAddress() {
    const q = new URLSearchParams(location.search), has = k => q.has(k) && q.get(k) !== '';
    const songSeed = Number(q.get('song'));
    if (!has('song') || !Number.isInteger(songSeed) || songSeed < 1) return null;
    const genreKey = has('genre') ? q.get('genre') : 'auto', moodKey = has('mood') ? q.get('mood') : 'auto';
    if (genreKey !== 'auto' && !GENRES.some(st => st.key === genreKey)) return null;
    if (!MOODS.some(m => m.key === moodKey)) return null;
    const isHalfStep = x => Number.isFinite(x) && Math.round(x * 2) === x * 2 && x >= LENGTH_MINUTES_RANGE[0] && x <= LENGTH_MINUTES_RANGE[1];
    const minutes = has('length') ? q.get('length').split('-').map(Number) : [2, 4];
    if (minutes.length !== 2 || !minutes.every(isHalfStep) || minutes[0] > minutes[1]) return null;
    const percent = (k, low, fallback) => { if (!has(k)) return fallback; const x = Number(q.get(k)); return Number.isInteger(x) && x >= low && x <= 100 ? x : NaN; };
    const intensity = percent('intensity', 15, 70), gritPercent = percent('grit', 0, 55);
    if (Number.isNaN(intensity) || Number.isNaN(gritPercent)) return null;
    const flag = (k, fallback) => !has(k) ? fallback : q.get(k) === '1' ? true : q.get(k) === '0' ? false : null;
    const isSwitchOn = flag('switch', true), isMixIn = flag('mix', false);
    if (isSwitchOn === null || isMixIn === null) return null;
    let follow = null;
    if (isMixIn) {
      const pc = Number(q.get('key')), mode = q.get('mode'), bpm = Number(q.get('bpm')), isEnergyBoost = flag('boost', false);
      if (!Number.isInteger(pc) || pc < 0 || pc > 11 || !(mode in SCALES) || !Number.isFinite(bpm) || bpm < 40 || bpm > 220 || isEnergyBoost === null) return null;
      follow = { pc, mode, bpm, isEnergyBoost };
    }
    return { seed: songSeed, genreKey, moodKey, songMinutes: minutes, energy: intensity / 100, grit: gritPercent / 100, switchOn: isSwitchOn, isMixIn, follow };
  }
  // Writes the song that plays and the current sound controls to the page address. A new song adds a browser history
  // entry, so Back and Forward move between songs; a change to the song that plays replaces the current entry.
  let hasSongEntry = false;
  function writeSongAddress(isNewSong) {
    if (!songAddress) return;
    const current = new URLSearchParams(location.search), q = new URLSearchParams();
    SONG_ADDRESS_FLAGS.forEach(k => { if (current.has(k)) q.set(k, current.get(k)); });
    q.set('song', songAddress.seed); q.set('genre', songAddress.genreKey); q.set('mood', songAddress.moodKey); q.set('length', songAddress.songMinutes.join('-'));
    q.set('intensity', Math.round(energy * 100)); q.set('grit', Math.round(grit * 100)); q.set('switch', switchOn ? '1' : '0');
    const f = songAddress.follow;
    if (f) { q.set('mix', '1'); q.set('key', f.pc); q.set('mode', f.mode); q.set('bpm', f.bpm); q.set('boost', f.isEnergyBoost ? '1' : '0'); }
    const address = location.pathname + '?' + q.toString();
    try {
      if (isNewSong === true && hasSongEntry) history.pushState(null, '', address); else history.replaceState(null, '', address);
      hasSongEntry = true;
    } catch (e) { /* some file:// pages refuse address changes */ }
  }
  // Sets the vibe controls to the current settings; buildControls fills it in.
  let showControlValues = () => {};
  const linkedSong = readSongAddress();
  if (linkedSong) ({ songMinutes, genreKey: userGenre, moodKey: userMood, energy, grit, switchOn } = linkedSong);
  // Weave mode: the search plays thread by thread before the song. Off by default: a new song plays complete.
  let weaveMode = false;
  // Live DJ board. filterKnob goes from -1 (low-pass at its lowest cutoff) to 1 (high-pass at its highest cutoff); 0 gives the filter back to the song.
  const liveDj = { loKill: false, hiKill: false, filterKnob: 0 };
  // liveBrakeEndT: live time when the brake of the Brake button ends.
  let liveBrakeEndT = -1, lastDjBarT = -1;
  // Auto mix: at the end of each song an echo out mixes into a new song. mixCutT is the time when the old song stops.
  let autoMix = false, mixCutT = -1, mixCount = 0;
  // Song end without Auto Mix: songEndT is the live time when the last bar ends; after the tail the song goes back to bar 1 and pauses.
  // The tail length is the render tail, so the reverb and delay ring out (a chosen default).
  let songEndT = -1, songEndTimer = 0;
  // Song leveler (Auto Gain, on with and without Auto Mix): the automatic channel trim of a DJ. After two climax bars in a row, the song level
  // moves half of the way to the loudness of the reference drops, at most LEVEL_STEP_MAX_DB per bar.
  // Target: the average integrated loudness of the three drops of the melodic house reference (docs/evidence.md).
  // Step size, step limit and range are chosen defaults; the boost is smaller than the cut because a boost drives the clipper.
  const SONG_DROP_LUFS = -8.4, LEVEL_STEP_SHARE = 0.5, LEVEL_STEP_MAX_DB = 1, LEVEL_BOOST_MAX_DB = 3, LEVEL_CUT_MAX_DB = 6;
  let songLevelDb = 0;
  // Music calls go to the render-ahead engine when it runs, and to the live engine otherwise.
  // Timed calls take a live time as the first argument; state calls also reach every render segment.
  let render = null;
  const MUSIC_TIMED = ['kick', 'back', 'amen', 'time', 'cym', 'color', 'bass', 'hook', 'counter', 'harmHit', 'harmBar', 'bedBar', 'bedPump',
    'crash', 'riser', 'impact', 'swell', 'downlift', 'buildRiser', 'throwDelay', 'setSpace', 'releaseDuck'];
  const MUSIC_STATE = ['setRun', 'setTempo', 'setSlotGains', 'applyMacro'];
  const music = {};
  MUSIC_TIMED.forEach(n => { music[n] = (...a) => render ? render.call(n, a) : audio[n](...a); });
  MUSIC_STATE.forEach(n => { music[n] = (...a) => { audio[n](...a); if (render) render.state(n, a); }; });
  music.resetSection = t => { audio.resetSection(t); if (render) render.call('resetSection', [t]); };
  // fn(N, toEngineTime) automates the music filters at live time t.
  const automateMusic = (t, bandFrames) => { if (render) render.automate(t, bandFrames); else bandFrames(audio.N, x => x); };
  // Bar start times that are scheduled and not played yet, with their plan bars (for the live DJ Board).
  let pendingDjBars = [];
  // ?liveSynth in the page address turns the render-ahead off (for sound comparisons).
  const isRenderAhead = () => typeof createMusicRenderer === 'function' && isRenderAheadSupported()
    && !(typeof location !== 'undefined' && new URLSearchParams(location.search).has('liveSynth'));
  // Requested output buffer: a chosen default.
  const OUTPUT_BUFFER_SECONDS = 0.05;
  // Least time from a press of the Brake or Loop Roll button to its first event on the live clock (a chosen default).
  const LIVE_DJ_MARGIN_SECONDS = 0.005;
  // Break rolls step through the root, a fourth, a fifth and the octave (MusicRadar, Akaizer method).
  const STUTTER_SEMITONES = [0, 5, 7, 12];
  // Shortest note that an 808 glides into (a chosen default; the 70 ms slide is under half of two steps up to 214 BPM).
  const GLIDE_808_MIN_STEPS = 2;
  // Accent and ghost levels of break slices: the backbeat slices are louder (chosen defaults).
  const AMEN_ACCENT = 0.9, AMEN_GHOST = 0.62;
  const isLevelBar = b => !!(b && b.climax && !b.build && !b.noKick && !b.fade && b.dj && !b.dj.loKill && !b.dj.lp && !b.dj.hp && !b.dj.rolls
    && b.dj.brakeStep < 0);
  const isLiveDjOn = () => liveDj.loKill || liveDj.hiKill || liveDj.filterKnob !== 0 || audio.isLiveRolling;
  // Reads the meter for the bar that ends now; k is the index of that bar.
  function levelSong(k) {
    const seedNow = seed;
    audio.readLoudness().then(m => {
      if (!m || !m.frames || seed !== seedNow || phase !== 'play' || !songPlan || isLiveDjOn()) return;
      if (!isLevelBar(songPlan[k]) || !isLevelBar(songPlan[k - 1])) return;
      const lufs = loudnessLufs(m.averageSquareLeft, m.averageSquareRight);
      const levelStepDb = Math.max(-LEVEL_STEP_MAX_DB, Math.min(LEVEL_STEP_MAX_DB, LEVEL_STEP_SHARE * (SONG_DROP_LUFS - lufs)));
      songLevelDb = Math.max(-LEVEL_CUT_MAX_DB, Math.min(LEVEL_BOOST_MAX_DB, songLevelDb + levelStepDb));
      audio.setSongLevel(audioContext.currentTime, songLevelDb);
      isSongLevelSet = true;
      showSongLevel();
    });
  }
  let isSongLevelSet = false;
  function showSongLevel() {
    const e = elementById('songLevel'); if (!e) return;
    e.textContent = isSongLevelSet ? (songLevelDb > 0 ? '+' : '') + songLevelDb.toFixed(1) + ' dB' : 'set at the first drop';
  }
  // One-knob color filter (Pioneer DJM-A9 and DJM-900NXS2 manuals: counterclockwise lowers the low-pass cutoff,
  // clockwise raises the high-pass cutoff). The end points 200 Hz and 5 kHz are chosen defaults.
  function knobCutoff(x) {
    return x < 0 ? { lp: 20000 * Math.pow(200 / 20000, -x), hp: 20 } : { lp: 20000, hp: 20 * Math.pow(5000 / 20, x) };
  }
  function withLiveDj(dj) {
    const o = Object.assign({}, dj || {});
    o.loKill = !!o.loKill || liveDj.loKill;
    o.hiKill = !!o.hiKill || liveDj.hiKill;
    if (liveDj.filterKnob !== 0) { const c = knobCutoff(liveDj.filterKnob); o.lp = [c.lp, c.lp]; o.hp = [c.hp, c.hp]; }
    return o;
  }
  // Start of the bar that plays at live time t, or -1 when no scheduled bar starts at or before t.
  function barStartAt(t) {
    const playingBar = pendingDjBars.filter(e => e.t <= t + 1e-6).pop();
    return playingBar ? playingBar.t : lastDjBarT >= 0 && lastDjBarT <= t ? lastDjBarT : -1;
  }
  // Bar ends after live time t, in order: the scheduled bar starts after t, then one bar length at a time after the last one.
  function barEndsAfter(t, count) {
    const bd = stepSeconds * 16, ends = pendingDjBars.map(e => e.t).filter(x => x > t);
    let last = ends.length ? ends[ends.length - 1] : Math.max(barStartAt(t), 0);
    while (ends.length < count) { last += bd; if (last > t) ends.push(last); }
    return ends;
  }
  // Inserts a UI entry in time order; the queue holds entries up to the render lead ahead.
  function queueUiAt(t, fn) {
    const index = uiQueue.findIndex(e => e.t > t);
    uiQueue.splice(index < 0 ? uiQueue.length : index, 0, { t, fn });
  }
  function applyLiveDj() {
    if (!audio || !audioContext) return;
    const now = audioContext.currentTime;
    pendingDjBars = pendingDjBars.filter((e, i, list) => e.t > now || (list[i + 1] && list[i + 1].t > now) || i === list.length - 1);
    const playingBar = pendingDjBars.filter(e => e.t <= now).pop();
    const entries = [{ t: now, pb: playingBar ? playingBar.pb : null }].concat(pendingDjBars.filter(e => e.t > now));
    entries.forEach(({ t, pb }) => {
      const dj = withLiveDj(pb && pb.dj);
      audio.lowKill(t, dj.loKill); audio.highKill(t, dj.hiKill);
      if (liveDj.filterKnob !== 0) { audio.djFilter(t, 'lp', dj.lp[0], dj.lp[0], 0); audio.djFilter(t, 'hp', dj.hp[0], dj.hp[0], 0); }
      else if (!(pb && pb.dj && (pb.dj.lp || pb.dj.hp))) { audio.djFilter(t, 'lp', 20000, 20000, 0); audio.djFilter(t, 'hp', 20, 20, 0); }
    });
  }
  const mute = Array(THREAD_COUNT).fill(false), solo = Array(THREAD_COUNT).fill(false);

  let seed, genome, searchedThreads, threads, searchRandom, searchContext, activeSearch, phase, searchHistory, scheduledBar, arrangementBar, skip, skipAll, jumpTarget = -1, variants = null;
  let focus, liveKey, rulesFor, rulesPass, ruleEls = [], lastParts, songPlan, stages, stageIndex, liveBar = EMPTY;
  let audioContext = null, audio = null;
  let playing = false, started = false, timer = null, nextStepTime = 0, stepInBar = 0, barCounter = 0, stepSeconds = 0.12, uiQueue = [];
  let shownStep = -1, shownBar = -1, beatT = 0, counterPrev = null;
  // The rendered bar that is heard now, and its bar count in the search phase. liveBar is the bar that was scheduled last,
  // which the render-ahead engine schedules seconds before it is heard.
  let shownRenderedBar = EMPTY, shownSearchBar = 0;
  // Rendered bars of the song that were heard, by bar index, so the step sequencer draws the earlier bars of its group as they played.
  const heardBars = new Map();
  let bandSums = [], bandFrames = [], fadeActive = false;

  elementById('instCount').textContent = String(Object.keys(INSTRUMENTS).length);
  document.title = APP_NAME;

  // ---------- Vibe controls ----------
  (function buildControls() {
    const sp = elementById('genrePills'), sBtns = [];
    GENRE_MENU.forEach(st => {
      const b = newElement('button', 'genre-opt');
      b.type = 'button'; b.setAttribute('aria-pressed', st.key === userGenre ? 'true' : 'false');
      b.textContent = st.name;
      b.addEventListener('click', () => {
        userGenre = st.key;
        sBtns.forEach(x => x.b.setAttribute('aria-pressed', x.k === userGenre ? 'true' : 'false'));
        showGenre(st);
        startSong(randSeed());
      });
      sp.append(b); sBtns.push({ k: st.key, b });
    });
    const desc = elementById('genreDesc');
    function showGenre(st) {
      desc.textContent = st.desc;
      elementById('genreTempo').textContent = st.bpm ? st.bpm[0] + '–' + st.bpm[1] + ' BPM' : 'any tempo';
    }
    // The text box keeps the height of the longest description, so the panel does not move when the genre changes.
    function reserveGenreText() {
      const shown = desc.textContent;
      desc.style.minHeight = '';
      let h = 0;
      GENRE_MENU.forEach(st => { desc.textContent = st.desc; h = Math.max(h, desc.offsetHeight); });
      desc.textContent = shown;
      desc.style.minHeight = h + 'px';
    }
    showGenre(GENRES.find(st => st.key === userGenre) || SURPRISE);
    reserveGenreText();
    let descWidth = desc.clientWidth;
    new ResizeObserver(() => { if (desc.clientWidth !== descWidth) { descWidth = desc.clientWidth; reserveGenreText(); } }).observe(desc);
    const mp = elementById('moodPills'), mBtns = [];
    MOODS.forEach(m => {
      const b = newElement('button', null, m.name);
      b.type = 'button'; b.setAttribute('aria-pressed', m.key === userMood ? 'true' : 'false');
      b.addEventListener('click', () => {
        userMood = m.key;
        mBtns.forEach(x => x.b.setAttribute('aria-pressed', x.k === userMood ? 'true' : 'false'));
        startSong(randSeed());
      });
      mp.append(b); mBtns.push({ k: m.key, b });
    });
    const es = elementById('energySlider');
    es.value = Math.round(energy * 100); elementById('energyVal').textContent = es.value + '%';
    es.addEventListener('change', writeSongAddress);
    es.addEventListener('input', () => { energy = Number(es.value) / 100; elementById('energyVal').textContent = es.value + '%'; if (audio) { audio.energy = energy; music.applyMacro(); } });
    const gs = elementById('gritSlider');
    gs.value = Math.round(grit * 100); elementById('gritVal').textContent = gs.value + '%';
    gs.addEventListener('change', writeSongAddress);
    gs.addEventListener('input', () => { grit = Number(gs.value) / 100; elementById('gritVal').textContent = gs.value + '%'; if (audio) { audio.grit = grit; music.applyMacro(); } });
    const lengthLow = elementById('lengthLow'), lengthHigh = elementById('lengthHigh');
    const showLength = () => {
      const [a, b] = songMinutes, fmt = x => String(x).replace('.5', '½');
      elementById('lengthVal').textContent = a === b ? fmt(a) + ' min' : fmt(a) + '–' + fmt(b) + ' min';
      const span = Number(lengthLow.max) - Number(lengthLow.min), at = x => (x - Number(lengthLow.min)) / span;
      const fill = elementById('lengthFill');
      fill.style.left = 'calc(8px + ' + at(a) + ' * (100% - 16px))';
      fill.style.width = 'calc(' + (at(b) - at(a)) + ' * (100% - 16px))';
      lengthLow.style.zIndex = a >= Number(lengthLow.max) - 0.5 ? 2 : 1;
    };
    const setLength = moved => {
      let a = Number(lengthLow.value), b = Number(lengthHigh.value);
      if (a > b) { if (moved === lengthLow) b = a; else a = b; lengthLow.value = a; lengthHigh.value = b; }
      songMinutes = [a, b]; showLength();
    };
    lengthLow.addEventListener('input', () => setLength(lengthLow));
    lengthHigh.addEventListener('input', () => setLength(lengthHigh));
    lengthLow.value = songMinutes[0]; lengthHigh.value = songMinutes[1];
    showLength();
    const sc = elementById('switchCheck');
    sc.checked = switchOn;
    sc.addEventListener('change', () => { switchOn = sc.checked; drawArrangement(); renderFormNote(); writeSongAddress(); });
    showControlValues = () => {
      sBtns.forEach(x => x.b.setAttribute('aria-pressed', x.k === userGenre ? 'true' : 'false'));
      showGenre(GENRES.find(st => st.key === userGenre) || SURPRISE);
      mBtns.forEach(x => x.b.setAttribute('aria-pressed', x.k === userMood ? 'true' : 'false'));
      es.value = Math.round(energy * 100); elementById('energyVal').textContent = es.value + '%';
      gs.value = Math.round(grit * 100); elementById('gritVal').textContent = gs.value + '%';
      if (audio) { audio.energy = energy; audio.grit = grit; music.applyMacro(); }
      lengthLow.value = songMinutes[0]; lengthHigh.value = songMinutes[1]; showLength();
      sc.checked = switchOn;
    };
    const fb = elementById('drumRollBtn');
    const djToggle = (id, key) => elementById(id).addEventListener('click', () => {
      liveDj[key] = !liveDj[key]; elementById(id).setAttribute('aria-pressed', String(liveDj[key])); applyLiveDj();
    });
    djToggle('djLow', 'loKill'); djToggle('djHigh', 'hiKill');
    const df = elementById('djFilter');
    const showKnob = () => {
      const x = liveDj.filterKnob, c = knobCutoff(x), hz = f => f >= 1000 ? (f / 1000).toFixed(1) + ' kHz' : Math.round(f) + ' Hz';
      elementById('djFilterVal').textContent = x === 0 ? 'Off' : x < 0 ? 'Low-pass ' + hz(c.lp) : 'High-pass ' + hz(c.hp);
    };
    df.addEventListener('input', () => { liveDj.filterKnob = Number(df.value) / 100; showKnob(); applyLiveDj(); });
    df.addEventListener('dblclick', () => { df.value = 0; liveDj.filterKnob = 0; showKnob(); applyLiveDj(); });
    elementById('djEcho').addEventListener('click', () => { if (audio && audioContext && playing) audio.echoOut(audioContext.currentTime, stepSeconds * 4, stepSeconds * 4); });
    document.querySelectorAll('.dj-eq-knob').forEach(k => {
      const out = elementById(k.id + 'Val');
      const set = () => { const db = Number(k.value); out.textContent = (db > 0 ? '+' : '') + db + ' dB'; if (audio) audio.djEq(k.dataset.band, db); };
      k.addEventListener('input', set);
      k.addEventListener('dblclick', () => { k.value = 0; set(); });
    });
    const rb = elementById('djRoll');
    const rollOn = () => {
      if (!audio || !audioContext || !playing || audio.isLiveRolling || audioContext.currentTime < liveBrakeEndT) return;
      // The roll starts on the next 16th step of the bar that plays now.
      const earliest = audioContext.currentTime + LIVE_DJ_MARGIN_SECONDS, barT = barStartAt(earliest);
      const t = barT < 0 ? earliest : barT + Math.ceil((earliest - barT) / stepSeconds - 1e-6) * stepSeconds;
      audio.liveRollStart(t, Number(elementById('djRollSize').value) * stepSeconds * 4);
      rb.setAttribute('aria-pressed', 'true');
    };
    const rollOff = () => { rb.setAttribute('aria-pressed', 'false'); if (!audio || !audio.isLiveRolling) return; audio.liveRollStop(audioContext.currentTime); };
    rb.addEventListener('pointerdown', e => { rb.setPointerCapture(e.pointerId); rollOn(); });
    rb.addEventListener('contextmenu', e => e.preventDefault());
    rb.addEventListener('pointerup', rollOff); rb.addEventListener('pointercancel', rollOff); rb.addEventListener('lostpointercapture', rollOff);
    rb.addEventListener('keydown', e => { if ((e.key === ' ' || e.key === 'Enter') && !e.repeat) { e.preventDefault(); rollOn(); } });
    rb.addEventListener('keyup', e => { if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); rollOff(); } });
    rb.addEventListener('blur', rollOff);
    // Keys for the DJ board: Q bass kill, W high kill, E echo throw, R hold for loop roll, B brake, D drum roll, N echo out to the next song.
    const djKeys = { q: 'djLow', w: 'djHigh', e: 'djEcho', b: 'djBrake', d: 'drumRollBtn', n: 'djMixOut' };
    const isTyping = target => target && (target.tagName === 'INPUT' && target.type !== 'range' && target.type !== 'checkbox' || target.tagName === 'SELECT' || target.tagName === 'TEXTAREA' || target.isContentEditable);
    document.addEventListener('keydown', e => {
      if (e.ctrlKey || e.metaKey || e.altKey || isTyping(e.target)) return;
      const k = e.key.toLowerCase();
      if (k === 'r') { if (!e.repeat) rollOn(); e.preventDefault(); return; }
      if (djKeys[k] && !e.repeat) { elementById(djKeys[k]).click(); e.preventDefault(); }
    });
    document.addEventListener('keyup', e => { if (e.key.toLowerCase() === 'r') rollOff(); });
    elementById('djMixOut').addEventListener('click', () => {
      if (!audio || !audioContext || !playing) { startSong(randSeed()); return; }
      if (mixCutT > 0) return;
      const bd = stepSeconds * 16;
      const nextBar = pendingDjBars.find(e => e.t > audioContext.currentTime + 0.02);
      const barT = nextBar ? nextBar.t : lastDjBarT + bd;
      const t = barT > audioContext.currentTime + 0.02 ? barT : audioContext.currentTime + 0.02;
      mixToNext(t);
    });
    // The brake plays in the last BRAKE_BEATS beats of the bar that plays now, or of the next bar when that part has started.
    elementById('djBrake').addEventListener('click', () => {
      if (!audio || !audioContext || !playing || audio.isLiveRolling) return;
      const now = audioContext.currentTime, d = BRAKE_BEATS * 4 * stepSeconds;
      if (now < liveBrakeEndT) return;
      const barEnd = barEndsAfter(now, 2).find(end => end - d >= now + LIVE_DJ_MARGIN_SECONDS);
      audio.liveBrake(barEnd - d, d); liveBrakeEndT = barEnd;
      elementById('djBrake').classList.add('active');
      queueUiAt(barEnd, () => elementById('djBrake').classList.remove('active'));
    });
    fb.addEventListener('click', () => { drumRollArmed = true; fb.classList.add('active'); fb.querySelector('.dj-label').textContent = 'Roll Ready'; if (!playing) elementById('play').click(); });
  })();

  // ---------- Inspector tabs ----------
  const TABS = Array.from(document.querySelectorAll('.tab'));
  function selectTab(tab, moveFocus) {
    TABS.forEach(t => {
      const on = t === tab;
      t.setAttribute('aria-selected', on ? 'true' : 'false'); t.tabIndex = on ? 0 : -1;
      elementById(t.getAttribute('aria-controls')).hidden = !on;
    });
    if (moveFocus) tab.focus();
    if (tab.id === 'tab-search') drawSearchChart();
  }
  TABS.forEach((t, i) => {
    t.addEventListener('click', () => selectTab(t));
    t.addEventListener('keydown', e => {
      let k = -1;
      if (e.key === 'ArrowRight') k = (i + 1) % TABS.length;
      else if (e.key === 'ArrowLeft') k = (i - 1 + TABS.length) % TABS.length;
      else if (e.key === 'Home') k = 0;
      else if (e.key === 'End') k = TABS.length - 1;
      if (k >= 0) { e.preventDefault(); selectTab(TABS[k], true); }
    });
  });

  // ---------- Threads ----------
  const ROWS = [];
  (function buildThreads() {
    const host = elementById('threadList');
    for (let s = 0; s < THREAD_COUNT; s++) {
      const li = newElement('li', 'thread pending');
      li.style.setProperty('--col', THREAD_COLORS[s]);
      const sw = newElement('span', 'sw'); sw.setAttribute('aria-hidden', 'true');
      const mb = newElement('button', 'mbtn', 'M'), sb = newElement('button', 'mbtn', 'S');
      mb.type = 'button'; sb.type = 'button';
      mb.setAttribute('aria-pressed', 'false'); sb.setAttribute('aria-pressed', 'false');
      mb.addEventListener('click', () => { mute[s] = !mute[s]; mb.classList.toggle('muted', mute[s]); mb.setAttribute('aria-pressed', String(mute[s])); applyGains(); });
      sb.addEventListener('click', () => { solo[s] = !solo[s]; sb.classList.toggle('soloed', solo[s]); sb.setAttribute('aria-pressed', String(solo[s])); applyGains(); });
      const nm = newElement('button', 'tname');
      nm.type = 'button';
      nm.addEventListener('click', () => {
        if (!threads[s]) return;
        focus = s; const lp = lastParts[s]; showThreadRules(s, lp ? lp.pass : 1); selectTab(elementById('tab-why'));
        if (window.innerWidth <= 1280) elementById('view-why').scrollIntoView({ behavior: reduced ? 'auto' : 'smooth', block: 'start' });
      });
      const fit = newElement('span', 'fit', '–');
      li.append(sw, mb, sb, nm, fit); host.append(li);
      ROWS.push({ li, fit, nm, mb, sb, st: 'pending', off: false });
    }
  })();

  function slotGains() { const anySolo = solo.some(Boolean); return mute.map((m, s) => (m ? 0 : 1) * (anySolo ? (solo[s] ? 1 : 0) : 1)); }
  function applyGains() {
    const g = slotGains();
    if (audio) music.setSlotGains(g);
    for (let s = 0; s < THREAD_COUNT; s++) rowClass(s);
    drawArrangement();
  }
  function rowClass(s) {
    const r = ROWS[s], audible = slotGains()[s] > 0;
    r.li.className = 'thread ' + r.st + (r.off ? ' off' : '') + (audible ? '' : ' user-muted') + (threads && !threads[s] ? ' absent' : '') + (rulesFor === s ? ' selected' : '');
  }
  function rowState(s, st, txt) { const r = ROWS[s]; r.st = st; r.fit.textContent = txt; rowClass(s); }
  function labelThreads() {
    for (let s = 0; s < THREAD_COUNT; s++) {
      const thread = threads[s], r = ROWS[s];
      r.nm.textContent = '';
      if (thread) {
        r.nm.append(document.createTextNode(thread.name), newElement('small', null, thread.role));
        r.nm.title = thread.long; r.nm.setAttribute('aria-label', 'Show the rules for the ' + thread.long);
        r.mb.disabled = false; r.sb.disabled = false;
        r.mb.setAttribute('aria-label', 'Mute the ' + thread.long); r.sb.setAttribute('aria-label', 'Solo the ' + thread.long);
      } else {
        const t = ABSENT_LABEL[s] || ['–', '', ''];
        r.nm.append(document.createTextNode(t[0]), newElement('small', null, t[1]));
        r.nm.removeAttribute('title'); r.nm.setAttribute('aria-label', t[2]);
        r.mb.disabled = true; r.sb.disabled = true;
      }
    }
  }

  // ---------- Rules ----------
  function showThreadRules(s, pass) {
    const previousSlot = rulesFor;
    rulesFor = s; rulesPass = pass;
    if (previousSlot >= 0 && previousSlot !== s) rowClass(previousSlot);
    rowClass(s);
    const thread = threads[s], instrument = INSTRUMENTS[thread.inst];
    elementById('ruleTitle').textContent = thread.long;
    const summary = elementById('ruleSub');
    summary.textContent = thread.role + '. ' + instrument.desc + ' ';
    if (instrument.src) summary.append(srcLink(instrument.src), ' ');
    const list = elementById('ruleList');
    list.textContent = '';
    ruleEls = [];
    // A thread with fixed settings shows them as a table instead of scored rules.
    if (thread.params) {
      summary.append(thread.why + ' ');
      (thread.src || []).forEach(key => summary.append(srcLink(key), ' '));
      const table = newElement('dl', 'params');
      for (const [name, value] of thread.params) table.append(newElement('dt', null, name), newElement('dd', null, value));
      const item = newElement('li');
      item.append(table);
      list.append(item);
      return;
    }
    summary.append('A rule gives a pattern a score between 0 and 100%. The fit is the weighted average of these scores.');
    for (const rule of rulesOf(thread, pass)) {
      const scoreText = newElement('span', 'rval', '–');
      const title = newElement('span', 'rname', rule.n);
      if (rule.two) title.append(newElement('span', 'tag', 'mix check'));
      const header = newElement('div', 'rhead');
      header.append(title, scoreText);
      const meterFill = newElement('span'), meter = newElement('div', 'rbar');
      meter.append(meterFill);
      const reason = newElement('p', 'rwhy', typeof rule.why === 'function' ? rule.why(genome) : rule.why);
      if (rule.src) reason.append(' ', srcLink(rule.src));
      const item = newElement('li', 'rule');
      item.style.setProperty('--col', THREAD_COLORS[s]);
      item.append(header, meter, reason);
      list.append(item);
      ruleEls.push({ v: scoreText, fill: meterFill });
    }
    const saved = lastParts[s];
    showRuleScores(saved && saved.pass === pass ? saved.parts : null);
  }
  // A source with no entry in the About tab gets a label with no link.
  function srcLink(key) {
    if (!elementById('s-' + key)) return newElement('span', 'rsrc', SRC[key] || key);
    const link = newElement('a', 'rsrc', SRC[key] || key);
    link.href = '#s-' + key;
    link.addEventListener('click', event => {
      event.preventDefault();
      selectTab(elementById('tab-about'));
      const entry = elementById('s-' + key);
      if (entry) entry.scrollIntoView({ block: 'center', behavior: reduced ? 'auto' : 'smooth' });
    });
    return link;
  }
  function showRuleScores(parts) {
    ruleEls.forEach((row, index) => {
      const score = parts ? parts[index] : null;
      const percent = score === null || score === undefined ? null : Math.round(score * 100);
      row.v.textContent = percent === null ? '–' : percent + '%';
      row.fill.style.width = (percent === null ? 0 : percent) + '%';
    });
  }

  // ---------- Facts, form note, chords ----------
  function renderFacts() {
    const d = elementById('songFacts'); d.textContent = '';
    [
      ['Genre', genome.genre + (genome.subgenre ? ' · ' + genome.subgenre : '')], ['Mood', genome.moodName], ['Tempo', genome.bpm + ' BPM'], ['Key', genome.keyName],
      ['Beat', DRUM_LABEL[genome.drumMode]], ['Shape', FORMS[genome.form].name], ['Swing', genome.swing ? Math.round(50 + genome.swing * 50) + '% (MPC)' : 'none'], ['Song', '#' + seed]
    ].forEach(([k, v]) => { const c = newElement('div'), dd = newElement('dd', null, v); dd.title = v; c.append(newElement('dt', null, k), dd); d.append(c); });
    const c = newElement('div'), v = newElement('dd'); v.id = 'songLevel';
    c.title = 'Auto Gain: during the drops, the song level goes up or down toward one loudness target (-8.4 LUFS). Thus all songs have the same loudness.';
    c.append(newElement('dt', null, 'Auto Gain'), v); d.append(c); showSongLevel();
  }
  function renderFormNote() {
    const F = FORMS[genome.form], formNote = elementById('formNote'); formNote.textContent = F.name + '. ' + F.desc + ' ';
    if (F.src) formNote.append(srcLink(F.src));
    const hasSw = songPlan.some(pb => pb.swSection && !pb.hybrid);
    if (!hasSw) formNote.append(' This song shape has no beat switch');
    else if (!switchOn) formNote.append(' The beat switch is off');
    formNote.append('. Section lengths are fitted to a target of ' + Math.round(genome.targetSec) + ' s, in multiples of 4 bars ', srcLink('stroud'), ', with the breakdown and build near 20 s ', srcLink('turrell'), '. The hook develops as a ' + genome.phraseForm + ' ', srcLink('schoenberg'), '.');
    if (songPlan.some(pb => pb.keyShift)) formNote.append(' The final peak moves up ' + songPlan.find(pb => pb.keyShift).keyShift + ' semitones after one bar on the dominant of the new key ', srcLink('keychange'), '.');
    if (songPlan.some(pb => pb.counter)) formNote.append(' A counter-melody enters in a later peak ', srcLink('grewe'), '.');
    const sec = Math.round(planSeconds(songPlan, genome));
    elementById('arrangementSub').textContent = songPlan.length + ' bars · ' + Math.floor(sec / 60) + ':' + String(sec % 60).padStart(2, '0') + ' · click a bar to jump';
  }

  let chordRows = {};
  // One chord box: the bar number, the Roman numeral and the chord name.
  function chordBox(bar, numeral, name) {
    const box = newElement('div', 'pbox');
    box.append(newElement('span', 'bn', 'Bar ' + bar), newElement('span', 'rom', numeral), newElement('span', 'nm', name));
    return box;
  }
  function showHarmony(found) {
    elementById('scaleSub').textContent = 'All notes of this song are in ' + genome.keyName + '. The kick has the pitch ' + NOTE[genome.pc] + '.';
    const chips = elementById('scale');
    chips.textContent = '';
    genome.scale.forEach((interval, degree) => {
      chips.append(newElement('span', degree === 0 ? 'note-chip home' : 'note-chip', NOTE[(genome.pc + interval) % 12]));
    });
    const host = elementById('progs');
    host.textContent = '';
    chordRows = {};
    const loops = [
      ['A', 'Main loop (A), bars 1–4 of a phrase', found ? searchContext.pat[6] : HOME],
      ['A2', 'Answer (A′), bars 5–8: ends on the dominant', (variants && variants.PA2) || null],
      ['B', 'Breakdown loop (B)', (variants && variants.PB) || null]
    ];
    for (const [key, label, progression] of loops) {
      const head = newElement('div', 'prow-head');
      head.append(newElement('span', null, label), newElement('span', 'now-tag', 'Playing now'));
      const grid = newElement('div', 'prog'), boxes = [];
      for (let bar = 1; bar <= 4; bar++) {
        const chord = progression ? chordInfo(progression.roots[bar - 1], genome) : null;
        const box = chord ? chordBox(bar, chord.rom, chord.name) : chordBox(bar, '–', 'after the search');
        boxes.push(box);
        grid.append(box);
      }
      const row = newElement('div', 'prow');
      row.append(head, grid);
      host.append(row);
      chordRows[key] = { row, boxes };
    }
    elementById('progNote').textContent = found
      ? 'Grooves and peaks use an 8-bar phrase. Loop A comes first. The answer A′ follows: it repeats the first two chords, then goes to a pre-dominant and a dominant that lead to the home chord (Caplin 1998). Breakdowns and bridges use loop B. Loop B starts on a chord that is not the home chord and stops on a chord that pulls to it. The bass plays the chord root in each bar.'
      : 'No chords are set yet. The loom plays the home chord until it weaves the harmony thread.';
    markChordBox(0, 'A');
  }
  function markChordBox(barInLoop, loopKey) {
    Object.entries(chordRows).forEach(([key, entry]) => {
      const isLoop = key === loopKey;
      entry.row.classList.toggle('active', isLoop);
      entry.boxes.forEach((box, index) => box.classList.toggle('now', isLoop && index === barInLoop));
    });
  }

  // ---------- Mix map ----------
  const MIXC = [], MIXL = [];
  (function buildMix() {
    const host = elementById('mix');
    host.append(newElement('span'), ...BANDS.map(band => newElement('span', 'mh', band)));
    for (let s = 0; s < THREAD_COUNT; s++) {
      const label = newElement('span', 'ml', '');
      host.append(label);
      MIXL.push(label);
      MIXC[s] = BANDS.map(() => {
        const cell = newElement('span', 'mc'), level = newElement('b');
        cell.style.setProperty('--col', THREAD_COLORS[s]);
        cell.append(level);
        host.append(cell);
        return level;
      });
    }
  })();
  // Average band energy of a thread, after enough measured frames.
  function measuredBands(s) {
    if (!(bandFrames[s] >= 12)) return null;
    return bandSums[s].map(sum => sum / bandFrames[s]);
  }
  const sumOf = values => values.reduce((total, x) => total + x, 0);
  // Band profiles for the mix check: measured where known, else the stored estimate scaled to the measured threads.
  function bandProfiles() {
    const stored = threads.map(thread => thread ? INSTRUMENTS[thread.inst].F0 : [0, 0, 0, 0, 0, 0]);
    const measured = stored.map((_, s) => measuredBands(s));
    const ratios = [];
    measured.forEach((bands, s) => {
      if (!bands) return;
      const heardTotal = sumOf(bands), storedTotal = sumOf(stored[s]);
      if (heardTotal > 0 && storedTotal > 0) ratios.push(heardTotal / storedTotal);
    });
    const scale = ratios.length ? sumOf(ratios) / ratios.length : 1;
    return measured.map((bands, s) => bands || stored[s].map(x => x * scale));
  }
  function showMixMap() {
    let heardCount = 0;
    const presentCount = threads.filter(Boolean).length;
    MIXC.forEach((cells, s) => {
      const bands = measuredBands(s);
      if (bands) heardCount++;
      const peak = bands ? Math.max(...bands) || 1 : 1;
      cells.forEach((cell, band) => { cell.style.opacity = bands ? Math.pow(bands[band] / peak, 0.6).toFixed(2) : 0; });
    });
    elementById('mixSub').textContent = 'The energy of each thread in six frequency bands, measured live on the channel of the thread. Threads measured: ' + heardCount + ' of ' + presentCount + '. For a thread that is not measured yet, the mix check uses a stored estimate for its instrument.';
  }

  // ---------- Canvas helpers ----------
  // Matches the canvas buffer to its CSS size at the device pixel ratio (at most 3) and returns the 2D context in CSS pixels.
  function sizeCanvas(canvas) {
    const width = canvas.clientWidth, height = canvas.clientHeight;
    const ratio = Math.min(3, window.devicePixelRatio || 1);
    const bufferWidth = Math.round(width * ratio), bufferHeight = Math.round(height * ratio);
    if (canvas.width !== bufferWidth) canvas.width = bufferWidth;
    if (canvas.height !== bufferHeight) canvas.height = bufferHeight;
    const g = canvas.getContext('2d');
    g.setTransform(ratio, 0, 0, ratio, 0, 0);
    return { c: g, w: width, h: height };
  }
  const FONT = (s, wt) => (wt || 600) + ' ' + s + 'px system-ui, -apple-system, Segoe UI, Roboto, sans-serif';
  const MONO = s => '500 ' + s + 'px ui-monospace, Consolas, monospace';
  function rgba(hex, a) {
    const n = parseInt(hex.slice(1), 16);
    return 'rgba(' + (n >> 16) + ',' + ((n >> 8) & 255) + ',' + (n & 255) + ',' + a + ')';
  }

  // ---------- Step sequencer ----------
  const fbuf = new Uint8Array(1024), spokes = new Float32Array(72);
  let sequencerBars = 4;
  const barCache = new Map();
  // Bars shown on the step sequencer: the current bar, or the 4-bar group that holds it.
  function sequencerGroup() {
    if (sequencerBars === 1 || !songPlan) return { first: 0, bars: [shownRenderedBar], at: 0 };
    const k = phase === 'play' && shownBar >= 0 ? shownBar : shownSearchBar, first = k - (k % 4), bars = [];
    for (let j = first; j < first + 4; j++) {
      if (j === k) { bars.push(shownRenderedBar); continue; }
      if (phase === 'play' && j < k && heardBars.has(j)) { bars.push(heardBars.get(j)); continue; }
      if (phase === 'play' && j >= songPlan.length) { bars.push(null); continue; }
      const key = phase + '|' + j + '|' + energy + '|' + switchOn;
      if (!barCache.has(key)) {
        if (barCache.size > 64) barCache.clear();
        barCache.set(key, phase === 'play'
          ? renderBar(searchContext.pat, variants, genome, songPlan[j], j, { energy, switchOn, stepSeconds: stepSeconds })
          : renderBar(searchContext.pat, null, genome, null, j, { energy, switchOn, bedOn: bedInSearch() }));
      }
      bars.push(barCache.get(key));
    }
    return { first, bars, at: k - first };
  }
  // Cell level of thread s at step i of a bar: o is the opacity from 0 to 1; pitch (0 to 1) places the dot of a melodic thread.
  function stepLevel(bar, s, i) {
    const silent = { o: 0 };
    if (i >= bar.gapFrom) return silent;
    const pitched = (steps, toPitch) => steps && steps[i] >= 0 ? { o: 1, pitch: toPitch(steps[i]) } : silent;
    switch (s) {
      case 5: return pitched(bar.bass, value => BSEM[value] / 12);
      case 6: return { o: bar.chordHit && bar.chordHit[i] ? 1 : 0 };
      case 7: return pitched(bar.lead, degree => degree / 9);
      case 8: return { o: bar.bed ? 1 : 0 };
      case 9: return pitched(bar.counter, midi => (midi - 41) / 38);
    }
    if (s === 1 && bar.amen) return { o: bar.amen[i] ? 0.35 + 0.13 * bar.amen[i] : 0 };
    const velocities = bar.v[s];
    return { o: velocities && velocities[i] ? 0.25 + 0.75 * velocities[i] : 0 };
  }
  function drawStepSequencer() {
    const cv = elementById('sequencer'), res = sizeCanvas(cv), c = res.c, w = res.w, h = res.h;
    c.clearRect(0, 0, w, h);
    if (!threads) return;
    const cx = w / 2, cy = h / 2, R = Math.min(w, h) / 2 - 4;
    const grp = sequencerGroup(), nb = grp.bars.length, steps = 16 * nb;
    const r0 = R * 0.32, rOut = R * 0.82, rw = (rOut - r0) / THREAD_COUNT, a0 = -Math.PI / 2, seg = Math.PI * 2 / steps, gapA = 0.035 / nb;
    const liveNow = audioContext && playing;

    // Spectrum spokes around the rim. The circle is mirrored: spoke k and spoke count-1-k show one band.
    if (liveNow) audio.N.masterAnalyser.getByteFrequencyData(fbuf);
    const nyquist = (audioContext ? audioContext.sampleRate : 44100) / 2, spokeCount = spokes.length, halfCount = spokeCount / 2;
    const binOf = hz => hz / nyquist * fbuf.length;
    const spokeWidth = Math.max(1.5, 0.45 * (2 * Math.PI * rOut / spokeCount));
    c.lineCap = 'round';
    spokes.forEach((smoothed, index) => {
      const band = index < halfCount ? index : spokeCount - 1 - index;
      let target;
      if (liveNow) {
        // Log-spaced bands from 32 Hz to 16 kHz; a spoke shows the peak bin of its band.
        const lowBin = Math.floor(binOf(32 * Math.pow(500, band / halfCount)));
        const highBin = Math.min(fbuf.length, Math.max(lowBin + 1, Math.ceil(binOf(32 * Math.pow(500, (band + 1) / halfCount)))));
        let peak = 0;
        for (let bin = lowBin; bin < highBin; bin++) if (fbuf[bin] > peak) peak = fbuf[bin];
        target = Math.pow(peak / 255, 1.6);
      } else {
        target = 0.06 + 0.04 * Math.sin(0.7 * index + performance.now() / 900);
      }
      const value = smoothed + (target - smoothed) * (liveNow ? 0.5 : 0.08);
      spokes[index] = value;
      const angle = a0 + 2 * Math.PI * (index + 0.5) / spokeCount, length = 3 + value * (R - rOut - 10);
      const dx = Math.cos(angle), dy = Math.sin(angle);
      const startX = cx + dx * (rOut + 7), startY = cy + dy * (rOut + 7);
      c.lineWidth = spokeWidth;
      c.strokeStyle = rgba(THREAD_COLORS[Math.min(8, Math.floor(9 * band / halfCount))], liveNow ? 0.85 : 0.35);
      c.beginPath(); c.moveTo(startX, startY); c.lineTo(startX + dx * length, startY + dy * length); c.stroke();
    });

    // Rings: kick inside, counter-melody outside.
    const ph = shownStep < 0 ? -1 : grp.at * 16 + shownStep;
    for (let s = 0; s < THREAD_COUNT; s++) {
      const randomInt = r0 + s * rw + 1.5, ro = r0 + (s + 1) * rw - 1.5, mid = (randomInt + ro) / 2, col = THREAD_COLORS[s];
      const present = !!threads[s], audible = slotGains()[s] > 0, offInPlan = ROWS[s].off;
      if (s === 8) {
        c.lineWidth = ro - randomInt;
        c.strokeStyle = 'rgba(255,255,255,0.045)';
        c.beginPath(); c.arc(cx, cy, mid, 0, Math.PI * 2); c.stroke();
        if (present && shownRenderedBar.bed && audible) {
          const beatPhase = liveNow ? Math.max(0, Math.min(1, (audioContext.currentTime - beatT) / (stepSeconds * 4))) : 1;
          const pump = 1 - (genome.bed.pumpDepth || 0) * Math.exp(-beatPhase * 6);
          c.lineWidth = Math.max(1.5, (ro - randomInt) * (0.35 + 0.65 * pump));
          c.strokeStyle = rgba(col, 0.35 + 0.5 * pump);
          c.beginPath(); c.arc(cx, cy, mid, 0, Math.PI * 2); c.stroke();
        }
        continue;
      }
      for (let i = 0; i < steps; i++) {
        const sa = a0 + i * seg + gapA, ea = a0 + (i + 1) * seg - gapA, Lb = grp.bars[i >> 4];
        c.beginPath(); c.arc(cx, cy, ro, sa, ea); c.arc(cx, cy, randomInt, ea, sa, true); c.closePath();
        c.fillStyle = i % 16 === 0 && nb > 1 ? 'rgba(255,255,255,0.11)' : i % 4 === 0 ? 'rgba(255,255,255,0.07)' : 'rgba(255,255,255,0.04)';
        c.fill();
        if (!present || !Lb) continue;
        const lv = stepLevel(Lb, s, i & 15);
        if (lv.o > 0) {
          const hot = i === ph;
          c.fillStyle = rgba(col, (audible && !offInPlan ? 1 : 0.25) * (hot ? 1 : 0.25 + 0.6 * lv.o));
          if (lv.pitch != null) {
            c.fill();
            const pr = randomInt + (ro - randomInt) * (0.2 + 0.6 * lv.pitch), pa = (sa + ea) / 2;
            c.fillStyle = hot ? '#ffffff' : rgba('#0b0d12', 0.75);
            c.beginPath(); c.arc(cx + Math.cos(pa) * pr, cy + Math.sin(pa) * pr, Math.max(1.2, Math.min(rw * 0.13, (ro * seg) * 0.3)), 0, Math.PI * 2); c.fill();
          } else c.fill();
        }
      }
    }

    // Playhead wedge.
    if (ph >= 0 && liveNow) {
      const sa = a0 + ph * seg, ea = sa + seg;
      c.beginPath(); c.moveTo(cx, cy); c.arc(cx, cy, rOut + 4, sa, ea); c.closePath();
      c.fillStyle = 'rgba(255,255,255,0.06)'; c.fill();
      c.lineWidth = 1.5; c.strokeStyle = 'rgba(255,255,255,0.65)';
      c.beginPath(); c.moveTo(cx + Math.cos(sa) * r0, cy + Math.sin(sa) * r0); c.lineTo(cx + Math.cos(sa) * (rOut + 4), cy + Math.sin(sa) * (rOut + 4)); c.stroke();
    }

    // Dividers on the bar lines (4-bar view) or the beat lines (1-bar view), across all rings.
    c.lineWidth = 1; c.strokeStyle = 'rgba(255,255,255,0.22)';
    for (let quarter = 0; quarter < 4; quarter++) {
      const angle = a0 + quarter * (steps / 4) * seg, dx = Math.cos(angle), dy = Math.sin(angle);
      c.beginPath(); c.moveTo(cx + dx * (r0 - 2), cy + dy * (r0 - 2)); c.lineTo(cx + dx * (rOut + 2), cy + dy * (rOut + 2)); c.stroke();
    }

    // Hub.
    c.fillStyle = '#12151d'; c.beginPath(); c.arc(cx, cy, r0 - R * 0.08, 0, Math.PI * 2); c.fill();
    const pills = layoutSequencerQuarterLabels(c, { cx, cy, R, r0, a0, seg, steps, nb, grp, ph });
    // Half width that a centered line between yTop and yBottom can use without meeting a pill or the hub edge.
    const freeHalfWidth = (yTop, yBottom) => {
      let half = Math.sqrt(Math.max(0, (r0 - R * 0.1) ** 2 - Math.max(Math.abs(yTop - cy), Math.abs(yBottom - cy)) ** 2));
      for (const p of pills) if (p.y + p.halfHeight > yTop && p.y - p.halfHeight < yBottom) half = Math.min(half, Math.abs(p.x - cx) - p.halfWidth - 4);
      return Math.max(0, half);
    };
    const hubLine = (text, y, px) => { if (text) c.fillText(fitText(c, text, 2 * freeHalfWidth(y - px * 0.6, y + px * 0.6)), cx, y); };
    const headPx = Math.max(11, R * 0.058), linePx = Math.max(9, R * 0.04);
    const pb = phase === 'play' && shownBar >= 0 ? songPlan[shownBar] : null;
    const head = pb ? pb.n : phase === 'search' && threads[stages[Math.min(stageIndex, stages.length - 1)].s] ? threads[stages[Math.min(stageIndex, stages.length - 1)].s].name : '';
    c.textAlign = 'center'; c.textBaseline = 'middle';
    c.fillStyle = '#e6e8ee'; c.font = FONT(headPx, 700);
    // Lines in order of importance; only the lines that fit in the band between the upper and lower pills are drawn.
    const wanted = [pb ? 'bar ' + (shownBar + 1) + ' of ' + songPlan.length : (phase === 'search' ? 'weaving' : ''), pb ? 'phrase bar ' + (pb.phrase + 1) + ' of 8' : '', genome.bpm + ' BPM'].filter(Boolean);
    const bandHeight = 2 * Math.min(r0 - R * 0.1, ...pills.map(p => Math.abs(p.y - cy) - p.halfHeight - 2));
    const lineStep = linePx * 1.3, lineCount = Math.max(0, Math.min(wanted.length, Math.floor((bandHeight - headPx * 1.3) / lineStep)));
    const lines = wanted.slice(0, lineCount), top = cy - (headPx * 1.3 + lines.length * lineStep) / 2;
    if (bandHeight >= headPx * 1.2) hubLine(head, top + headPx * 0.65, headPx);
    c.fillStyle = '#8d95a8'; c.font = MONO(linePx);
    lines.forEach((text, i) => hubLine(text, top + headPx * 1.3 + (i + 0.5) * lineStep, linePx));
    drawSequencerQuarterLabels(c, pills);
  }
  // Bar numbers of the song (4-bar view) or beat numbers (1-bar view): one pill in the middle of each quarter,
  // inside the inner ring. Returns the pill boxes; the quarter with the playhead is marked current.
  function layoutSequencerQuarterLabels(c, g) {
    const fontPx = Math.max(10, g.R * 0.04), padX = fontPx * 0.45, height = fontPx * 1.5, gap = 3, pills = [];
    c.font = MONO(fontPx);
    const current = g.ph >= 0 ? Math.floor(g.ph / (g.steps / 4)) : -1;
    for (let quarter = 0; quarter < 4; quarter++) {
      const songBar = phase === 'play' ? g.grp.first + quarter : quarter;
      if (g.nb > 1 && phase === 'play' && songBar >= songPlan.length) continue;
      const text = g.nb > 1 ? 'bar ' + (songBar + 1) : 'beat ' + (quarter + 1);
      const halfWidth = c.measureText(text).width / 2 + padX, halfHeight = height / 2;
      const angle = g.a0 + (quarter + 0.5) * (g.steps / 4) * g.seg, dx = Math.cos(angle), dy = Math.sin(angle);
      // Largest radius at which the far corner of the pill stays inside the inner ring.
      let radius = g.r0 - gap;
      while (radius > 0 && Math.hypot(Math.abs(dx) * radius + halfWidth, Math.abs(dy) * radius + halfHeight) > g.r0 - gap) radius -= 0.5;
      pills.push({ text, fontPx, x: g.cx + dx * radius, y: g.cy + dy * radius, halfWidth, halfHeight, isCurrent: quarter === current });
    }
    return pills;
  }
  function drawSequencerQuarterLabels(c, pills) {
    c.textAlign = 'center'; c.textBaseline = 'middle';
    for (const p of pills) {
      c.beginPath(); c.roundRect(p.x - p.halfWidth, p.y - p.halfHeight, 2 * p.halfWidth, 2 * p.halfHeight, p.halfHeight);
      c.fillStyle = p.isCurrent ? '#2a3040' : '#171b25'; c.fill();
      c.lineWidth = 1; c.strokeStyle = p.isCurrent ? 'rgba(255,181,71,0.9)' : 'rgba(255,255,255,0.12)'; c.stroke();
      c.font = MONO(p.fontPx); c.fillStyle = p.isCurrent ? '#ffffff' : '#9aa2b4';
      c.fillText(p.text, p.x, p.y + 0.5);
    }
  }
  function fitText(c, text, width) {
    if (c.measureText(text).width <= width) return text;
    let t = text; while (t.length > 3 && c.measureText(t + '…').width > width) t = t.slice(0, -1);
    return t + '…';
  }
  function sequencerLabel() {
    const pb = phase === 'play' && shownBar >= 0 ? songPlan[shownBar] : null;
    const playingNow = threads.filter((thread, s) => thread && (!pb || pb.on[s] || (s === 8 && shownRenderedBar.bed) || (s === 9 && pb.counter))).map(thread => thread.name);
    elementById('sequencer').setAttribute('aria-label', 'Step sequencer, ' + sequencerBars + (sequencerBars === 1 ? ' bar' : ' bars') + ' around the circle. ' + (pb ? pb.n + ', bar ' + (shownBar + 1) + ' of ' + songPlan.length + '. ' : '') + 'Threads in this bar: ' + playingNow.join(', ') + '.');
  }

  // A second play button stays at the bottom of a narrow screen while the transport is out of view.
  (function playDock() {
    const dock = elementById('playDock'), transport = document.querySelector('.transport');
    dock.addEventListener('click', () => elementById('play').click());
    if (!('IntersectionObserver' in window)) return;
    new IntersectionObserver(([e]) => { dock.hidden = e.isIntersecting; }).observe(transport);
  })();

  // A double tap on a touch screen does what a double-click does on a fader.
  document.querySelectorAll('input[type=range]').forEach(k => {
    let lastTap = 0;
    k.addEventListener('pointerup', e => {
      if (e.pointerType !== 'touch') return;
      if (e.timeStamp - lastTap < 350) { k.dispatchEvent(new MouseEvent('dblclick', { bubbles: true })); lastTap = 0; }
      else lastTap = e.timeStamp;
    });
  });

  // An (i) box: hover, keyboard focus or a click shows the help text; a click outside or Escape hides it.
  // The popup opens in the top layer where the browser supports popover, so no panel covers it.
  const infoBoxes = [];
  function attachInfo(box) {
    const b = box.querySelector('button'), pop = box.querySelector('.info-pop');
    const hasPopover = typeof pop.showPopover === 'function';
    if (hasPopover) pop.setAttribute('popover', 'manual');
    const isShown = () => hasPopover ? pop.matches(':popover-open') : box.classList.contains('is-shown');
    let hideTimer = 0;
    const show = () => {
      clearTimeout(hideTimer);
      infoBoxes.forEach(o => { if (o.box !== box) o.close(); });
      // A popup without links lets the pointer pass through, so it never blocks the control under it.
      pop.style.pointerEvents = pop.querySelector('a, button, input') ? 'auto' : 'none';
      if (!isShown()) { if (hasPopover) pop.showPopover(); else box.classList.add('is-shown'); }
      fitPop(); b.setAttribute('aria-expanded', 'true');
    };
    const hideNow = () => {
      clearTimeout(hideTimer);
      if (isShown()) { if (hasPopover) pop.hidePopover(); else box.classList.remove('is-shown'); }
      b.setAttribute('aria-expanded', 'false');
    };
    const hide = () => { if (!box.classList.contains('is-open')) hideNow(); };
    const setOpen = on => { box.classList.toggle('is-open', on); if (on) show(); else hideNow(); };
    infoBoxes.push({ box, close: () => { box.classList.remove('is-open'); hideNow(); } });
    // Places the popup in screen coordinates: to the right of the button, so it does not cover the
    // controls below it; below or above the button when there is no room at the side.
    const fitPop = () => {
      const margin = 8, gap = 8, br = b.getBoundingClientRect(), W = window.innerWidth, H = window.innerHeight;
      pop.style.position = 'fixed'; pop.style.right = 'auto';
      const r = pop.getBoundingClientRect();
      let left, top;
      if (br.right + gap + r.width <= W - margin) {
        left = br.right + gap; top = Math.min(br.top - 6, H - margin - r.height);
      } else {
        left = Math.min(br.left, W - margin - r.width);
        const below = br.bottom + gap, above = br.top - gap - r.height;
        top = below + r.height <= H - margin || above < margin ? below : above;
      }
      pop.style.left = Math.max(margin, left) + 'px'; pop.style.top = Math.max(margin, top) + 'px';
    };
    b.addEventListener('click', e => { e.preventDefault(); e.stopPropagation(); setOpen(!box.classList.contains('is-open')); });
    box.addEventListener('mouseenter', () => { if (matchMedia('(hover: hover)').matches) show(); });
    box.addEventListener('mouseleave', () => { hideTimer = setTimeout(hide, 150); });
    b.addEventListener('focus', () => { if (b.matches(':focus-visible')) show(); });
    b.addEventListener('blur', hide);
    window.addEventListener('scroll', () => { if (isShown()) fitPop(); }, true);
    window.addEventListener('resize', () => { if (isShown()) fitPop(); });
    document.addEventListener('pointerdown', e => { if (!box.contains(e.target)) setOpen(false); });
    document.addEventListener('keydown', e => { if (e.key === 'Escape') { setOpen(false); if (box.contains(document.activeElement)) b.blur(); } });
  }
  // Help texts with data-info move into an (i) box in the heading that the attribute names.
  (function helpInfoButtons() {
    const groups = {};
    document.querySelectorAll('[data-info]').forEach(p => { (groups[p.dataset.info] = groups[p.dataset.info] || []).push(p); });
    Object.keys(groups).forEach(id => {
      const head = elementById(id);
      if (!head) return;
      const box = newElement('span', 'info info-inline'), b = newElement('button', 'info-btn', 'i'), pop = newElement('span', 'note info-pop');
      b.type = 'button'; pop.id = id + 'Info'; pop.setAttribute('role', 'tooltip');
      b.setAttribute('aria-label', 'About ' + (head.firstChild && head.firstChild.textContent || head.textContent).trim());
      b.setAttribute('aria-expanded', 'false'); b.setAttribute('aria-controls', pop.id);
      groups[id].forEach(p => { p.classList.remove('note'); p.classList.add('info-part'); pop.append(p); });
      box.append(b, pop);
      const out = head.querySelector('output');
      if (out) head.insertBefore(box, out); else head.append(box);
      head.classList.add('has-info');
      attachInfo(box);
    });
  })();

  (function sequencerSpanButton() {
    const buttons = elementById('sequencerSpan').querySelectorAll('button');
    const label = () => buttons.forEach(b => b.setAttribute('aria-pressed', String(Number(b.dataset.bars) === sequencerBars)));
    buttons.forEach(b => b.addEventListener('click', () => { sequencerBars = Number(b.dataset.bars); label(); sequencerLabel(); }));
    label();
  })();

  // ---------- Search chart ----------
  // Splits the search history into runs of entries with the same thread and pass.
  function searchRuns() {
    const runs = [];
    searchHistory.forEach((entry, index) => {
      const current = runs[runs.length - 1];
      if (current && current.slot === entry.s && current.pass === entry.pass) current.last = index;
      else runs.push({ slot: entry.s, pass: entry.pass, first: index, last: index });
    });
    return runs;
  }
  function drawSearchChart() {
    const canvas = elementById('chart');
    if (!canvas.offsetParent) return;
    const { c: g, w: width, h: height } = sizeCanvas(canvas);
    g.clearRect(0, 0, width, height);
    const pad = { left: 30, right: 6, top: 30, bottom: 20 };
    const plotWidth = width - pad.left - pad.right, plotHeight = height - pad.top - pad.bottom;
    const columns = Math.max(48, searchHistory.length + 2), columnWidth = plotWidth / columns;
    const xAt = index => pad.left + (index + 0.5) * columnWidth;
    const yAt = score => pad.top + plotHeight * (1 - score);
    g.lineWidth = 1;
    g.font = MONO(10);
    g.textAlign = 'right';
    g.textBaseline = 'middle';
    for (const score of [0, 0.5, 1]) {
      const yLine = yAt(score);
      g.strokeStyle = '#252b3a';
      g.beginPath(); g.moveTo(pad.left, yLine + 0.5); g.lineTo(width - pad.right, yLine + 0.5); g.stroke();
      g.fillStyle = '#5b6377';
      g.fillText(Math.round(score * 100) + '%', pad.left - 5, yLine);
    }
    if (searchHistory.length === 0) {
      g.font = FONT(12); g.textAlign = 'center'; g.fillStyle = '#8d95a8';
      g.fillText('The dots appear when the search starts.', pad.left + plotWidth / 2, pad.top + plotHeight / 2);
      return;
    }
    let mixCheckStart = -1, labelCount = 0;
    for (const run of searchRuns()) {
      const color = THREAD_COLORS[run.slot];
      // Every tried candidate is a dot, spread across 70% of the column.
      g.fillStyle = rgba(color, 0.45);
      for (let index = run.first; index <= run.last; index++) {
        const candidates = searchHistory[index].candidateScores, spread = Math.max(1, candidates.length - 1);
        candidates.forEach((score, j) => {
          g.beginPath();
          g.arc(xAt(index) + (j / spread - 0.5) * 0.7 * columnWidth, yAt(score), 1.4, 0, 6.283);
          g.fill();
        });
      }
      // The best score so far is a line.
      g.lineJoin = 'round'; g.lineWidth = 2; g.strokeStyle = color;
      g.beginPath();
      g.moveTo(xAt(run.first), yAt(searchHistory[run.first].best));
      for (let index = run.first + 1; index <= run.last; index++) g.lineTo(xAt(index), yAt(searchHistory[index].best));
      g.stroke();
      if (run.pass !== 1) {
        if (mixCheckStart < 0) mixCheckStart = run.first;
        continue;
      }
      g.font = FONT(10); g.fillStyle = color; g.textBaseline = 'top'; g.textAlign = 'center';
      const labelX = Math.min(width - pad.right - 14, (xAt(run.first) + xAt(run.last)) / 2);
      g.fillText(threads[run.slot].name, Math.max(pad.left + 14, labelX), 3 + 12 * (labelCount % 2));
      labelCount++;
    }
    if (mixCheckStart < 0) return;
    const divider = xAt(mixCheckStart) - columnWidth / 2;
    g.setLineDash([3, 3]);
    g.strokeStyle = '#5b6377';
    g.beginPath(); g.moveTo(divider, pad.top - 4); g.lineTo(divider, height - pad.bottom); g.stroke();
    g.setLineDash([]);
    g.textAlign = 'left'; g.textBaseline = 'top'; g.font = FONT(10); g.fillStyle = '#e6e8ee';
    g.fillText('Mix check', Math.min(divider + 4, width - pad.right - 50), height - pad.bottom + 4);
  }

  // ---------- Arrangement: one labeled row per thread, one column per bar ----------
  const ARRANGEMENT = { R: 6, T: 34, B: 14, LEVEL: 52 };
  // Width of the name column of the arrangement: the widest row name, set again on each draw.
  let arrangementLeft = 92;
  const ARRANGEMENT_NAME_PAD_PX = 16, ARRANGEMENT_LEFT_MIN_PX = 48, ARRANGEMENT_LEFT_MAX_PX = 140;
  // Estimated share of each thread in the overall level, for the planned level curve.
  const LEVEL_WEIGHT = [1.0, 0.6, 0.35, 0.35, 0.35, 0.9, 0.7, 0.7, 0.5, 0.4];
  const LEVEL_FLOOR_DB = -36;
  let barPower = [], barFrames = [];
  // Planned level of one bar from 0 to 1: the parts that play, the music filters, fades and the drop lift.
  function plannedLevel(pb) {
    let sum = 0;
    for (let s = 0; s < THREAD_COUNT; s++) if (threads[s] && threadOn(pb, s)) {
      let w = LEVEL_WEIGHT[s];
      if (s >= 5) { const lp = (pb.lp[0] + pb.lp[1]) / 2; w *= 0.35 + 0.65 * Math.min(1, Math.log2(lp / 250) / Math.log2(18000 / 250)); }
      if (s === 7 && pb.hook === 'sparse') w *= 0.5;
      sum += w;
    }
    const hp = (pb.hp[0] + pb.hp[1]) / 2, fade = pb.fade ? (pb.fade[0] + pb.fade[1]) / 2 : 1;
    if (hp > 100) sum *= 0.85;
    return sum * fade * pb.lift * (pb.gapFrom / 16);
  }
  function drawLevel(c, w, y0, hgt, cw) {
    const L = arrangementLeft, { R } = ARRANGEMENT, n = songPlan.length, lv = songPlan.map(plannedLevel), mx = Math.max.apply(null, lv) || 1;
    c.fillStyle = 'rgba(255,255,255,0.03)'; c.fillRect(L, y0, w - L - R, hgt);
    c.textAlign = 'right'; c.textBaseline = 'middle'; c.font = FONT(10.5); c.fillStyle = '#c3c8d4';
    c.fillText('Level', L - 8, y0 + hgt * 0.35);
    c.font = MONO(9); c.fillStyle = '#5b6377'; c.fillText('0 dB', L - 8, y0 + 6); c.fillText(LEVEL_FLOOR_DB + ' dB', L - 8, y0 + hgt - 6);
    // Planned level: a filled step curve.
    c.beginPath(); c.moveTo(L, y0 + hgt);
    lv.forEach((level, bar) => { const y = y0 + hgt - (hgt - 4) * level / mx; c.lineTo(L + bar * cw, y); c.lineTo(L + (bar + 1) * cw, y); });
    c.lineTo(L + n * cw, y0 + hgt); c.closePath();
    const gr = c.createLinearGradient(0, y0, 0, y0 + hgt); gr.addColorStop(0, 'rgba(63,224,197,0.55)'); gr.addColorStop(1, 'rgba(63,224,197,0.08)');
    c.fillStyle = gr; c.fill();
    // Measured level: RMS of the master output in dBFS, for the bars that have played.
    c.strokeStyle = '#ffffff'; c.lineWidth = 1.6; c.lineJoin = 'round'; c.beginPath();
    let pen = false;
    for (let b = 0; b < n; b++) {
      if (!barFrames[b]) { pen = false; continue; }
      const db = 10 * Math.log10(barPower[b] / barFrames[b] + 1e-12), t = Math.max(0, Math.min(1, 1 - db / LEVEL_FLOOR_DB));
      const x = L + (b + 0.5) * cw, y = y0 + hgt - (hgt - 4) * t;
      if (pen) c.lineTo(x, y); else c.moveTo(x, y);
      pen = true;
    }
    c.stroke();
  }
  const variantOn = pb => pb.half || (pb.sw && switchOn) || (pb.hybrid && pb.i % 4 >= 2);
  function threadOn(pb, s) {
    if (s === 8) return !!(pb.bed && threads[8]);
    if (s === 9) return !!(pb.counter && threads[9]);
    return pb.on[s] || (s === 1 && pb.build && pb.len - pb.i <= 4);
  }
  // First and last bar index of each section of the plan.
  function planSections() {
    const sections = [];
    songPlan.forEach((bar, index) => {
      const current = sections[sections.length - 1];
      if (current && current.si === bar.si) current.last = index;
      else sections.push({ si: bar.si, first: index, last: index });
    });
    return sections;
  }
  const arrangementRowName = s => threads[s] ? threads[s].name : (ABSENT_LABEL[s] || ['–'])[0];
  function drawArrangement() {
    const { c: g, w: width, h: height } = sizeCanvas(elementById('arrangement'));
    g.clearRect(0, 0, width, height);
    if (!songPlan) return;
    g.font = FONT(10.5);
    const nameWidth = Math.max(g.measureText('Level').width, ...Array.from({ length: THREAD_COUNT }, (_, s) => g.measureText(arrangementRowName(s)).width));
    g.font = MONO(9);
    const unitWidth = g.measureText(LEVEL_FLOOR_DB + ' dB').width;
    arrangementLeft = Math.round(Math.min(ARRANGEMENT_LEFT_MAX_PX, Math.max(ARRANGEMENT_LEFT_MIN_PX, Math.max(nameWidth, unitWidth) + ARRANGEMENT_NAME_PAD_PX)));
    const left = arrangementLeft, headerBottom = ARRANGEMENT.T, barCount = songPlan.length;
    const barWidth = (width - left - ARRANGEMENT.R) / barCount;
    const rowsTop = headerBottom + ARRANGEMENT.LEVEL + 6, rowHeight = (height - rowsTop - ARRANGEMENT.B) / THREAD_COUNT;
    // Section headers: an alternating band, the section name and its first bar number.
    g.textAlign = 'left'; g.textBaseline = 'top';
    planSections().forEach((section, order) => {
      const start = left + section.first * barWidth, span = (section.last + 1 - section.first) * barWidth;
      const hasVariant = songPlan.slice(section.first, section.last + 1).some(variantOn);
      g.fillStyle = order % 2 === 1 ? 'rgba(255,255,255,0.03)' : 'rgba(255,255,255,0.06)';
      g.fillRect(start, 2, span - 1, headerBottom - 8);
      g.font = FONT(10.5);
      g.fillStyle = hasVariant ? '#ff6f91' : '#c3c8d4';
      const name = fitText(g, songPlan[section.first].n, span - 8);
      if (name.length > 1) g.fillText(name, start + 4, 6);
      g.font = MONO(9);
      g.fillStyle = '#5b6377';
      g.fillText(String(section.first + 1), start + 4, headerBottom - 17);
    });
    drawLevel(g, width, headerBottom - 2, ARRANGEMENT.LEVEL, barWidth);
    // One row per thread. A bright cell is a bar in which the thread plays.
    const cellTop = top => top + 1.5, cellHeight = rowHeight - 3;
    for (let s = 0; s < THREAD_COUNT; s++) {
      const top = rowsTop + s * rowHeight, thread = threads[s], audible = slotGains()[s] > 0;
      // A thread that mute or solo silences is dimmed by the same factor as its ring on the step sequencer.
      const audibleShare = audible ? 1 : 0.25;
      g.font = FONT(10.5); g.textBaseline = 'middle'; g.textAlign = 'right';
      g.fillStyle = thread && audible ? THREAD_COLORS[s] : '#5b6377';
      g.fillText(fitText(g, arrangementRowName(s), left - 12), left - 8, top + rowHeight / 2);
      songPlan.forEach((bar, index) => {
        const inset = bar.first ? 1.5 : 0;
        const cellLeft = left + index * barWidth + inset, cellWidth = Math.max(1, barWidth - inset - 0.6);
        if (!thread || !threadOn(bar, s)) {
          g.fillStyle = 'rgba(255,255,255,0.035)';
          g.fillRect(cellLeft, cellTop(top), cellWidth, cellHeight);
          return;
        }
        const fadeLevel = bar.fade ? (bar.fade[0] + bar.fade[1]) / 2 : 1;
        const base = s === 7 && bar.hook === 'sparse' ? 0.45 : 0.9;
        g.fillStyle = rgba(THREAD_COLORS[s], audibleShare * (index === arrangementBar ? 1 : base * (0.35 + 0.65 * fadeLevel)));
        g.fillRect(cellLeft, cellTop(top), cellWidth, cellHeight);
        g.fillStyle = '#0b0d12';
        // A drum fill is a dark notch at the end of the bar: half height for a short fill, full height for a long one.
        if (bar.fill && s <= 1) g.fillRect(cellLeft + 0.72 * cellWidth, cellTop(top), 0.28 * cellWidth, bar.fill === 2 ? cellHeight : cellHeight / 2);
        // A gap before the next bar is dark from the gap step to the bar end.
        if (s < 8 && bar.gapFrom < 16) {
          const gapShare = bar.gapFrom / 16;
          g.fillRect(cellLeft + gapShare * cellWidth, cellTop(top), (1 - gapShare) * cellWidth, cellHeight);
        }
      });
    }
    g.fillStyle = '#ff6f91';
    songPlan.forEach((bar, index) => { if (variantOn(bar)) g.fillRect(left + index * barWidth, rowsTop - 4, barWidth - 0.6, 2.5); });
    if (arrangementBar < 0) return;
    const playX = left + (arrangementBar + 0.5) * barWidth;
    g.beginPath(); g.moveTo(playX, headerBottom - 6); g.lineTo(playX, height - 2);
    g.lineWidth = 1.5; g.strokeStyle = '#ffffff'; g.stroke();
  }

  function jumpTo(b) {
    cancelSongEnd();
    jumpTarget = b;
    if (phase === 'search') skipAll = true;
    else { scheduledBar = b - 1; if (render && playing) startRender(); }
    if (!playing) elementById('play').click();
  }
  elementById('arrangement').addEventListener('click', e => {
    if (!songPlan) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const rel = (e.clientX - rect.left - arrangementLeft) / (rect.width - arrangementLeft - ARRANGEMENT.R);
    if (rel < 0 || rel > 1) return;
    jumpTo(Math.max(0, Math.min(songPlan.length - 1, Math.floor(rel * songPlan.length))));
  });
  // Hover text: the full section name over the header, the full thread name over the name column.
  elementById('arrangement').addEventListener('mousemove', e => {
    const canvas = e.currentTarget;
    if (!songPlan) { canvas.title = ''; return; }
    const rect = canvas.getBoundingClientRect(), x = e.clientX - rect.left, y = e.clientY - rect.top;
    const rowsTop = ARRANGEMENT.T + ARRANGEMENT.LEVEL + 6, rowHeight = (rect.height - rowsTop - ARRANGEMENT.B) / THREAD_COUNT;
    let text = '';
    if (x < arrangementLeft) {
      const s = Math.floor((y - rowsTop) / rowHeight);
      if (s >= 0 && s < THREAD_COUNT) text = threads[s] ? threads[s].long : (ABSENT_LABEL[s] || ['', '', ''])[2];
    } else if (y < ARRANGEMENT.T) {
      const bar = Math.floor((x - arrangementLeft) / (rect.width - arrangementLeft - ARRANGEMENT.R) * songPlan.length);
      const section = planSections().find(sec => bar >= sec.first && bar <= sec.last);
      if (section) text = songPlan[section.first].n + ' · bars ' + (section.first + 1) + '–' + (section.last + 1);
    }
    if (canvas.title !== text) canvas.title = text;
  });
  elementById('arrangement').addEventListener('keydown', e => {
    if (!songPlan || phase !== 'play') return;
    const cur = Math.max(0, arrangementBar), si = songPlan[cur].si;
    if (e.key === 'ArrowRight') { const nx = songPlan.findIndex(pb => pb.si > si && pb.first); if (nx >= 0) { jumpTo(nx); e.preventDefault(); } }
    if (e.key === 'ArrowLeft') { let pv = -1; songPlan.forEach((pb, i) => { if (pb.first && pb.si < si) pv = i; }); if (pv >= 0) { jumpTo(pv); e.preventDefault(); } }
  });

  // ---------- Audio ----------
  // A silent WAV file (8 kHz, 8-bit mono, 4000 samples) as a base64 data URL.
  function silentWavUrl() {
    const sampleCount = 4000, header = 44;
    const file = new Uint8Array(header + sampleCount).fill(128, header);
    const view = new DataView(file.buffer);
    const putText = (offset, text) => [...text].forEach((ch, j) => { file[offset + j] = ch.charCodeAt(0); });
    putText(0, 'RIFF'); putText(8, 'WAVE'); putText(12, 'fmt '); putText(36, 'data');
    [[4, 36 + sampleCount], [16, 16], [24, 8000], [28, 8000], [40, sampleCount]].forEach(([offset, value]) => view.setUint32(offset, value, true));
    [[20, 1], [22, 1], [32, 1], [34, 8]].forEach(([offset, value]) => view.setUint16(offset, value, true));
    let binary = '';
    file.forEach(byte => { binary += String.fromCharCode(byte); });
    return 'data:audio/wav;base64,' + btoa(binary);
  }
  // In iOS silent mode, Web Audio stays quiet until a media element plays; a looped silent clip unlocks it.
  function unlockIosAudio() {
    try {
      const clip = new Audio(silentWavUrl());
      clip.setAttribute('playsinline', '');
      clip.loop = true;
      const playRequest = clip.play();
      if (playRequest && typeof playRequest.catch === 'function') playRequest.catch(() => {});
      unlockIosAudio.keep = clip;
    } catch (ignored) { /* no media element: nothing to unlock */ }
  }
  function initAudio() {
    const ContextClass = typeof AudioContext === 'function' ? AudioContext : window.webkitAudioContext;
    // Larger output buffers than the interactive default, so a busy audio thread does not drop blocks.
    const hint = isRenderAhead() ? 'playback' : OUTPUT_BUFFER_SECONDS;
    try { audioContext = new ContextClass({ latencyHint: hint }); } catch (optionError) { audioContext = new ContextClass(); }
    audio = createAudio(audioContext);
    audio.energy = energy; audio.grit = grit;
    music.setRun(genome); music.setTempo(stepSeconds); music.setSlotGains(slotGains());
  }
  function setTempo() { stepSeconds = 60 / genome.bpm / 4; if (audio) music.setTempo(stepSeconds); }

  // ---------- Search phase ----------
  const CHART_CANDIDATES = 48;
  // At most CHART_CANDIDATES scores, picked at equal spacing, for the search chart.
  function sampleCandidates(scores) {
    if (scores.length <= CHART_CANDIDATES) return scores.slice();
    const spacing = scores.length / CHART_CANDIDATES;
    return Array.from({ length: CHART_CANDIDATES }, (_, j) => scores[Math.floor(j * spacing)]);
  }
  function beginStage() {
    const stage = stages[stageIndex];
    searchContext.pass = stage.pass;
    const isMixCheck = stage.pass === 2;
    if (isMixCheck) {
      const profiles = bandProfiles();
      searchContext.bedF = threads[8] ? profiles[8] : null;
      searchContext.F = profiles.slice(0, 8);
    }
    const search = startSearch(searchedThreads[stage.s], searchContext, searchRandom);
    // The mix check starts from the locked pattern, so its first step runs at once.
    if (isMixCheck) stepSearch(search, searchContext, searchRandom);
    return search;
  }
  // A copy of the search state for the UI queue.
  function snapshotSearch(search) {
    const { slot, pass, score, parts, tried, done } = search;
    return { s: slot, pass, score, parts, tried, done, candidateScores: sampleCandidates(search.candidateScores) };
  }
  function deriveVariants() {
    variants = {
      PB: deriveB(searchContext.pat[6], genome),
      PA2: deriveAnswer(searchContext.pat[6], genome),
      half: deriveDrumVariant(genome, searchContext.pat, 'halftime', seed * 3 + 1),
      sw: deriveDrumVariant(genome, searchContext.pat, genome.switchMode, seed * 3 + 2)
    };
  }
  function startSongPhase() {
    deriveVariants();
    phase = 'play'; scheduledBar = jumpTarget >= 0 ? jumpTarget - 1 : -1; jumpTarget = -1;
    uiQueue.push({ t: 0, fn: () => { showHarmony(true); elementById('skip').hidden = true; elementById('skipall').hidden = true; } });
  }
  const bedInSearch = () => !!(genome.bed && searchContext.pat[5]);

  function scheduleBar(t0) {
    const bd = stepSeconds * 16;
    if (render) render.barStart(t0);
    if (pendingDjBars.length > 8) pendingDjBars = pendingDjBars.slice(-8);
    if (phase === 'search') {
      // Skip to Full Song: finish every stage that is left in this bar.
      if (skipAll) {
        const snaps = [];
        while (stageIndex < stages.length) {
          if (!activeSearch) activeSearch = beginStage();
          if (!activeSearch.done) polish(activeSearch, searchContext, searchRandom);
          searchContext.pat[activeSearch.slot] = activeSearch.pat; snaps.push(snapshotSearch(activeSearch)); activeSearch = null; stageIndex++;
        }
        skipAll = false; skip = false; startSongPhase();
        uiQueue.push({ t: t0, fn: () => snaps.forEach(showSearchStep) });
      } else {
        if (!activeSearch) { activeSearch = beginStage(); if (stageIndex > 0 && activeSearch.pass === 1 && !genome.isCalm) music.crash(t0, 0.08); }
        else if (skip) { activeSearch.candidateScores = []; polish(activeSearch, searchContext, searchRandom); skip = false; }
        else stepSearch(activeSearch, searchContext, searchRandom);
        searchContext.pat[activeSearch.slot] = activeSearch.pat;
        const sn = snapshotSearch(activeSearch);
        uiQueue.push({ t: t0, fn: () => showSearchStep(sn) });
        if (activeSearch.done) {
          if (activeSearch.slot === 6 && activeSearch.pass === 1) { variants = { PB: deriveB(searchContext.pat[6], genome), PA2: deriveAnswer(searchContext.pat[6], genome) }; uiQueue.push({ t: t0, fn: () => showHarmony(true) }); }
          activeSearch = null; stageIndex++;
          if (stageIndex >= stages.length) startSongPhase();
        }
        liveBar = renderBar(searchContext.pat, null, genome, null, barCounter, { energy, switchOn, bedOn: bedInSearch() });
        audio.djBar(t0, withLiveDj(null), bd, stepSeconds * 4); lastDjBarT = t0; pendingDjBars.push({ t: t0, pb: null });
        scheduleBed(t0, liveBar, barCounter, null, bd);
        const lv = liveBar, searchBar = barCounter; uiQueue.push({ t: t0, fn: () => { shownSearchBar = searchBar; showBar(lv, null, -1); } });
        return;
      }
    }

    { const k = scheduledBar; uiQueue.push({ t: t0, fn: () => levelSong(k) }); }
    scheduledBar++;
    if (scheduledBar >= songPlan.length && !autoMix) { endSongAt(t0); return; }
    if (scheduledBar >= songPlan.length || scheduledBar < 0) scheduledBar = 0;
    if (autoMix && scheduledBar === songPlan.length - 1) mixToNext(t0 + 12 * stepSeconds);
    const k = scheduledBar, pb = songPlan[k], N = audio.N;
    if (k === 0) counterPrev = null;
    liveBar = renderBar(searchContext.pat, variants, genome, pb, k, { energy, switchOn, counterPrev, stepSeconds: stepSeconds });
    counterPrev = liveBar.counterEnd;
    if (k === 0) music.resetSection(t0);
    music.setSpace(t0, liveBar.space);

    const ceiling = Math.min(genome.musicLPMax || 18000, 600 + 17400 * Math.pow(energy, 1.8));
    const lp0 = Math.max(250, Math.min(pb.lp[0], ceiling)), lp1 = Math.max(250, Math.min(pb.lp[1], ceiling));
    automateMusic(t0, (MN, at) => {
      MN.musicLowpass.frequency.cancelScheduledValues(at(t0)); MN.musicLowpass.frequency.setValueAtTime(lp0, at(t0));
      if (lp1 !== lp0) MN.musicLowpass.frequency.exponentialRampToValueAtTime(lp1, at(t0 + bd - 0.005));
      const [hpStart, hpEnd] = pb.hp;
      MN.drumHighpass.frequency.cancelScheduledValues(at(t0)); MN.drumHighpass.frequency.setValueAtTime(hpStart, at(t0));
      if (hpEnd !== hpStart) MN.drumHighpass.frequency.exponentialRampToValueAtTime(hpEnd, at(t0 + bd - 0.005));
      MN.hookLP.frequency.setValueAtTime(liveBar.leadLP ? 1500 : 20000, at(t0));
    });
    audio.djBar(t0, withLiveDj(pb.dj), bd, stepSeconds * 4); lastDjBarT = t0; pendingDjBars.push({ t: t0, pb });
    automateMusic(t0, (MN, at) => {
      const hs = MN.harmSweep.frequency;
      hs.cancelScheduledValues(at(t0));
      if (genome.padSweep) { hs.setValueAtTime(padSweepCutoff(genome.padSweep, k), at(t0)); hs.exponentialRampToValueAtTime(padSweepCutoff(genome.padSweep, k + 1), at(t0 + bd - 0.005)); }
      else hs.setValueAtTime(20000, at(t0));
    });
    if (pb.dj && pb.dj.swell) music.swell(t0, bd);
    // A reverse-cymbal swell fills the half-bar silence before the beat switch (Loopcloud, transition techniques).
    else if (liveBar.preSwitch) music.swell(t0 + bd / 2, bd / 2);
    if (liveBar.fade) {
      N.song.gain.cancelScheduledValues(t0); N.song.gain.setValueAtTime(Math.max(0.0001, liveBar.fade[0]), t0);
      N.song.gain.linearRampToValueAtTime(Math.max(0.0001, liveBar.fade[1]), t0 + bd); fadeActive = true;
    } else {
      if (fadeActive) { N.song.gain.cancelScheduledValues(t0); N.song.gain.setValueAtTime(1, t0); fadeActive = false; }
      N.song.gain.setTargetAtTime(liveBar.lift, t0, 0.4);
    }
    if (liveBar.noKick) music.releaseDuck(t0);
    scheduleBed(t0, liveBar, k, pb, bd);

    if (liveBar.entry === 'impact') { music.impact(t0); music.crash(t0, 0.22); }
    else if (liveBar.entry === 'crash') music.crash(t0, 0.12);
    else if (liveBar.entry === 'downlift') { music.downlift(t0, bd * 2); music.crash(t0, 0.1); }
    if (!genome.isCalm) {
      const left = pb.len - pb.i, bl = Math.min(4, pb.len);
      const riser = pb.recipe && pb.recipe.riser;
      if (pb.build && pb.first && (riser === 'noise' || riser === 'pitch' || riser === 'shepard')) {
        const lastGap = songPlan[k + pb.len - 1].gapFrom;
        music.buildRiser(t0, riser, bd * (pb.len - 1) + lastGap * stepSeconds);
      } else if (pb.build && !pb.recipe && left === bl) music.riser(t0, bd * bl - stepSeconds * 4);
      else if (pb.nextClimax && !pb.build) music.riser(t0, bd, 0.12);
    }
    const lv = liveBar; uiQueue.push({ t: t0, fn: () => showBar(lv, pb, k) });
  }

  function scheduleBed(t0, L, barIndex, pb, bd) {
    if (!genome.bed) return;
    const progression = L.prog || HOME, chord = L.bi;
    let notes = null;
    if (L.bed && L.prep) notes = dominantOfShift(genome, plannedKeyShift()).chord.map(m => m + genome.bed.octave);
    else if (L.bed) notes = bedVoicing(progression.roots[chord], progression.inv[chord], genome).map(m => m + (L.keyShift || 0));
    music.bedBar(t0, notes, bd, { bar: barIndex, section: pb });
  }

  const plannedKeyShift = () => { const pb = songPlan && songPlan.find(x => x.keyShift); return pb ? pb.keyShift : 0; };
  // Moves a MIDI note to the nearest note whose pitch class is in pcs (lower note on a tie).
  function snapToPitchClasses(m, pcs) {
    for (let d = 0; d <= 6; d++) for (const x of [m - d, m + d]) if (pcs.includes(((x % 12) + 12) % 12)) return x;
    return m;
  }

  // ---------- Step scheduler ----------
  // The step pattern played n steps later, with the last n steps wrapped to the start of the bar.
  const rotatedCache = new WeakMap();
  function rotatedSteps(arr, n) {
    let c = rotatedCache.get(arr);
    if (!c || c.n !== n) { c = { n, a: arr.map((_, i) => arr[(i - n + arr.length) % arr.length]) }; rotatedCache.set(arr, c); }
    return c.a;
  }
  function nextNote(arr, s, lim) { let k = 1; while (s + k < lim && arr[s + k] < 0) k++; return k; }
  function scheduleStep(s, t0) {
    if (mixCutT > 0 && t0 >= mixCutT - 0.001) return;
    if (songEndT > 0 && t0 >= songEndT - 0.001) return;
    if (s === 0) scheduleBar(t0);
    if (s === 12 && drumRollArmed) {
      drumRollArmed = false; applyDrumRoll(liveBar, genome); music.riser(t0, stepSeconds * 4, 0.18);
      const lv = liveBar; uiQueue.push({ t: t0, fn: () => { const fb = elementById('drumRollBtn'); fb.classList.remove('active'); fb.querySelector('.dj-label').textContent = 'Drum Roll'; showRenderedBar(lv); } });
    }
    const L = liveBar, t = t0 + (s % 2 ? genome.swing * stepSeconds : 0), v = L.v;
    const pbNow = phase === 'play' && songPlan ? songPlan[scheduledBar] : null;
    uiQueue.push({ t: t0, s });
    stutterHook(t0, s, pbNow);
    if (pbNow && pbNow.dj && pbNow.dj.rolls) pbNow.dj.rolls.forEach(x => { if (x.step === s) audio.rollStart(t0, x.beats * 4 * stepSeconds, true); });
    if (pbNow && pbNow.dj && pbNow.dj.crossPulse && (scheduledBar * 16 + s) % CROSS_PULSE_STEPS === 0) music.time(t, 0.24, -0.35);
    if (pbNow && pbNow.dj && pbNow.dj.brakeStep === s) audio.brake(t0, BRAKE_BEATS * 4 * stepSeconds);
    if (s === 0 && L.tuplet) {
      const T3 = L.tuplet, tupletSeconds = stepSeconds * 16 / T3.count;
      for (let k = 0; k < T3.count; k++) music.back(t0 + k * tupletSeconds, T3.velocity * 0.62 * (genome.backLevel || 1), false, Math.pow(2, T3.semitoneStep * k / 12));
    }
    if (L.bed && s % 4 === 0 && s < L.gapFrom && (genome.bed.ghostPump || (v[0] && v[0][s]))) music.bedPump(t0);
    if (s >= L.gapFrom) return;
    if (v[0] && v[0][s]) music.kick(t, v[0][s]);

    const stut = L.stutter && L.stutter[s] ? L.stutter[s] : 0;
    if (stut > 1) {
      const sub = stepSeconds / stut;
      for (let m = 0; m < stut; m++) {
        const pitchFactor = L.amen ? Math.pow(2, STUTTER_SEMITONES[Math.max(0, Math.min(3, s - 12))] / 12) : 1.0 + (s >= 12 ? (s - 12) * 0.12 : 0) + m * 0.08;
        const vv = 0.46 * (0.8 + 0.2 * (m / stut));
        if (L.amen) music.amen(t + m * sub, 2, vv * 1.4, pitchFactor); else music.back(t + m * sub, vv, true, pitchFactor);
      }
    } else if (L.amen && L.amen[s]) music.amen(t, L.amen[s], v[1] && v[1][s] ? AMEN_ACCENT : AMEN_GHOST, genome.amenPitch[s]);
    else if (v[1] && v[1][s]) music.back(t + genome.feel.back, v[1][s] * 0.62 * (genome.backLevel || 1), L.isReverbThrow && s >= 12, 1.0);

    if (v[2] && v[2][s]) music.time(t + genome.feel.hat, 0.27 * v[2][s] * (genome.hatLevel || 1) * (0.92 + Math.random() * 0.16), s % 4 === 2 ? 0.22 : -0.14);
    if (v[3] && v[3][s]) music.cym(t + genome.feel.hat, 0.26 * v[3][s]);
    if (v[4] && v[4][s]) music.color(t + genome.feel.color, v[4][s] * (0.9 + Math.random() * 0.1), searchContext.pat[4] ? searchContext.pat[4][s] : 1);

    const pr = L.prog || HOME, bi = L.bi, ks = L.keyShift || 0;
    const dom = L.prep ? dominantOfShift(genome, plannedKeyShift()) : null;
    if (s === 0 && L.throwBeat) music.throwDelay(t0, stepSeconds * 4);
    if (L.bassClimb && !dom) {
      if (s === 0 && L.gapFrom > 0) music.bass(t0 + genome.feel.bass, climbBassMidi(L.bassClimb, genome) + ks, Math.min(16, L.gapFrom) * stepSeconds * 0.92, 0.34 * genome.bassLevel, { isAccent: false, slideFrom: null, wobble: false });
    } else if (L.bass && L.bass[s] >= 0) {
      const id = genome.rack[5], long = id === 'glide808' || id === 'reese' || id === 'warmsub' || id === 'logdrum';
      const k = nextNote(L.bass, s, L.gapFrom);
      const bassNote = idx => L.pedal ? pedalBassMidi(idx, genome) : bassMidi(pr.roots[bi], idx, genome);
      const midi = dom ? dom.bass + (L.bass[s] === 2 ? 12 : 0) : bassNote(L.bass[s]) + ks;
      const held = genome.bassHoldSteps ? Math.min(k, genome.bassHoldSteps) : Math.min(k, long ? 4 : genome.bassGate);
      // An 808 glides only into a note of two steps or more, so the slide is a part of the note and not the whole note.
      const slide = (id === 'acid303' || (id === 'glide808' && held >= GLIDE_808_MIN_STEPS)) && s > 0 && L.bass[s - 1] >= 0;
      music.bass(t + genome.feel.bass, midi, held * stepSeconds * 0.92, 0.34 * genome.bassLevel, {
        isAccent: L.bass[s] === 2, slideFrom: slide && !dom ? bassNote(L.bass[s - 1]) + ks : null, wobble: !genome.fmDonk || L.sw
      });
    }
    if (L.chordHit) {
      const notes = dom ? dom.chord : voicing(pr.roots[bi], pr.inv[bi], genome).map(m => m + ks), lim = Math.min(16, L.gapFrom);
      if (genome.harmPlay === 'pad' || genome.harmPlay === 'gate' || genome.harmPlay === 'arp') {
        // A pad holds its chord for the whole bar from the bar line, in each bar whose chord pattern has a hit.
        if (s === 0 && (genome.harmPlay !== 'pad' || L.chordHit.some(Boolean))) music.harmBar(t0, notes, lim * stepSeconds, L.chordHit, { bar: barCounter });
      } else if (L.chordHit[s]) {
        let holdSteps = 1;
        while (s + holdSteps < lim && !L.chordHit[s + holdSteps]) holdSteps++;
        music.harmHit(t, notes, holdSteps * stepSeconds, 1);
      }
    }
    if (L.counter && L.counter[s] >= 0) {
      const k = nextNote(L.counter, s, L.gapFrom);
      music.counter(t, L.counter[s] + ks, k * stepSeconds * 0.95, 0.2);
    }
    const lead = L.lead && pbNow && pbNow.dj && pbNow.dj.hookShift ? rotatedSteps(L.lead, pbNow.dj.hookShift) : L.lead;
    if (lead && lead[s] >= 0) {
      let m = genome.hookBase + degreeSemitones(lead[s], genome) + (L.leadShift || 0) + ks;
      if (dom) m = snapToPitchClasses(m, dom.pcs);
      const k = Math.min(4, nextNote(lead, s, L.gapFrom));
      music.hook(t, m, 0.26, k * stepSeconds * 0.9, { s });
      lastHookMidi = m;
      if (L.isOctaveDoubled) music.hook(t, m + 12, 0.11, k * stepSeconds * 0.9, { s });
    }
  }

  let lastHookMidi = -1;
  // 1/32 vocal-style stutter: the last hook note repeats two times per 16th step (MusicRadar, vocal stutter).
  function stutterHook(t0, s, pbNow) {
    if (!pbNow || !pbNow.dj || s < pbNow.dj.stutterFrom || lastHookMidi < 0) return;
    for (let h = 0; h < 2; h++) music.hook(t0 + h * stepSeconds / 2, lastHookMidi, 0.2, stepSeconds * 0.4, { s });
  }

  function scheduleStepsUntil(lim) {
    while (nextStepTime < lim) { scheduleStep(stepInBar, nextStepTime); nextStepTime += stepSeconds; stepInBar = (stepInBar + 1) % 16; if (stepInBar === 0) barCounter++; }
  }
  // Starts a render-ahead engine; the engine that runs plays the audio it has rendered, and the next engine starts where that audio ends.
  // The scheduler restarts at the start time of the new engine.
  function startRender() {
    if (!audio || !isRenderAhead()) return;
    const old = render;
    render = createMusicRenderer(audio, { scheduleUntil: scheduleStepsUntil, isPlaying: () => playing, startAt: old ? old.readyUntil : 0 });
    if (old) old.dispose(render.startLive);
    render.state('setRun', [genome]); render.state('setTempo', [stepSeconds]); render.state('setSlotGains', [slotGains()]); render.state('applyMacro', []);
    nextStepTime = render.startLive; stepInBar = 0; pendingDjBars = [];
  }
  function pumpScheduler() {
    if (!playing || !audioContext || render) return;
    // The lookahead covers two output buffers, so no note lands inside a buffer that is already rendered.
    const lim = audioContext.currentTime + Math.max(0.14, 2 * (audioContext.baseLatency || 0) + 0.05);
    if (nextStepTime < audioContext.currentTime - 0.3) nextStepTime = audioContext.currentTime + 0.05;
    scheduleStepsUntil(lim);
  }

  // ---------- UI updates from the queue ----------
  function showSearchStep(snapshot) {
    const { s: slot, pass, score, parts, done } = snapshot;
    const thread = searchedThreads[slot], percent = Math.round(score * 100), stageKey = slot + '/' + pass;
    // A new stage gives the rule view back to the thread that the loom weaves.
    if (stageKey !== liveKey) { focus = null; liveKey = stageKey; }
    rowState(slot, done ? 'locked' : 'searching', percent + '%');
    searchHistory.push({ s: slot, pass, best: score, candidateScores: snapshot.candidateScores, done });
    drawSearchChart();
    lastParts[slot] = { pass, parts };
    const isFollowed = focus === null || focus === slot;
    if (isFollowed && rulesFor === slot && rulesPass === pass) showRuleScores(parts);
    else if (isFollowed) showThreadRules(slot, pass);
    const lockText = done ? ' · locked' : '';
    elementById('status').textContent = pass === 1
      ? 'Thread ' + (slot + 1) + ' of 8 · ' + thread.long + (done ? lockText : ' · weaving')
      : 'Mix check · new tuning for the ' + thread.long + ', so it does not cover other threads' + lockText;
    elementById('statusDetail').textContent = snapshot.tried.toLocaleString('en-US') + ' tried · ' + percent + '% fit';
  }
  function showRenderedBar(L) { shownRenderedBar = L; }
  // Marks the board controls that the song itself uses in this bar.
  function showAutoMoves(pb) {
    const dj = pb && pb.dj || {};
    elementById('djLow').classList.toggle('auto', !!dj.loKill);
    elementById('djEcho').classList.toggle('auto', !!(dj.echoOut || dj.wash));
    elementById('djBrake').classList.toggle('auto', dj.brakeStep >= 0);
    elementById('djRoll').classList.toggle('auto', !!dj.rolls);
    const fv = elementById('djFilterVal');
    if (liveDj.filterKnob === 0) {
      const lp = dj.lp && Math.min(dj.lp[0], dj.lp[1]) < 19000, hp = dj.hp && Math.max(dj.hp[0], dj.hp[1]) > 25;
      fv.textContent = lp ? 'Song: low-pass moves' : hp ? 'Song: high-pass moves' : 'Off';
      fv.classList.toggle('auto', !!(lp || hp));
    }
  }
  function showBar(L, pb, k) {
    markChordBox(L.bi, L.harm || 'A');
    for (let s = 0; s < 8; s++) {
      const r = ROWS[s], off = !!pb && !(pb.on[s] || (s === 1 && pb.build && pb.len - pb.i <= 4));
      if (r.off !== off) { r.off = off; rowClass(s); }
    }
    if (threads[8]) {
      const r = ROWS[8], off = !L.bed;
      if (r.off !== off) { r.off = off; rowClass(8); }
      if (r.st !== 'locked') rowState(8, 'locked', 'held');
    }
    if (threads[9]) {
      const r = ROWS[9], off = !L.counter;
      if (r.off !== off) { r.off = off; rowClass(9); }
      if (r.st !== 'locked') rowState(9, 'locked', 'rules');
    }
    shownBar = k; shownRenderedBar = L;
    if (pb) { heardBars.set(k, L); for (const j of heardBars.keys()) if (j < k - 3 || j > k) heardBars.delete(j); }
    if (pb) {
      const tags = [];
      if (L.sw && pb.sw && switchOn) tags.push('beat switch');
      else if (pb.half) tags.push('half-time feel');
      else if (pb.hybrid && L.sw) tags.push('switched groove');
      if (L.roll) tags.push('drum roll');
      else if (pb.fill === 2) tags.push('drum fill');
      if (pb.gapFrom === 12) tags.push('one-beat breath');
      if (pb.prep) tags.push('dominant of the new key');
      else if (pb.keyShift && pb.first && pb.final) tags.push('key change');
      if (pb.counter && pb.first) tags.push('counter-melody enters');
      showAutoMoves(pb);
      const head = songPlan[k - pb.i];
      if (head && head.djTags) head.djTags.forEach(x => { if (x !== 'bass cut' && x !== 'echo out') tags.push(x); });
      if (pb.djTags) pb.djTags.forEach(x => { if (x === 'bass cut' || x === 'echo out') tags.push(x); });
      if (pb.treat && (pb.treat !== 'registerLift' && pb.treat !== 'octaveBass' || pb.secondHalf)) tags.push(TREATMENTS[pb.treat]);
      elementById('status').textContent = pb.n + (tags.length ? ' · ' + tags.join(' · ') : '');
      elementById('statusDetail').textContent = 'bar ' + (k + 1) + ' of ' + songPlan.length;
      if (arrangementBar !== k) { arrangementBar = k; drawArrangement(); }
    }
    sequencerLabel();
  }

  const tbuf = new Float32Array(2048);
  function measure() {
    if (phase === 'play' && shownBar >= 0) {
      const an = audio.N.masterAnalyser, n = Math.min(tbuf.length, an.fftSize), buf = n === tbuf.length ? tbuf : new Float32Array(n);
      an.getFloatTimeDomainData(buf);
      let p = 0; for (let i = 0; i < n; i++) p += buf[i] * buf[i];
      barPower[shownBar] = (barPower[shownBar] || 0) + p / n; barFrames[shownBar] = (barFrames[shownBar] || 0) + 1;
    }
    const m = audio.measure();
    m.forEach((e, s) => { if (e) { const a = bandSums[s]; for (let b = 0; b < 6; b++) a[b] += e[b]; bandFrames[s]++; } });
  }
  let frameCount = 0;
  function drawFrame() {
    requestAnimationFrame(drawFrame);
    if (audioContext && playing) {
      const now = audioContext.currentTime;
      while (uiQueue.length && uiQueue[0].t <= now) {
        const e = uiQueue.shift();
        if (e.fn) e.fn(); else { shownStep = e.s; if (e.s % 4 === 0) beatT = e.t; }
      }
      if (frameCount % 2 === 0) measure();
      if (frameCount % 30 === 0) showMixMap();
    }
    frameCount++;
    if (!reduced || frameCount % 8 === 0) drawStepSequencer();
  }

  // ---------- Runs and transport ----------
  // Stops the scheduler at the song end; after the tail, pauses and sets the song back to bar 1 for the next Play.
  function endSongAt(t0) {
    songEndT = t0;
    clearTimeout(songEndTimer);
    songEndTimer = setTimeout(() => {
      cancelSongEnd();
      if (playing) pausePlayback();
      if (render) { render.dispose(audioContext.currentTime); render = null; }
      started = false; scheduledBar = -1; stepInBar = 0; jumpTarget = -1;
      setPlayButton(false, 'Play');
      elementById('status').textContent = 'The song is over. Press Play to hear it again, or New Song for another one.';
    }, Math.max(0, (t0 + RENDER_TAIL_SECONDS - audioContext.currentTime) * 1000));
  }
  function cancelSongEnd() { songEndT = -1; clearTimeout(songEndTimer); }

  // Echo out into a new song: one beat from throwT goes into the echo, the music stops one beat later,
  // and the new song starts under an opening low-pass while the echo dies away.
  function mixToNext(throwT) {
    if (mixCutT > 0) return;
    const beat = stepSeconds * 4;
    mixCutT = throwT + beat;
    audio.echoOut(throwT, beat, beat); audio.musicCut(mixCutT);
    elementById('djMixOut').classList.add('active');
    setTimeout(() => {
      mixCutT = -1; elementById('djMixOut').classList.remove('active');
      if (playing) startSong(randSeed(), true);
    }, Math.max(0, (mixCutT + beat - audioContext.currentTime) * 1000));
  }

  // linkedFollow: the previous song of an automatic mix, read from a song address; it replaces the one taken from the current song.
  // isFromAddress: the song comes from the page address (first load, Back or Forward), so no history entry is added.
  function startSong(s, isMixIn, linkedFollow, isFromAddress) {
    mixCutT = -1; cancelSongEnd();
    seed = s;
    const endShift = songPlan && songPlan.length ? songPlan[songPlan.length - 1].keyShift || 0 : 0;
    mixCount = isMixIn ? mixCount + 1 : 0;
    songLevelDb = 0; isSongLevelSet = false; showSongLevel();
    const follow = linkedFollow || (isMixIn && genome ? { pc: (genome.pc + endShift) % 12, mode: genome.mode, bpm: genome.bpm, isEnergyBoost: mixCount % ENERGY_BOOST_EVERY === 0 } : null);
    genome = makeGenome(seed, { genreKey: userGenre, moodKey: userMood, follow, songSeconds: songMinutes.map(x => x * 60) });
    searchedThreads = makeThreads(genome);
    threads = searchedThreads.concat([makeBedThread(genome), makeCounterThread(genome)]);
    counterPrev = null;
    searchRandom = rngFrom(seed * 31 + 7);
    searchContext = { G: genome, pat: Array(8).fill(null), pass: 1, F: searchedThreads.map(thread => INSTRUMENTS[thread.inst].F0), bedF: null };
    activeSearch = null; variants = null; phase = 'search'; searchHistory = []; scheduledBar = -1; arrangementBar = -1; shownBar = -1; shownStep = -1;
    skip = false; skipAll = false; jumpTarget = -1; focus = null; liveKey = ''; rulesFor = -1; lastParts = {};
    songPlan = makePlan(genome);
    if (isMixIn) planMixIn(songPlan);
    songAddress = { seed, genreKey: userGenre, moodKey: userMood, songMinutes: songMinutes.slice(), follow: isMixIn ? follow : null };
    writeSongAddress(!isFromAddress);
    barPower = []; barFrames = []; barCache.clear();
    stages = searchedThreads.map(thread => ({ s: thread.slot, pass: 1 })).concat(SECOND_PASS_SLOTS.map(s => ({ s, pass: 2 })));
    stageIndex = 0; liveBar = EMPTY; shownRenderedBar = EMPTY; shownSearchBar = 0; heardBars.clear(); uiQueue = [];
    for (let k = 0; k < THREAD_COUNT; k++) {
      bandSums[k] = [0, 0, 0, 0, 0, 0]; bandFrames[k] = 0;
      MIXL[k].textContent = threads[k] ? threads[k].name : '–'; MIXL[k].title = threads[k] ? threads[k].long : ABSENT_LABEL[k] ? ABSENT_LABEL[k][1] : 'Not in this genre';
    }
    stepInBar = 0; barCounter = 0;
    labelThreads();
    for (let k = 0; k < THREAD_COUNT; k++) { ROWS[k].off = false; rowState(k, 'pending', '–'); }
    renderFacts(); renderFormNote(); showHarmony(false); showThreadRules(0, 1); drawSearchChart(); drawArrangement(); showMixMap(); sequencerLabel();
    elementById('skip').hidden = !weaveMode; elementById('skipall').hidden = !weaveMode;
    if (!weaveMode) skipAll = true;
    elementById('statusDetail').textContent = '';
    elementById('status').textContent = weaveMode
      ? (playing ? 'New song (' + genome.genre + '). The loom starts with the ' + searchedThreads[0].long + '.' : 'Press Play. Then you hear the loom weave the song, one thread at a time.')
      : (playing ? 'New song (' + genome.genre + '), complete from bar 1.' : 'Press Play to hear a complete new song. To hear the loom make it thread by thread, turn on Weave Mode.');
    setTempo();
    if (audio) {
      music.setRun(genome); audio.setSongLevel(audioContext.currentTime, 0);
      nextStepTime = audioContext.currentTime + 0.25;
      if (started) startRender();
    }
  }

  function setPlayButton(isPlaying, label) {
    const b = elementById('play');
    b.classList.toggle('is-playing', isPlaying);
    b.querySelector('.t-text').textContent = label;
    b.setAttribute('aria-label', label);
    const dock = elementById('playDock');
    dock.classList.toggle('is-playing', isPlaying); dock.setAttribute('aria-label', label);
  }
  function resumePlayback() {
    playing = true;
    if (audioContext.resume) audioContext.resume();
    if (!started) {
      started = true;
      nextStepTime = audioContext.currentTime + 0.15;
      startRender();
    }
    clearInterval(timer);
    timer = setInterval(pumpScheduler, 25);
    setPlayButton(true, 'Pause');
    if (weaveMode && phase === 'search' && searchHistory.length === 0) {
      elementById('status').textContent = 'The loom starts with the ' + searchedThreads[0].long + ' (' + genome.genre + ').';
    }
    // Keeps the screen on during playback where the browser has the Screen Wake Lock API.
    if (!('wakeLock' in navigator)) return;
    Promise.resolve().then(() => navigator.wakeLock.request('screen')).catch(() => {});
  }
  function pausePlayback() {
    clearInterval(timer);
    playing = false;
    if (audioContext && typeof audioContext.suspend === 'function') audioContext.suspend();
    setPlayButton(false, 'Resume');
  }
  function togglePlayback() {
    if (audioContext) {
      if (playing) pausePlayback(); else resumePlayback();
      return;
    }
    unlockIosAudio();
    try {
      initAudio();
    } catch (startError) {
      elementById('status').textContent = 'The sound engine could not start in this browser.';
      return;
    }
    if (audioContext.resume) audioContext.resume();
    // The DX7 voices load as an AudioWorklet module; playback starts when it is ready.
    audio.ready.then(() => { if (!playing) resumePlayback(); });
  }
  // Shows the mode of a two-state transport button in its label, its pressed state and its highlight.
  function showModeButton(id, name, isOn) {
    const button = elementById(id);
    button.classList.toggle('active', isOn);
    button.setAttribute('aria-pressed', String(isOn));
    button.textContent = name + ': ' + (isOn ? 'On' : 'Off');
  }

  elementById('play').addEventListener('click', togglePlayback);
  elementById('again').addEventListener('click', () => startSong(randSeed()));
  elementById('automix').addEventListener('click', () => {
    autoMix = !autoMix;
    showModeButton('automix', 'Auto Mix', autoMix);
  });
  elementById('weave').addEventListener('click', () => {
    weaveMode = !weaveMode;
    showModeButton('weave', 'Weave Mode', weaveMode);
    startSong(randSeed());
  });
  // Both search buttons act at the next bar, and only while the loom weaves.
  elementById('skip').addEventListener('click', () => { skip = skip || phase === 'search'; });
  elementById('skipall').addEventListener('click', () => { skipAll = skipAll || phase === 'search'; });
  document.addEventListener('visibilitychange', () => {
    if (playing && document.hidden) pausePlayback();
  });

  // Redraws the two size-dependent charts 120 ms after the last resize event.
  let redrawTimer = 0;
  window.addEventListener('resize', () => {
    clearTimeout(redrawTimer);
    redrawTimer = setTimeout(() => { drawArrangement(); drawSearchChart(); }, 120);
  });

  // Test hook for tools/bench.
  window.__beatgen = {
    jump: b => jumpTo(b),
    plan: () => songPlan,
    genome: () => genome,
    render: () => render,
    startSong: (s, genre, mood) => { if (genre) userGenre = genre; if (mood) userMood = mood; startSong(s || randSeed()); }
  };

  if (linkedSong) startSong(linkedSong.seed, linkedSong.isMixIn, linkedSong.follow, true); else startSong(randSeed(), false, null, true);
  // Back and Forward: rebuild the song of the address, as when the address is opened.
  window.addEventListener('popstate', () => {
    const song = readSongAddress();
    if (!song) return;
    ({ songMinutes, genreKey: userGenre, moodKey: userMood, energy, grit, switchOn } = song);
    showControlValues();
    startSong(song.seed, song.isMixIn, song.follow, true);
  });
  requestAnimationFrame(drawFrame);
})();
