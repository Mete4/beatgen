# BeatGen: sources, measurements and chosen defaults

BeatGen makes electronic songs in the browser. All sound comes from Web Audio synthesis. A pattern search picks each drum, bass, chord and melody pattern by its score against a set of rules.

This document lists the musical values of the engine and the basis of each value. Each value has one of three bases:

- Source: a published paper, book, manual or article. The entry gives the author, the year, the title, the page or section, and a URL when one is available.
- Measurement: a value that comes from a measurement. The entry gives the method in one sentence.
- Chosen default: a value with no source and no measurement. The entry gives the trade-off of the value.

The app shows the same basis for each rule. A rule with no source shows "chosen default".

Two reference tracks are used for measurements. The app copies no part of either track. The measurements describe form, level and texture of the genre.

- The melodic house reference: one 122 BPM melodic house track. Its drops are at bars 17-44, 81-108 and 137-170.
- The club reference: one 7-minute instrumental club track (124 BPM, deep or progressive tech house), measured with ffmpeg and numpy.

Some sources in this document are magazine tutorials (Attack Magazine, MusicRadar, Beatportal). They are cited by their article titles.

## 1. Tempos and swing

### Swing

Swing is stored as a fraction of a 16th step: `swing = 2*(S - 50)/100`, where S is an MPC swing value in percent. Each odd 16th step plays late by `swing * step`. The app shows the value as `50 + swing*50` % (MPC). Steps 0, 2, 4 and so on do not move, so a shift by 2 steps keeps the swing.

### Tempo and swing per genre

| Genre (key) | Tempo (BPM) | Swing (MPC %) | Basis |
|---|---|---|---|
| Deep House (`deep`) | 110-126, by feel (see below) | by feel | Attack, deep house spec boxes: 120-125, soulful 110-115 |
| Melodic House (`melodic`) | 122-125 | 50-54 (stored 0-0.08) | Beatportal, melodic house and techno guide: 122-125. The Producer School, Bedouin-style tutorial: 120-126, 123 in the tutorial. The melodic house reference measures 122.0 BPM. The swing range is a chosen default. |
| Bass House (`basshouse`) | 126-130 | 55-65 (stored 0.10-0.30) | Tempo: MusicRadar, bassline house tips (around 128-135, the nearest genre with a number). Swing: Attack, "Beat Dissected: Naughty Tech House" (tech house at 123-126 BPM, 55-65%). No bass house source gives a swing value. |
| Acid Techno (`acid`) | 132-138 | 50-51.5 (stored 0-0.03) | Inside the Attack techno range of 120-145. No acid techno source gives a number; the range is a chosen default. |
| Piano House · UKG (`ukg`) | 124-132 | 60-69 (stored 0.20-0.38) | Attack, "Beat Dissected: UK Garage" (124-132 BPM, MPC16 swing 68/69). Attack, garage shuffle article (60-65%). The range covers both pages. Attack, "Rolling 2-Step" (122-128 BPM, 60-65%). |
| Euphoric Trance (`trance`) | 138-142 | 50-51 (stored 0-0.02) | MusicRadar: trance at around 140 |
| Drum & Bass (`dnb`) | 170-176 | 50-52 (stored 0-0.04) | Attack spec box: 168-178 |
| Breakcore · Glitch (`breakcore`) | 182-198 | 50-51.5 (stored 0-0.03) | No source found; chosen default above the Drum & Bass range |
| Lo-Fi Chillhop (`lofi`) | 65-80 | 57-59 (stored 0.14-0.18) | MusicRadar: lo-fi hip hop at 60-80. The swing range is a chosen default. |
| 80s Synthwave (`synthwave`) | 95-115 | 50 (none) | Attack, "Synthwave Drums": 95-115, straight |
| Drift Phonk (`phonk`) | 140-160 | 50-52 (stored 0-0.04) | MusicRadar: trap at 140-160 (the nearest genre with a number) |
| Afrobeats · Amapiano (`afro`) | 108-115 | 55-57 (stored 0.10-0.14) | No afro house source found. RA, "Amapiano Now" gives 100-120 for a neighbor genre. Chosen default. |
| 16-Bit Arcade (`chiptune`) | 140-156 | 50 (none) | MusicRadar, chiptune: "uptempo" with no number. Chosen default. |

### Deep House feels

Each Deep House song takes one feel. The Tech feel has a chance of 0.25 and uses its own random stream, so the other three feels give the same songs for the same seed.

| Feel | Tempo (BPM) | Swing (MPC %) | Basis |
|---|---|---|---|
| Soulful | 110-115 | 55-60 | Attack, deep house spec boxes |
| Rolling | 125 | 60-70 | Attack, deep house spec boxes |
| Dusted | 120-125 | 70-80 | Attack, deep house spec boxes |
| Tech | 123-126 | 50-54 | Measurement: the club reference has no 16th swing that can be measured. Attack gives 60-65% for deep tech house, so this feel rests on one track. Chosen default. |

### Mood changes to tempo

Gomez & Danuser 2007, "Relationships between musical structure and psychophysiological measures of emotion", Emotion 7(2) 377-387 (https://www.cs.tufts.edu/~jacob/250hcm/gomez.pdf): a faster tempo goes with higher arousal. The engine uses the direction only.

- Hype: +2 BPM (at most 200). Chosen default amount.
- Chill: tempo x 0.95. Chosen default amount.

### Tempo in Auto Mix

- The next song has a tempo of the last tempo +-1 BPM (`MIX_TEMPO_DRIFT_BPM`), held inside the range of its genre. The 1 BPM is a chosen default.
- When the genre is Auto, the next genre and feel must have a tempo range within 8% of the last tempo (`PITCH_RANGE` 0.08). Source: the pitch fader range of the Technics SL-1200 turntable. Measurement: a chain of 200 songs used all 12 keys and 10 genres, and every tempo step was within 8%.

## 2. Form and phrases

### Section lengths

| Rule | Basis |
|---|---|
| Section lengths come from `SECTION_BARS` = 4, 8, 12, 16, 24, 32, 48, 64. All lengths are multiples of 4. | Stroud 2022, MTO 28(2), DOI 10.30535/mto.28.2.9: sections of 8 or 16 bars, sometimes 12. de Clercq 2012 p. 39, via Adams 2019. 48 and 64 are chosen defaults, so that long songs keep the proportions of the form. |
| Neighbor sections have a length ratio of 1:1 or 2:1. | Stroud 2022 |
| Song length is picked between the two knobs of the Song Length slider. Default 2 to 4 minutes (`SONG_SECONDS` 120-240); limits 1 to 7 minutes in steps of 30 s. | Chosen default. Trade-off: a long song needs long sections, which can repeat for a long time. |

The section lengths are fitted to the target length by a cost (`fitSectionLengths`). All weights are chosen defaults:

- `abs(total - target)/4` for the distance from the target, in beats/4.
- 50 plus the distance when the length is outside the range of the section.
- `0.5*abs(run - breakBars)/4` for the distance of the break routine from its target.
- 4 when a section that must be longer than another is not longer.
- `1.5*abs(log2(L/base))` for the distance from the base length.
- 2 for each neighbor pair with a ratio that is not 1 or 2.

The base length of each section scales with the target when the target is above the base form length, or below 0.4 of it.

Measurement (260 seeds per range): 2-4, 2-5 and 5-7 minutes always land inside the range. A fixed 7 minutes lands at 407-433 s. A fixed 1 minute is not always possible: 83 of 260 songs are more than 15 s longer, because the DJ form needs 16-bar intro and outro sections, and slow genres need more than 60 s for all sections at 4 bars.

### Forms

| Form (key) | Name in the app | Source | Sections and limits |
|---|---|---|---|
| `BreakRoutine` | Club break routine | Solberg & Dibben 2019, "Peak experiences with electronic dance music: subjective experiences, physiological responses, and musical characteristics of the break routine", Music Perception 36(4) 371-389, pp. 373, 379, 388-389 (https://eprints.whiterose.ac.uk/id/eprint/145911/) | Intro 8 bars (at most 32). Breakdown low-pass 950-5200 Hz. Build low-pass 5200-18000 Hz and high-pass 30-480 Hz. |
| `VerseChorusBridge` | Verse-chorus-bridge | Summach 2011, MTO 17(3); Nobile 2020, Form as Harmony in Rock Music | Intro at most 32 bars |
| `Accumulative` | Accumulative | Spicer 2004, Twentieth-Century Music 1(1); Attas 2015, MTS 37(2) | "Seed Pulse" opening, no limit other than 64 bars |
| `HouseDJ` | House DJ form | MusicRadar, house arrangement 2023; Melodics, house intros | Drum Intro 16 (16-32), Groove A 16, Breakdown 1 8, Groove B 16, Breakdown 2 16 (longer than Breakdown 1), Build 8, Drop 16, Drum Outro 16 |
| `ClubMix` | Club mix | See "Club mix" below | Drum Intro 16 (at most 16), Pad Intro 32 (16-32), Groove 1 24, Breakdown 1 16, Groove 2 16, Filter Dip (low-pass 2000 to 1400 Hz), Main Breakdown 32 (high-pass 30-200 Hz), Build 8, Drop 32, Last Dip, Drum Outro 16. Break target 66 s. |
| `TerminallyClimactic` | Terminally climactic | Osborn 2013, "Subverting the Verse-Chorus Paradigm: Terminally Climactic Forms in Recent Rock Music", Music Theory Spectrum 35(1) | "Opening" has no limit other than 64 bars |
| `ColdOpen` | Hook first | No source. Chosen default. | Starts with the hook; no intro |
| `MultiSwitch` | Plot twist | Cobb 2025, MTO 31(2) (see Beat switch) | Three chapters: a groove, a half-time chapter and a hybrid finale; no intro |

Intro limit: DJ intros are "often 8, 16, or 32 bars in length" (Hyperbits, "EDM Song Structure", https://hyperbits.com/blog/edm-song-structure/). The limit of 32 bars applies to "Intro" in `BreakRoutine` and `VerseChorusBridge` and to "Drum Intro" in `HouseDJ`.

Form weights:

- Melodic House: HouseDJ 0.6, Accumulative 0.3, BreakRoutine 0.1. Chosen default.
- Chill and Dreamy moods: Accumulative +0.30. Chosen default.
- Hype mood: ColdOpen +0.25 and BreakRoutine +0.25. Chosen default.

### House form rules

| Rule | Source |
|---|---|
| Percussive intro of 16-32 bars with no melodic parts; a new layer every 8 or 16 bars; a breakdown every 32-64 bars | Melodics; MusicRadar, house arrangement 2023 |
| At least two groove sections, A and B; the first breakdown is shorter than the second | MusicRadar, house arrangement 2023 |
| A break routine (breakdown, build, drop) sits in the last third of the song. The level has a U shape. Bass and kick go out and come back. The register changes most at the drop. Rising sounds lead to the drop. | Solberg & Dibben 2019, pp. 373, 379 |
| Build filter stages over 8 and 16 bars; a high-pass removes the bass in the breakdown; a short silence and a loud snare at the drop; risers and a drum roll at the end of the build | Solberg & Dibben 2019, pp. 388-389 |
| A break routine lasts about 20 s (`BREAK_ROUTINE_SECONDS` 20) | Turrell et al. 2025, Music Perception 42(3), DOI 10.1525/mp.2024.aa004 |
| Before the drop the arrangement gets smaller (no bass, a narrower melody, fewer parts); the drop is a little louder | MusicRadar, "Arrangement 101" |
| Slides and glissandos into section changes, not only noise sweeps | MusicRadar, "25 pop tips" |

### Club mix

The club mix form plays for 60% of the songs (`CLUB_MIX_CHANCE` 0.6) of the club genres (Deep, Melodic, Bass House, Acid, Piano House · UKG, Trance) when the song length is 300 s or more (`CLUB_MIX_MIN_SECONDS`). The chance and the length limit are chosen defaults.

- Sources: a 16-bar drum intro for the DJ (Attack, Mr G "Daily Prayer"). An intro of about one minute (MusicRadar, club intros). A second breakdown that is longer than the first, and a filter that washes out the groove (MusicRadar, house arrangement 2023). Removal and return of kick and bass (Solberg & Dibben 2019).
- Measurement (club reference): 220 bars, 86 with no kick (39%). Beatless sections of 70 s, 31 s and 66 s. A drums-only intro of 12 bars and outro of 18 bars. Three full grooves at -7.3 LUFS and breakdowns at -10.3 LUFS. A 12-bar dip of 5 dB in 400-1500 Hz inside two grooves.
- The break target of the form is 66 s (measured), not the 20 s of Turrell et al. 2025.
- Measurement of the form (80 seeds, 330-420 s): 44 club mixes, 41% of bars with no kick, main breakdown plus build 75 s on average.
- Chosen defaults: the dip cutoff (2000 to 1400 Hz) and the section lengths.

### Bar plan

| Item | Value | Basis |
|---|---|---|
| Groove variation | Bars 1-3 the same, bar 4 varies the rhythm, bar 8 has a second variation | Attack, "Levelling Up Your Chord Stabs" |
| Fills | Short fill in each 4th bar (`i%4 == 3`); long fill in each 8th bar and at the section end; a long fill becomes a gap from step 12 in 25% of the cases | Pattern from Attack (above). The 25% gap rate is a chosen default. |
| Accent throw | A delay throw on beat 1 every 4 bars (every 2 bars with the delay-wash treatment) | MusicRadar, "10 trap tricks" |
| Drum cut | Drums stop in steps 0-7 of the first bar of a section and come back on beat 3 | MusicRadar, "10 trap tricks". Only in the half-time drum mode (Drift Phonk), 50% per song and per section (chosen default). |
| Section space | Reverb and delay returns: 1.4 in beatless sections, 1.2 in builds, 1.1 in climaxes, 0.8 in other sections; +0.2 with the delay-wash treatment | Direction: Sound On Sound, "Mix Rescue: Overcoming The Room" (automate reverb and delay between sections). The amounts are chosen defaults. |
| Final drop lift | Gain x 1.06 (+0.5 dB) on the final climax | MusicRadar, "Arrangement 101" (a slight volume rise in the drop). The amount is a chosen default. |
| Late hook | The hook enters at bar 8 of its first section in 45% of songs | Chosen default. Trade-off: a later hook builds more tension but the first section has less melody. |

### Section treatments

Each section gets one of 8 treatments (`TREATMENTS`). A treatment does not repeat within the last 2 sections. Chosen default. Trade-off: the treatments keep sections with the same layers from sounding the same, but they add changes that a producer may not make.

## 3. Motif development

| Rule | Source |
|---|---|
| Later motive forms grow from the basic motive (developing variation) | Schoenberg 1967, Fundamentals of Musical Composition (Faber), p. 8 |
| A motive has rhythm, intervals, harmony and melody; a variation changes some features and keeps others | Schoenberg 1967, via van den Toorn 2013 |
| Operations: sequence (transposition to another degree), inversion, retrograde, retrograde inversion, augmentation, diminution | Schoenberg 1967 p. 11, via Heneghan 2019 |
| Liquidation: remove the characteristic features step by step until a cadence | Schoenberg 1967 p. 58, via Almada 2016 |
| A phrase is a sentence (a 2-bar idea, its repetition or transposition, then a 4-bar continuation) or a period (antecedent, then a changed repetition as consequent) | Schoenberg 1967 pp. 21, 29; Caplin 1998, Classical Form (OUP); Caplin 2013 p. 92 |
| Sequences and appoggiaturas go with tears; new or unexpected harmonies go with shivers | Sloboda 1991, "Music Structure and Emotional Response", Psychology of Music 19(2) 110-120 |

How the engine uses the rules:

- Each section gets one development of the hook (`hookDevelopment`): a build uses liquidation, a beatless section uses augmentation, a section over the B harmony uses inversion, and other sections use the phrase form.
- Phrase form (`phraseForm`): 50% sentence, 50% period. Chosen default.
- Sentence (`developHook`, 8 phrases): p0 and p1 as written; p2 and p3 a sequence by the step q; p4 a fragment, repeated; p5 the fragment at q and at 2q; p6 the strong steps only; p7 a cadence to the tonic.
- Period: p0, p1, p4 and p5 as written; p2 and p6 a sequence; p3 a half cadence on degree 5; p7 a cadence on the tonic.
- Sequence step (`sequenceStep`): +1, -1 or +2 degrees. Chosen default.
- Over a new chord, `adaptHook` moves each note on a strong step to the nearest chord tone. Chosen default.
- The B harmony (`deriveB`) starts on IV or VI and ends on V or VII. The answer phrase (`deriveAnswer`) goes from a pre-dominant to the dominant (Caplin 1998).

## 4. Harmony

| Rule | Source |
|---|---|
| Sections usually start on the tonic ("Starts at home") | Fink 2023 p. 267. Key profile: Krumhansl & Kessler 1982, Psychological Review 89(4). |
| Strong root moves and smooth voice leading | Tymoczko 2011, A Geometry of Music |
| Prechorus and bridge use unstable harmony with no tonal closure (B harmony ends on V or VII) | de Clercq 2017a [6.2] |
| A chorus can bring a slower harmonic rhythm (`slowHarm` on the final climax, 50% of songs) | Stroud 2022 [4.3]. The 50% chance is a chosen default. |
| A key change is a chill trigger | Grewe et al. 2007, Music Perception 24(3), via Harrison & Loui 2014 |
| A descending circle of fifths to the tonic is a chill trigger | Sloboda 1991 p. 114 |
| Deep house: min7, maj7 and min9 chords; parallel motion of one chord shape (`parallelShape`); the 7th at the bottom (`seventhBottom`) | Attack, deep house chord articles |

### Key change

- Source: MusicRadar, modulation article. At most one key change, about two-thirds through the song or at the final chorus. The new key is prepared by its dominant. A direct semitone shift is a cliche.
- The engine sets `keyShift` from the first bar of the final section. The bar before it plays the dominant 7th of the new key.
- Chosen defaults: the earliest point at 60% of the song (`KEY_CHANGE_EARLIEST` 0.6), the shift of +2 semitones (`KEY_CHANGE_SEMITONES`), the chance of 50% (`keyChangeWanted`), and no key change in calm genres.

### Modes and moods

- Mode per genre: chosen default. Agres et al. 2017 (61% major chords in uplifting trance) does not give a mode, because major chords also occur in a minor key.
- Uplifting mood: the song takes the happiest mode of the genre, by the rated happiness of the modes in Temperley & Tan 2013, "Emotional Connotations of Diatonic Modes", Music Perception 30(3) 237-257, Fig. 10 (https://davidtemperley.com/wp-content/uploads/2015/11/temperley-tan.pdf). `MODE_HAPPINESS`: major 0.83, Lydian 0.58, Dorian 0.40, minor 0.34, Phrygian 0.21. A Deep House song stays in Dorian, its happiest mode. Trade-off: a genre with two modes does not mix them under Uplifting.
- Dark mood: chord extensions of 4 or less, Phrygian or minor. Chosen default. Gomez & Danuser 2007 measured rated harmonic complexity, not added 9ths, so it does not decide this limit.
- Dreamy mood: extensions up to 5, Lydian or Dorian. Chosen default.
- Phrygian songs: extensions of 4 or less. Chosen default.

### Held pads

- A synth pad starts at the bar line and holds its chord for the bar. It plays in each bar whose chord pattern has at least one hit.
- A chord that repeats in the next bar ties over with no new attack. A chord change crossfades at the bar line.
- Measurement: the pad sweep of the club reference runs over 10-18 bars. The pad low-pass moves once over 16 bars (`PAD_SWEEP_BARS`), a chosen default on the phrase grid inside the measured range.
- Source for the 16-bar cycle: "use automation to evolve the filter cutoff over 16 bars" (Beatportal, melodic house and techno guide).
- The cycle runs from the geometric middle to the top of the range (650-2600 Hz, dark pad 450-1400 Hz, times the lift). The time-averaged cutoff is about 1840 Hz for the 650-2600 Hz pad. Melodic House uses a 16-bar sweep of 1200-8000 Hz in log frequency on the harmony bus (`padSweep`). The ranges and the triangle shape are chosen defaults.
- Pad envelope: attack 0.08 s, release time constant 0.12 s, tail 0.6 s, saws panned +-0.8 (`PAD_PAN`). Chosen defaults.

## 5. Bass

| Rule | Source |
|---|---|
| The bass leaves room for the kick, or moves with the kick in genres with `bassLock` (Drift Phonk) | Plomp & Levelt 1965, "Tonal Consonance and Critical Bandwidth", JASA 38 (https://pubmed.ncbi.nlm.nih.gov/5831012/) |
| Root and octave jumps | Chowning 1973 (as cited by the rule) |
| Elastic syncopation | Witek et al. 2014, "Syncopation, Body-Movement and Pleasure in Groove Music", PLOS ONE 9(4) (https://doi.org/10.1371/journal.pone.0094446) |
| Melodic House: bass on the chord roots with a minimal 1/8 and 1/16 pulse; a root-and-fifth bass; a plucky saw bass | Beatportal; EDM Tips; The Producer School |

- Bass root share per song (`bassRootShare`): 0.58-0.88. Chosen default.
- Bass register: the kick and bass root is the lowest note of the key in a one-octave window from `lowMidiMin`. Melodic House uses MIDI 25 (roots from MIDI 25 to 36, 35-65 Hz), so the fundamentals sit at the measured low-end peak of the melodic house reference (43-56 Hz). Other genres use MIDI 28 (chosen default).
- Bass timing offset: 0-5 ms late. Chosen default.

### Pedal bass

- Genres: Deep, Melodic, Piano House · UKG (`PEDAL_GENRES`). Chance 50% per song (`PEDAL_CHANCE`, chosen default).
- The bass holds the tonic (60%) or the dominant while the chords move. Source for the degrees: piano.org, "Pedal points" (tonic and dominant are the usual pedal degrees). The 60% share is a chosen default.
- Measurement: the club reference has a bass that holds one note for 14 bars under moving chords.
- The pedal plays only in climax bars with a kick that are not builds. It uses the root, fifth and octave of its degree, not the third.
- No pedal in Phrygian or Locrian. Chosen default: the minor second over a dominant pedal is too harsh for these genres.

### Bass climb

In the last bars of a build (up to 6, `BASS_CLIMB_BARS`), the bass plays one note per bar and climbs one scale step per bar to the first bass note of the drop. Measurement: the club reference has a climb of up to 6 bars. The rising low cut of the build stays open in these builds, because it would remove the bass.

### 808 glide (Drift Phonk)

- Source: FL Studio manual, Channel Settings (https://www.image-line.com/fl-studio-learning/fl-studio-online-manual/html/chansettings_misc.htm). In Mono mode, overlapping notes slide one to another; Porta slides the pitch from note to note. A slide moves the pitch of the voice that sounds, with no new attack and no gap.
- An 808 glides only into a note of 2 steps or more (`GLIDE_808_MIN_STEPS`). Chosen default: a slide into a one-step note is nearly all slide.
- Slide time 0.07 s (`GLIDE_SECONDS`) and legato window 0.03 s after the release (`GLIDE_LEGATO_GAP_SECONDS`). Chosen defaults.
- Measurement (Drift Phonk seeds 11, 12 and 15, climax bars, muted): 5 to 11 slides in 9 s; the bass level stays within 3 dB through each slide; the largest sample step near the slides is 0.065.

### Lo-Fi bass level

- `bassLevel` 0.36. This is a measured target, not a source.
- Method: the K-weighted meter on each thread bus, before the duck, in climax bars, muted. In 9 Lo-Fi songs at the full bass level the bass read 11 to 14 dB over the kick (average +13). In the house genres (Deep, Melodic, Trance, Bass House) it read 0 to +4 dB. The house balance is the one set to the melodic house reference.
- Lo-Fi plays about 0.9 kicks per second against 2.1 in house, so its kick integrates 3.6 dB lower for the same hit. Target: +6 dB (the house value of about +2.5 dB plus 3.6 dB). The bass goes through a soft clipper, so the input change is larger than the output change.
- Trade-off: there is no measurement of a Lo-Fi reference track, so the target comes from the house reference and the kick rate. Other genres keep their bass levels (Drum & Bass +6 to +10 dB, 16-Bit Arcade +8 dB to the kick).

## 6. Counter-melody

| Rule | Source |
|---|---|
| No parallel unisons, fifths or octaves; avoid intervals that fuse | Huron 2001, "Tone and Voice: A Derivation of the Rules of Voice-Leading from Perceptual Principles", Music Perception 19(1), pp. 5, 19 (https://doi.org/10.1525/mp.2001.19.1.1) |
| Prefer 3rds and 6ths; limit runs of parallel imperfect intervals | Fux, trans. Mann 1965, pp. 20-28 |
| Imperfect to perfect consonance only by contrary motion | Fux/Mann 1965 p. 30 |
| Steps of 2 semitones or less keep a line coherent (tones under 700 ms) | Huron 2001 p. 24 |
| Note onsets of two parts at least 100 ms apart | Huron 2001 p. 40 |
| Rests in a line of 800 ms or less | Huron 2001 p. 12 |
| Register F2-G5; adjacent upper parts within an octave; no crossing | Huron 2001 p. 5 |
| Wider spacing in the low register | Huron 2001 p. 18 |
| Three or fewer independent parts, each with its own timbre | Huron 2001 pp. 46, 49 |

How the engine uses the rules (`counterLine`):

- Register MIDI 41-79 (`COUNTER_LOW`, `COUNTER_HIGH`), F2-G5. The line stays within 12 semitones below the hook.
- Onsets at least 100 ms from the hook onsets.
- Window: 4 steps when 4 steps last 0.8 s or less, else 2 steps (Huron 2001 p. 12).
- Steps of 2 semitones or less, and up to 5 semitones at the start of a bar. Chord tones on strong steps.
- Imperfect intervals get +2. Parallel perfect intervals are blocked. A perfect interval after an imperfect one is allowed only by contrary motion. A run of parallel imperfect intervals stops at 3.
- Low-register spacing: a penalty when the counter note m is below MIDI 55 and the hook note h is less than 7 semitones above it.
- The counter plays in sections marked for it and in each climax after the first.
- The held bed rests in bars where the counter-melody and the full hook play (see Mix and master, density).

Timbres:

- Pool: string, e-piano, flute, vibes and marimba (`linestring`, `lineepiano`, `lineflute`, `linevibe`, `linemarimba`). All have harmonic partials. A timbre that the song already uses for harmony or hook is excluded. 16-Bit Arcade uses only the Pulse Line (`linepulse`). The pool is a chosen default.
- Soft string: +-6 cents, low-pass 1800 Hz, attack 80 ms, release 150 ms, level 0.5 of the velocity. Chosen defaults.
- Pan -0.2, reverb send 0.25. Chosen defaults.
- An inharmonic bell is not in the pool. A line that keeps the key needs harmonic partials (Huron 2001: 3rds and 6ths against the hook, no fused intervals). Chowning 1973 made the FM bell for single strikes, not for a line in a key.

Masking measurement (Huron 2001 p. 16: components within a critical band mask each other): for each thread and each analyser frame, the margin is the energy of the thread in its best band against the sum of the other threads in that band. Median counter-melody margin: -7 dB (Deep), -12 dB (Bass House), -11 dB (Acid). The counter sits within one octave below the hook, inside the chord voicing. Trade-off: a lower register meets the bass, a register above the hook takes attention from the hook, and a higher level adds to the density. The six analyser bands are much wider than critical bands, so the margin is a coarse sign of masking.

## 7. Drums and percussion

### Rhythm rules

| Rule | Source |
|---|---|
| Genre pulse (kick anchor), steady pulse, backbeat, ride pulse, upbeat lift, half-bar repeat | Butler 2006, Unlocking the Groove (Indiana UP) (https://search.worldcat.org/title/61162077). The book is cited for its topic (pulse, backbeat, offbeat hat); no page is checked. |
| Syncopation in a medium range gives the most pleasure and wish to move | Witek et al. 2014, PLOS ONE 9(4) |
| Hits spread at level intervals; rhythm necklaces; the tresillo cell | Toussaint 2005, "The Euclidean Algorithm Generates Traditional Musical Rhythms", BRIDGES (https://cgm.cs.mcgill.ca/~godfried/publications/banff.pdf) |
| Slice variety in a chopped break | Roads 2004, Microsound (MIT Press) |
| A reverse cymbal swells into the beat | Solberg & Dibben 2019 |
| Syncopation measure | Longuet-Higgins and Lee. Metric weights per 16th step: 5, 1, 2, 1, 3, 1, 2, 1, 4, 1, 2, 1, 3, 1, 2, 1. |

### Drum modes

| Mode | Genres | Basis |
|---|---|---|
| `four` (four on the floor) | Deep, Melodic, Bass House, Acid, Trance | Butler 2006. Melodic House drums: kick on every beat, clap on 2 and 4, open hat on every offbeat, conga and shaker layers (The Producer School). |
| `twostep` | Piano House · UKG (second kick on step 9), Drum & Bass (second kick on step 10) | Attack, "Beat Dissected: UK Garage" |
| `breakcore` | Breakcore | Chopped break (see below) |
| `boombap` | Lo-Fi | Chosen default |
| `eightbeat` | 80s Synthwave, 16-Bit Arcade | Attack, "Synthwave Drums" |
| `halftime` | Drift Phonk | MusicRadar, trap tricks |
| `tresillo` | Afro House | Toussaint 2005 (the tresillo cell) |

### Rhythm necklaces (Melodic House and Afro House percussion)

- Source: Toussaint 2005. E(5,16) is the bossa-nova necklace (interval vector 33334). E(7,16) is a samba necklace (3223222). E(9,16) is a necklace of the Central African Republic. The generator output matches the strings in the paper in some rotation.
- Each song picks one necklace. The percussion search rewards any rotation of it ("Rhythm necklace", weight 5), and the hit count is the k of the necklace.
- Chosen defaults: the use of these necklaces in house music (the paper names traditional music) and the weight 5. Measurement over 40 songs: average match 0.89, 24 of 40 exact, 76% of the hits off the kick.

### Microtiming

| Part | Offset | Basis |
|---|---|---|
| Hat | 3-10 ms late | Chosen default |
| Backbeat | 2-7 ms early; Lo-Fi 8 ms late (`backLate` 0.008) | Chosen default |
| Color percussion | 0-9 ms late | Chosen default |
| Bass | 0-5 ms late | Chosen default |

Trade-off: a fixed feel offset gives each song a pocket, but no source gives the amounts. The one checked range is random humanize jitter, which is a different thing.

### Kick voices

All kick designs are chosen defaults. No source gives synthesis values for these kicks.

| Kick | Pitch sweep (ratio) | Pitch time (s) | Decay (s) | Other |
|---|---|---|---|---|
| `kick909` | 3.6 | 0.068 | 0.30 | triangle click 0.48, noise 0.22, drive 2.2 |
| `kick808` | 2.4 | 0.05 | 0.62 | drive 1.6 |
| `kickgabber` | 5 | 0.09 | 0.36 | drive 9 |
| `kickwarm` | 2.6 | 0.045 | 0.24 | low-pass 2200 Hz, drive 1.4 |
| `kickpunch` | 4.2 | 0.04 | 0.20 | |
| `kickhard` | 4.0 | 0.08 | 0.34 | drive 4.5 |
| `kicktri` | 4.0 | 0.06 | 0.22 | triangle wave |

- Per-song kick decay factor 0.9-1.1. Chosen default.
- Melodic House kick shape: pitch time 0.03 s, decay 0.5 s, drive 1.4. Measurement: fitted to the drop spectrum of the melodic house reference (see "Melodic House band trim").
- Deep House kick: a high shelf of -6 dB from 2 kHz (`kickShelfHz` 2000). The 2 kHz point comes from a tech house source; the -6 dB is a chosen default.

### Rumble kick (Melodic House, half of the songs)

The kick goes fully wet through a low-pass at 400 Hz into a 3 s mono reverb, then a tanh drive of 3, a 200 Hz low-pass, and a duck to 0.15 at each kick, at a level of 0.35. Chosen defaults. A mono response keeps the render cost low.

### Metal oscillator bank (hats and ride)

- Six squares at 205.3, 304.4, 369.6, 522.7, 540 and 800 Hz (`METAL_OSCILLATOR_HZ`). Source: Werner, Abel & Smith 2014, "The TR-808 Cymbal: a Physically-Informed, Circuit-Bendable, Digital Model", ICMC/SMC, section 3 (circuit analysis). 540 and 800 Hz are the factory trim of oscillators 5 and 6.
- Duty 47.98% (the HD14584 at 5 V, same section). The wave is a +-1 pulse with 128 harmonics. Above the hat and ride filters the band power is the same as for a square (computed: 0.00 dB at 6.5, 8 and 9.5 kHz).
- Gain 0.089 per oscillator. Calculated with the Web Audio biquad formulas so that the hat and ride levels match a band-limited square bank.
- Hat high-pass per song 6500-9500 Hz. The hat filters are chosen defaults; the paper does not give the hat filters.

### Cowbell

- Two squares at f and 1.4815 f (540 and 800 Hz on the drum cowbell), band-pass 1100 Hz, Q 3.4.
- Envelope: half level at 0.05 s, -20 dB at 0.127 s, -60 dB at 0.459 s; stop at 0.55 s.
- Sources:
  - Baratatronix, cymbal and hat synthesis (https://www.baratatronix.com/blog/606-cymbal-and-hi-hat-synthesis-nnfnz): about 50 ms to half level, then about 500 ms.
  - dfl/faust-examples pull request 1 (https://github.com/dfl/faust-examples/pull/1): a real 808 at -20 dB at 127 ms and -60 dB at 459 ms.
  - Werner, Abel & Smith 2014, "More Cowbell", AES 137th Convention: a sharp attack with a two-stage decay.
- The Drift Phonk cowbell lead (`cowlead`) plays the same two-square shape at the melody pitch (an octave up, and 1.4815 times it), with a 0.5 s ring and a tanh clip of 5. Chosen defaults.

### Toms

- Synth tom (`synthtom`, Acid and Synthwave default): a triangle tone at 0.4 and white noise at 0.35 through a 4-pole low-pass that falls from 5000 to 1200 Hz in 0.15 s. Source for the structure: SyntherJack, SDS-V voice board (https://syntherjack.net/sdsv-voice-board/): one VCO with triangle outputs, a noise generator, an SSM2044 4-pole filter, a noise sweep and a noise/VCO balance. The levels, the sweep and the tom pitches are chosen defaults. Measurement: the noise adds 1.5% of the energy in 2.5-7 kHz.
- Triangle tom (`tritom`, 16-Bit Arcade): the NES triangle channel, `f = f_CPU/(32*(t+1))` (NESdev wiki, APU Triangle, https://www.nesdev.org/wiki/APU_Triangle). 6 steps, pitch sweep 1.9 in 0.1 s, decay 0.28 s, level 0.245. The level is measured: the median of the percussion thread.

### Chopped break (Breakcore)

- Rules: "Break anchor" (Butler 2006), "Chopped syncopation" (Witek et al. 2014), "Slice variety" (Roads 2004).
- Each slice carries a ride tick (band-pass noise at 6600 Hz, Q 0.6, level 0.2) and a send of 0.25 to the gated reverb. Source: MusicRadar, "How to program an Amen-style break" (a recorded Amen break has a ride through the whole loop and a room sound). The levels are chosen defaults.
- Slices are pitched by a fourth, a fifth or an octave on 2 or 3 steps per bar. Stutter rolls step through 0, 5, 7 and 12 semitones (`STUTTER_SEMITONES`). Source: MusicRadar, Akaizer method.
- Backbeat slices play at 0.9 (`AMEN_ACCENT`) and other slices at 0.62 (`AMEN_GHOST`). Chosen defaults.
- All threads except the kick and the bass have a 120 Hz high-pass (`hpNonBassHz`), so the break does not fight the gabber kick. Source: RIPPLES (high-pass the break at 100-150 Hz and put a clean kick under it).
- The engine uses only synthesis, so it plays no recorded break.

### Other drum voices

The clap, snare, rimshot, shaker, open hat, 909 ride and noise voices are chosen defaults. Butler 2006 is a book on rhythm and meter and gives no synthesis values.

## 8. Voices

### FM and DX7 factory voices

The DX7 voices run in an AudioWorklet (`src/dx7core.js`). It is a port of the msfa engine (Apache 2.0): envelope rates and levels, operator feedback, the 32 algorithms, the pitch envelope and the pitch LFO. Sources: msfa (https://github.com/google/music-synthesizer-for-android) and Dexed (https://github.com/asb2m10/dexed). The patches are VCED records from the DX7 ROM1A cartridge (the first 145 of 155 bytes; the name is at byte 145).

- The ROM table holds the 14 patches that the instruments use: BRASS1, STRINGS1, EORGAN1, CLAV1, HARPSICH1, GUITAR1, MARIMBA, VIBE1, FLUTE1, STEELDRUM, KOTO, SYNLEAD1, BASS1, BASS2.
- The port has no amplitude LFO (msfa has none). TRNSP is not used, because the app gives the sounding pitch.
- Velocity 100 for all patches, 90 for GUITAR1 (`DX7_VELOCITY`).
- Level per patch (`DX7_LEVEL`): measured. The largest 50 ms RMS of each voice is matched to E.PIANO 1. The band shares of each instrument for the pattern search are measured from the same Node render.
- Level per thread (`DX7_THREAD_TRIM`): bass +4.7 dB, harmony -4.9 dB, hook -6.1 dB, counter +9.5 dB. Method: an offline render of the first four bars of the last climax of 62 songs, with each thread bus on its own channel and the K-weighted level per thread, against the median of the other voices of the same thread. After the trim (48 songs): -0.1, 0.0, -0.1 and -0.1 dB.
- Chord spread: DX7 chords play through three voice routes at pan -0.6, 0 and +0.6 (`HARM_SPREAD` 0.6).

E.PIANO 1 (`fmrhodes`) is built from the ROM1A data with the msfa/Dexed formulas:

| Operator | Frequency | Detune | Output level | Note |
|---|---|---|---|---|
| op1 | ratio 1.00 | +3 | | rates 96, 25, 25, 67 |
| op2 | ratio 14 | | 58 | |
| op3 | | | | |
| op4 | | | 89 | |
| op5 | | -7 | | |
| op6 | | +7 | 79 | break point 41, depth 19 |

- Envelope rates come from the `DX7_RATE_DB_PER_SECOND` table. Attack 1.5 ms. Hardware speed factor 1.113. Rate scaling 3.
- Dexed detune in cents per MIDI note: 36: 1.98, 48: 1.56, 60: 1.20, 72: 0.91, 84: 0.68.
- Modulation index per output level: `4*pi*2^(-(127-(ol+28))/8)`.
- Autopan 4.5 Hz, depth 0.55. Chosen default.

DX7 GUITAR1 velocity:

- Measurement: at velocity 100 the attack centroid at MIDI 60 is 1982 Hz (offline render of the worklet core, 1024-sample Hann window from the note start). This is 1.5 times E.PIANO 1 at the same velocity (1321 Hz). At velocity 90 the centroid is 1311 Hz.
- Velocity 90 is the measured match to the reference voice at the reference pitch. `DX7_LEVEL` 7.254 at velocity 90.
- Trade-off: a lower velocity is softer and duller.

FM guitar strum:

- The notes of a strummed chord start from low to high, 13 ms apart (`STRUM_STRING_SECONDS` 0.013).
- Source: Freire et al. 2018, "Strumming on an Acoustic Nylon Guitar ...", SMC (https://musica.ufmg.br/lapis/wp-content/uploads/sites/9/2019/04/Freire-et-al-smc2018.pdf), Table 3: 11, 13 and 23 ms from one string to the next in three players. 13 ms is the median. Table 6 gives 5 to 12.5 ms for 6-note strums at a moderate tempo.
- This applies to every voice with the strum play: the Karplus-Strong guitar (Karplus & Strong 1983, CMJ 7(2) 43-55), DX7 GUITAR1 and DX7 HARPSICH1.

Hook voice for a struck bar: DX7 VIBE1. Measurement: the added roughness against a tonic triad of sawtooths (Plomp & Levelt 1965 curve with the Sethares 1993 parameters, average over the seven degrees of natural minor at MIDI 70-80) is 0.087 for VIBE1, 0.085 for MARIMBA, 0.159 for TUBBELLS, 0.184 for a sawtooth and 0.273 for a Chowning bell. VIBE1 has 0% of its energy above 2.5 kHz (MIDI 63-82, first 2 s); TUBBELLS has 24%. Trade-off: the vibes are soft and less piercing in a dense mix. A song with the vibes hook cannot have the vibes counter-melody.

Log drum (Afro House bass, `logdrum`): Chowning 1973, "The Synthesis of Complex Audio Spectra by Means of Frequency Modulation", JAES 21(7) 526-534 (https://aes.org/publications/elibrary/elibrary-page/?id=1954). Wood drum: modulator at 0.6875 of the carrier (80 Hz : 55 Hz), an index burst of 25 that falls in 0.025 s. The fall time is a chosen default.

Per-song FM ratio for the FM voices: 1, 1.5, 2 or 3 (`fmRatio`). Chosen default.

### Other synthesized voices

| Voice | Values | Basis |
|---|---|---|
| Supersaw (`SAW7`) | 7 saws, detune -39.2 to +37.4 cents, center and side gains 0.212 and 0.208 | Szabo 2010, "How to Emulate the Super Saw", KTH (https://www.adamszabo.com/internet/adam_szabo_how_to_emulate_the_super_saw.pdf). Side offsets from Table 1 (-0.11002313 to +0.10745242), scaled by the 11th-order detune curve. Center gain `0.99785 - 0.55366*x`; side gain `-0.73764*x^2 + 1.2841*x + 0.044372`. Detune 0.7 and mix 0.75 are chosen defaults. Trade-off: no pitch-tracked high-pass and no random phase per note. |
| Juno-60 chords (`junostab`) | Saw 0.5, sub square 0.5 (one octave down), 4-pole low-pass as two Butterworth biquads (Q 0.5412 and 1.3066), chorus with a triangle LFO at 0.513 Hz and delays 1.66-5.35 ms (the second line with the inverted sweep), dry/wet 0.5, high-pass 150 Hz, stab 0.32 s, stab peak 1.0 | Juno-60 service notes (1983): one DCO with a saw and a sub square that a flip-flop divides. Electric Druid and AMSynths: the IR3109 filter has four poles. pendragon-andyh, Juno60 chorus analysis (https://github.com/pendragon-andyh/Juno60/blob/master/Chorus/README.md). Chosen defaults: sub level, dry and wet levels, high-pass, stab sweep and length. The stab peak is measured: the K-weighted level of the supersaw stab. |
| Hoover (`hoover`) | One saw with a steeper ramp (steepness at most 2, so it holds flat for 0-50% of each period), a pulse with a width sweep (threshold 0.8), a square sub one octave down, a 4-pole low-pass, a stereo chorus with the Juno-60 delay sweep. PWM LFO 6 Hz, chorus 1.2 Hz, levels 0.3, 0.3 and 0.25. | Roland Alpha Juno-2 owner's manual, 1985 (https://archive.org/details/synthmanual-roland-juno-2-owners-manual): Pulse 03 and Sawtooth 03 take an LFO sweep of the pulse width; the sub oscillator is one or two octaves down; the chorus has a rate; the sound chart lists the "What the" tone. Chosen defaults: the LFO and chorus rates, the width ranges, the levels and the sub one octave down (two octaves put 14% of the hook energy below 80 Hz, under the bass line). |
| Organ bass (`organbass`) | Triangle plus a sine at +19 semitones (ratio `2^(19/12)`), partial level 0.32 against 0.9, a 20 ms pitch click from one octave up, a 0.25 s decay to silence | Recipe from UKG and bass house production notes. The values are chosen defaults. Trade-off: the M1 "Organ 2" is a ROM sample, and this voice approximates it. |
| Game Boy wave bass (`gbwavebass`) | 32 samples of 4 bits, tone frequency `65536/(2048 - period)` Hz for an 11-bit period, each note rounded to the nearest period and played at the MIDI note (one 32-step cycle per tone period), level 0.925 (`GB_WAVE_BASS_LEVEL`), low-pass 6 kHz, attack 2 ms | Pan Docs, Audio Registers (https://gbdev.io/pandocs/Audio_Registers.html). Chosen defaults: the 4-bit sawtooth in the wave memory, the low-pass and the attack. Level measured on the bass bus in Chrome, MIDI 28 to 40: -6.41 dB K-weighted; the level is set so that the voice keeps the level it had one octave higher. |
| 8-bit triangle bass (`tribass`) | Triangle at the MIDI note, level 1.02 (`TRI_BASS_LEVEL`) | NES triangle channel: `f = f_CPU/(32*(t+1))` from a 32-step sequence (NESdev wiki, APU Triangle, https://www.nesdev.org/wiki/APU_Triangle). Level measured as for the wave bass: -7.33 dB K-weighted. |
| NES square lead (`nessquare`) | Duty 50%, `f = f_CPU/(16*(t+1))` for an 11-bit timer t, CPU clock 21477272/12 Hz, each note rounded to the timer, level 0.2, low-pass 9 kHz | NESdev wiki, APU Pulse (https://www.nesdev.org/wiki/APU_Pulse) and the cycle reference chart. Chosen defaults: the low-pass and the delay send. Level measured: -32.6 dB K-weighted, against -32.8 dB for the 8-bit pulse lead. |
| Pulse line (`linepulse`, 16-Bit Arcade counter) | Second pulse channel, 25% duty, `LINE_PULSE_LEVEL` 1.26 | NESdev wiki, APU Pulse. Level measured: the median of the counter thread (-27.5 dB). |
| Soft string, flute, marimba lines | See Counter-melody | Chosen defaults |
| Held bed (`sawbed`, Deep House) | Pump depth 8-10 dB, release 0.20-0.35 s, cycle 4 bars, ghost pump, cutoff 350-500 Hz low and 1800-2600 Hz high, resonance 1.2, level 0.2, detune 7 cents, drift 0.07 Hz, delay send 0.12, reverb send 0.3, pan +-0.6 (`BED_PAN`), high-pass 110 Hz, crossfade 30 ms at a render seam (`BED_SEAM`) | The bed is a deep house genre feature (Attack; MusicRadar). The values are chosen defaults. |
| Acid 303 (`acid303`) | Saw in 70% of songs, square otherwise; accents and slides | Chosen defaults |
| Wobble bass | Rate 4-8 Hz per song | Chosen default |
| Gate patterns (`trancegate`) | 3 fixed 16-step gates | Chosen default |

### Vocal chop

- Formants (`FORMANT`, Hz): a 850, 1220, 2810; e 610, 2330, 2990; i 310, 2790, 3310; o 590, 920, 2710; u 370, 950, 2670. Source: Peterson & Barney 1952, "Control Methods Used in a Study of the Vowels", JASA 24(2) 175-184, Table II, women's values (via the SFU Sonic Studio Handbook, Formant: https://www.sfu.ca/sonic-studio-webdav/handbook/Formant.html).
- F1 follows the pitch: `F1 = max(F1, f0)`. Source: Joliveau, Smith & Wolfe 2004, "Vocal tract resonances in singing: the soprano voice", Nature 427, 116 (https://newt.phys.unsw.edu.au/~jw/reprints/SopranoNat.pdf): when f0 is above R1, the singer tunes R1 to f0, up to 1 kHz. Above 1 kHz (octave doubles only) the engine extends the rule, which the paper does not measure.
- Drive: set per note from the band-pass response at each sawtooth harmonic, for an RMS of 0.35 into the shaper (`VOCAL_DRIVE_RMS`). Chosen default: over MIDI 63-99 and all vowels, the peak is 0.42-0.76, so no sample reaches the clamp of the curve.
- Level after the shaper: 0.42 (`VOCAL_CHOP_LEVEL`). Measurement: the K-weighted level of four notes on the hook bus, set to the median of nine other hook voices (-33.4 dB).
- The formant Q values 8, 10 and 12 are chosen defaults.
- Trade-off: at high notes the vowels are harder to tell apart, as in a soprano voice.

### Reverse cymbal

The reverse cymbal (`A.swell`) plays the TR-808 cymbal source backward. A reverse cymbal is a cymbal played backward (Loopcloud, "Essential Music Production Transition Techniques").

- Source: the six-oscillator metal bank through band-pass filters at 3440 and 7100 Hz (Werner, Abel & Smith 2014, section 4, band-pass filters 1 and 2 of the cymbal circuit), plus the white noise of the crash (high-pass 4500 Hz, `CRASH_HIGHPASS_HZ`).
- The level rises exponentially (a decay played backward) and stops on the downbeat.
- Peak 0.65 (`REVERSE_CYMBAL_PEAK`). Measurement: offline renders, -23.5 dB K-weighted over the swell, the level of a plain noise swell at peak 0.3. Sample peak 0.48-0.54. Spectral flatness at 2-12 kHz in the last 170 ms: 0.42-0.44, against 0.56 for plain noise, so the swell has more metallic content.
- Chosen defaults: the metal and noise feeds (1.3 and 0.42, the open-hat values), the band-pass Q of 1, the reverb send of 0.6.
- Trade-offs: the 808 has three bands with their own envelopes and high-pass filters; this voice uses two band-pass filters and one envelope. The filters do not move, because no opened source gives numbers for a crash that gets brighter when it plays backward.
- The DJ swell build end uses the same voice. The `revcym` rack slot of Breakcore is a different voice: noise high-passed at 5 kHz with a 2-step swell (chosen default).

## 9. Mix and master

### Thread buses and sends

- Every thread except the kick and the bass has a high-pass at 20 Hz, or at the genre value (`hpNonBassHz` 120 Hz in Melodic House and Breakcore). Melodic House source: "High-pass everything except the kick and bass (~120Hz)" (Beatportal, melodic house and techno guide).
- Each thread enters the shared reverb, the gated reverb and the delays through its own entry gain, which follows the mute and solo of the thread. A muted thread loses its effect tail too. Measurement (Breakcore seed 100, kick soloed in bars where the kick is silent): -42 LUFS on the master.
- Kick bus: a tanh shaper. Bass bus: `tanh(1.2 + 2.4*grit)`. Chosen defaults.
- Mono below about 150-200 Hz (Ben Rainey, mastering): the kick, the bass, the clap and the hook stay in the center. The engine has no mono filter.

### Sidechain duck

- The duck acts on the bass, harmony, hook and their reverb. Target `G.duck`, hold 55 ms, recovery time constant 65 ms.
- Measurement: in the 500-1500 Hz band of the melodic house reference (level folded on the beat grid, drops 2 and 3), the level falls 6.6-7.2 dB at the kick and is back within about 2 dB after a quarter of a beat (about 120 ms). The engine duck is back within 2 dB after about 125 ms (by computation).
- Depth 0.30-0.50: chosen default. A folded curve of the engine output does not isolate the duck, because the beat-locked rhythm of the hook and the arpeggio dominates it.

### Reverb and delay

- Main reverb: noise impulse response with a 2.6 s decay and a 20 ms pre-delay. Source: Peak-Studios, reverb in 10 steps: "a sensible working range" of 0.5 to 3 s for decay, 2 s or more for large halls, and 10-150 ms for pre-delay.
- Reverb send EQ: high-pass 600 Hz, low-pass 10 kHz, -3 dB bell at 2 kHz. Source: the "Abbey Road" reverb EQ (Production Expert).
- Reverb return `(0.32 + 0.25*E) * verb * space`, where E is the Intensity control. Melodic House `verb` 1.3; Chill at least 1.2; Dreamy at least 1.4. Dreamy has a longer reverb (Mo, Wu & Horner 2015); the amounts are chosen defaults.
- Gated reverb: 0.3 s impulse response. Chosen default.
- Ping-pong delay: low-pass 3.6 kHz, feedback 0.38, pan +-0.75, output 0.46, delay time min(1.4 s, 3 steps). Chosen defaults.

### Master chain

The master chain runs in this order. All values are chosen defaults unless a source is given.

| Stage | Values |
|---|---|
| Rumble high-pass | 26 Hz |
| 3-band compressor | Linkwitz-Riley split at 180 and 3800 Hz. Low: threshold -18 dB, knee 6, ratio 4, attack 0.008 s, release 0.14 s. Mid: -16, 10, 2.5, 0.015, 0.18. High: -17, 8, 3, 0.004, 0.09. |
| Exciter (parallel to the compressor) | High-pass 4500 Hz, tanh 3.5, high-pass 4500 Hz, gain `0.02 + 0.13*E^1.5` |
| 6-band trim | LR4 split at 60, 150, 400, 1500 and 5000 Hz (only for genres with a band trim; see below) |
| Trim | 0.5 times the master drive. The compressors add automatic makeup gain, so this trim sets the level into the clipper. |
| Song level | The leveler gain (see below) |
| Clipper | `tanh(1.15 + 0.5*grit)` |
| Limiter | Threshold -1.5 dB, ratio 20, attack 0.001 s, release 0.1 s |

Limiter release: 100 ms is the low end of 100-400 ms for a mastering limiter (Peak-Studios, compressor release time calculator, https://www.peak-studios.de/en/audio-kompressor-release-zeit-rechner/).

Measurement (muted, seed 5000, the densest bar that is not a build, about 3 s): the limiter reduces the gain by 0.8 to 1.2 dB, so dense bars are not squashed.

### Melodic House band trim

Melodic House has a band trim that is calibrated to the melodic house reference. Other genres take the direct path: no trim, master drive 0 dB, 20 Hz bus high-pass. The 6-band split gets no input for those genres, so its filters do no work.

- Target: the average band power of the three drops of the melodic house reference. Welch spectrum, 8192-point segments at 22050 Hz. Bands 20-60, 60-150, 150-400, 400-1500, 1500-5000 and 5000-11000 Hz, relative to the 20-60 Hz band: 0, -1.2, -6.1, -6.7, -11.7, -14.3 dB. Drop RMS -10.5 dB (mono), crest factor 11 dB, low-end peak at 43-56 Hz.
- Engine measurement: AnalyserNode on the master output (FFT 16384, no smoothing), muted, 12 s per song, only bars where the kick, bass and harmony play with no bass cut and no build. Seeds 20, 31, 47 and 58.
- Calibrated values (`bandTrimDb`): 0, -8.8, -12.1, +2.1, -0.2, +6.7 dB. Master drive -3.5 dB (`masterDriveDb`). Kick shape: pitch time 0.03 s, decay 0.5 s, drive 1.4.
- Calibration measurement (3 iterations, average of 4 seeds): 0, 0.4, -4.5, -5.8, -9.9, -13.1 dB (residuals 0.9-1.8 dB). Drop RMS -10.4 to -11.7 dB, crest factor 10.3-11.5 dB, sample peak 0.97-0.99. The spread between seeds (for example +4 dB at 60-150 Hz for seed 31) is larger than the residuals.
- A higher master drive gives a peak of 1.03 and an RMS of -6 to -7 dB: the clipper makes harmonics of the 50 Hz kick in the 60-400 Hz bands, which a trim before the clipper cannot remove.
- In 60-150 Hz the bass bus is about 6 dB above the kick bus, because the bass line plays the fifth and the octave above the root.
- Check with the held pads (seeds 20 and 47, climax bars, the page analyser): 400-1500 Hz is 1.7 dB over the reference on average, 150-400 Hz is 1.5 dB under it, and 60-150 Hz is 4 to 5 dB under it.
- Trade-offs: one reference track. The large low-mid cut shows that the voices put much energy at 150-400 Hz before the trim. The trim is calibrated without the held pads.

### Song leveler (Auto Gain)

- Measurement without the leveler (K-weighted level of the full bars, 2 seeds for each of 13 genres): songs differ by up to 7 dB, and two seeds of Deep House differ by 5 dB. A fixed trim per genre cannot remove the spread inside one genre.
- Target: -8.4 LUFS (`SONG_DROP_LUFS`), the average integrated loudness of the three drops of the melodic house reference (ffmpeg ebur128: -9.5, -7.7 and -8.1 LUFS).
- Rule: after two climax bars in a row with no DJ move, the song level moves half of the way to the target, at most 1 dB per bar, inside -6 dB to +3 dB. The level goes back to 0 dB at the start of each song. The leveler runs with and without Auto Mix.
- A level bar (`isLevelBar`) is a climax bar that is not a build, not beatless and not a fade, with no low kill, no DJ low-pass or high-pass, no roll, no brake and no live DJ control. Bars with the song's own filter moves count, because the target was measured on whole drops.
- Chosen defaults: the step share 0.5, the step limit 1 dB, the range -6 to +3 dB.
- Measurement in the browser (muted): the first drop bars start at -7.5 to -11.6 LUFS (five songs of four genres); after 4 to 7 bars they are at about -8 to -9.5 LUFS. Melodic House with the leveler settled (seeds 20 and 47): song level +2.0 and +2.1 dB, -8.4 and -8.1 LUFS, crest factor 9.1-9.8 dB, sample peak 0.99.
- Trade-offs: the level goes before the clipper, so a boost adds clipping. Afro House seed 47 needed +4.9 dB and still read -9 to -10.5 LUFS, so the boost stops at +3 dB. Melodic House gets about +2 dB, so its crest factor is lower than the calibrated 11 dB. The leveler cancels part of a loudness change from the Energy and Grit controls during the drops.
- Not used: a loudness target per genre (Beat Kitchen; Ben Rainey give deep house -10 to -12 LUFS, house -8 to -10, dubstep and Drum & Bass -6 to -8). The leveler gives all songs one loudness on purpose. The streaming rule of -14 LUFS and -1 dBTP is for uploads, and the app has no file export.

### Loudness meter

- ITU-R BS.1770-4 K-weighting (high shelf and RLB high-pass) as native IIR filter nodes after the limiter, both channels. Analyser nodes (FFT size 32768) are read from the main thread every 200 ms. The meter needs no AudioWorklet, so it works when the page opens from disk.
- Loudness `= -0.691 + 10*log10(msL + msR)`, where msL and msR are the average squared sample values of the two channels.
- Check: a full-scale 997 Hz sine in one channel reads -3.010 LUFS (the standard gives -3.01).

### Stereo width

- Chord notes spread across the stereo field over +-0.6 (M1 piano per note; DX7 chords through three routes). Pad saws pan +-0.8. Bed oscillators pan +-0.6. Kick, bass, clap and hook stay in the center.
- Measurement (side level against mid level on the master, 6 s, muted): a Deep House drop reads -9.5 dB in 400-1500 Hz. The club reference reads -3 to -4 dB with an L/R correlation of 0.87-0.91. A Melodic House drop reads -24.9 dB, because its mid band is mostly mono parts.
- Trade-offs: the pads are 1.8 dB lower in a mono sum than at the center (equal-power panner). A delayed-copy widener is not used, because at the needed gain it colors each speaker with a comb filter (about +4/-8 dB every 83 Hz). No width automation: the side/mid ratio of the melodic house reference (-15 dB in the intro, -6 dB in the drops) is one track only.

### Density and masking

- Rule: the held bed rests in bars where the counter-melody plays. Source: Huron 2001 p. 46 (Principle of Limited Density: three or fewer concurrent voices for parts that are easy to tell apart; Fig. 14 on p. 45) and p. 39 (tones with onsets that are not together are heard as separate events).
- Measurement (30 songs per genre): with this rule every genre has at most 9 threads and 4 pitched streams at once. The Deep bed rests in about 16% of Deep bars.
- Rule "Not too crowded" in the mix pass: at most 4 threads with hits on one step (5 in Breakcore). Chosen default.

### Lo-Fi texture

Vinyl crackle of 48 clicks per 4 s per channel (about 12 per second), high-pass 600 Hz, with no continuous hiss. A hiss at 0.002 was measured as a constant floor near -61 dB above 8 kHz at the output, because the band compressors raise it in quiet passages, and it was heard as a defect. Tape wow: depth 0.3 ms at 0.5 Hz (a peak pitch change of about 0.1%). All values are chosen defaults. Trade-off: every genre passes through the fixed 4 ms wow delay, and the crackle plays on the live side only.

### Audio load and render-ahead

- The music side (voices, thread buses, reverbs, delays and the duck) renders ahead of the live clock in OfflineAudioContexts, in steps of 12032 frames (`RENDER_STEP_FRAMES`). The live thread runs only the DJ stage, the master and the meter. The synthesis is the same code. Check (Deep House seed 4242, 6 s of a drop, muted): song RMS -6.03 dB rendered against -6.01 dB live.
- Parts (`RENDER_PARTS`): drums; bass and bed; harmony; hook and throw delay; counter and effects; one part for all DX7 voices. The kick sends its duck to all parts. Measurement in Chrome: plain offline contexts render in parallel (one 246 ms, three 274 ms), but contexts with an AudioWorklet render in series (one 263 ms, three 1020 ms), so only one part loads the DX7 worklet.
- Chosen defaults: lead 1 s (up to 3 s, +0.5 s after each clock pause), start 0.4 s after Play, handoff at most 1 s, segment 30 s, tail 4 s, fade 1 s, low mark 0.08 s, resume at 0.5 s. With `?liveSynth` (render-ahead off) the output buffer is 50 ms (`OUTPUT_BUFFER_SECONDS`); otherwise the 'playback' latency hint.
- Trade-offs: thread mutes, Intensity, Sound Grit, Drum Roll and the planned filter moves act about 1 to 3 s after the user input. The DJ board acts on the live sound: Brake in the last 1.5 beats of the bar that plays, Loop Roll from the next 16th step, the other controls at once. A tail longer than 4 s after a seam fades out. If the render falls behind, the clock pauses until 0.5 s is ready.

## 10. DJ stage and automatic DJ moves

### DJ stage

| Control | Values | Source |
|---|---|---|
| Low and high kill | Full cut, 12 dB/oct, turning points 220 Hz and 2.4 kHz (Q 0.7071) | Allen & Heath Xone:92 Mk2 user guide |
| EQ | Three bands, -26 dB to +6 dB. Low shelf 220 Hz, mid bell 1.8 kHz, high shelf 2.4 kHz | Pioneer DJM-A9 and DJM-900NXS2 manuals (range); Xone:92 Mk2, music channel (frequencies). The bell Q of 0.7 is a chosen default. |
| Filter | One knob: counterclockwise lowers the low-pass cutoff, clockwise raises the high-pass cutoff. End points 200 Hz and 5 kHz. | Pioneer DJM-A9 and DJM-900NXS2 manuals, color FX FILTER. The end points are chosen defaults. |
| Echo throw and echo out | Echo of one beat, feedback 0.5, high-pass 430 Hz, low-pass 6.6 kHz | Attack, transition FX, p. 10 |
| Vinyl brake | 1.5 beats (power down 1/4D); delay curve `t^2/(2*d)` | MusicRadar, synced tape stop |
| Loop roll | Repeats at 1, 1/2 (default), 1/4 or 1/8 beat; delay of the loop length minus 128 frames | Pioneer DJM-900NXS2 manual, Beat FX ROLL (1/16 to 16 beats). A delay in a feedback cycle adds one render block, so the delay is one block shorter. Measurement: the output repeats at the exact beat fraction (correlation 1.0). |
| Keys | Q bass kill, W high kill, E echo throw, R hold for loop roll, B brake, D Drum Roll, N echo out to the next song | Chosen default |

The DJ board shows each move that the song plays by itself as an outline on the control.

### Breakdowns

Each breakdown takes one kind (`BREAKDOWN_KINDS`). A kind does not repeat in one song.

| Kind | Values | Basis |
|---|---|---|
| bloom | Low kill (the sub falls by about 50 dB); low-pass `1700*(20000/1700)^min(1, x/0.85)`, open at 85% of the breakdown | Measurement: a breakdown of the melodic house reference |
| vacuum | One line only in the first third; cutoff 2200 to 3300 Hz in the first 67%, open by 80%. Only in breakdowns of 8 bars or more. | Measurement: a breakdown of the melodic house reference |
| classic | | Chosen default |
| pulse | | Chosen default |

Breakdown end (`planBreakdownEnds`):

- Source: Smith 2024, "Breakdowns and the Aesthetic of Disorientation in Festival-House Music", Twentieth-Century Music 21(3), 421-447. The breakdown of deadmau5 "Everything Before" has a bass layer that stops for the last two bars and an offbeat sound in a three-semiquaver pulse against the beat. The article names the model disorientation followed by clarification.
- In the engine: in a breakdown of 8 bars or more, a closed hat (level 0.24, pan -0.35) plays every 3 steps over the last 4 bars, with the step count from the song start. The bass, when the breakdown has one, is off in the last 2 bars.
- Chosen defaults: the chance of 0.5 per breakdown, the hat as the sound, the level and the pan. Measurement over 200 test songs: 69 breakdown ends, 24 with the bass drop.

Beat turn (`planBeatTurn`):

- Source: Butler 2001, "Turning the Beat Around: Reinterpretation, Metrical Dissonance, and Asymmetry in Electronic Dance Music", Music Theory Online 7(6), par. 9 and 14. In Underworld "Cups" a drumbeat enters one eighth note off the established measure. The hearing becomes definite after eight bars.
- In the engine: in one beatless breakdown with the hook, the hook plays 2 steps (one eighth note) late through the breakdown, the build and the first 8 bars of the next groove.
- Chosen defaults: the chance of 0.35 per song and the hook as the shifted part. Measurement over 200 test songs: 47 songs use it.

### Builds

| Part | Values | Source |
|---|---|---|
| accel roll | 1/4, 1/8, 1/16, 1/32, a quarter of the build each | MusicRadar, "8 drop recipes" |
| ramp roll | 16ths, velocity from 16/127 to full | MusicRadar, snare roll |
| thirds roll | 4 quarters, 4 eighths, 8 sixteenths in the last two bars | Attack, "10 snare rolls" |
| kick roll | Kick from 1/4 to 1/8 in the last 4 bars; four-on-the-floor genres only, not Trance | Attack, breakdown recipe |
| triplet roll | 12 eighth-note triplets, each 1 semitone lower; Drift Phonk only | MusicRadar, trap build |
| five hits | Five syncopated snare hits on steps 0, 3, 6, 10, 13 at 0.7 | Solberg & Dibben 2019. The steps and the velocity are chosen defaults. |
| noise riser | Noise low-pass 1 kHz to 10 kHz over the build | MusicRadar, build-up and breakdown |
| pitch riser | Two saws 7 semitones apart, high-pass 400 Hz, up one octave | MusicRadar, basic synth riser |
| Shepard riser | 4 saws an octave apart, low-pass 3000 Hz, 1 octave per build | Attack, endless riser |
| open filter | Low-pass from 200 Hz to 20 kHz | MusicRadar, build-up and breakdown |
| low cut | High-pass from 20 Hz to 400 Hz | Chosen default end value |
| bass climb | See Bass | Measurement: the club reference |

- Calm genres use the open, none and bass climb risers. Other genres use noise, pitch, Shepard, open, low cut and bass climb.
- Riser level 0.2, riser reverb send 0.5. Chosen defaults.

Build ends:

| End | Values | Source |
|---|---|---|
| gap2, gap1, gapBar | Silence of 2 beats, 1 beat, or 1 bar (gapBar only in sections of 8 bars or more) | MusicRadar, "8 drop recipes"; Wikipedia, "Drop (music)", note 16 (some build-ups end with a bar of silence) |
| brake | 1.5 beats | MusicRadar, synced tape stop |
| stutter | 1/32 stutter from step 8 | MusicRadar, vocal stutter |
| wash | Echo wash in the last 3 bars | Attack, wash recipe |
| swell | Reverse cymbal (see Voices) | Attack, breakdown recipe |
| loopRoll | 1/2 beat from step 8, 1/4 beat from step 12 | Pioneer DJM-900NXS2 manual (ROLL values). The order is a chosen default. |

### Other automatic moves

- Echo out before a beatless section: chance 0.6. The last quarter of the bar goes into the echo. Source: Attack, transition FX. The chance is a chosen default.
- Long bass cut: 8 bars before the next groove, at most once per song, in sections of 16 bars or more, chance 0.3. Source: MusicRadar, "DJ EQ and filter tricks" (an eight-bar bass cut builds tension; bass cuts work better when they are rare). The chance is a chosen default.
- Short bass cut: 1 or 2 bars at the end of a groove, chance 0.5. Source: MusicRadar, "DJ EQ and filter tricks". The chance is a chosen default.
- Outro: the music low-pass moves from 18 kHz to 1 kHz (`OUTRO_CUTOFF_HZ`). It acts on the harmony, hook, bed and counter; the drums and bass stay. Measurement: the outro of the melodic house reference. The end value of 1 kHz is an approximate reading.

### Auto Mix

Auto Mix is off at the start. When it is on:

- Auto Mix fires at step 12 of the last bar. One beat goes into the echo (feedback 0.5, high-pass 430 Hz, low-pass 6.6 kHz: Attack, transition FX), the music stops one beat later, and the next song starts.
- Mix-in (`planMixIn`): the next song comes in under a low-pass that opens from 300 Hz to 20 kHz over 8 bars. Source: MusicRadar, "DJ EQ and filter tricks" (the incoming track starts muffled and the filter opens slowly). The filter stops at the first bar that has its own filter, so two filters do not stack. The start cutoff and the 8 bars are chosen defaults.
- Key: the next song takes one of the four safe moves of the Camelot wheel from the key at the end of the last song (the same key, one number either way, or the relative key of the other letter). Source: Mixed In Key, "How to Use the Camelot Wheel for Harmonic Mixing". Minor, Dorian and Phrygian map to letter A; major and Lydian to letter B. The mapping by the third is a chosen default, so a Dorian or Lydian song has one note more or less than the Camelot key of its tonic.
- Energy Boost: every fourth song change (`ENERGY_BOOST_EVERY` 4) moves two numbers up with the same letter, a whole tone up. Source: Mixed In Key, "Change DJ Set Energy With the Camelot Wheel" (use it in moderation). The count of four is a chosen default. The -5 and +7 moves are not used, because the same sources call them dramatic.
- Tempo: see Tempos and swing.
- Without Auto Mix, a song ends, pauses and goes back to bar 1.

## 11. Beat switch

- Source: Cobb 2025, "Switch Up the Groove: Idiosyncratic Approaches to Form and Texture in Recent Popular Music", Music Theory Online 31(2) (https://www.mtosmt.org/issues/mto.25.31.2/mto.25.31.2.cobb.html). Beat switching puts contrasting grooves side by side to set up separate formal regions [2.5]. In compound AAB form the switch opens the final section of a song [0.1], [2.7], [3.7], [4.5]. The new groove can be a half-time feel [3.6] or a trap beat [2.5]. In two examples a silence comes before it [0.1], [2.7].
- In the engine: the switch plays in the first `min(8, len - 4)` bars of the final section (not in a hybrid section and not in a section marked with no switch). It changes the drum mode (`SWITCH_MODE`): four, twostep, breakcore, boombap, tresillo and eightbeat switch to halftime; halftime switches to twostep. The Beat Switch control is on at the start.
- Plot twist form (`MultiSwitch`): the final chapter is a hybrid that plays the half-time variant in bars 3-4 of every 4 bars.
- Lead-in: in the bar before the switch, when the switch is on, the music stops at step 8 (`SWITCH_GAP_FROM_STEP`) and a reverse cymbal rises over the last half bar to the switch downbeat. A longer gap that is already in that bar stays. Sources: Loopcloud, "Essential Music Production Transition Techniques" (the drum loop is taken out for half a bar or a full bar before the chorus; reverse cymbals build into a new phrase); Wikipedia, "Drop (music)", note 16; Cobb 2025 [0.1], [2.7].
- Chosen defaults: the return to the main groove after at most 8 bars (in Cobb's examples the new groove stays to the end of the song), the half bar of silence and the swell in the silence (Loopcloud lists the two as separate moves).
- Trade-offs: Cobb studies hip-hop and pop with EDM influence; the search found no primary source for club drops with a beat switch. Cobb's examples also change tempo and key; the engine does not. Every form has the lead-in, so the switch is an announced change more than a surprise.

## 12. Pattern search

### Rules

Each rule is a function with a weight (`makeRule(n, w, src, why, f)`). The score of a pattern is the weighted average of its rule scores. The weights are chosen defaults (see Chosen defaults).

| Thread | Rule | Weight | Source |
|---|---|---|---|
| Mix pass | Clear mix | 2 | Plomp & Levelt 1965 |
| Mix pass | Not too crowded | 2 | Chosen default |
| Mix pass | Answers the chords | 1.6 | Butler 2006 |
| Kick | Genre pulse anchor | 4.2 | Butler 2006 |
| Kick | Kick count | 2 | Chosen default |
| Kick | Room to ring | 1.5 | Chosen default |
| Kick | Pickup push | 1 | Chosen default |
| Chopped break | Break anchor | 3 | Butler 2006 |
| Chopped break | Chopped syncopation | 2.5 | Witek et al. 2014 |
| Chopped break | Slice variety | 2 | Roads 2004 |
| Chopped break | Busy but breathing | 1.5 | Chosen default |
| Backbeat | Backbeat | 4 | Butler 2006 (Toussaint 2005 in tresillo mode) |
| Backbeat | Clear of beat 1 | 2 | Chosen default |
| Backbeat | Ghost hits | 1.5 | Chosen default |
| Backbeat | Ghosts stay soft | 1.2 | Witek et al. 2014 |
| Time (hats) | Steady pulse | 3 | Butler 2006 |
| Time (hats) | Hit count | 2 | Chosen default |
| Time (hats) | Equal gaps | 2 | Toussaint 2005 |
| Time (hats) | Half-bar repeat | 1 | Butler 2006 |
| Time (hats) | Accent pattern | 2 | Chosen default |
| Cymbal | Swells into the beat (reverse cymbal) | 3 | Solberg & Dibben 2019 |
| Cymbal | Crash on the one | 3 | Chosen default |
| Cymbal | Ride pulse | 3 | Butler 2006 |
| Cymbal | Upbeat lift | 3 | Butler 2006 |
| Cymbal | Hit count | 2 | Chosen default |
| Cymbal | Clear of kick and snare | 2 | Chosen default |
| Color | Equal gaps | 2 | Toussaint 2005 |
| Color | Medium syncopation | 2.2 | Witek et al. 2014 |
| Color | Fills the gaps | 2 | Butler 2006 |
| Color | Hit count | 1.5 | Chosen default |
| Color | Ghost-note bounce | 1.5 | Chosen default |
| Color | Rhythm necklace | 5 | Toussaint 2005 |
| Color | Tresillo cell | 1.8 | Toussaint 2005 |
| Bass | Moves with the kick / Leaves room for the kick | 3 | Plomp & Levelt 1965 |
| Bass | Root and octave jumps | 2.5 | Chowning 1973 |
| Bass | Note count | 2 | Chosen default |
| Bass | Elastic syncopation | 2.2 | Witek et al. 2014 |
| Bass | Accents and slides (303) | 1.5 | Chosen default |
| Harmony | Starts at home | 3 | Krumhansl & Kessler 1982 |
| Harmony | Strong root moves | 2.5 | Tymoczko 2011 |
| Harmony | Smooth voice leading | 2.5 | Tymoczko 2011 |
| Harmony | Chord variety | 2 | Chosen default |
| Harmony | Mood color | 1.5 | Chosen default |
| Harmony | Chord rhythm | 2 | Szabo 2010 (as cited by the rule) |
| Hook | Fits the chords | 3 | Plomp & Levelt 1965 |
| Hook | Small steps | 1.8 | Huron 2001 |
| Hook | Genre hook flow | 2.2 | Chosen default (Markov tables per genre) |
| Hook | Question and answer | 2.4 | Caplin 1998 |
| Hook | Note count | 1.5 | Chosen default |
| Hook | Syncopated bounce | 1.5 | Witek et al. 2014 |
| Hook | Rising lift (Uplifting mood) | 1.2 | Collier & Hubbard 2001 |

Rising lift: Collier & Hubbard 2001, "Musical scales and evaluations of happiness and awkwardness: effects of pitch, direction, and scale mode", American Journal of Psychology 114(3) 355-375 (https://pubmed.ncbi.nlm.nih.gov/11641885/): ascending scales were rated as happier and brighter than descending scales. Chosen defaults: the shape of the rule (the average pitch of the second half bar against the first), the weight 1.2 and the scale of 4 scale steps. Limit: the stimuli were scales, not hooks.

### Eight starts

- Method: random-restart hill climbing. The first pass climbs from `SEARCH_STARTS` = 8 random starts and keeps the best pattern. The second pass (the mix pass) refines one pattern.
- In Weave Mode only the first start plays bar by bar. The seven other starts run at once when the first start ends, so the weave keeps its length.

Measurement 1: 78 songs (6 seeds for each of the 13 genres), `node tools/measure/searchfit.js`. The search with 8 starts gives an average fit of 96.0% and an average weakest thread of 87.7%, at 128 ms per song (Node 24).

Measurement 2: 312 threads (3 seeds for each of the 13 genres), `node tools/measure/searchcompare.js`. The fit is the score of one thread against its rules.

| Search | Average fit | 10th percentile fit | Evaluations per thread | Time per thread |
|---|---|---|---|---|
| 4 starts | 95.3% | 88.2% | 3850 | 10 ms |
| 8 starts | 96.0% | 90.6% | 7817 | 21 ms |
| 16 starts | 96.1% | 90.6% | 15448 | 40 ms |
| 32 starts | 96.3% | 90.9% | 30355 | 80 ms |
| Parallel tempering, 4 or 5 temperatures, budget of 16 starts | 96.1-96.3% | 90.6-91.2% | about 15750 | about 210 ms |

- Parallel tempering (temperature ladders from 0.03 to 5 times the median score change of one move, 0.0496) gives the fit of 16 to 32 starts at the evaluation count of 16 starts, and takes about 5 times the time of 16 starts. The engine does not use it.
- The count of 8 starts is a chosen default at the knee of the table: past 8 starts, each doubling adds 0.1 to 0.2 points for twice the time.
- Trade-off: the fit measures how closely a pattern follows the rules. A higher fit does not prove a better song, and patterns that follow the rules more closely can sound more alike.

### Voice band values

The pattern search uses the band shares of each voice to score masking ("Clear mix", "Fits the chords"). The band shares are measured from offline renders of each voice (Node renders of the formulas, or of the DX7 worklet core). Examples:

| Voice | Band shares (six bands) |
|---|---|
| DX7 VIBE1 | 0.00, 0.00, 0.83, 0.17, 0.00, 0.00 |
| DX7 GUITAR1 (velocity 90) | 0.00, 0.04, 0.77, 0.17, 0.01, 0.01 |
| Hoover | 0.00, 0.30, 0.48, 0.17, 0.04, 0.00 |
| 8-Bit Triangle Bass (stored values) | 1.03, 0.32, 0.06, 0.02, 0.00, 0.00 |
| Game Boy Wave Bass (stored values) | 0.27, 0.29, 0.29, 0.28, 0.26, 0.09 |

The two chip basses: band shares measured on the bass bus in Chrome (MIDI 28 to 40, 0.3 s notes, FFT 2048 every 50 ms, bins under -85 dB left out, as in the live thread taps), then scaled so that the six values keep the total of the estimate that they replace (1.43 and 1.48). The app scales the stored values to the measured level of each thread, so only the shape of the six values has an effect.

## 13. Genre signatures

Each genre has a tempo range, a swing range, a drum mode, modes and a rack of voices (see the tables in sections 1 and 7). A rack slot takes an alternate voice in 35% of songs (chosen default). The rack choices are chosen defaults unless a source is given here.

| Genre | Signature | Basis |
|---|---|---|
| Deep House | Dorian or minor; calm; parallel chord shape; 7th at the bottom; kick shelf; held saw bed | Attack, deep house chord articles; bed: Attack, MusicRadar. The genre notes ask for a smooth, rolling, plucky bass, so the rack has no FM donk bass. |
| Melodic House | Minor or Dorian; reverb 1.3; rhythm necklace; pad sweep; band trim; 120 Hz high-pass; root from MIDI 25; rumble kick in 50% of songs | Beatportal (an arpeggio in the key with delay and reverb, layered pads); The Producer School; EDM Tips; Toussaint 2005; the melodic house reference |
| Bass House | Phrygian or minor; FM donk bass | Intricate rhythms and aggressive timbres, so the rack has no soft DX7 Bass 2 |
| Acid Techno | Hard kick, clap, metal hat, 909 ride, synth tom, 303, trance gate, Hoover; gated supersaw chords | Chosen defaults |
| Piano House · UKG | 909 kick, rim, metal hat, open hat, shaker, organ bass, M1 piano, vocal chop | Attack, "Beat Dissected: UK Garage" |
| Breakcore · Glitch | Gabber kick, chopped break, metal hat, reverse cymbal, rim, FM bass, shimmer, DX7 vibes; DX7 harpsichord alternate | MusicRadar, Amen-style break; RIPPLES |
| Lo-Fi Chillhop | Boom-bap; backbeat 8 ms late; tape texture; bass level 0.36 | Character and warmth over a clean sound, and a felt piano, so the rack has no bright M1 piano |
| 80s Synthwave | Eight-beat, straight; Juno pad (also in the dreamy and chill moods; stabs otherwise) | Attack, "Synthwave Drums" |
| Drift Phonk | Half-time; bass moves with the kick; 808 kick, 808 glide bass, dark pad, cowbell lead | FL Studio manual; Output, best plugins for phonk (a long, gliding, saturated sub-bass). Aggressive and not too clean, so the rack has no soft vibes hook. |
| Afrobeats · Amapiano | Tresillo; log drum bass; DX7 clavinet alternate | Toussaint 2005; Chowning 1973 |
| 16-Bit Arcade | Triangle kick, noise snare, noise hat, noise crash, triangle tom, triangle bass, pulse arpeggio, pulse lead; Game Boy wave bass and NES square alternates; Pulse Line counter-melody | Chiptune drums use mainly the noise and triangle channels; complex waveforms sound out of place. NESdev wiki; Pan Docs. |

Not in the engine: recorded samples (the engine uses only synthesis); the 303 accent bump and the 18 dB/oct slope (no primary source); saxophone (needs physical modelling); a Genesis FM voice (no patch source); a sourced wobble recipe (tutorials only). Genre gaps that need new voices: a breakbeat in Drum & Bass, a Reese and a pad in UKG, a clap or snare in Afro House, a closed hat in Lo-Fi.

## 14. Chosen defaults

These are design values. They set how songs differ from each other, or how the app behaves. They are not facts about music, so no study can give them. Each section above marks its own chosen defaults with the trade-off. The general design values are:

| Value | Trade-off |
|---|---|
| Rule weights (all `w` values in `makeRule`) | A higher weight makes the search keep that rule at the cost of the others. The weights are set so that no rule wins every search. |
| Rack alternates: 35% per slot | More timbre variety, but fewer songs use the core voice of the genre. |
| Per-song random ranges: bass root share 0.58-0.88; FM ratio 1, 1.5, 2 or 3; wobble 4-8 Hz; acid saw 70%; 3 gate patterns; sparse mode 50%; kick decay 0.9-1.1; hat high-pass 6500-9500 Hz; color pan +-0.2 to 0.45; color ghost level 0.25-0.52 | Wider ranges give more variety and a higher chance of a song that does not sound like the genre. |
| Section treatments: 8 kinds, no repeat in the last 2 sections | Sections with the same layers sound different, but the treatments add changes that a producer may not make. |
| Planner chances: key change 50%, slower chorus harmony 50%, sentence or period 50%, drum cut 50%, late hook 45%, fill gap 25% | A common move loses its effect; a rare move gives less variety. |
| Section length costs and the scale limits (0.4, 4 and 64 bars) | They decide which sections stretch first when the target length changes. |
| Mode per genre, hook Markov tables, "Chord variety", microtiming offsets | They shape each genre with no corpus behind them. |
| Master stages: compressor, exciter, clipper, Sound Grit curves, limiter threshold, rumble high-pass, drive shapers, autopanner, gated reverb, ping-pong delay, delay throws, tonal tilt | Tuned by level measurement, not by a source. |
| DJ chances: echo out 0.6, long bass cut 0.3, short bass cut 0.5, beat turn 0.35, breakdown end 0.5; the pulse and classic breakdown kinds | More moves make songs livelier, but a DJ uses them with care. |
| Interface: song length 1 to 7 minutes in 30 s steps (default 2 to 4), keys, filter knob end points, Intensity 70 and Sound Grit 55 at the start | Values for use, not for sound. |
