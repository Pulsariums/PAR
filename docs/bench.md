# Measurement bench

The bench is the `Measure` section of the site (<https://pulsariums.github.io/PAR/#bench-root>). It answers two questions about one
subtitle file with one press: *is playback smooth in its heavy parts*, and *how far are the frames from libass*.

## What a run does

1. **Files and picture.** A `.ass` / `.ssa` and fonts (files or a `.zip`). The picture under the subtitle is either the **virtual
   video** (default, no file needed): a procedural card at the script's PlayRes or at 1280×720 / 1920×1080 / 3840×2160, at the frame rate
   picked in the panel, which presents a new picture only on its own frame boundaries like a decoded video; or a **video file** (MKV is
   remuxed to MP4 in the browser, its frame rate is measured).
2. **Regions.** The script is analysed in a Worker (`src/analyze`; its text summary is shown under *Script analysis*, the JSON
   `par-analyze/1` can be downloaded): a second is heavy when many lines are visible at once (a third of the
   file's peak, at least 12) or when its new sprites are costly to build (≥ 30 ms estimated, or ≥ 40 new sprites). Heavy seconds less
   than 4 s apart form one region, padded 1 s before; the 8 heaviest are listed. Regions can also be added by hand (`1:15`–`1:28`).
3. **Playback.** For every setting × region × repeat a **fresh renderer** is created (no cache of an earlier run is warm), the clock is
   put 3 s before the region and played at rate 1, so the region is reached the way a viewer reaches it. Every display frame
   (`requestAnimationFrame`) is recorded; only frames whose subtitle time is inside the region count. With several repeats the row shows
   the median run (by fps) and the tooltip lists every run's fps. While it plays (and while the picture is previewed with *Play*) a live
   panel shows fps, the worst frame of the last second, PAR's work, sprite drawing, how busy the page thread is, how many frames PAR is
   behind the picture, how far ahead of the playhead sprites are built, waiting sprites, DOM / canvas lines, sprite memory and JS heap.
4. **libass comparison** (setting A only). For `N` frames spread over each region (each in the middle of a video frame) PAR is paused
   there until every sprite is ready, its pixels are read, libass renders the same time at the same size (JASSUB, the WebAssembly build
   of libass, loaded only for this), both are put over black and compared. libass is rendered until two renders in a row are identical,
   so a font arriving late never changes the number.

PAR draws with DOM, SVG and canvas, which a page cannot read back. Its pixels come from:

- the headless driver (below): a screenshot of the stage (`window.__parBenchGrab`);
- otherwise the browser's tab sharing (Chromium asks once per run; pick this tab). If neither is available the comparison is skipped and
  the result says why (`libassSkipped`).

## Columns

| Column | Meaning |
|---|---|
| fps | display frames per second inside the region |
| p50 / p95 / p99 ms | frame-to-frame time percentiles |
| >33 / >50 ms | frames slower than two / three 60 Hz frames |
| PAR p95 ms | PAR's own render call time (diagnostics `renderMs`) |
| behind | display frames where PAR showed an older video frame than the picture on screen (latency); the largest lag in ms is in the detail |
| seek ms | from asking for the region's lead-in time to PAR's first frame there |
| pending | most sprites planned and not built at one time |
| heap MB | largest JS heap seen (Chromium `performance.memory`) |
| sprite MB | largest sprite cache (`getMetrics().render.spriteBytes`) |
| libass diff | mean absolute channel difference, 0–255 (the share of pixels differing by more than 8 is in the JSON) |

A row opens its **detail**: a graph of frame time (bars) with JS heap and sprite memory (lines) over the region, and every counter: start
time (create to ready), slowest frame, PAR work median / max, frames behind and the largest lag, seek, heap start → end (peak), sprite
memory, DOM / canvas lines, sprite cache hits / misses / evictions, sprites built in workers / late / frames with a missing line, stalls,
frames held for a sprite and video hold time, shed frames and dropped detail, sprite drawing p95 / max, page-thread busy share, the least
time sprites were built ahead of the playhead, pixels filled per frame and dropped video frames.

**Longest frames** lists the slowest frames, each split into what was measured for it (parts can overlap): *PAR* with its prepare /
scene / DOM / canvas ms (diagnostics), *script* with the top functions and *style and layout* (Long Animation Frames), *garbage
collection* (the JS heap dropped by 2 MB or more), *sprites still building* or *lines not drawn yet*, or *page thread idle* (nothing ran
on the page thread: GPU, raster or a worker held the frame).

## Baseline (before / after)

`Use as baseline` keeps the result in the browser; later results of **the same file** (same SHA-256 prefix) show the change in brackets,
green when better. `Paste a baseline` takes a JSON from elsewhere (an older PAR version, another machine).

## JSON (`par-bench/2`)

`par` (version), `env` (GPU name, software rasteriser flag, cores, memory, DPR), `input` (`sha`, events, duration, layout, video size or
the virtual video's size and fps, missing fonts; never the file name or text), `settings`, `rows[]` (`region`, `variant`, `stats`, `fpsAll`), `libass[]`
(`t`, `mean`, `over8`). `stats` holds every number above, `longFrames[].causes` and `series` (frame ms, heap MB, sprite MB per 100 ms).
`par-bench/1` results are still accepted as a baseline. The page also logs `PAR-BENCH-RESULT {json}` to the console when a run ends.

## Headless (Colab, CI)

```sh
npm i --prefix tools/site-bench          # once: puppeteer-core
node tools/site-bench/run.mjs --ass ep.ass --video ep.mp4 --fonts fonts/ \
  --regions auto:3 --variants default,gl-off --repeat 3 --compare 4 \
  --base before.json --out after.json --shot bench.png --gpu --chrome /usr/bin/google-chrome
```

Files go in through the page's own file inputs (no server, no CORS). `--url` points at another build (for example `npm run
preview:site` → `http://localhost:4173/PAR/`). `--regions` takes `auto`, `auto:N` or `40-62,1330-1391` (seconds or `m:ss`).
Settings: `default`, `gl-off`, `dom`, `canvas`, `shed-off`, `workers-off`.

`--gpu` asks Chrome for hardware WebGL through ANGLE/Vulkan. On Linux with an NVIDIA GPU (Colab T4) Chrome falls back to SwiftShader
unless the Vulkan ICD (`/etc/vulkan/icd.d/nvidia_icd.json`, pointing at `libGLX_nvidia.so.0`) and the EGL vendor file are present. Check
the `env.gpu` field of the result: `SwiftShader` or `llvmpipe` means software (`env.softwareGpu: true`), and those numbers do not stand
for a real GPU.

## In the page

The same automation is available to any script on the page as `window.__parBench`: `whenReady()`, `run({ regions, variants, repeat,
compare })`, `setBaseline(json)`, `state`, `result`. Files can also be given by address: `?ass=URL&video=URL&fonts=URL,URL&run=1`
(the server must allow CORS).
