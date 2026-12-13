# Feature matrix

Each row is a candidate feature with a decision: **build**, **defer** or **reject**. "Done" and "to do" give
TwelvePilot's state as of 2026-12-13. The tool columns and friction column come from
[RESEARCH.md](RESEARCH.md), its verification log, and spot checks of primary sources made the same day. The LWC series types and `priceLineVisible` were checked at https://tradingview.github.io/lightweight-charts/docs/series-types and …/api/interfaces/SeriesOptionsCommon.
A **?** means *not checked*: it says nothing about whether the tool has the feature. Lack of evidence is never
counted as evidence of absence.

**Tool abbreviations:** LWC = TradingView Lightweight Charts · uP = uPlot · HC = Highcharts Stock · am5 = amCharts 5 Stock · EC = Apache ECharts · D3 = D3.
**Cell values:** Y = built in · opt = built in, off by default · demo = official demo or plugin, not core · N = documented as not included · ? = not checked.

**Budget.** The hackathon gives about 7 hours of build time. Correctness of the data model and the two
differentiators come before breadth.

## Core charting

| Feature | LWC | uP | HC | am5 | EC | D3 | User friction found (source) | Decision | Why | Evidence |
|---|---|---|---|---|---|---|---|---|---|---|
| Candlesticks | Y | demo | Y | Y | Y | demo (official example) | none searched | **build (done)** | Required by the task | RESEARCH §per-product; `renderer.test.ts` "draws one body per visible candle…" |
| Line series | Y (`LineSeries`) | Y | Y | Y | Y | Y (`d3.line`) | none searched | **defer** | Not needed for either differentiator. Candles carry the integrity states we want to show | RESEARCH comparison table |
| Volume pane | Y (histogram series) | demo | Y | Y | Y (example) | ? | none searched | **build (done)** | Volume is shown only when known; unknown is never drawn as 0 (D5) | `renderer.test.ts` "draws volume bars only when candles carry volume"; e2e "forex candle shows no volume" |
| Cursor-anchored wheel zoom | Y | demo | Y (Stock default) | opt (Stock zoom anchors to the right edge) | Y (`inside` dataZoom) | Y (d3-zoom) | none searched | **build (done)** | Expected baseline. Zooming around the cursor keeps the inspected bar in place | `chart.test.ts` "wheel zooms around the cursor and prevents page scroll" |
| Drag pan | Y | N ("no built-in drag scrolling/panning") | Y | Y | Y | Y | none searched | **build (done)** | Baseline | `chart.test.ts` "drag pans with pointer capture" |
| Kinetic (inertial) pan | Y (touch on, mouse off) | N | ? | ? | ? | ? | none searched | **defer** | Polish. Momentum interacts with follow-latest (D14) and needs its own tests | RESEARCH LWC profile (`KineticScrollOptions`) |
| Pinch zoom (touch) | Y | demo | ? | opt (`pinchZoomX` false by default) | Y | Y | none searched | **build (to do)** | The brief asks for touch support. One-finger pan works today, two-finger zoom doesn't | RESEARCH comparison table; verification log `am-wheel-pinch` |
| Crosshair + OHLC legend | crosshair Y; legend N ("not included") | Y | ? | ? | ? | build-your-own | none searched | **build (done)** | Reading exact values is baseline | `renderer.test.ts` "crosshair snaps to a candle and shows its OHLC legend" |
| Nice axis ticks | Y | Y (lost in ordinal mode) | Y | Y | Y | Y (`nice()`, time intervals) | none searched | **build (done)** | Round period boundaries; uPlot documents the index-mode trade-off | `renderer.test.ts` "time-axis labels fall on round period boundaries"; verification `uplot-ordinal` |
| Last-price line | Y (`priceLineVisible`) | N | ? | ? | ? | N | none searched | **build (done)** | Shows where the market is now | `renderer.ts` ("last price line"); **no dedicated test yet** |
| Bar-close countdown on the last-price label | ? | ? | ? | ? | ? | ? | none searched (the TradingView help page tried returned 404) | **build (to do)** | Cheap with our server-aligned clock, and it shows *when* the provisional candle becomes confirmed (D6). That ties it to the integrity layer | D6; the harness already calls `advanceTime(serverNow)` every second |
| Jump-to-live | ? (tutorial moved, unverified) | N | ? | PeriodSelector zooms to latest | ? | N | none searched | **build (to do)** | A visible "Live ▸" button and an off-live indicator. Today only Fit, double-click and `fitContent()` exist | `chart.test.ts` "after the user zooms, auto-fit stops; fitContent() re-enables it" |
| Timeframe switch that preserves the viewed time range | ? | N | ? | ? | ? | N | none searched | **build (to do)** | Switching 1m → 5m currently refits to the latest bars. The time anchor (D14) already exists, so keeping the same time window is cheap | D9, D14 |
| Gap handling (empty slots + compressed markers) | whitespace slots | `null` gaps | `gapSize` / ordinal | `autoGapCount` / gapless | breaks | `defined` | TradingView Charting Library leaves gaps and needs `session_holidays` (Verified) | **build (done)** | Shows outages honestly (D10). Prior art is adjacent, so we claim no novelty | `renderer.test.ts` gap tests; `timescale.test.ts`; D10 |
| HiDPI / device-pixel snapping | Y | Y | `crisp` | Y (clamped on iOS) | Y | n/a | LWC was still fixing fractional-DPR bugs in 5.3.0 (Verified) | **build (done); add a DPR-change listener and fractional-DPR tests (to do)** | Crisp lines are baseline. Browser zoom or a move to another monitor changes DPR at runtime | `renderer.test.ts` "applies the device pixel ratio…"; RESEARCH "Device pixel ratio" |

## Navigation and overview

| Feature | LWC | uP | HC | am5 | EC | D3 | User friction found (source) | Decision | Why | Evidence |
|---|---|---|---|---|---|---|---|---|---|---|
| Navigator / overview strip | not found | demo (two charts) | Y (on by default) | Y (scrollbar mini-chart) | Y (slider) | compose (brush) | none searched | **defer** | Common in stock libraries but no differentiator, and medium-high effort. If built: a second instance of our own renderer on the same series | RESEARCH "Navigator / range controls" |
| Range buttons (1D / 5D / 1M…) | N | N | Y (1m…All) | Y (PeriodSelector) | ? | N | none searched | **defer** | Timeframe buttons already exist. Intraday history depth from Twelve Data limits long ranges | RESEARCH HC and am5 profiles |
| Zoom-level OHLC aggregation | opt (conflation) | N (line decimation only) | Y (on by default, 5 px) | opt (`groupData`, 500) | N for candles | N | none searched | **defer** | Prior art exists. Our data sizes (≤ 10 000 candles) render without it. An aggregated candle would mix integrity states (provisional + confirmed) and blur the main differentiator | Verification `hc-grouping-defaults`, `am-groupcount`, `ec-candle-nosampling`; D12 |
| Keyboard navigation | ? | ? | Y (accessibility module) | Y (focusable since 5.21) | ? | N | none searched | **build (to do), minimal** | Arrow keys pan, +/− zoom, End jumps to live. Cheap, accessible, and testable through the fake DOM | Highcharts `docs/accessibility/accessibility-module.md` (checked 2026-12-13); RESEARCH am5 notes |

## Analysis features

| Feature | LWC | uP | HC | am5 | EC | D3 | User friction found (source) | Decision | Why | Evidence |
|---|---|---|---|---|---|---|---|---|---|---|
| Drawings (trend lines, Fibonacci…) | N ("not included") | N | Y (Stock Tools) | Y (~20 tools) | N | N | TradingView: lost drawings when a layout is overwritten across tabs or devices (Verified, Help Center) | **reject** | Out of scope for 7 hours. Hit-testing, editing and persistence would each need their own correctness work, with less value than candle correctness | RESEARCH "Settings persistence" friction row |
| Indicators (40+) | N ("not included") | N | Y (48) | Y (27) | user code | N | TradingView repainting docs: indicators that use realtime bars repaint (Verified) | **reject** | Breadth contest we can't win in 7 hours, and each indicator brings its own repainting questions. A single SMA overlay is **deferred** | RESEARCH HC/am5 profiles; Pine repainting page |
| Compare symbols (% mode) | ? | N | Y (`compare`) | Y (ComparisonControl) | ? | N | none searched | **defer** | Needs several series per chart and a calendar union. amCharts notes show that mixed trading calendars add each other's slots | Highcharts `docs/stock/compare.md` (checked 2026-12-13); RESEARCH am5 notes |
| **Integrity layer**: provisional / confirmed / revised / gap / backfill drawn per candle, plus a feed-freshness badge | concept only (Pine `barstate.isconfirmed` for scripts) | N | ? | ? | ? | N | TradingView: data-feed revisions "unavoidable" (Verified). Twelve Data: intraday vs EOD closes differ, e.g. 141.71001 vs 141.66 (Verified). Alpaca: bars regenerated for days (Partially verified, 1 reporter + staff). Zerodha: tick candles ≠ history (Anecdotal, 3 reporters) | **build: differentiator 1** | The core already tracks `confirmed`, `origin` and revisions, so the cost is mostly rendering plus a per-candle revision count and post-close reconciliation. **No novelty claim**: "not found shown natively in the sources checked" | RESEARCH "(A) Visible data-integrity states"; D2, D6–D8; our live probe (D2) |
| **Range analytics**: return, high/low *with timestamps*, max drawdown, realized volatility, plus integrity counts for the range | TradingView range tool: price range, % change, pips, bars, time, volume (Verified). HC measure: min/max/avg (Verified). am5 measure: change, % change, time (Partially verified) | N | see left | see left | ? (brush not checked) | N | none searched. This is a prior-art gap, not a complaint | **build: differentiator 2** | O(n) over the selection, testable in pure core. TradingView has a *rolling* Historical Volatility indicator and an ATH-drawdown metric (Verified), so the claim is narrowed to **selected-range** statistics | RESEARCH "(B) Select-to-analyze"; verification `tv-range-stats`, `tv-hv-indicator`, `tv-dd-ath`; `computeRangeStats` tests in `modules.test.ts` |
| Drag-to-select range (for analytics) | n/a | Y (drag-select) | Y (measure) | Y (measure) | brush ? | Y (brush) | none searched | **build (to do)** | Analytics over an arbitrary span instead of only the visible range. Competitors' measure tools are drag-based, so this is expected | RESEARCH (B) table |
| Ghost higher-timeframe candle (forming 1h candle drawn behind 1m bars) | ? | ? | ? | ? | ? | ? | none searched | **defer** | Fits our model (`aggregateHistory` and `resample` exist), but it wasn't researched. Without prior-art evidence it can't be defended as a differentiator in time | — (not researched) |

## Platform and robustness

| Feature | LWC | uP | HC | am5 | EC | D3 | User friction found (source) | Decision | Why | Evidence |
|---|---|---|---|---|---|---|---|---|---|---|
| Settings persistence (symbol, timeframe, gap policy) | N | N | Stock Tools `saveChart` (behaviour unverified) | DataSaveControl: drawings and indicators only, not zoom | ? | N | TradingView Help folder "Charts are not saving/not syncing", 10 articles (Verified). Zerodha: layouts lost with the browser cache (Verified) | **build (to do), minimal** | localStorage with a schema version and a cross-tab `storage` listener. Low effort, and the friction evidence is strong | RESEARCH "Settings persistence"; verification `am-datasave` |
| Plugin / custom-renderer API | Y (primitives, custom series) | Y (hooks, path builders) | `wrap`/`addEvent` | Y | Y (`renderItem`) | n/a | none searched | **reject (for the hackathon)** | A public plugin contract is a long-term commitment. The `Ctx2D` renderer seam stays internal | RESEARCH "Plugin / custom-renderer systems" |
| Published benchmark | vendor claim (35 kB) | README figures (partly stale) | vendor | ? | vendor | n/a | n/a | **build (to do)** | The task asks for benchmarking, and without one we can make **no** speed claim. Record date, CPU, browser, DPR and dataset size, as uPlot does | Verification `uplot-speed`, `lwc-35kb`; RESEARCH "Claims we must NOT make" |
| `destroy()` without leaks | ? | `destroy` hook | ? | ? | `dispose` | n/a | none searched | **build (done)** | The task requires it | D13; `leak.test.ts`; e2e 50× recreate |
| Core runs in Node without a DOM | ? | N (DOM-bound) | N | N | SSR mode | partial | n/a | **build (done)** | The task requires it | D15; `node-safety.test.ts` |

## Non-goals

This list follows the style of uPlot's README "non-features" section (verification `uplot-nonfeatures`).
These are deliberate choices, not missing work.

1. **No drawing tools.** No trend lines, Fibonacci, annotations or editing handles.
2. **No indicator library.** At most one overlay (SMA) later. No oscillator panes.
3. **No data fetching inside the library.** The core accepts ticks and bars. Feeds, REST and keys belong to the host (our server).
4. **No synthetic candles.** Missing buckets are never filled or interpolated (D10).
5. **No visual-only aggregation.** We won't merge candles by pixel density in a way that hides their integrity state.
6. **No exchange-session calendars.** Buckets are UTC-aligned (D1), and gaps are inferred from data, not from holiday tables.
7. **No animations.** A frame shows the current state, and changes are never tweened.
8. **No public plugin API** for now.
9. **No framework bindings.** No React, Vue or Angular wrappers, per the task brief.
10. **No WebGL.** Canvas 2D only. Highcharts' WebGL Boost doesn't even cover candlesticks (verification `hc-boost-types`), and our data sizes don't need it.
11. **No unbenchmarked speed claims,** and no "first", "only" or "novel" claims (RESEARCH "Claims we must NOT make").

## Build order (from the decisions above)

Status as of 2026-12-13: ✅ done and tested, ⬜ not done.

1. Integrity layer:
   - ✅ per-candle revision count
   - ✅ revised and backfill rendering (D21)
   - ⬜ post-close REST reconciliation. Only on reconnect so far (D8); there is no periodic check.
   - ⬜ freshness badge (time since the last tick). A connection badge exists.
   - ✅ bar-close countdown (D23)
2. Range analytics:
   - ✅ drawdown, volatility and high/low timestamps in `computeRangeStats` (D11)
   - ✅ drag-to-select (Shift+drag, select mode, long-press on touch)
   - ✅ integrity counts for the selected range
3. ✅ Jump-to-live button and off-live indicator; ✅ timeframe switch that preserves the time range.
4. ✅ Pinch zoom; ✅ keyboard navigation with an aria-live summary; ⬜ DPR-change listener. The DPR is read on resize only.
5. ⬜ Settings persistence (minimal).
6. ⬜ Benchmark script with recorded conditions.
