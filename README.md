# BeatGen

This is a browser app that composes and plays a new electronic song each time play is pressed, with only Web Audio synthesis and no samples.

I decided to make this app because I was curious how well Claude could make a music generator following only research done in music theory. There are citations throughout the page explaining the sources of most decisions.

BeatGen is for endless background music in a chosen genre, and for developers who want to see how rule-scored pattern search and synthesis can make a complete song. Every sound is synthesized with the Web Audio API. Every pattern comes from a search against short musical rules. The app is one HTML file with no dependencies and no network access. See [How it works](#how-it-works) for more information.

Play it in your browser: https://mete4.github.io/beatgen/

## Contents

- [Run it locally](#run-it-locally)
- [Controls](#controls)
- [Song links](#song-links)
- [How it works](#how-it-works)
- [Project structure](#project-structure)
- [Credits](#credits)

## Run it locally

You need [Node.js](https://nodejs.org/) 24 or later and Git. There are no npm packages to install.

```sh
git clone https://github.com/Mete4/beatgen.git
cd beatgen
npm run build   # writes dist/index.html
npm test        # logic tests
```

Open `dist/index.html` in a desktop browser and press Play. BeatGen is tested in Chrome. Some browsers block address changes on `file://` pages, which stops Back and Forward between songs; in that case serve the folder, for example with `python -m http.server 8765 --directory dist`.

## Controls

Genre (13, or Surprise Me), mood, intensity, grit, song length and the surprise beat switch set the next song. Auto Mix mixes into a new song in a compatible key and tempo when a song ends. Weave Mode lets you hear the song built one thread at a time. Each thread has mute and solo buttons, and a click on the arrangement jumps to that section. The (i) buttons in the app explain each control.

DJ keys: `Q` bass kill, `W` high kill, `E` echo throw, `R` loop roll (hold), `B` brake, `D` drum roll, `N` echo out to the next song.

## Song links

The page address holds the inputs of the song that plays, so a link opens the same song again in the same version of BeatGen:

```
?song=87194&genre=lofi&mood=chill&length=2-4&intensity=70&grit=55&switch=1
```

| Key | Values (default) |
|---|---|
| `song` | Seed, an integer of 1 or more (required) |
| `genre` | `auto`, `deep`, `melodic`, `basshouse`, `acid`, `ukg`, `trance`, `dnb`, `breakcore`, `lofi`, `synthwave`, `phonk`, `afro`, `chiptune` (`auto`) |
| `mood` | `auto`, `hype`, `dark`, `uplift`, `dreamy`, `chill` (`auto`) |
| `length` | Minutes, `min-max` in half-minute steps from 1 to 7 (`2-4`) |
| `intensity`, `grit` | 15 to 100 (`70`), 0 to 100 (`55`) |
| `switch` | Surprise beat switch, `1` or `0` (`1`) |
| `mute`, `liveSynth` | Flags: no sound output (for tests); synthesize live with no render-ahead |

Auto Mix and echo out also write `mix`, `key`, `mode`, `bpm` and `boost`. An address with a value that is not valid gives a new random song.

## How it works

1. **Genome.** The genre and the mood set the tempo, scale, chord loop, song form and instruments.
2. **Pattern search.** Each thread (kick, snare, hats, bass, hook and others) is a 16-step pattern, scored by a weighted average of rhythm, harmony and melody rules. Random-restart hill climbing from 8 starts keeps the best pattern. Each thread is searched with the threads before it as context.
3. **Mix pass.** The energy of each thread is measured in six frequency bands, and five threads are searched again so that no two fill the same band at the same moment.
4. **Song form.** Sections, breakdowns, build-ups and fills come from the form of the genre.
5. **Synthesis.** FM synthesis (a DX7 engine) makes the basses, bells and keys, a plucked-string model makes the guitar, and formant filters make the vocal chops. A three-band compressor and a limiter finish the mix. The music renders ahead in offline audio contexts; the live audio thread runs only the DJ stage and the master.

The seed fixes the genome, the patterns and the form. [docs/evidence.md](docs/evidence.md) gives the source or measurement for each rule and value.

## Project structure

| Path | Contents |
|---|---|
| `src/logic.js` | Genome, rules, pattern search, song form (runs in Node and the browser) |
| `src/audio.js` | Instruments, mix chain, DJ stage, render-ahead |
| `src/dx7core.js` | Six-operator FM engine (port of msfa) and voice data |
| `src/app.js` | Interface and scheduler |
| `build.js` | Inlines the CSS and scripts into `dist/index.html` |
| `test/` | Logic tests |
| `tools/measure/` | Measures the pattern search: `searchfit.js` (fit per genre), `searchcompare.js` (number of starts, parallel tempering) |
| `tools/bench/` | Runs a probe in headless Chrome on a copy of the built page; set `CHROME_PATH` if Chrome is not at the Windows default path |
| `.github/workflows/pages.yml` | Tests, builds and publishes to GitHub Pages on each push to `main` |

## Credits

The DX7 engine in `src/dx7core.js` is a JavaScript port of [music-synthesizer-for-android](https://github.com/google/music-synthesizer-for-android) (msfa) by Raph Levien, Copyright 2012 Google Inc., under the Apache License 2.0 ([licenses/msfa-LICENSE.txt](licenses/msfa-LICENSE.txt), [NOTICE](NOTICE)). BeatGen is not affiliated with Google or msfa.
