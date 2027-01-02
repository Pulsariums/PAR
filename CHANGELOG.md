# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses
[Semantic Versioning](https://semver.org/).

## [Unreleased]

## [0.3.16] - 2027-01-02

### Changed
- Dense clipped-strip scenes (S1B4 Revir: 3,919 rows / 1,309 unique strips per frame, 479.04-483.50 s) are coalesced in the source Worker into ~230 lines and drawn on one sibling canvas (exact homogeneous clip quads, z-order/SAT checks, opaque/static only, exact union rects or multi-contour quad masks). Per-frame strip canvas paint: 229 lines, 2.5-3.0 ms mean in Chromium; libass frame difference after the final bleed change: 10,736 px >15 at 479.08 (0.52%), 10,767 at 481.00, 112-frame foreground mask IoU 0.9971-0.9987.
- Exact duplicate rows of opaque drawing-only lines (track copies) are dropped in AssIndex, keeping the last copy; per-row content hashes group duplicates without decoding every copy, and cached-batch reads are time-sliced and abortable so a seek cancels a stale worker read immediately.
- WindowFeed: seek uses a small quick window and bounded forward slices, grows the quick window when the last read missed the playhead, and chains reads so a seek recovers in 7-10 frames (~0.3-0.4 s) with no gap afterwards. Playback on the dense scene: 0 late frames and 0 long tasks at 25 fps for 3/5/10/30 s, 3.55-3.0 ms mean render (p95 3.4-5.6 ms).
- Strip canvas per-line geometry cache reuses projected polygons for consecutive identical transforms and clips; coalesced mask quads are drawn with a full layout-unit bleed so adjacent fills never composite through to the background (removes periodic vertical seam lines).
- Site bench opens subtitles through the same windowed Worker source as the player instead of reading/parsing the whole file on the page thread; hashing and region analysis run in the analyze Worker; scripts over 32 MB use visibility-only analysis (46.7 s -> 0.56 s for 170 MB S1B4) and the libass comparison loads the file through a blob URL. Loading S1B4: 44.5 s -> 5.0 s, no multi-second main-thread freeze.

## [0.3.15] - 2026-12-30

### Changed
- Yomi no Tsugai 15 on an RTX 4060 laptop (Edge, D3D11, the whole opening 1.5-85.3 s and the whole ending 1330-1391 s, Chrome trace): frames over 33 ms opening 29 -> 1-2 (longest 150 -> 39-50 ms, a full collection), ending 19 -> 0 (longest 218 -> 19-23 ms), two runs each. Mean difference from libass: opening 1.815 -> 1.827, ending 2.789 -> 2.741.
- With WebGL2 every line the canvas can draw goes through the GPU batch, whatever the scene's load: the DOM's SVG filters and text made the browser build GPU programs the first time each kind showed, mid-playback (blur kernels, glyph masks, colour filters), and nothing outside the batch can build them ahead. The DOM path stays for what the canvas cannot draw and for browsers without WebGL2.
- Lines that may wrap are one sprite of rows broken as libass breaks them (`wrap_lines_naive` and `wrap_lines_rebalance`, by measured widths, rows one cell apart and aligned in the block); lines with no space are one sprite at any length (libass never breaks them).
- A full GPU batch draws what it holds onto its canvas and starts a new part in the same frame instead of sending the rest to the 2D canvas; with the batch, a line whose bitmap is not built yet waits a frame instead of being drawn as 2D text; uploads are sent at most once a frame; an empty 2D canvas is not cleared again.
- The stage is sized before the first canvas line, so the GPU warm-up runs then and not in the first line's frames; lines without `\t` share one plan between the look-ahead and the draw.
- Vector clips of `m` / `n` / `l` / `b` go from text to path without a command list (same paths on every clip of the script; the opening's allocations from clips 190 -> 84 MB).

### Added
- `getMetrics().render.offGpu` / `offGpuWhy`: lines drawn by the DOM although WebGL2 draws the canvas, by reason. CI plays a fixture in Chromium and Firefox and fails when it is not 0.

## [0.3.14] - 2026-12-29

### Changed
- Fewer frames over 33 ms on Yomi no Tsugai 15, RTX 4060 laptop (D3D11, plugged in, one run each against 0.3.13 with a Chrome trace): opening 20-110 s 68 -> 29 frames, longest 344 -> 212 ms, full collections 8 (404 ms) -> 7 (258 ms); ending 1330-1391 s 25 -> 18 frames, longest 165 -> 148 ms, no full collection left in a long frame. Mean difference from libass unchanged (ending 2.789, opening 1.815).
- Garbage collection. The canvas path no longer allocates a text state or a sprite spec per animated line per frame: the first fragment's state is evaluated into one reused object (`firstStateInto`), `targetValue` reads a cached base state per style instead of building one per op, and each animated line keeps its last spec while the frame's state would build the same one (animated colours compare by their 5-bit class, non-shared alphas by sixteenths, a shared alpha is the draw-time opacity). V8 had tenured those allocation sites, so every per-frame state and spec was allocated in the old generation and died there. Software raster, opening 90 s: promoted 356 -> 210 MB, longest frame 480 -> 89 ms; ending 61 s: promoted 374 -> 147 MB, full collection pauses 69-149 -> 12-24 ms.
- Per-line memos of the renderers (op signature, spec reuse, invariant plan, blur envelope, complexity, strip clip, visual key) are properties of the line instead of eight module WeakMaps, whose ephemeron marking took 20-30 ms of a full collection.
- The look-ahead slice is bounded by the frame's room while the playhead moves (it had a 16 ms floor per step: scene entries spent 90-145 ms in it), and it plans clip bakes only for lines that can be baked (still lines), so other clipped lines sample like unclipped ones.
- Baked blur variants are found through a set of the classes baked per sprite instead of up to five long-key lookups per item (sprite cache lookups 2.5 -> 0.4 s of a 61 s ending), and a still item keeps its clip-bake key.
- The drawing parser scans characters instead of running a regex per token (same commands on 40 000 random inputs).

## [0.3.13] - 2026-12-29

### Changed
- Without a GPU batch (no hardware WebGL2), a draw-time `\blur` is baked into the sprite once per sigma class (log steps of 4%, horizontal rescale in 1% steps, the draw keeping the exact residual) when a line asks for the same class two frames in a row, and drawn as a plain bitmap; other frames keep the exact draw-time blur. The blur is one gaussian over the sharp sprite either way, so the pixels match: mean difference from libass on the Yomi no Tsugai 15 ending 2.789 -> 2.790 with every class baked. A Chrome trace showed the long frames there spent in the canvas commit, rasterising the per-frame `ctx.filter` blurs.
- A frame spends at most 6 ms drawing items whose sprites are not built yet; the rest wait for their sprites, which arrive within the next frames. A seek into a dense ending lacked about 250 sprites at once and drew them all in one frame (220-690 ms).
- Measured on Yomi no Tsugai 15. Software raster (no GPU, 4 cores), ending 1330-1391 s: 24 -> 42.6 fps, frames over 50 ms 366 -> 85, p95 88 -> 37 ms; opening unchanged (57 fps). RTX 4060 laptop (D3D11, one run each against 0.3.12): opening frames over 50 ms 25 -> 18, over 100 ms 13 -> 6, longest 2661 -> 222 ms; ending over 33 ms 43 -> 26, p99 27.8 -> 21.7 ms.
- Site: one **measurement bench** (`#bench-root`, [docs/bench.md](docs/bench.md)) replaces the Lab's live monitor, metrics fold, logger (`par-perf/1`), forensic profiler and analyze fold. Load a subtitle (video and fonts optional), the heavy regions are found by the analyzer, one press plays every chosen region on a fresh renderer (3 s lead-in), compares frames with libass (JASSUB, loaded on demand) and gives a table, the longest frames with their cause (Long Animation Frames: script, style and layout, or page thread idle), JSON `par-bench/1`, A / B settings and a baseline for before / after. `tools/site-bench/run.mjs` runs it in headless Chrome (`--gpu` for hardware WebGL) and writes the JSON.
- Site: the PAR / JASSUB / libass table holds only measured figures (download 72 kB vs about 660 kB gzip plus a 146 kB font, create to first frame about 86 vs 190 ms, difference from libass 1.8 / 2.8 per 255) with how each was measured; the unmeasured rows (accessibility, memory) and the three claim cards are gone. The size quoted across the site and READMEs is 72 kB (par.global.js 0.3.12, gzip -9).
- Site: the bench plays on a **virtual video** (script PlayRes or 720p / 1080p / 4K at a chosen frame rate; no file needed) or a video file, shows a live panel while it plays or previews (fps, worst frame, PAR work, sprite drawing, page-thread load, frames behind the picture, sprites built ahead, waiting sprites, lines, sprite memory, JS heap), measures latency (frames behind the picture, seek to first frame, start time) and memory over time (graph of frame time, JS heap and sprite memory per row), and splits every slow frame into its measured causes (PAR prepare / scene / DOM / canvas, script, style and layout, garbage collection, sprites not ready). The script analysis text and JSON are back under the regions. JSON is `par-bench/2`.
- Site: no separate Lab any more. The Studio ("Try it") shows the player with its tools as folds under it (export, expert options, editor, optimizer, fonts, layout, reference); a closed fold costs nothing. The page reads Features, Usage, Try it, Measure, Convert, Compare; the second install line in the hero and the bench card in Usage (both repeated elsewhere) are gone; the header is opaque (no blur); the empty optimization tab of the shelf is gone.

### Removed
- The stand-in bitmaps for missing sprites in the GPU batch and the draw items prepared ahead for heavy frames (both in the unreleased tree only): on the RTX 4060 preparing ahead raised the frames over 50 ms of the ending from 13 to 20, and the stand-ins did not shorten the first frames after a seek.

## [0.3.12] - 2026-12-28

### Added
- GPU composition of canvas sprites (`src/canvas/gl`). With a hardware WebGL2 context, consecutive sprite draws of a run are composed on the GPU: every sprite is uploaded once into a texture-array atlas, every draw-time `\blur` is two passes of an exact gaussian (radius 3 sigma) over all the batch's blurred sprites at once, each with its own sigma, and the batch is drawn as one instanced, ordered, premultiplied source-over draw into a stage-sized WebGL canvas laid onto the run's 2D canvas with one `drawImage`. Source-over is associative, so the result equals drawing the items one by one. Clipped, sheared and clip-cut items, and sprites not yet built, still go through the 2D context after a flush. Software WebGL (SwiftShader, llvmpipe) is not used; `globalThis.__PAR_GL = false` turns the path off.
- Measured on Yomi no Tsugai 15 on a T4 (Chrome, Vulkan), three runs each against 0.3.11: ending 44.7 -> 57.7 fps, frames over 50 ms 159 -> 35; opening 56.1 -> 56.6 fps. Mean difference from libass: ending 2.789 -> 2.786 (where the two paths differ, the GPU blur is the closer one), opening 1.813 -> 1.814.

## [0.3.11] - 2026-12-28

### Changed
- A fully transparent frame of a line (`\alpha&HFF&`, the end of a fade) is no longer planned, resolved or drawn: it changes no pixel, so it needs no sprite and no draw.
- The look-ahead samples a line whose `\t` only moves it, blurs it or fades its four alphas together at the line's start and end and at the edges of its alpha transitions, not on every frame (the sprite can only change where an alpha reaches 0 or 255). Across seven test episodes this finds every sprite while resolving 3.3x fewer states; the draw still resolves its own key on every frame.
- The draw-time blur clip uses the placement matrix it just set instead of reading it back, with no per-item arrays.
- Yomi no Tsugai 15 ending on a T4 GPU (Chrome, Vulkan): 41 -> 46 fps, frames over 50 ms 222 -> 131; software raster 25 -> 30 fps. Output is pixel-identical to 0.3.10.

### Fixed
- The 0.3.10 entry's "ending 1.2 -> 53 fps" was measured at the opening (60-70 s), not the ending.

## [0.3.10] - 2026-12-28

### Changed
- Off-screen surfaces (sprites, white masks, tints, clip cuts and the capability probes) ask for a CPU canvas (`willReadFrequently`). Chromium backed each with the GPU when hardware acceleration is on: every small text raster went through the GPU process and `transferToImageBitmap` waited on it (the same slowdown as pdf.js #22645). With thousands of sprites that process saturated and the page thread's frames waited behind it: a frame-by-frame ending on an accelerated canvas plays at 53 fps instead of 1.2, the opening at 59 instead of 51. The visible layer canvases stay on the GPU; output in software raster is unchanged.

## [0.3.9] - 2026-12-28

### Changed
- The warm plan stops moving ahead once 6000 lines start between the playhead and its frontier (at least 5 seconds are always planned). A frame-by-frame ending prepared and held its whole minute of lines (about 40 000); the heap after playing it drops from 108 MB to 73 MB.
- A lazy timeline lets go of prepared lines, and their parsed text, far from every time asked about once it holds more than 4096; they are prepared again when the playhead comes back. Playing a long script through no longer keeps every line it drew.
- The state cache, face resolution and glyph fallback look up number keys in nested maps instead of building a key string per lookup; the fallback face of a sprite text is remembered per resolved face.

## [0.3.8] - 2026-12-28

### Changed
- A line document (`ScriptLines`) is parsed from its lines; the text is never joined. The joined copy (about 60 MB for a 30 MB script) stayed alive through every event's text, because the parsed fields were substrings of it.

## [0.3.7] - 2026-12-28

### Changed
- A frame that waits for sprites still being built finds each job by its key instead of walking every job sent to the workers.
- The warm plan finds the earliest missing sprite from a heap ordered by first-draw time instead of checking every missing sprite each frame (a frame-by-frame clipped opening has thousands planned ahead).

## [0.3.6] - 2026-12-27

### Added
- `setSubtitle` (and `subtitle` in the options) also takes the script as its lines (`ScriptLines`: `id`, `lines`, optional `editsSince(id)`), as an editor keeps it. When `editsSince` names the line edits since the loaded document, only the changed Dialogue lines are parsed and the text is never joined: a one-letter edit of a 30 MB script costs about a millisecond.

### Changed
- A text edit finds the swapped event by a binary search on its start time instead of walking every event.

## [0.3.5] - 2026-12-27

### Added
- `noteTextEdit(prev, next, prefix, suffix)`: an editor that knows which range of the text it replaced says so, and the next `setSubtitle(next)` finds the changed lines without comparing two 30 MB texts.

### Changed
- `\fad` and `\fade` are read alike, as libass does: 2 arguments are the simple fade and 7 the complex one under either name (`\fade(a,b)` was ignored); a complex fade with `t1 = t4 = -1` uses relative times like libass.
- Canvas: each sprite is placed with one `setTransform` (the product of scale, rotation about the origin, box offset, shear and sprite offset) instead of up to seven transform calls.
- The warm plan keeps a list of the wanted sprites the cache does not hold (told by the cache on stores and evictions) instead of scanning every wanted sprite every frame.
- The per-frame text state cache is keyed by a short number per line signature instead of the whole signature string.

## [0.3.4] - 2026-12-27

### Changed
- Big scripts load lazily, like libass: override tags are parsed when a line is first drawn, and above 20 000 events lines are prepared on first use. A 112 905-line, 30 MB script is ready in 0.9 s instead of 2.1 s and holds 25 MB instead of 171 MB after load.
- Font usage of big scripts is collected by a scan that folds only lines with `\fn`, `\r` or weight/italic tags (same result as the full walk).
- Lines longer than 60 s are kept apart, so the active-line search no longer scans back over the longest line's whole span.

### Fixed
- Editing one line of a big script (`setScript` with text that changed inside Dialogue lines) re-parses only the changed lines and keeps the other lines' prepared state; a text edit keeps the time order without sorting again.
- Overlay insertion is a binary search over the stage (was linear per inserted line).

## [0.3.3] - 2026-12-27

### Fixed
- Host fallback fonts work again: a face added with `addFonts` / `fonts` whose family the script never names (a host's downloaded Noto) draws the code points of a writing system the named face lacks entirely (kanji under a Latin font), sized by its own metrics. A system font gets these faces after the generic family in its CSS list. 0.3.2 never used them. A letter missing from a page the face does have (a Turkish ğ) still goes to the system fallback, like libass.

## [0.3.2] - 2026-12-27

### Fixed
- Canvas sprites of fonts that finish loading after the first frame: the cached sprite plan of a still line kept the default size factor (karaoke particles in Agbalumo were 1.6x too large). The plan now follows a font generation.
- Vertical metrics: loaded faces get `ascent-override` / `descent-override` / `line-gap-override` from the cell libass sizes with, on the page and in the sprite workers, so the baseline sits where libass puts it (fonts whose OS/2 win and hhea metrics differ sat 4-6 px low at 720p).
- A sprite drawn as text before its bitmap is built keeps its blur (blurred particles and shadow lines flashed sharp).
- Glyph fallback follows libass: only another face of the same family is used; other families are left to the system fallback (0.3.1 picked any loaded face, which changed the glyph shapes of missing Latin letters).

## [0.3.1] - 2026-12-27

### Fixed
- Dense endings no longer stall: an animated `\blur` on the canvas path made Chromium filter a stage-sized layer for every item (11 ms each on a 720p stage). The filter is now bounded by a clip around the item and its blur tail (100 blurred particles: 1141 ms -> 11 ms in software raster, same pixels).
- `ByteLru` uses an intrusive list: use and eviction are O(1). The per-time state cache of an ending scanned V8's deleted Map slots on every eviction.
- Colours and alphas are read exactly like libass: any leading `&` and `H` is skipped (`\c&&HFE3205&&`), values are clamped to int32, no digits means 0, and `\alpha&HAABBGGRR&` sets all four alphas to its low byte.
- Glyph fallback: a code point the resolved face does not map is drawn from a loaded face that maps it, sized by that face's own metrics (libass `ass_face_set_size` per face). Kanji in a Latin karaoke font were too small.
- A drawing or a word wider than the margin width is no longer squeezed to it: the line is as wide as its ink and `\an` aligns with that width (a full-width `\an5` drawing was off by the margins).

## [0.3.0] - 2026-12-27

### Fixed
- Shadow of outlined text was only as thick as the glyph; it now includes the outline, like libass.
- BorderStyle 3 with a translucent or invisible box: the box shadow is visible under the box.
- Outlines have round joins (no spikes under `v`, `M`), follow `\xbord` / `\ybord` separately and are not stretched by `\fscx`.
- A translucent outline or shadow blends like libass bitmaps.
- Drawings keep their own coordinates. They were moved by the corner of their control-point box since 2026-10-10; measured against libass 0.17.1.

## [0.2.0] - 2026-12-27

### Added
- **Zero-wait sprites** (canvas path, no new option): the frame path never builds or lowers a sprite, the look-ahead pins what later frames need and plans as far as the cache allows with exact sampling, the renderer holds a frame (or, with a `video`, buffers it briefly) instead of drawing it reduced or late; new `getMetrics().render` counters `missing`, `missedTotal`, `held`, `stalls`, `stallMs`, `deficitMs`. Benches `tools/bench/zs-stutter.mjs`. See docs/performance.md.
- **WebAssembly stream coder** for XPAR / PAR (Rust, `rust/par-wasm`, embedded, lazy, silent TypeScript fallback, identical bytes, no format change): entropy decoding 1.7x, XPAR decode 1.3x end to end. `npm run build:wasm` / `check:wasm`, [docs/wasm.md](docs/wasm.md).
- Site: **Player page** (`/PAR/player/`, `site/src/watch`): a plain player for normal use, separate from the Lab. Pick or drop a video, a subtitle (`.ass .ssa .xpar .par`) and fonts (`.ttf .otf .ttc .woff .woff2` or a `.zip`), in any mix; fonts are kept in the device's font library for the next visit. Controls: play, seek, volume, speed, subtitles on / off, fullscreen (a full-window fallback where the browser cannot fullscreen an element, as on iPhone), keys (Space, arrows, J / L, F, M, C), controls hide while playing, a tap on the picture plays or pauses (the first tap after they hid only shows them). The video's frame rate is measured from its own frames while it plays (no second decoder) and handed to PAR. **Blank video** (a black picture as long as the subtitle's last event, 10 s without one) plays a subtitle with no video file: the same controls on a virtual clock (no volume), subtitles on the whole stage; choosing a video later switches to it and keeps the subtitle. No metrics, no options, a smaller sprite cache on devices with 4 GB or less. English, Turkish, Russian.
- **Fonts inside XPAR / PAR**, lossless: the converter gets a Fonts part beside the drop zone (pick or drop `.ttf .otf .ttc .otc .woff .woff2` or a `.zip` of them; hand-made and Windows fonts alike) and stores them with the converted file, whole and byte for byte (deflate only when it saves 3 %; the encode check compares every font again). XPAR / PAR to ASS offers `name.fonts.zip`. Also `EncodeOptions.fonts` for `encodeXparTo` / `bakePar`, `--font file|dir` for `xpar encode` and `par bake`, `xpar fonts file [outDir]`, and `XparFont.read()`. New meta section 8 (per-font codec and original length); files with section 5 still open. Opening an XPAR / PAR in the player loads its fonts.
- **Optimize** (`docs/optimize.md`): `optimizeAss` (`pulsar-ass-renderer/optimize`), `par optimize in.ass out.ass --fps N [--mode exact|invisible|loose]` and an Optimize fold in the Lab. Rewrites runs of events written one per video frame (same text and tags, numbers moving a little) as single events with `\move` and `\t`, in three tolerances, and checks every merged event against the lines it replaces on every video frame with PAR's own evaluation (a difference keeps the original lines); drawing order of overlapping events is kept (the merged line is placed relative to what it overlaps, or the events stay). Synthetic frame-by-frame sample of 456,856 events: 35.7 % fewer (66.5 -> 52.5 MB); a clean three-sign script: 83 % fewer; the real e24 episode is not frame by frame (29 lines). Randomised tests (54 scripts x modes) and `tools/xpar/verify-opt.ts` (independent frame comparison of two files).
- **Analyze** (`docs/analyze.md`): `analyzeAss` / `analyzeSource` (`pulsar-ass-renderer/analyze`), `par analyze in.ass [--json] [--out file.json] [--fps N] [--width PX] [--burst N] [--keys N] [--no-chains]` and an Analyze fold in the Lab (Worker, progress, cancel, copy / save as `par-analyze/1` JSON). Reads a script without a video: burst map (frames where the visible lines jump), distinct sprite keys with first use and estimated build cost, which events the canvas path takes and why the rest stays DOM, runs of frame-by-frame events (what `par optimize` would merge) and unused styles / fonts. 30-100 MB scripts are read line by line.
- Sprites are built in a pool of **Web Workers** (OffscreenCanvas, results come back as ImageBitmaps) when the canvas path is busy; nothing to configure and no new option. The worker code is inlined into the bundle (blob URL, `data:` URL fallback), so there is no extra file to host and no bundler setup. Where Workers, OffscreenCanvas or FontFace are missing, or the page's CSP forbids blob / data workers, the main thread builds the sprites as before.
- Site, Lab: **Performance report** (`docs/perf-report.md`, schema `par-perf/1`): records the player for 15-120 s and gives a ten-line summary to paste and the full JSON (frame gap percentiles, frames over 33 / 50 / 100 ms, long tasks, what the canvas path drew, shed frames, sprite misses, the 20 worst frames with their subtitle time, environment incl. whether the GPU is a software rasteriser). "Find the busiest moments" scans the subtitle through its Worker and lets you record at the heaviest instants with one click. No file name or subtitle text is in the report and nothing is sent.
- Site: the player section has two views of one engine. **Watch** (default) is the player and the shelf only; the metrics, layout panel and every other measurement stay off, so what you see is what PAR costs. **Lab** (`#lab`, remembered) adds the size / export panel, advanced options, a subtitle editor (`scratch.ass` on the shelf), the fonts report and the font library manager (loaded when opened), metrics, the layout panel and a reference (feature matrix, generated `create(...)` code). The separate Playground section is gone: its player, Options tab (covered by Advanced and the layout panel), source and subtitle tabs (covered by the shelf) are replaced by the above; its font library manager, fonts report, subtitle text editor, feature matrix and code box live in the Lab. Not carried over: the video URL loader and the custom region / `fit` / `zIndex` fields.
- Load shedding in the canvas path: when display frames run late, a pixel budget per frame is cut and the least visible items (faint and large) are left out first, then restored when frames are on time (`LoadMeter`, `ShedController`; paused video and machines that keep up never shed). `getMetrics().render` gains `shed` and `shedBudgetMpx`.
- Heavy scenes: canvas path for simple per-glyph events (karaoke particles). New options `renderMode` (`'auto'` default, `'dom'`, `'canvas'`) and `spriteCacheMB` (default 96). Qualifying events (one text fragment without whitespace, no `\k`, drawings, `\frx/\fry`, `\fax/\fay`, `\be`, `\u/\s`, `\r`, BorderStyle 3 or collision stacking) are rasterised once per sprite (glyph, border, shadow, blur; single-colour sprites as a white mask tinted per colour; keys quantised: size 6 %, animated blur 20 %, animated colour 5 bit), cached under a byte cap (LRU) and composited per frame with transform, opacity and clip (rect clips with `rect()`, complex vector clips baked into a clip-sized bitmap); the sprites of events about to start are built ahead in spare frame time. `'auto'` switches a line at its first frame when the scene is heavy and keeps its path for its life; DOM remains for everything else and when the browser has no `ctx.filter` / `letterSpacing`. Level of detail: opacity < 1/255 not drawn, blur below 0.35 device px drawn sharp, per-frame sprite build budget (8 ms blurs dropped, 16 ms deferred) with a follow-up draw so a paused frame is completed. Fidelity: whole-frame mean difference to DOM 0.01 to 0.15 on particle fixtures and 0.03 to 0.15 on the real e24 at 1000+ particles.
- `getMetrics().render`: lines per path, `drawn` / `fillMpx` of the last frame (also in the Studio Metrics panel), canvas runs, sprite cache (count, bytes, hits, misses, prewarmed, evictions), `detailDropped`, `skipped`, `frameMs` p50/p95 of the draw call.
- `tools/bench`: `burst.mjs` (play into a burst: deferred items, blurs dropped, frame gaps), `run.mjs` (heavy-scene frame time, Chrome trace split), `seek.mjs` (seek storms, seek latency), `fidelity.mjs` / `fidelity-real.mjs` (DOM vs canvas pixel difference). docs/performance.md.
- Site: quick converter card at the top (`site/src/convert`, nav link "Convert"): drop or pick several files, type detected by content; ASS to XPAR (lossless, optional SHA-256 round-trip verify, default on under 20 MB) or PAR (lossy, fps presets or custom), XPAR to the byte-exact ASS (checked against the stored SHA-256), PAR to the baked ASS with a lossy notice. One Worker per file with progress and cancel, a queue with per-file rows, sizes, ratio and time. TR / RU / EN.
- Site: new Studio section (`site/src/studio`): video player with a Videos / Subtitles / Fonts media shelf (file picker and drag and drop, independent video and subtitle selection, persistent font library, missing-font prompt) and Export PAR / Export XPAR with progress, cancel and size ratio. It is the one player of the site (a former separate Lab section was merged into it; `#lab` and `#lab-root` links redirect to `#studio-root`): works without a video (test card), seek bar with time labels, frame step at the video fps, keys Space / K, arrows, `,` `.`, J / L, `[` `]`; an Examples menu (playground presets, 10 / 100 MB stress-script generator); ONE Sizes and export panel (ASS size next to exact or estimated XPAR and PAR sizes at the chosen fps, progress, cancel); an Advanced row (render mode `auto` / `dom` / `canvas`, render FPS, video FPS, time offset); collapsible Metrics (including `getMetrics().render`; measured FPS is computed only while playing and shows an em dash otherwise) and Virtual-vs-real layout panels with a frame overlay; a "Heavy scene" hint. Always the windowed source and the canvas particle path.
- Default virtual size: new `defaultLayout` option (`'1080p'` default = 1920x1080, `'720p'` = 1280x720, `'libass'` = 384x288, or `{ width, height }`), used when a script has no PlayRes. Resolution order: `layout` option, script PlayResX + PlayResY, one side only (other side from the region's aspect ratio, 16:9 without a region; libass 4:3 rule with `defaultLayout: 'libass'`), `defaultLayout`. `getMetrics()` gains `layoutSize`, `regionSize`, `scale`, `layoutSource`, `layoutDerived`. `resolveLayout`, `writtenPlayRes`, `LAYOUT_1080P`, `LAYOUT_720P`, `LAYOUT_LIBASS` exported.
- Windowed subtitle sources: `subtitle` / `setSubtitle` accept a `SubtitleSource` (sliding window of events in memory, `windowSeconds`, slice-wise read-ahead, stale reads cancelled, nothing drawn for unloaded times); `getSourceStats()`. New entries `pulsar-ass-renderer/source` (`fromAssFile`, `fromXpar`, `fromPar`, `openSource`, `openSourceInWorker`) and `pulsar-ass-renderer/worker` (module Worker). `fromAssText` and the `SubtitleSource` types are in the main entry. `indexAss` gains `onProgress` / `signal` and records the `[Fonts]` byte range; `estimateXpar` added next to `estimatePar`.
- Fonts of a windowed script: styles give the starting set, fonts from overrides are added as windows arrive (`FontManager.extendUsage`).
- Site: the "Time boundaries" preset. TR / RU / EN.
- docs/timing.md and README sections on the default layout rule, frame times, big files and the Studio.

### Fixed
- Package: the inlined sprite worker left a dead `dist/assets/sprite.worker-*.js.map` in the npm package and a `sourceMappingURL` comment pointing at it inside the blob; both are dropped (`vite.config.ts`).
- Site: the Studio threw on opening a subtitle where Workers are unavailable (the size client built its Worker unconditionally); it now fails only its own jobs.
- Canvas path in bursts (1,000+ events starting within a few frames): the build-ahead is now a pump between frames (message-task slices sized from recent frame cost, 5 s ahead, nearest start first; it also looks ahead while no canvas line is on screen), keeps its progress per event, and samples the frames that will actually be drawn (it used to sample from the event start and miss about a quarter of the sprites). On the real file: items deferred in a burst 1861 / 2859 / 2312 -> 0 / 0 / 87, sprite builds at draw time -4x. A vector clip that is an axis-aligned rectangle (`m x y l ...`) is applied as a rect clip; baking a clip into a bitmap is limited to events that stay put and last 200 ms or more (92-98 % of draw-time sprite builds in the heavy windows were per-frame re-baking of 1-2 frame clipped shards). `\fax` / `\fay` events are drawn on the canvas (they used to force the DOM path). Sprites are cut to the measured ink instead of the whole line box (identical pixels, 15-22 % fewer). See docs/performance.md.
- Site: the sticky header no longer covers anchored sections (its height is tracked in `--top-h`); on phones the Studio shows the player, the shelf tabs, then the panels.
- Fast scrubbing on big windowed files (e24.par, 112k events): the chunk cache held 8 chunks while a time window of a file-ordered script touches dozens, so every window re-decoded (0.6 s per 0.5 s window); it is now a 64 MB LRU by bytes. `readWindow(t0, t1, signal)` now honours the abort signal between chunks and yields to the event loop before decoding a cold chunk, so a Worker sees `cancel` messages instead of working through every stale read first (a 40-seek storm cost 160 s of decoding in the Worker, 3.4 s now). A read the playhead left is aborted; the last seek wins.
- `clipPathCss` shares its geometry with the canvas path (`clipShape`) and memoises vector clip geometry per clip (the same polygon was re-parsed on every frame).

### Changed
- BREAKING (visual): scripts without any PlayRes now lay out in 1920x1080 instead of 384x288 (`defaultLayout: 'libass'` restores the old behaviour). Scripts with PlayRes are unchanged.
- BREAKING (visual): a missing `ScaledBorderAndShadow` is now `no` (libass), `yes` only when the `[V4+ Styles]` Format line is non-standard; `parse_bool` rules ("yes" prefix or number > 0). With `no`, border/shadow scale by layout height / storage height (script `LayoutResY`, else the video's pixel height; unknown => no-op, as in libass without a storage size) instead of the screen-pixel rule; `\blur` scales by the same ratio (`blurScale`). `stageTransform` gains a `storage` argument and returns `blurScale`.
- libass parity, `\t`: `t2` = 0 spans the event, `pow` for accel <= 0, `\b \i \u \s \fn \r` inside `\t` apply unconditionally (preflight font scan and `.par` baking follow). Karaoke: `\k` without argument is 100 cs; continuation text of a syllable no longer splits it proportionally but flips at the syllable end. See docs/parity.md.
- libass parity, collisions: `\org` and any `\t` exempt a line from stacking, middle aligned lines (`\an4-6`) stack downwards, the outline is part of the collision rectangle (new `layout/Stacking.ts`, `PreparedLine.stacks`).
- libass parity, text: spaces at the start/end of lines and around `\N` are trimmed, TAB is a space, `\{` / `\}` are literal braces (linear block scanner `parser/textBlocks.ts`, also used by the preflight scan and the text model), lines break only at U+0020, `Kerning:` header (default off, `font-kerning: none`). `ScriptInfo.kerning`, `PreparedLine.kerning` added.
- Parser robustness: the event text scanner is linear (no regex split, `push` instead of `concat`): `{` x 80 000 took 6 s and `{\b1}` x 80 000 took 13 s before, now tens of ms. Drawings: lazy tokenizer, at most 100 000 points (`MAX_DRAWING_POINTS`), coordinates clamped to +-1e7 (`m 1e999` no longer yields NaN paths).
- libass parity, small rules: `\fsc` (both scales, was mis-read as `\fs`), `\move` t1 > t2 swap, invalid first `\an` takes the slot (`LineTags.an` may be `null`), `\a4`/`\a8` = `\a5`, `\b` 0/1/>=100, `\i \u \s` 0/1, `\fn0`, invalid `\q` (`LineTags.q` may be `null`), negative style Spacing = 0, unknown style falls back to Default or the built-in Arial 18 instead of the first style, trailing whitespace of Text dropped.
- Visibility is half-open on integer milliseconds: `startMs <= t < endMs` (a line is gone at its end instant, the next one starting there is shown; end <= start is never visible). Media time converts with `Math.round(t * 1000)`; with `videoFps` the time snaps to the frame start `n / fps` (NTSC rates as exact fractions). `\fad` / `\t` / `\move` / karaoke use the same ms base. Previously float seconds were compared and a line ending exactly where another started could overlap or leave a gap on a frame.
- `snapToFrame` uses exact fractions for 23.976 / 29.97 / 59.94.

### Added (fonts)
- Font providers: `fontProviders` / `providerTimeout` options, `FontProvider` interface (`has`, `get`, `subscribe`), `createUrlProvider` (URL map or manifest), `refreshProviders()`. Resolution order: user > embedded > `fontMap` > providers > local > system > generic.
- Preflight: `par.preflight(text?)`, `preflightScript(input, options)` (also `PARRenderer.preflightScript`): streaming scan (strings, line iterables, `linesFromChunks`), `usedFonts` input, `{ ok, resolved, missing, synthetic, providerHits, missingGlyphs, warnings, stats }`; `usedCharacters()`.
- Missing fonts: `onMissingFonts(report, ctrl)` ('continue' | 'wait' | Promise), `par.on('missingfonts')`, `continueWithMissing()`, `missingFonts`; `createMissingFontsPrompt()` helper (accessible, no CSS).
- Glyph coverage: `cmap` (formats 4, 12) read for every parsed face (`FaceInfo.coverage`, `hasCp`, `readCmap`), `missingGlyphs` in preflight.
- `pulsar-ass-renderer/fontlib`: IndexedDB font library (dedupe, name / alias index, quota and persistence helpers, zip export, repair, `asProvider()`), script badges, Unicode block helpers.
- Playground: font library section (list, search, family grouping, bulk delete, names, previews with tofu boxes, paged character grid, used-character check), missing-font prompt, `Fonts: font library` preset; TR / RU / EN.
- docs/host-integration.md.
- Fonts: embedded `[Fonts]` decoding, `addFont`/`addFonts`/`removeFont`/`listFonts`, `fonts`/`useLocalFonts`/`embeddedFonts` options, `getFontReport()`, `ready`, `onFontsChange`, content-addressed ref-counted registry, name-table parsing (TTF/OTF/TTC/WOFF/WOFF2), zip input, Local Font Access, playground Fonts tab and two font presets.

### Changed
- `\\fs` to CSS size now uses real font metrics (`unitsPerEm / (winAscent + winDescent)`, as libass) instead of a fixed 0.9; 0.9 remains the fallback. Bundle grows to about 22 kB gzipped.

### Added (earlier)
- Static GitHub Pages site (`site/`, Vite): live hero, playground with test card / video file / video URL,
  one preset per feature, feature test matrix, option controls, metrics panel and copyable `create(...)` snippet. TR / RU / EN UI.
- README in English, Turkish and Russian; CONTRIBUTING.md; SECURITY.md; animated SVG banner; favicon and social preview.
- GitHub Actions: `ci.yml` (typecheck, test, build on PRs) and `pages.yml` (deploy to Pages on `main`).

### Changed
- The old `demo/` page is replaced by `site/`; `npm run build:demo` is now `npm run build:site`.

## [0.1.0] - 2026-10-05

First standalone release of PAR (Pulsar ASS Renderer), extracted from the
`PAR-pocket` engine of Pulsar Editor and rewritten as an independent library.

### Added
- Full `.ass` / `.ssa` file parser: `[Script Info]` (PlayResX/Y with libass fallbacks,
  LayoutResX/Y, ScaledBorderAndShadow, WrapStyle), `[V4+ Styles]` / `[V4 Styles]` and
  `[Events]` driven by their `Format:` lines; BOM, CRLF and missing sections handled;
  `Comment:` lines skipped; deterministic, index-based event ids.
- Parenthesis-aware override lexer; ordered tag operations so `\t` and static tags
  interact exactly in source order (libass semantics).
- `\t` with nested tags, optional times and acceleration, including rect `\clip` animation.
- Line-level tag precedence per libass (first `\pos`/`\move`, `\org`, `\an`/`\a`,
  `\fad`/`\fade`; last `\clip`/`\iclip`, `\q`).
- Karaoke `\k \K \kf \ko \kt` timing and rendering (colour switch, left-to-right sweep, outline reveal).
- DOM/SVG/CSS renderer: one CSS-scaled stage per overlay, line DOM built once and only
  animated properties updated per frame, clip-path clips, SVG drawings, BorderStyle 3,
  collision stacking for unpositioned lines.
- Plug-and-play API: `create({ video | container, subtitle, region, layout, fps, videoFps, clock, timeOffset, fontMap })`.
- Region modes: letterbox-aware video content rect (`object-fit` contain/cover/fill/none/scale-down),
  whole container, or explicit rect. Render FPS `'auto'` (requestVideoFrameCallback / rAF) or 10..200.
- ESM, CJS and IIFE (`window.PAR`) builds with TypeScript declarations; demo page.

### Fixed (compared to PAR-pocket)
- `\t` parsing with nested parentheses and acceleration.
- Vector drawings rendering empty.
- DOM rebuilt every frame; random line ids; comment lines rendered; video fps used as render fps.
- README claims that were not true (GPU acceleration, font crawler).
