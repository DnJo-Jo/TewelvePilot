# Requirements and evidence

**Source of the requirements.** The task asks for this table to cover "every requirement and judging criterion from TASK.md". **`docs/TASK.md` does not exist in this repository**, so I could not quote it. The rows below come from the briefs the project owner pasted into the working session: the competition brief, and spec sections §3–§11. Judging criteria are taken from the competition brief as pasted. If TASK.md has criteria not listed here, they are **missing from this table**.

**Statuses:**
- **done**: implemented, and the evidence was run and passed.
- **partial**: some of the requirement is implemented; what is missing is stated.
- **missing**: not implemented.
- **unverified**: implemented, but the evidence could not be produced.

**How to read the Evidence column.** Test names refer to `node:test` suites, run by `npm test`. The script names refer to:
- `e2e` — `scripts/e2e-smoke.mjs`, real Chrome against the running server;
- `lifecycle` — `scripts/e2e-lifecycle.mjs`;
- `consumer` — `scripts/consumer-test.mjs`;
- `soak` — `scripts/soak.mjs`.

All were run on 2026-12-13; their verbatim outputs are in the [verification log](#verification-log-2026-12-13).

## Competition brief

| # | Requirement / criterion | Status | Where | Evidence |
|---|---|---|---|---|
| B1 | Built from scratch: no charting library, and no copied chart code | done | `packages/chart-core` | chart-core has **zero runtime dependencies** (consumer: "installed with zero transitive dependencies"). Third-party source read during research is disclosed in RESEARCH "Method" |
| B2 | Vanilla TypeScript; no React/Vue/Angular; own canvas rendering | done | `src/render-canvas`, `apps/harness` | `package.json` files; the harness is plain DOM. e2e "canvas shows up- and down-coloured candle pixels" |
| B3 | The core runs in Node with no DOM | done | `src/core` | `node-safety.test.ts` (source and built `dist/index.js` in a fresh Node process); `tsconfig.core.json` has `lib: ES2023`, `types: []` |
| B4 | Thin server: config, API-key protection, WebSocket relay only | done | `apps/server` | `units.test.ts` (config, log redaction), `integration.test.ts`; [DATA_HYGIENE.md](DATA_HYGIENE.md) |
| B5 | `node:test` tests | done | `*/test/**` | 213 chart-core + 39 server tests pass (log §1) |
| B6 | Outputs: ES module, single-file bundle, `.d.ts` | done | `packages/chart-core/dist` | consumer (log §2): the packed tarball is installed in a throwaway project, the ESM entry runs in Node, and the single-file bundle is loaded with a plain `<script src>` in a bare HTML page **in headless Chrome**, where the check counts painted candle pixels |
| B7 | Deployed to Railway | **unverified** | `railway.json` | Not deployed from this machine: I have no Railway access. The config and the same-origin model are tested locally (§11 rows) |
| B8 | Study existing tools; verified research | done | [RESEARCH.md](RESEARCH.md), [FEATURE_MATRIX.md](FEATURE_MATRIX.md) | `scripts/verify-research.mjs`: 42/42 checks (run earlier on 2026-12-13, **not re-run** for this report) |
| B9 | Benchmark | **partial** | `scripts/soak.mjs` | Our own frame times and memory are measured (log §5). **No comparative benchmark** against other libraries was run |
| B10 | At least two capabilities missing or awkward in tools like TradingView | done | D21 (integrity layer), D11 (range analytics) | `analytics.test.ts`; e2e "drag-select shows return, high/low, max drawdown, volatility and gaps", "integrity report is balanced". Novelty is worded as "not found in the sources checked" |
| B11 | Defend every choice: what was tried, what was rejected and why | done | [DECISIONS.md](../DECISIONS.md) D1–D27 | Every entry has Decision, Alternatives considered, Why chosen, Evidence and Status |
| B12 | Hands-on comparison by a human | **missing** | [HANDS_ON.md](HANDS_ON.md) | The template is intentionally unfilled; the owner fills it in |

## §3 Architecture

| # | Requirement | Status | Where | Evidence |
|---|---|---|---|---|
| A1 | `core/` has no DOM, no window, no timers; clock injected | done | `src/core` | node-safety tests; `series.advanceTime(now)` is the only clock input |
| A2 | Columnar series store (typed arrays) | done | `core/store.ts` | U10 tests |
| A3 | Aggregator, update rules, time scale and price scale as pure functions | done | `resample.ts`, `series.ts`, `timescale.ts`, `scale.ts` | `series.test.ts`, `update-rules.test.ts`, `coordinates.test.ts` |
| A4 | Viewport state + interaction reducer (`panBy`, `zoomAt`, `pointerAt`, `selectRange`) | done | `core/interaction.ts` | `interaction.test.ts` |
| A5 | Scene builder that outputs plain primitives | done | `core/scene.ts` | `scene.test.ts` "primitives are plain data: a JSON round trip is lossless" |
| A6 | Integrity state + range statistics in core | done | `core/integrity.ts`, `core/stats.ts` | `analytics.test.ts` |
| A7 | Coordinate mapping documented, so a Flutter port is mechanical | done | `scene.ts` header, [PORTING.md](PORTING.md) | Documentation; round-trip tests (`coordinates.test.ts`). **No port was attempted** |
| A8 | Two canvas layers; hover never redraws candles | done | `render-canvas`, `dom/chart.ts` | e2e "hover redraws the overlay (30×) not the candles (1×, live ticks only)"; `layers.test.ts` |
| A9 | Dirty flags + rAF, no continuous loop | done | `dom/chart.ts` | `layers.test.ts` "no continuous loop"; D23 (1 Hz overlay refresh only while a candle is forming) |
| A10 | devicePixelRatio-correct | **partial** | `dom/chart.ts`, `scene.ts` (`crisp`) | Backing store = CSS px × DPR at create and on resize (`chart.test.ts`, lifecycle resize). **A DPR change without a resize** (moving the window to another monitor) is not detected; there is no `matchMedia` listener |
| A11 | Fixed price-axis width; no layout jumps | done | `layout.ts`, `priceAxisWidth` | `scene.test.ts` fixed axis; soak "no layout jumps … across 3240 frames" |
| A12 | Draw only the visible slice (binary search) | done | `timescale.ts` `visibleIndices` | `scene.test.ts` "O(visible)"; `renderer.test.ts` |
| A13 | `dom/` handles pointer, wheel, keyboard, ResizeObserver, scheduler, `createChart` | done | `dom/chart.ts` | `api.test.ts`, `layers.test.ts`, lifecycle |
| A14 | ONE tracker for listeners, observers, timers and rAF; destroy proves cleanup | done | `dom/tracker.ts` | `layers.test.ts` ResourceTracker; lifecycle "100 create/destroy cycles leak nothing: Δ all 0" (log §3) |
| A15 | Data hygiene: no series on globals or DOM; retention with counters; honest limits | done | [DATA_HYGIENE.md](DATA_HYGIENE.md) | `layers.test.ts` "no series data is attached to DOM nodes or globals"; soak retention |
| A16 | `docs/PORTING.md` | done | [PORTING.md](PORTING.md) | n/a (document) |

## §4 Update rules — see [UPDATE_RULES.md](UPDATE_RULES.md)

| # | Requirement | Status | Evidence |
|---|---|---|---|
| U1–U4 | Current, later, earlier and out-of-order buckets | done (U1 deviates, see D20: the close moves on an **equal** timestamp, and the later arrival wins) | `update-rules.test.ts` U1–U4 |
| U5 | Duplicates: id optional, content-key window, counter, documented trade-off | done | U5; D2 |
| U6 | Older than retention: drop and count | done | U6; `retentionDrops` counter |
| U7 | Reconnect: backfill from the last known time, idempotent, region marked | done | U7; e2e "reconnect backfills" |
| U8 | Confirmation + tolerance; a later correction makes it "revised" | done | U8 |
| V1–V4 | Volume deltas; unknown never 0; rollover, negative deltas and first tick after a reconnect | done (**unverified live**: no live source sent `day_volume`) | `units.test.ts`; [LIVE_VERIFICATION.md](LIVE_VERIFICATION.md) item 3 |
| U9 | Randomized test: shuffle, duplicate and delay give the same final candles | done | U9 (40 seeds) |

## §5 Time axis

| # | Requirement | Status | Evidence |
|---|---|---|---|
| T1 | Time slots; long gaps (more than N, default 12) compressed with a labelled break ("gap 3h 20m") | done | `coordinates.test.ts` (threshold 12/13, label) |
| T2 | Consistent scale and candle width across zoom, pan, resize and timeframe switch | done (a timeframe switch keeps the *time range*, so widths change by the timeframe ratio, D10) | `interaction.test.ts`, `layers.test.ts`, lifecycle resize |
| T3 | Round trips `timeToX`/`xToTime` and `priceToY`/`yToPrice` | done | `coordinates.test.ts` |
| T4 | Trade-off against evenly spaced and gapless axes recorded, citing research | done | D10 |

## §6 Features

| # | Requirement | Status | Evidence |
|---|---|---|---|
| F1 | Candles, line, volume | done | `analytics.test.ts` line series; e2e "line series paints the close line" |
| F2 | Cursor-anchored wheel, pinch and keyboard zoom; drag pan | done | `interaction.test.ts`; lifecycle "pinch … zooms in", "one-finger drag pans"; `api.test.ts` |
| F3 | Auto-fit price scale with 1-2-5 ticks; readable time labels | done | `modules.test.ts` nice ticks; `renderer.test.ts` time labels |
| F4 | Crosshair with OHLC readout | done | `renderer.test.ts`; e2e |
| F5 | Timeframe switch keeps the visible time range | done | `layers.test.ts` (exact from/to) |
| F6 | Last-price line with a countdown to candle close | done | `analytics.test.ts` countdown; `api.test.ts` |
| F7 | Jump-to-live button | done | e2e "jump-to-live button appears …" |
| F8 | Connection status indicator | done | `api.test.ts` status badge; harness upstream status |
| F9 | Touch: Pointer Events, `touch-action: none`, pinch, long-press crosshair | done | lifecycle (CDP touch emulation): pinch, long-press crosshair, long-press drag-select |
| F10 | Resize without jumps | done | lifecycle resize; soak layout |
| F11 | Light/dark theme tokens | done | `core/theme.ts`; harness toggle |
| F12 | Cheap win: navigator strip | **missing** | — |
| F13 | Cheap win: range buttons | done (harness) | manual: the buttons call `setVisibleRange` (no automated check) |
| F14 | Cheap win: zoom-level aggregation (OHLC bucketing) | **missing** | — |
| F15 | Cheap win: keyboard navigation with an aria-live summary | done | e2e aria-live text |
| F16 | WOW 1: integrity layer (distinct states, gaps, backfill regions, legend and toggle, explanations, `getIntegrityReport`) | done | `analytics.test.ts`; e2e |
| F17 | WOW 2: range analytics (return, high/low with times, max drawdown, volatility, count, gaps), live updates, pure core with tests | done | `analytics.test.ts`; e2e drag-select |
| F18 | Stretch: ghost higher-timeframe candle | **missing** | — |

## §7 Public API

| # | Requirement | Status | Evidence |
|---|---|---|---|
| P1 | `setHistory`, `update`, `setTimeframe`, `resize`, `getVisibleRange`/`setVisibleRange`, `on`/`off`, `getIntegrityReport`, `getRangeStats`, `destroy` | done | `api.test.ts` |
| P2 | Works from plain JS, TypeScript and an embedded iframe | done | consumer (TS + bare page); e2e "iframe embed with the single-file bundle paints" |
| P3 | `destroy()` removes everything, is idempotent and never throws; other methods throw a clear error | done | `api.test.ts`; lifecycle 100 cycles |
| P4 | Ship ESM, a single-file bundle and `.d.ts`; README quick start in vanilla JS and TypeScript | done | consumer; README |

## §8 Harness

| # | Requirement | Status | Evidence |
|---|---|---|---|
| H1 | Switch symbol and timeframe | done | e2e "panel updates after timeframe switch", "forex candle …" |
| H2 | Disconnect / reconnect | done | e2e "reconnect backfills" |
| H3 | Send duplicate; out-of-order tick; inject a gap; inject a revision | done | e2e (the gap check is the slow `E2E_SLOW=1` check; it passed in replay mode, see D26) |
| H4 | Resize; destroy/recreate; integrity toggle; range-analytics toggle | done | e2e (resize, 50× recreate); toggles are used in the e2e drag-select check |
| H5 | Live counters: events, drops, revisions, gaps, listeners, fps | done | e2e "diagnostics panel live" |
| H6 | Simulated data always labelled | done | e2e badge; SIMULATION / REPLAY watermark |
| H7 | Replay mode (recorded real ticks) | done | e2e in replay mode, 22/22 (D26); `providers.test.ts` replay |

## §9 Live data

| # | Requirement | Status | Evidence |
|---|---|---|---|
| L1 | Provider adapter interface | done | `sources.ts`; [PROVIDERS.md](PROVIDERS.md) |
| L2 | One upstream socket, subscribe, ~10 s heartbeat, backoff with jitter, re-subscribe on every reconnect | done (against a local protocol fake) | `providers.test.ts` |
| L3 | REST `time_series` backfill with caching | done | `providers.test.ts` cache and coalescing; live: a second call served from cache in 6 ms |
| L4 | Verified against the REAL service with the key in `.env`; fixtures recorded; parser mismatches reported | done | [LIVE_VERIFICATION.md](LIVE_VERIFICATION.md): 1262 price events, 0 parser mismatches, 8 findings. AAPL, `day_volume` and a hackathon endpoint are **unverified** |
| L5 | Fail fast with a clear message on bad config | done | `providers.test.ts` config; log §7 |

## §10 Verification

| # | Requirement | Status | Evidence |
|---|---|---|---|
| V1 | This table | done | this file |
| V2 | Core unit tests including the randomized stream test | done | log §1 |
| V3 | Consumer test: npm pack, install, ESM with types, script tag in a bare HTML page | done | log §2. The bare page is opened **in headless Chrome**: 2 canvases, `window.TwelvePilotChart.createChart` is a function, 90 ticks accepted, and 6560 up-coloured + 7767 down-coloured pixels are actually painted |
| V4 | Real-browser tests: candles drawn, 100 create/destroy with zero leaks, duplicate and late, timeframe and symbol switch, resize, touch (pinch, long-press), no console errors | done | log §3 (lifecycle), log §4 (e2e) |
| V5 | Soak: accelerated 1 h at 1 event/s/symbol with reconnects; memory bounded; no layout jumps; frame time reported | done (accelerated: 180 virtual min; see the limits below) | log §5 |
| V6 | Only results actually run are claimed; outputs pasted | done | log below |

**Limits of the soak.**
- It is *accelerated*, so wall-clock behaviours (the 1 Hz countdown timer, real rAF pacing, a real network) are not exercised at real speed.
- Frame time is measured with `renderNow()` (a full data and overlay redraw). `performance.now()` resolution in that page is 0.1 ms.
- Memory is the JS heap after forced GC (`performance.memory`). Canvas backing stores and GPU memory are not included.

## §11 Deployment

| # | Requirement | Status | Evidence |
|---|---|---|---|
| D1 | One Railway service serving harness, API and WebSocket from the same origin (no CORS) | done locally; **unverified on Railway** | `railway.json`; `integration.test.ts` (static, API and WS on one port); WS origin policy tests |
| D2 | Node version pinned | done | `engines: 24.x`, `.nvmrc` 24; `scripts/check-node.mjs` preflight |
| D3 | `wss://` in production | **unverified in production**; done behind a local TLS proxy | e2e over `https://localhost:3443` through a TLS-terminating proxy: "served over https: live ticks arrive over wss://", and all checks passed. The proxy logged both upgrades "arrived over TLS: true" (log §6) |
| D4 | Clean Linux build (`rm -rf node_modules dist`, `npm ci`, build) | done | WSL2 Linux, official Node 24.21.0: npm ci, typecheck, build, 213 + 39 tests (log §7). Found and fixed: the distro Node had no type stripping, and the traversal guard behaved differently on Linux |
| D5 | Real SIGTERM handling | done on Linux (WSL2); **unverified on Railway/Docker** | log §7: `node apps/server/start.mjs` → graceful, client closed with 1001 in 8 ms. Under an `npm start` wrapper the server **ignored** SIGTERM, so Railway now starts Node directly (D27). Whether Railway runs the start command under a shell that forwards signals is **unverified** |

---

## Verification log (2026-12-13)

These are verbatim excerpts of the actual runs, on Windows 11 with Node 24.21.0 unless noted.

### §1 `npm run verify` (typecheck, build, test)
```
  dist/index.js  68.8 kB
  dist/dom.js  94.2 kB
  dist/twelvepilot-chart.min.js  52.6 kB
  dist/types/index.d.ts  0.3 kB
  dist/types/dom/index.d.ts  0.6 kB
ℹ tests 213
ℹ pass 213
ℹ fail 0
ℹ duration_ms 2246.3191
ℹ tests 39
ℹ pass 39
ℹ fail 0
ℹ duration_ms 3609.3492
```

### §2 `node scripts/consumer-test.mjs`

Steps: `npm pack` → install the tarball into a throwaway project → type-check a TypeScript consumer against the shipped `.d.ts` (twice) → run the ES module in plain Node → load `dist/twelvepilot-chart.min.js` with a plain `<script src>` in a bare HTML page **in headless Chrome** and count painted pixels.
```
packed twelvepilot-chart-core-0.1.0.tgz: 85 files, 281.3 kB
✔ tarball has the ES modules, the single-file bundle and .d.ts files
✔ tarball contains no tests
✔ installed with zero transitive dependencies (node_modules: @twelvepilot)
✔ TypeScript consumer type-checks against the .d.ts (NodeNext, skipLibCheck false, @ts-expect-error guards hold)
✔ TypeScript consumer type-checks against the .d.ts (Bundler, skipLibCheck false, @ts-expect-error guards hold)
✔ ES module runs in plain Node: {"candles":60,"drawn":60,"calls":238,"count":60}
✔ <script src> bundle in a bare page paints candles: {"canvases":2,"up":6560,"down":7767,"global":"function","accepted":90}
✔ no console errors

all consumer checks passed
```

### §3 `node scripts/e2e-lifecycle.mjs` (headless Chrome, instrumented browser APIs, CDP touch emulation)
```
  before {"listeners":0,"timers":0,"frames":0,"observed":0,"canvases":0} peak {"listeners":9,"timers":1,"frames":1,"observed":1,"canvases":2} after {"listeners":0,"timers":0,"frames":0,"observed":0,"canvases":0}
✔ instrumentation sees the chart's resources while it is alive
✔ 100 create/destroy cycles leak nothing: Δ {"listeners":0,"timers":0,"frames":0,"observed":0,"canvases":0}
✔ resize via ResizeObserver keeps bar width and right edge: {"canvas":600,"dpr":1,"s0":5.437908496732026,"s1":5.4379084967320255,"rightKept":true}
✔ pinch (two touch points spreading 80→280 px) zooms in: 153.0 → 43.7 slots
✔ long-press shows the crosshair (1 crosshair events)
✔ long-press + drag selects a range without panning: {"count":9,"dd":0}
✔ lifting the finger hides the crosshair
✔ one-finger drag pans
✔ no console errors

all lifecycle/touch checks passed
```

### §4 `node scripts/e2e-smoke.mjs http://localhost:3017/` (simulation mode)
```
✔ exactly two canvases (data + overlay layer)
✔ data-source badge: Simulation · synthetic data
✔ canvas shows up- and down-coloured candle pixels
✔ hover redraws the overlay (30×) not the candles (1×, live ticks only)
✔ 50× destroy/recreate leaves exactly one chart (two canvases)
✔ recreated chart paints candles
✔ drag-select shows return, high/low, max drawdown, volatility and gaps
✔ jump-to-live button appears when scrolled away and returns to live
✔ aria-live summary: "Showing 04:11 to 06:44, 154 bars, return +1.56%. Not live."
✔ integrity report is balanced (received = accepted + dropped)
✔ line series paints the close line
✔ iframe embed with the single-file bundle paints ({"canvases":2,"up":925,"global":"function"})
✔ Send duplicate → rejected as duplicate
✔ Out-of-order tick extends the high and leaves the close
✔ Inject revision → candle revised
✔ reconnect backfills: Reconnected: backfilled 3 bars from 2026-12-13 14:12 UTC
✔ diagnostics panel live: {"WS msgs/s":"2.0","Ticks/s":"2.0","Events total":"78","Drops":"1","Gap-withheld":"0","Revisions":"3","Gaps":"0","Listeners":"9 · obs 1 · timers 1 · rAF 0","FPS":"4.0","Repaints/s":"data 3.0 · overlay 4.0","Connection":"open"}
✔ self-test rejects duplicate and late: Self-test: duplicate→duplicate, stale→late (duplicates +1, late +1)
✔ panel updates after timeframe switch
✔ forex candle shows no volume (undefined, not 0)
✔ no console errors

all browser checks passed
```
The e2e was also run in **replay mode** with `E2E_SLOW=1` (22/22, including "Inject gap → a real gap (161 ticks withheld, none fabricated)").

### §5 `node scripts/soak.mjs` (180 virtual minutes, 3 symbols × 1 event/s, an outage every 10 min)
```
virtual 180 min × 3 symbols in 1.0 s wall time
heap after forced GC (MB): 10m=1.25  20m=1.41  30m=1.64  40m=1.8  50m=1.88  60m=1.95  70m=2.01  80m=2.14  90m=2.14  100m=2.15  110m=2.16  120m=2.16  130m=2.16  140m=2.17  150m=2.18  160m=2.18  170m=2.19  180m=2.19
full frame (data + overlay, renderNow) over 3240 frames: p50 0.10 ms · p95 0.30 ms · p99 0.60 ms · max 7.20 ms
chart 0: received 10438 accepted 10278 dup 101 late 59 (retention 0) candles 40 evicted 141 backfills 18 revised 0 gaps 0 balanced true
chart 1: received 10431 accepted 10278 dup 99 late 54 (retention 0) candles 40 evicted 141 backfills 18 revised 0 gaps 0 balanced true
chart 2: received 10430 accepted 10278 dup 96 late 56 (retention 0) candles 40 evicted 141 backfills 18 revised 0 gaps 0 balanced true
✔ memory bounded: plateau after warm-up (dedupe window, retention fill): 2.14 MB at 90 min → 2.19 MB at 180 min (Δ 0.05 MB)
✔ retention holds: ≤ 40 candles per series, older ones evicted and counted
✔ every tick accounted for (received = accepted + dropped), duplicates and late ticks dropped
✔ 18 reconnects for 18 completed outages, each backfilled and marked
✔ no layout jumps: plot and price axis fixed across 3240 frames, canvases never moved
✔ p95 full-frame time 0.30 ms < 16 ms
✔ no console errors

soak passed
```

How to read these numbers:
- **Heap growth until about 80 minutes** is the per-series dedupe window (4096 identities) filling at 1 event/s. After that the heap grows 0.05 MB over 90 minutes.
- **The 60-minute run's heap figure** was not used for the memory check, because the dedupe window is still filling at that point.
- **An earlier run of this script failed one check** ("17 reconnects") because of a test bug: an outage could start in the final 30 s. The check now compares against the number of *completed* outages.

### §6 wss:// behind a TLS-terminating proxy (`https://localhost:3443` → server on :3017; Chrome `--ignore-certificate-errors`)
```
✔ served over https: live ticks arrive over wss://
all browser checks passed
upgrade #1 /ws origin=https://localhost:3443 (arrived over TLS: true)
upgrade #2 /ws origin=https://localhost:3443 (arrived over TLS: true)
```

### §7 Clean Linux build and SIGTERM (WSL2: `Linux 6.18.58.1-microsoft-standard-WSL2`)
With the **distro** Node (Kali `nodejs` 24.19.0), every test file failed with `ERR_UNKNOWN_FILE_EXTENSION ".ts"`. That build has `process.features.typescript === false`. The new preflight now says so:
```
Unsupported Node runtime:
  - This Node build (/usr/bin/node) has no built-in TypeScript type stripping (process.features.typescript is false). Use an official Node.js 24 binary from nodejs.org (distribution packages may omit it).
(exit 1)
```
With the **official** Node binary (`node-v24.21.0-linux-x64.tar.xz: OK`, SHA-256 checked against nodejs.org), after a clean `rm -rf node_modules dist` and `npm ci`:
```
== Linux 6.18.58.1-microsoft-standard-WSL2 | node v24.21.0 | npm 11.19.0
== typecheck
typecheck ok
== build
  dist/index.js  68.8 kB
  dist/dom.js  94.2 kB
  dist/twelvepilot-chart.min.js  52.6 kB
  dist/types/index.d.ts  0.3 kB
  dist/types/dom/index.d.ts  0.6 kB
  dist/main.js       63.8kb
== test
ℹ tests 213
ℹ pass 213
ℹ fail 0
ℹ tests 39
ℹ pass 38
ℹ fail 1
```
The one failure was a platform difference in the static-path traversal guard: `/..%2f..%2fpackage.json` got 404 instead of the expected 400 on Linux. No path escaped the root. The guard now rejects `..` segments explicitly, and the Linux rerun passed:
```
== server tests (Linux, official node v24.21.0)
ℹ tests 39
ℹ pass 39
ℹ fail 0
```
SIGTERM, with a WebSocket client connected:
```
== direct (Railway startCommand): process tree
    PID    PPID COMMAND
    580     475 node apps/server/start.mjs
SIGTERM → pid 580 (node apps/server/start.mjs); client done after 13 ms
client: close 1001 "Server shutting down" after 3 ticks
14:08:34.143 INFO  SIGTERM received, shutting down
14:08:34.151 INFO  Shutdown complete
node server still running after SIGTERM: no
== npm start wrapper: process tree
    PID    PPID COMMAND
    618     475 npm start
    634     618 sh -c node apps/server/start.mjs
    635     634 node apps/server/start.mjs
SIGTERM → pid 618 (npm start); client done after 6533 ms
client: still connected after 8 s (13 ticks)
node server still running after SIGTERM: YES
```
Fail-fast on bad configuration (Windows):
```
Invalid configuration:
  - PORT must be an integer 1-65535 (got "99999")
  - DATA_MODE must be "simulation", "live" or "replay" (got "paper")
  - TWELVE_DATA_WS_URL must use wss: or ws: (got "https:")
exit=1
Invalid configuration:
  - No recorded WebSocket messages (ws-YYYY-MM-DD.jsonl) in C:\Users\JO\Desktop\TwelvePilot\docs; run: node scripts/record-twelvedata.mjs
exit=1
```
