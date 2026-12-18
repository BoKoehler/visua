# VISUA

**An audio-reactive visual engine that reads the whole song and cuts the visuals to it like an editor.**

Drop in a track and VISUA maps it before it reaches the chorus: tempo, beat grid, bars, downbeats, key, sections (intro, verse, build, drop, break, outro), drum hits and vocal onsets. A director then uses that map to change scenes on section boundaries and slam a cut on the exact frame of each drop. Synced lyrics are typeset like a lyric-video edit, and the whole thing exports as a video ready for social media.

Everything runs in the browser, on your device. Nothing is uploaded. There is no build step.

## What makes it different

Most visualizers react to loudness in the moment. VISUA knows what is coming next.

| Typical visualizer | VISUA |
| --- | --- |
| Reacts to the current FFT frame | Analyses the whole file first (a second or two for a typical track, in a background worker) and merges that song map with live analysis every frame |
| Random or timed preset changes | Scene changes land on section boundaries and every drop is a hard cut; the edit is seeded per song, so the same track always gets the same edit |
| "Beat detection" = volume spikes | Spectral-flux onsets per drum band, an autocorrelation tempo estimate, dynamic-programming beat tracking, a grid fitted by least squares, downbeats and an 8-bar phrase clock |
| Builds look like everything else | Tension rises through builds (desaturation, compression, spin, zoom-in) with an on-screen **DROP IN 4… 3… 2…** countdown, then everything releases on the drop |
| Lyrics as a plain overlay, if any | Lyrics are composited inside the camera, so they glow, shake and RGB-split with the edit. Words are timed to detected vocal onsets |
| Colours from a preset | Palette pulled from the album art (k-means), or from the song's key on the Camelot wheel, so harmonically close songs get close colours |
| Screen-capture to share | Built-in 16:9, 9:16 and 1:1 video export with audio, including a whole-song export |

## Features

**Song reading**
- Offline analysis in a Web Worker: an STFT with per-band noise floors gives spectral-flux onsets for kick, snare and hats.
- Tempo by autocorrelation with a log-tempo prior, Ellis dynamic-programming beat tracking, then the grid is regularized and its phase locked to kick and snare energy.
- Downbeats from chroma change and low-end onsets.
- Sections from Foote novelty plus energy novelty on bar-synchronous features. Each section is labelled from its relative energy, and drops are snapped to the biggest energy jump.
- Key estimated with Krumhansl–Kessler profiles, shown as a note name and Camelot code.
- Live analysis every frame: an 8192-point log spectrum with automatic gain and spectral tilt, 6 bands with their own gain control, onset detectors, chroma and spectral centroid.
- Microphone and tab-audio capture get a real-time beat tracker (autocorrelation plus a phase-locked loop) and an estimate of song structure from loudness.

**Visuals** (WebGL2, HDR pipeline)
- **NEBULA**: up to 1M GPU particles that morph between forms, each particle tied to one frequency band.
- **HALO**: radial spectrum with echo rings from spectral history, god rays and the album art at the core.
- **HORIZON**: a terrain mesh made from the spectrogram, under a striped sun.
- **LIQUID**: a real-time Navier–Stokes fluid with eight band emitters; kicks punch the ink.
- **WARP**: a raymarched polygon tunnel whose frames light up with the spectrum.
- **PRISM**: a feedback kaleidoscope built from an oscilloscope ring and a spectrum ring.
- Post-processing:
  - mip-chain bloom, ACES tonemapping, chromatic aberration, grain, vignette and letterbox;
  - edit moves: zoom punches, shake and roll, glitch slices, flashes, inversion, echo trails;
  - transitions: a light crossfade that brings in the next scene's highlights first, a zoom punch-through, RGB-tearing glitch slices and an ink dissolve with a palette-coloured edge;
  - drops land as one white frame that clears in about 0.2 s, then the camera keeps moving with the impact.
- Adaptive resolution keeps the frame rate up, and the Reduce flashing option tones down strobing.

**Lyrics**
- Sources, in order: synced lyrics embedded in the file (ID3 SYLT, or LRC inside USLT, FLAC or MP4 tags), then an automatic lookup on [LRCLIB](https://lrclib.net), then manual search or your own `.lrc` file. Enhanced LRC word timing is supported.
- Line-synced lyrics get word timing estimated from syllables, then snapped to detected vocal onsets.
- **EDIT**: kinetic poster typography. Rows are scaled to a common width and key words take the accent colour. Words enter as they are sung, and each line picks an entrance: slam (overshoot, blur and an outline echo), mask-rise (out from behind a matte) or tracking (letter spacing collapses). Drops always slam.
- Text stays readable on any scene: the glyphs are composited after tone mapping, over a contact shadow and a scrim that deepens on bright backgrounds.
- **KARAOKE**: soft word-fill sweep, held notes lift and glow, neighbouring lines are softly blurred, spring scrolling.
- **MINIMAL**: a single clean line over a soft bottom gradient (karaoke gets a side gradient).
- Four typefaces, adjustable size and sync offset, and a title card at the start of each track.

**Cover art and colour**
- Embedded artwork is used first. Without it, VISUA looks the cover up on the iTunes Search API, then MusicBrainz and the Cover Art Archive, preferring the original release over remix or live covers.
- The palette is extracted from the cover (k-means in a perceptual space; black-and-white covers get a tinted monochrome palette). With no cover at all, it follows the song's key.
- Online lookups send only the title, artist and duration. The audio never leaves your device. One switch in Settings → Lyrics turns all lookups off.

**Interface**
- Glass interface that hides itself while the music plays.
- The timeline shows the 3-band waveform with section strip, drop markers and lyric ticks.
- The telemetry panel shows BPM, key, section, beat position, drum hits, tension and energy.
- Settings persist between sessions. Works on mobile.

## Use it

Serve the folder with any static server. ES modules and workers do not load from `file://`.

```bash
python3 -m http.server 8000
```

Then open http://localhost:8000, and add `?demo` to start the bundled demo track right away.

**Deploy to GitHub Pages:** Settings → Pages → Deploy from a branch → choose the branch and `/ (root)`. The `.nojekyll` file is already in place.

### Keyboard

| Key | Action |
| --- | --- |
| `Space` | Play / pause |
| `←` `→` | Seek 5 s (`Shift` for 15 s) |
| `1`–`6` | Pick a scene |
| `A` | Back to the auto-director |
| `L` | Cycle lyric style (edit, karaoke, minimal, off) |
| `[` `]` | Lyrics 50 ms earlier / later |
| `R` | Start / stop recording |
| `S` | Settings |
| `F` | Fullscreen |
| `H` | Hide the interface |
| `M` | Mute |

### Recording

Choose a frame in **Settings → Export** (16:9 at 1920×1080, 9:16 at 1080×1920, 1:1 at 1080×1080, or your screen size). Then press `R`, or use **Export whole song**, which rewinds, records to the end and saves automatically. The video records in real time, so keep the tab visible while it runs. Chrome and Edge save MP4 where they can encode it; other browsers save WebM.

### Capture tab audio

**Capture tab audio** visualizes anything playing in another tab, such as a streaming service. In the picker, choose the tab and tick **Share tab audio**. To sync lyrics in live mode, search for the song in the Lyrics panel and press **Tap when the song starts**.

## Browser support

Built for current Chrome, Edge, Firefox and Safari, and tested in Chromium. VISUA needs WebGL2 with float render targets. Tab-audio capture depends on the browser (Chromium has the best support).

## Project layout

```
index.html, css/style.css     interface
js/main.js                    app glue, loading, lyrics resolution, recording, controls
js/audio/                     engine (playback + capture), analyzer (live), beat (live tracker),
                              analysis-worker (offline song map), conductor (merged song state), demo
js/gfx/                       gl helpers, renderer, post-FX, director, palette, scenes/*
js/lyrics/                    LRC parser, tag reader, LRCLIB client, word timing, typesetter
js/meta/                      cover-art lookup
js/ui/                        timeline, telemetry HUD, controls
assets/demo/                  procedurally generated demo track + word-timed LRC
fonts/                        self-hosted, SIL Open Font License
```

## Credits

- Synced lyrics: [LRCLIB](https://lrclib.net), an open, community-run lyrics database.
- Cover art: the [iTunes Search API](https://performance-partners.apple.com/search-api), [MusicBrainz](https://musicbrainz.org) and the [Cover Art Archive](https://coverartarchive.org).
- Fonts (SIL Open Font License):
  - Geist and Geist Mono, by Vercel;
  - Anton, by Vernon Adams;
  - Unbounded, by NaN;
  - Instrument Serif, by Instrument.
- The demo track "Signal" is generated by `js/audio/demo.js`, which ships as a fallback when the MP3 can't be fetched.
