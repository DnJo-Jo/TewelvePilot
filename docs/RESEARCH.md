# TwelvePilot competitive research

Research date: 2026-12-13. Second-pass verification, same date: see "Verification log".

**Bottom line.** Five of the six products checked lay financial bars out by bar index by default or in their official examples: Lightweight Charts, Highcharts Stock, amCharts' GaplessDateAxis, ECharts' category-axis examples and D3's band-scale example. Two expose time-proportional axes with explicit or threshold-based breaks: ECharts 6 and Highcharts. uPlot is time-linear by default with an opt-in index mode (**Verified**, sources below). Canvas 2D is the main renderer in four of the six. Highcharts stays SVG and moves to WebGL only for non-OHLC series (**Verified**). Pixel-density OHLC aggregation already exists in Highcharts (`dataGrouping`), amCharts (`groupData`) and Lightweight Charts (`conflation`) (**Verified**), so TwelvePilot cannot present it as new. The open space is narrower. None of the sources checked shows a **visible per-candle data-integrity state** (provisional / confirmed / revised / gap / backfill) as a built-in chart feature. None shows **max drawdown, realized volatility or high/low timestamps** natively for a selected range. Both are "not found in sources checked", not proof of absence (**Inference**). The data problems behind feature A are documented by primary sources. TradingView calls feed revisions "unavoidable". Twelve Data documents that intraday and EOD closes differ (**Verified**). The user complaints found are few and concentrated in single vendors (**Anecdotal**). For TwelvePilot the highest-value, lowest-effort moves are three. Draw the revised and backfill states it already tracks. Add drawdown, volatility and extreme timestamps to range stats. Reconcile closed live candles against REST history. TwelvePilot must not claim "first", "only" or "novel" for any of this (**Inference**).

Label key used throughout: **Verified** = an opened primary source states it; **Partially verified** = a primary source supports part, or only a search snippet or indirect evidence was seen; **Anecdotal** = individual user, vendor or community report (counts given); **Inference** = our reasoning. Labels are carried over from the research notes and are never upgraded.

---

## Per-product profiles

### TradingView Lightweight Charts (v5.x; 5.4.0 is the newest entry in the release notes, but we could not confirm it is the latest release as of today)

- **Rendering.** Built on HTML5 Canvas. Each pane has two stacked canvases: the main canvas holds background, grid and series; the top canvas holds the crosshair and "top" primitives. A cursor-level invalidation repaints only the top canvas (**Verified**, [pane-widget.ts](https://raw.githubusercontent.com/tradingview/lightweight-charts/master/src/gui/pane-widget.ts)). fancy-canvas handles DPR and exposes a *bitmap* scope (device pixels, `horizontalPixelRatio`/`verticalPixelRatio`) and a *media* scope (CSS pixels) (**Verified**, [Canvas rendering target](https://tradingview.github.io/lightweight-charts/docs/plugins/canvas-rendering-target)). The docs give integer-snapping formulas for crisp lines and boxes (**Verified**, [Pixel perfect rendering](https://tradingview.github.io/lightweight-charts/docs/plugins/pixel-perfect-rendering)). v5.3.0 still fixed pane-height overflow "at fractional device pixel ratios" (**Verified**, [Release notes](https://tradingview.github.io/lightweight-charts/docs/release-notes)).
- **Data model / time axis.** `Time = UTCTimestamp (seconds) | BusinessDay | 'YYYY-MM-DD'` (**Verified**, [Time](https://tradingview.github.io/lightweight-charts/docs/api/type-aliases/Time)). Positioning is by **logical index** over a sorted union of all series' time points, with constant `barSpacing` (default 6 px) (**Verified**, [data-layer.ts](https://raw.githubusercontent.com/tradingview/lightweight-charts/master/src/model/data-layer.ts), [TimeScaleOptions](https://tradingview.github.io/lightweight-charts/docs/api/interfaces/TimeScaleOptions)). Weekends and overnight therefore collapse (**Partially verified**: implied by docs plus source, not stated). `update()` only appends or replaces the latest bar. `update(item, true)` (`historicalUpdate`) edits older bars, is "slower", and is disallowed when conflation is on (**Verified**, [ISeriesApi](https://tradingview.github.io/lightweight-charts/docs/api/interfaces/ISeriesApi)).
- **Zoom/pan.** Built in: wheel zoom and scroll, drag pan, axis-drag scaling, pinch (default on), and kinetic scroll (touch on, mouse off by default). Also `fixLeftEdge`/`fixRightEdge`. `vertTouchDrag` defaults to true, so the chart captures page scroll (**Verified**, [HandleScrollOptions](https://tradingview.github.io/lightweight-charts/docs/api/interfaces/HandleScrollOptions), [HandleScaleOptions](https://tradingview.github.io/lightweight-charts/docs/api/interfaces/HandleScaleOptions), [KineticScrollOptions](https://tradingview.github.io/lightweight-charts/docs/api/interfaces/KineticScrollOptions)). The scroll-to-realtime API is unverified.
- **Missing data / gaps.** `WhitespaceData` (time only) creates an empty slot. `ignoreWhitespaceIndices` excludes such slots from grid, ticks and crosshair snapping (**Verified**, [WhitespaceData](https://tradingview.github.io/lightweight-charts/docs/api/interfaces/WhitespaceData)). A gap is visible only if the app inserts whitespace (**Inference**).
- **Performance / aggregation.** Opt-in **data conflation** (v5.1.0) merges points that would render in under 0.5 px. It can be precomputed at background priority, and custom series can supply a reducer (**Verified**, [Release notes](https://tradingview.github.io/lightweight-charts/docs/release-notes)). The "35 kB base bundle" claim has no stated basis (minified or gzipped). No published benchmarks were found.
- **Extensibility.** Three plugin types: series primitives (can also draw on axes), pane primitives, and custom series. Plugins follow a views → renderers split with z-order levels, and the time axis is pluggable via `IHorzScaleBehavior` (**Verified**, [Plugins intro](https://tradingview.github.io/lightweight-charts/docs/plugins/intro), [Series primitives](https://tradingview.github.io/lightweight-charts/docs/plugins/series-primitives)). The literal zOrder strings are unverified (the API page returned 404).
- **Useful ideas** (**Inference**). Static and overlay canvas split with tiered invalidation. Explicit bitmap and media scopes. A fast append path kept separate from opt-in history edits. Conflation with a per-series reducer.
- **Limitations.** No navigator found in the docs (**Partially verified**, [Product comparison](https://tradingview.github.io/lightweight-charts/docs/product-comparison)). Also absent: indicators, user drawing tools, toolbar or legend, and data fetching. Licence is Apache-2.0 with a required TradingView NOTICE and link (**Verified**, [README](https://github.com/tradingview/lightweight-charts), [NOTICE](https://raw.githubusercontent.com/tradingview/lightweight-charts/master/NOTICE)). A "2 price scales vs 8 in Advanced Charts" figure is **Anecdotal** and unverified.

### uPlot (HEAD 2026-12-13, package.json 1.6.32; MIT per README)

- **Rendering.** One Canvas 2D context, fully cleared and repainted on each commit. API calls are coalesced into one `queueMicrotask` commit, and `batch()` gives a synchronous path. Series geometry is cached as Path2D. Cursor and selection are **DOM elements** moved by transforms, not canvas pixels (**Verified**, [src/uPlot.js](https://github.com/leeoniya/uPlot/blob/master/src/uPlot.js)). DPR handling: a re-armed `matchMedia` resolution listener dispatches `dppxchange`; the backing store is `round(cssWidth × pxRatio)`; `pxAlign` applies a translate offset for crisp strokes (**Verified**, [src/dom.js](https://github.com/leeoniya/uPlot/blob/master/src/dom.js)).
- **Speed and size claims.**
  - The README states "166,650 points in 25ms" with no conditions attached, while its dated 2023 table shows **34 ms** (**Partially verified**: the two figures conflict, [README](https://github.com/leeoniya/uPlot/blob/master/README.md)).
  - "~50 KB min" is stale. The researcher measured `dist/uPlot.iife.min.js` at **82,523 bytes** minified, about 35 KB gzipped (**Verified**, local measurement).
  - CPU and RAM comparisons against Chart.js and ECharts are maintainer claims; we did not reproduce them.
- **Data model / time axis.** Columnar `[xs, ys1, …]`; x values are Unix **seconds** by default, with an `ms` multiplier option (**Verified**, [docs/README.md](https://github.com/leeoniya/uPlot/blob/master/docs/README.md), [uPlot.d.ts](https://github.com/leeoniya/uPlot/blob/master/dist/uPlot.d.ts)). Time-linear by default (`distr: 1`). `distr: 2` (ordinal) squashes weekends but "will prevent logical temporal tick baselines such as start of day or start of month" (**Verified**, docs). OHLC exists only as a **demo plugin** drawn in a hook (**Verified**, [candlestickPlugin.js](https://github.com/leeoniya/uPlot/blob/master/demos/lib/candlestickPlugin.js)).
- **Zoom/pan.** Drag-to-zoom is built in. There is "No built-in drag scrolling/panning". Wheel and pinch zoom exist only as demos (**Verified**, README, [zoom-wheel.html](https://github.com/leeoniya/uPlot/blob/master/demos/zoom-wheel.html), [zoom-touch.html](https://github.com/leeoniya/uPlot/blob/master/demos/zoom-touch.html)).
- **Missing data.** `null` marks an explicit gap and `undefined` a missing sample. Related options: `spanGaps`, `alignGaps` and a `gaps` refiner. Gaps are rendered with a single inverted clip Path2D (**Verified**, [paths/utils.js](https://github.com/leeoniya/uPlot/blob/master/src/paths/utils.js), uPlot.d.ts).
- **Performance / aggregation.** The linear path builder applies M4-style in/min/max/out decimation when there are at least 4 points per pixel (**Verified**, [paths/linear.js](https://github.com/leeoniya/uPlot/blob/master/src/paths/linear.js)). "10 million point series render in 100ms" is a maintainer statement (**Anecdotal**, [PR #1025](https://github.com/leeoniya/uPlot/pull/1025)). There is no LTTB in core and "No general-purpose data parsing, aggregation, or statistical processing" (**Verified**, README).
- **Extensibility.** 17 hooks. A plugin is `{opts, hooks}`. `series.paths` builders return Path2D. Build-time feature flags allow tree-shaken builds (**Verified**, uPlot.d.ts).
- **Navigator.** Not built in. The `zoom-ranger` demos compose two uPlot instances (**Verified**, [zoom-ranger.html](https://github.com/leeoniya/uPlot/blob/master/demos/zoom-ranger.html)).
- **Useful ideas** (**Inference**). Hover never repaints the canvas. Per-pixel extremes preserve spikes. Separate "gap" and "no sample" values. Publish benchmark conditions.
- **Limitations** (**Verified**, README). No native candles, no animation, no tick-label collision avoidance and no built-in pan. The maintainer points to WebGL libraries beyond about 100k in-view points.

### Highcharts Stock (v13.1.0 per API pages; commercial)

- **Rendering.**
  - The standard renderer is **SVG**. Boost is a stripped-down **WebGL renderer on a canvas inside the SVG**. It triggers at `boostThreshold` (default 5,000 points per series) or at more than 50 series (**Verified**, [Boost docs](https://www.highcharts.com/docs/advanced-chart-features/boost-module)).
  - **Boost does not support OHLC or candlestick series.** It "does not activate" while dataGrouping is on, which is the Stock default (**Verified**, same).
  - `crisp` rounding to pixels makes dense columns uneven (**Verified**, [crisp](https://api.highcharts.com/highstock/plotOptions.series.crisp)). No opened page covered DPR.
- **Data model / time axis.** Stock defaults to an **ordinal** x-axis ("equally spaced … regardless of the actual time"). On ordinal axes padding is ignored and `overscroll` is used instead. With `ordinal: false`, gaps show "proportionate to their duration". `xAxis.breaks` removes explicit ranges (**Verified**, [xAxis.ordinal](https://api.highcharts.com/highstock/xAxis.ordinal), [xAxis.breaks](https://api.highcharts.com/highstock/xAxis.breaks)). That x values are milliseconds is only **Partially verified**.
- **Zoom/pan.** Mouse-wheel zoom is on by default (`sensitivity: 1.1`). Range-selector buttons (1m … All) and from/to inputs are included (**Verified**, [mouseWheel](https://api.highcharts.com/highstock/chart.zooming.mouseWheel), [Range selector](https://www.highcharts.com/docs/stock/range-selector)). Pinch and panning defaults were not checked.
- **Missing data.** `gapSize` (default 0, off) works with `gapUnit` (`relative` × smallest spacing, or `value` in axis units). With grouping on, gaps are measured on the grouped points (**Verified**, [gapSize](https://api.highcharts.com/highstock/plotOptions.series.gapSize), [gapUnit](https://api.highcharts.com/highstock/plotOptions.series.gapUnit)).
- **Performance / aggregation.**
  - `dataGrouping` is **on by default**. `groupPixelWidth` is 2 px in general and **5 px for candlesticks**. Approximation methods: `ohlc` for candles, `sum` for columns, `average` for lines, or a custom callback. Groups snap to a calendar units table (**Verified**, [dataGrouping](https://api.highcharts.com/highstock/plotOptions.series.dataGrouping), [candlestick groupPixelWidth](https://api.highcharts.com/highstock/plotOptions.candlestick.dataGrouping.groupPixelWidth), [units](https://api.highcharts.com/highstock/plotOptions.series.dataGrouping.units)).
  - `turboThreshold` skips per-point checks (default **Partially verified**).
  - Boost builds its hover k-d tree in chunks of 3000 per frame (**Verified**).
- **Extensibility.** Plugins use `addEvent` and `wrap` (monkey-patching). "Some prototypes and properties are not listed … may change" (**Verified**, [Extending Highcharts](https://www.highcharts.com/docs/extending-highcharts/extending-highcharts)). There are 48 indicators, each a `linkedTo` series, plus the Stock Tools GUI (**Verified**, [Indicators](https://www.highcharts.com/docs/stock/technical-indicator-series), [Stock Tools](https://www.highcharts.com/docs/stock/stock-tools)).
- **Navigator.** Built in and **on by default**: an areaspline overview linked to a scrollbar, plus a standalone navigator for syncing several charts (**Verified**, [Navigator](https://www.highcharts.com/docs/stock/navigator)).
- **Live data.** `addPoint(…, shift)`; the docs point to `Point#update` or `setData` for revisions (**Verified**, [Series#addPoint](https://api.highcharts.com/class-reference/Highcharts.Series#addPoint)).
- **Useful ideas** (**Inference**). Grouping driven by pixel width and snapped to calendar units. Indicators as derived series. Range presets that force a grouping unit.
- **Limitations.** Boost excludes OHLC and does not combine with grouping. The `saveChart` toolbar button is undocumented on the pages checked; the localStorage behaviour is unverified (**Verified** that it is undocumented, [stockTools.gui.buttons](https://api.highcharts.com/highstock/stockTools.gui.buttons)). Licensing: "licensed, not sold"; Stock is a **+366 USD per seat** add-on; prices rise 5% after 2027-01-04 (**Verified**, [shop](https://shop.highcharts.com/), [licence](https://shop.highcharts.com/license)).

### amCharts 5 Stock Chart (5.25.1, released 2026-12-07)

- **Rendering.**
  - **Canvas by default**, with an opt-in `SVGRenderer` since 5.21.0 (**Verified**, [Root element](https://docs.amcharts.com/v5/getting-started/root-element/)).
  - DPR: renderer resolution is `window.devicePixelRatio`, applied as a multiply on each transform. **On iOS and iPadOS it is clamped to 1** (`useSafeResolution`) "to stay within their memory limits" (**Verified**, [Root.ts](https://github.com/amcharts/amcharts5/blob/master/src/.internal/core/Root.ts), [CanvasRenderer.ts](https://github.com/amcharts/amcharts5/blob/master/src/.internal/core/render/backend/CanvasRenderer.ts)).
  - Only dirty layers repaint. Hit testing uses a colour-id ghost canvas. A `requestAnimationFrame` loop has an optional fps cap (**Verified**, same).
  - The v4 SVG → v5 canvas rationale is **Partially verified** (search snippet only).
- **Data model / time axis.** `DateAxis` is linear time divided into `baseInterval` cells; since 5.24.0 the interval can be inferred (**Verified**, [DateAxis](https://docs.amcharts.com/v5/charts/xy-chart/axes/date-axis/)). `GaplessDateAxis` uses a sorted, de-duplicated timestamp array with binary search and gives fractional positions to off-grid times (**Verified**, [GaplessDateAxis.ts](https://github.com/amcharts/amcharts5/blob/master/src/.internal/charts/xy/axes/GaplessDateAxis.ts)). The docs and source disagree about `startLocation`/`endLocation` support.
- **Zoom/pan.**
  - In XYChart, `wheelX`/`wheelY` default to `"none"`, `wheelStep` is 0.25, and `pinchZoomX` defaults to false (**Verified**, [Zoom and pan](https://docs.amcharts.com/v5/charts/xy-chart/zoom-and-pan/), [XYChart.ts](https://github.com/amcharts/amcharts5/blob/master/src/.internal/charts/xy/XYChart.ts)).
  - In StockChart, wheel zoom is **right-anchored** by default and panels stay in sync (**Verified**, [Stock chart](https://docs.amcharts.com/v5/charts/stock/)).
  - Kinetic scrolling and one-finger touch semantics are unverified.
- **Missing data.** `connect` defaults to true. With `connect: false`, a line breaks at nulls and at gaps longer than `autoGapCount` (1.1) × base interval (**Verified**, [LineSeries.ts](https://github.com/amcharts/amcharts5/blob/master/src/.internal/charts/xy/series/LineSeries.ts)).
- **Performance / aggregation.**
  - `groupData` (default false) groups into calendar intervals whenever more than `groupCount` (500) intervals would be in view. The default aggregates are open = first, high = max, low = min, close = last. `groupDataCallback` allows custom aggregation (**Verified**, [DateAxis.ts](https://github.com/amcharts/amcharts5/blob/master/src/.internal/charts/xy/axes/DateAxis.ts), [XYSeries.ts](https://github.com/amcharts/amcharts5/blob/master/src/.internal/charts/xy/series/XYSeries.ts)).
  - `turboMode` (experimental) draws all columns as a single shape, which loses pointer interaction (**Verified**, [ColumnSeries.ts](https://github.com/amcharts/amcharts5/blob/master/src/.internal/charts/xy/series/ColumnSeries.ts)).
  - The performance docs page returned 404, and no benchmarks were found.
- **Extensibility.** Adapters, rule-based themes, typed and debounced events, and a custom `StockControl` (**Verified**, [Adapters](https://docs.amcharts.com/v5/concepts/settings/adapters/)). Drawings are series stored in **data coordinates** (time, value) (**Verified**, [DrawingSeries.ts](https://github.com/amcharts/amcharts5/blob/master/src/.internal/charts/stock/drawing/DrawingSeries.ts)). 27 indicators (**Verified**, [Indicators](https://docs.amcharts.com/v5/charts/stock/indicators/)).
- **Navigator / persistence.**
  - `XYChartScrollbar` embeds a full mini XYChart. `PeriodSelector` offers 1D … Max, YTD and custom ranges (**Verified**, [Scrollbars](https://docs.amcharts.com/v5/charts/xy-chart/scrollbars/), [Period selector](https://docs.amcharts.com/v5/charts/stock/toolbar/period-selector/)).
  - In the live demo, the scrollbar series is updated by hand (**Verified**, [Live stock data demo](https://www.amcharts.com/demos/live-stock-data/)).
  - `DataSaveControl` saves drawings and indicators to localStorage; `autoSave` defaults to false. It does **not** save zoom position, chart settings, series type or comparisons (**Verified**, [Data save control](https://docs.amcharts.com/v5/charts/stock/toolbar/data-save-control/), [Serializing](https://docs.amcharts.com/v5/charts/stock/serializing-indicators-annotations/)).
- **Useful ideas** (**Inference**). Clamp DPR per platform to bound memory. Right-anchored zoom. Store drawings in data coordinates. Group by calendar interval, triggered by visible bucket count.
- **Limitations.** iOS rendering at resolution 1 is blurrier (**Verified**). Several docs are stale or contradictory (**Verified**). The free licence is "linkware": the branding must stay visible; commercial tiers remove it. Stock Chart is licensed as a separate product (**Verified**, [LICENSE](https://github.com/amcharts/amcharts5/blob/master/LICENSE), [Licences explained](https://www.amcharts.com/online-store/licenses-explained/)).

### Apache ECharts (6.1.0 marked "Latest"; the release year is inferred, not shown)

- **Rendering.** Built on ZRender. Canvas (default) and SVG are interchangeable. The handbook says "For larger amounts of data (>1k is an experience value), canvas renderer is always recommended". SVG uses less memory and stays sharp when zoomed. The SVG renderer moved to a virtual DOM in 5.3, which the handbook says made it "2-10 times" faster (**Verified**, [Canvas vs SVG](https://echarts.apache.org/handbook/en/best-practices/canvas-vs-svg/)). The `devicePixelRatio` init option defaults to `window.devicePixelRatio`. Other init options: `useDirtyRect` (off by default) and `useCoarsePointer` (on for mobile when `null`) (**Verified**, [API echarts.md](https://raw.githubusercontent.com/apache/echarts-doc/master/en/api/echarts.md)).
- **Data model / time axis.**
  - Candlestick data defaults to **OCLH** order (**Verified**, [candlestick.md](https://raw.githubusercontent.com/apache/echarts-doc/master/en/option/series/candlestick.md)).
  - All official candlestick examples use a **category** axis, so non-trading days take no space (**Verified**, [candlestick-sh.ts](https://raw.githubusercontent.com/apache/echarts-examples/gh-pages/public/examples/ts/candlestick-sh.ts), [candlestick-large.ts](https://raw.githubusercontent.com/apache/echarts-examples/gh-pages/public/examples/ts/candlestick-large.ts)).
  - 6.0 added axis `breaks` on time and value axes, but "Axis breaks cannot be used in category axes". Breaks must be given explicitly by the user; the official intraday example computes them from session times and draws a line series, not candles (**Verified**, [axis-common.md](https://raw.githubusercontent.com/apache/echarts-doc/master/en/option/component/axis-common.md), [intraday-breaks-1.ts](https://raw.githubusercontent.com/apache/echarts-examples/gh-pages/public/examples/ts/intraday-breaks-1.ts)).
  - 6.1.0 lets candlesticks render on all axis types (**Verified**, [6.1.0 release note](https://apache.cs.utah.edu/echarts/6.1.0/RELEASE_NOTE.txt)). Breaks combined with candlesticks are unverified.
- **Zoom/pan.** `dataZoom` comes in `inside` (wheel, drag, two-finger pinch) and `slider` (navigator bar) types. `filterMode` separates the viewport from data culling (**Verified**, [data-zoom.md](https://raw.githubusercontent.com/apache/echarts-doc/master/en/option/component/data-zoom.md), [data-zoom-inside.md](https://raw.githubusercontent.com/apache/echarts-doc/master/en/option/component/data-zoom-inside.md)).
- **Missing data.** `connectNulls` defaults to false. The examples use `'-'` and `NaN` as empty values; the documented semantics of `'-'` are unverified (**Verified** for the examples, [line.md](https://raw.githubusercontent.com/apache/echarts-doc/master/en/option/series/line.md)).
- **Performance / sampling.**
  - Candlestick `large` is on by default (threshold 600). `progressive` draws 3000 elements per frame above a 10000-item threshold, with `progressiveChunkMode: 'mod'` (**Verified**, [option.series-candlestick.md](https://echarts.apache.org/en/llms-documents/option-parts/option.series-candlestick.md)).
  - `sampling` (lttb, average, min, max, minmax, sum) runs only when count > axis pixels × dpr, and only for line and bar. **Candlestick does not register the sampler** (**Verified**, [dataSample.ts](https://raw.githubusercontent.com/apache/echarts/master/src/processor/dataSample.ts), [candlestick/install.ts](https://raw.githubusercontent.com/apache/echarts/master/src/chart/candlestick/install.ts)).
- **Extensibility.** Custom series use `renderItem(params, api)` with `api.value`, `api.coord`, `api.size` and `api.visual`. In 6.0, custom series became registrable like built-ins. Themes are built from design tokens and switch at runtime with `setTheme` (**Verified**, [custom-ohlc.ts](https://raw.githubusercontent.com/apache/echarts-examples/gh-pages/public/examples/ts/custom-ohlc.ts), [v6 features](https://echarts.apache.org/handbook/en/basics/release-note/v6-feature)).
- **Useful ideas** (**Inference**). Trigger downsampling from count ÷ (pixels × dpr). Use 'mod' progressive chunking so the chart fills in across its whole range. Keep the zoom window separate from the filter policy. Expand hit areas for coarse pointers.
- **Limitations.** Moving averages are computed in user code (**Verified**). No OHLC time resampling was found; the dataset and transform docs were not checked exhaustively (**Inference**). The licence text was not checked in this research.

### D3 (v7.9.2 marked Latest; ISC licence)

- **Rendering.** "Not a charting library … no concept of 'charts'". It is about 30 modules, and you render with SVG or Canvas yourself (**Verified**, [What is D3](https://d3js.org/what-is-d3)). `line.context(ctx)` sends the same shape to Canvas instead of an SVG path string (**Verified**, [d3-shape line](https://d3js.org/d3-shape/line)).
- **Data model / time axis.** `scaleUtc`/`scaleTime` are continuous. The official candlestick notebook uses `scaleBand` over generated weekdays "to avoid gaps on the weekend", and its code notes "A few gaps remain for holiday weekdays" (**Verified**, [notebook source](https://api.observablehq.com/@d3/candlestick-chart.js?v=4)). Band scales list no `invert` method (**Partially verified**, [d3-scale band](https://d3js.org/d3-scale/band)). Time ticks come from a fixed interval ladder with multi-scale formats, and "A UTC scale should be preferred" (**Verified**, [d3-scale time](https://d3js.org/d3-scale/time)).
- **Zoom/pan.** d3-zoom supports drag, wheel, pinch and double-click. Its immutable {k, x, y} transform has `rescaleX` for continuous scales and is DOM-agnostic, so it works with Canvas (**Verified**, [d3-zoom](https://d3js.org/d3-zoom)). d3-brush is SVG-based (**Verified**, [d3-brush](https://d3js.org/d3-brush)).
- **Missing data.** `line.defined()` splits segments. A single-point segment "may appear invisible" without round or square caps (**Verified**, d3-shape line). `isNaN(null)` is false, which is a trap in the documented `!isNaN` example (**Inference**).
- **Performance / aggregation.** Only primitives such as `d3.rollup` and `group` (**Verified**, [d3-array group](https://d3js.org/d3-array/group)). OHLC rollup is left to the user (**Inference**).
- **Extensibility.** Composition of modules; no plugin model is needed (**Inference**).
- **Useful ideas** (**Inference**). The zoom-transform maths. Tick ladders and multi-scale labels. A context-agnostic "path sink".
- **Limitations** (**Inference**). You build everything yourself: layout, hit testing, panes and streaming. Band scales do not compose with `rescaleX`. There is no trading calendar.

---

## Comparison table

Cells summarise the labelled findings above. All cells are **Verified** unless marked *(PV)* Partially verified or *(I)* Inference.

| Product | Renderer | X positioning | Gap handling | OHLC aggregation | Large-data technique | Zoom / pan / touch | Navigator | Plugin model | Licence |
|---|---|---|---|---|---|---|---|---|---|
| Lightweight Charts | Canvas 2D, 2 canvases per pane | Logical index over union of time points | Collapsed *(PV)*; whitespace points for explicit slots | Conflation < 0.5 px, opt-in (v5.1) | Conflation with background precompute | Wheel, drag, pinch, kinetic (touch) | None found *(PV)* | Series/pane primitives, custom series | Apache-2.0 + attribution |
| uPlot | Canvas 2D, single; DOM cursor | Time-linear default; `distr: 2` index | `null` gap / `undefined` missing; clip path | None in core | M4 min/max per pixel (line builder) | Drag-zoom built in; wheel and pinch only as demos | Demo (two instances) | Hooks + path builders | MIT |
| Highcharts Stock | SVG; WebGL Boost (not OHLC) | Ordinal (index) default; breaks | `gapSize`/`gapUnit` threshold | `dataGrouping` on by default, 5 px per candle | Grouping first; Boost; turboThreshold | Wheel zoom default; pinch not checked | Built in, on by default | `addEvent` / `wrap` monkey-patching | Commercial (+366 USD/seat for Stock) |
| amCharts 5 Stock | Canvas default; SVG opt-in | DateAxis linear or GaplessDateAxis index | `connect` / `autoGapCount` 1.1× | `groupData` > 500 intervals, opt-in | Grouping; turboMode; dirty layers | Wheel opt-in (right-anchored in Stock); pinch opt-in | Scrollbar = mini chart; PeriodSelector | Adapters, themes, events, controls | Free linkware with branding / commercial |
| ECharts | ZRender: Canvas or SVG | Category (examples) or time + explicit breaks | `connectNulls`; NaN / `'-'` | None for candlestick *(I)* | `large`, progressive 'mod' chunks; sampling for line and bar only | dataZoom inside (wheel, pinch) | dataZoom slider | `renderItem` custom series (registrable in v6) | Not checked |
| D3 | Your choice (SVG or Canvas) | Band (official candle example) or continuous time | `line.defined` | Primitives only (`rollup`) *(I)* | None | d3-zoom: drag, wheel, pinch | d3-brush (SVG) | N/A: module composition | ISC |

---

## Claims checked (cross-cutting)

| Topic | What the evidence says | Label |
|---|---|---|
| **Canvas vs SVG** | Four of six use Canvas as the main path: LWC, uPlot, amCharts (default) and ECharts (default). ECharts recommends Canvas above about 1k items and SVG for memory and crisp zoom ([handbook](https://echarts.apache.org/handbook/en/best-practices/canvas-vs-svg/)). Highcharts stays SVG and escapes to WebGL, which excludes OHLC ([Boost](https://www.highcharts.com/docs/advanced-chart-features/boost-module)). amCharts added SVG back as an option in 5.21. | Verified |
| **Device pixel ratio** | LWC: bitmap and media scopes with integer snapping, plus fractional-DPR fixes as late as 5.3.0. uPlot: re-armed matchMedia listener, backing store `round(css × dpr)`. amCharts: transform multiply, clamped to 1 on iOS for memory. ECharts: DPR init option. Highcharts: browser-scaled SVG plus `crisp`. Flutter: logical pixels; "the Flutter framework … usually does not read this value" ([MediaQueryData](https://api.flutter.dev/flutter/widgets/MediaQueryData/devicePixelRatio.html)). | Verified |
| **Logical index vs timestamp** | Index is the default or the example choice in LWC, Highcharts Stock (ordinal), amCharts GaplessDateAxis, ECharts (category examples) and D3 (band). Time-proportional options: uPlot default, amCharts DateAxis, ECharts time + breaks, Highcharts `ordinal: false` + breaks. The trade-off is stated by uPlot: index mode loses calendar tick baselines ([docs](https://github.com/leeoniya/uPlot/blob/master/docs/README.md)). | Verified (trade-off framing: Inference) |
| **Missing data** | Two families. Explicit sentinels: uPlot `null` vs `undefined`, ECharts NaN or `'-'`, D3 `defined`, LWC whitespace. Threshold detection: Highcharts `gapSize`, amCharts `autoGapCount`. The TradingView Charting Library leaves a gap when bars are absent and exposes `has_empty_bars`, `inactivity_gaps` and `session_holidays` ([Datafeed issues](https://www.tradingview.com/charting-library-docs/latest/connecting_data/Datafeed-Issues/)). | Verified |
| **OHLC aggregation** | Pixel- or count-driven OHLC grouping exists in Highcharts (on by default, 5 px per candle), amCharts (opt-in, 500 intervals) and LWC (opt-in conflation). None was found for ECharts candlesticks or in uPlot core. LTTB/average samplers would corrupt OHLC extremes. | Verified; ECharts absence and LTTB point: Inference |
| **Progressive rendering / sampling** | ECharts: progressive 3000 per frame with 'mod' chunks; sampling triggered by count > pixels × dpr. uPlot: per-pixel M4. LWC: precompute at background priority. Highcharts: k-d tree built in 3000-point chunks. No vendor benchmarks were re-run. | Verified (performance figures are vendor claims) |
| **Navigator / range controls** | Built in: Highcharts (on by default), amCharts (scrollbar + PeriodSelector), ECharts (slider). Demo or composition only: uPlot, D3 brush. Not found: LWC. | Verified (LWC: Partially verified) |
| **Plugin / custom-renderer systems** | Stable typed contracts: LWC primitives and custom series; ECharts `renderItem` (registrable in v6); uPlot hooks and path builders. Fragile: Highcharts `wrap` on internals that "may change". | Verified |
| **Flutter portability** | `dart:ui` Canvas covers drawRect, drawPath, clip, save and restore, and transforms; text goes through TextPainter ([Canvas](https://api.flutter.dev/flutter/dart-ui/Canvas-class.html), [TextPainter](https://api.flutter.dev/flutter/painting/TextPainter-class.html)). The only official vendor package is `highcharts_flutter`, which is **WebView-based** ([pub.dev](https://pub.dev/packages/highcharts_flutter)). ECharts and LWC have community packages only, including a claimed native Dart LWC port (`swm_chart`). `drafter_finance` is a native, no-WebView candlestick package. None was found for amCharts, uPlot or D3. | Canvas API and Highcharts package: Verified. ECharts and LWC community packages: Partially verified. `drafter_finance`: Anecdotal. Port effort: Inference |

---

## User friction

Primary-source documentation is strong; user-report counts are small. Nothing below should be read as a frequency estimate.

| Theme | Evidence | Label |
|---|---|---|
| **Historical candle revisions** | TradingView lists "data feed revisions" as **unavoidable** repainting ([Repainting](https://www.tradingview.com/pine-script-docs/concepts/repainting/)). Twelve Data says EOD prices may reflect "late trades or corrections" ([support](https://support.twelvedata.com/en/articles/6374888-why-close-and-ohlc-prices-can-differ)). | Verified |
| | Alpaca: **1 user** reported past daily-bar trades and close values changing. Alpaca staff confirmed that bars are regenerated for a few days (around 3 AM New York time) for cancelled or corrected trades, but did not address the close and VWAP complaint ([forum](https://forum.alpaca.markets/t/alpaca-alters-past-bars-trades-value/15456)). | Partially verified |
| | A Databento-authored gist (vendor opinion) says some vendors "retroactively clean and patch" history ([gist](https://gist.github.com/databento-bot/8162c4b3dff5faa318c4421ddddfd3f0)). | Anecdotal (1 source, vendor) |
| **Live vs historical** | TradingView: "Historical and realtime bars are built using two different data feeds". Twelve Data: intraday bars use the last tick, daily bars use the official EOD price. For AAPL on 2022-06-27 the 1-min close was **141.71001** and the 1-day close **141.66000** ([support](https://support.twelvedata.com/en/articles/6374888-why-close-and-ohlc-prices-can-differ)). For forex and commodities Twelve Data gives a mid-based "consensus price", not a broker quote ([support](https://support.twelvedata.com/en/articles/11850499-understanding-price-deviations-in-commodities-and-forex-data)). | Verified |
| | Zerodha Kite: **3 independent reporters across 2 threads, all on one broker API**, report tick-built candles not matching history ([#3673](https://kite.trade/forum/discussion/3673/historic-data-kite-app-candle-data-is-different), [#11949](https://kite.trade/forum/discussion/11949/incorrect-websocket-data)). | Anecdotal |
| **Missing data** | TradingView Charting Library: "the library leaves a gap"; holidays go in `session_holidays`; without `noData` it makes "endless requests". Twelve Data's "Missing dates" section only asks users to contact support ([Problems with data](https://support.twelvedata.com/en/articles/5183240-problems-with-data)). | Verified / Partially verified |
| **Repainting** | TradingView sorts repainting into four categories and its Help Center calls it "not a bug" ([Help 43000478429](https://www.tradingview.com/support/solutions/43000478429-script-or-strategy-gives-different-results-after-refreshing-the-page-repainting/)). No user-thread counts were gathered. | Verified |
| **Delayed feeds** | TradingView: exchange fees are not covered by paid plans; the status line says "Data is delayed"; the US stock default is Cboe ([Help](https://www.tradingview.com/support/solutions/43000471705-how-to-get-real-time-data/)). Twelve Data notes that some platforms "throttle updates to every second or longer". No user threads were found. | Verified |
| **Settings persistence** | TradingView has a Help folder "Charts are not saving/not syncing" with **10 articles** ([folder](https://www.tradingview.com/support/folders/43000547349-charts-are-not-saving-not-syncing)). Lost drawings are explained as a layout "overridden by a different version" across tabs or devices ([Help](https://www.tradingview.com/support/solutions/43000472965-i-ve-lost-my-chart-drawings/)). Zerodha stores layouts in the browser cache, so they are lost when the cache is cleared or the device changes ([Zerodha](https://support.zerodha.com/category/trading-and-markets/charts-and-orders/charts/articles/drawings-getting-deleted-from-the-tradingview-chart)). | Verified (the folder's existence suggests a frequent support topic; volume is not stated: Inference) |

---

## Proposed differentiators: prior art

TwelvePilot claims no novelty here. "Not found" means only "not found in the sources checked".

### (A) Visible data-integrity states

| State | Closest prior art found | Shown visually per candle, built in? |
|---|---|---|
| Provisional / confirmed | TradingView Pine `barstate.isconfirmed` / `isrealtime`, exposed to scripts (**Verified**, [Bar states](https://www.tradingview.com/pine-script-docs/concepts/bar-states/)). Community scripts draw it themselves (**Anecdotal**, search snippets). MT4 forum reply: not possible natively (**Anecdotal**, 1 thread). | Not found in sources checked |
| Revised | TradingView acknowledges revisions as unavoidable. LWC `historicalUpdate` permits edits (**Verified**). | No marker found anywhere in sources checked (**Inference**) |
| Gap | LWC whitespace slots; TradingView Charting Library `inactivity_gaps`; ECharts and Highcharts breaks (**Verified**). Sierra Chart "Include Columns with No Data" (**Anecdotal**, snippets). | Empty slots and axis breaks exist. A labelled duration marker was not found in sources checked |
| Backfill | NinjaTrader and Sierra Chart forums discuss backfill gaps as problems (**Anecdotal**). NinjaTrader Tick Replay describes no visual difference between replayed and live bars (**Verified**, [Tick Replay](https://static.ninjatrader.com/support/helpGuides/nt8/tick_replay.htm)). | Not found in sources checked |
| Feed-level delay | TradingView "Data is delayed" status-line badge (**Verified**). | Per symbol, not per candle |

Not checked: per-point "incomplete" styling in Highcharts, amCharts, ECharts and uPlot docs; Bloomberg, Refinitiv/LSEG and thinkorswim.

### (B) Select-to-analyze statistics

| Statistic | TradingView Date & Price Range | Highcharts measure | amCharts Measure |
|---|---|---|---|
| Return / % change | Yes (**Verified**, [Help](https://www.tradingview.com/support/solutions/43000516996-price-range/)) | Min, max, average and bins exposed to a formatter (**Verified**, [formatter](https://api.highcharts.com/highstock/annotations.measure.typeOptions.label.formatter)) | Price change, % change and time (**Partially verified**, snippets) |
| High / low | Price range only | min / max values, no timestamps in the documented fields (**Inference**) | Not documented in sources checked |
| High/low **timestamps** | Not listed | Not in documented fields | Not found |
| **Max drawdown** | Not in the range tool's Stats list (**Verified**). *Corrected 2026-12-13:* TradingView does publish a "Drawdown from all-time high" metric, `(Price − ATH) / ATH`, under Financials → Crypto ([Help 43000796656](https://www.tradingview.com/support/solutions/43000796656-drawdown-from-all-time-high/)). It measures the current price against the all-time high. It is not the maximum peak-to-trough drawdown inside a selected range (**Verified**). | Not built in; a custom formatter could compute it (**Inference**) | Not found |
| **Realized volatility** | Not in the range tool's Stats list (**Verified**). *Corrected 2026-12-13:* TradingView has a **built-in "Historical Volatility" indicator** ([Help 43000589145](https://www.tradingview.com/support/solutions/43000589145-historical-volatility/)). It is a rolling statistic "for a specified period of time", plotted as an indicator. It is not a figure computed over a range the user drags (**Verified**). Community Pine scripts for range stats also exist (**Anecdotal**). | Not built in | Not found |

Not checked: ECharts brush, a uPlot measure tool, and the thinkorswim and NinjaTrader rulers. TradingView "AI range" exists, but its outputs were not verified (**Partially verified**, title only). Return, high/low and bar count in a range tool are table stakes (**Inference**).

Definitions to cite:
- Realized volatility = √(252/n · Σ rᵢ²) with log returns. Practice differs on whether to subtract the mean. *Label corrected 2026-12-13 from "Verified" to **Partially verified**, because the support is search snippets only:* [arXiv 1804.05279](https://arxiv.org/pdf/1804.05279), [Wikipedia](https://en.wikipedia.org/wiki/Volatility_(finance)) and [QuestDB](https://questdb.com/docs/cookbook/sql/finance/realized-volatility.md). The PDF was not read in full.
- Intraday annualisation by bars per year (**Inference**).
- Max drawdown = the most negative value of (price − running peak) / running peak over the range (**Inference**). No primary source defines *maximum* drawdown here; Investopedia could not be fetched. The building block, drawdown = (price − peak) / peak, is the formula TradingView publishes for its all-time-high variant (**Verified**, [Help 43000796656](https://www.tradingview.com/support/solutions/43000796656-drawdown-from-all-time-high/)).

---

## Implications for TwelvePilot

**Everything in this section is Inference.** It combines the evidence above with the current TwelvePilot design as described from our repo.

### Keep (already aligned with evidence)

- **Own Canvas 2D renderer, DPR handling and device-pixel snapping.** This matches the dominant renderer choice and LWC's bitmap-scope approach. Add regression tests at **DPR 1.25 and 1.5**, where LWC was still fixing bugs in 5.3.0. Add a DPR-change listener (uPlot's re-armed `matchMedia` pattern) so browser zoom and monitor moves re-size the backing store.
- **Time-slot x positioning (D10), with short gaps as empty slots and long gaps compressed to one slot with a "gap <duration>" marker (threshold 12 missing buckets by default).** This is a deliberate middle path between the index default (LWC, Highcharts, amCharts gapless, ECharts category) and time-plus-breaks (ECharts 6, Highcharts). Its advantage over index mode is that gaps stay visible and honest. Its advantage over ECharts breaks is that it infers gaps from data instead of needing a user-supplied calendar. It is still **prior-art-adjacent**: Highcharts `gapSize`, amCharts `autoGapCount` and TradingView `inactivity_gaps` all exist. *Repo check:* `maxGapSlots` and `compressedGapSlots` can already be set (`createChart({ timeScale })`, `setOptions`) and are recorded as a policy in DECISIONS.md D10.
- **The `confirmed` / `origin` (`ticks` / `history` / `merged`) model and the integrity counters.** These mirror TradingView's confirmed/realtime split and LWC's separation of append from history edits. They are the foundation for differentiator A.
- **The "VWAP≈" label.** It is honest about bar-level approximation. Keep it.

### Change or add, ranked by value for effort

| # | Action | Value | Effort | Defensibility | Evidence basis |
|---|---|---|---|---|---|
| 1 | **Draw the revised and backfill states.** Examples: a small corner tick for revised; a hatched or dimmed body for backfill/history-origin. Add a legend and a hover tooltip showing origin, confirmation time and revision count. *Repo check:* each candle already has an `origin` (`ticks` / `history` / `merged`). Revisions are only a series-wide counter plus `revise`/`insert` change events, so each candle needs its own revision count first. | High | Low–Medium (backfill data exists; per-candle revision count needed) | Per-candle visual taxonomy not found in sources checked | TradingView "unavoidable" revisions; Twelve Data EOD vs intraday; Alpaca regeneration |
| 2 | **Extend range stats** with high/low **timestamps**, **max drawdown** (with peak and trough times) and **realized volatility**. State the formula, log returns, zero-mean or not, and the annualisation basis (sessions vs 24/7) in a tooltip. | High | Low (O(n) over the visible slice) | Not native in TradingView, Highcharts or amCharts *measure tools* in sources checked. TradingView does have a rolling Historical Volatility indicator and a drawdown-from-ATH metric, so the claim is limited to *selected-range* statistics. | Feature B table |
| 3 | **Integrity-aware stats.** Show "n provisional / n revised / n gap slots / coverage %" for the selected range, and grey out or warn when gaps break return or volatility continuity. | High | Low | Combination not found in sources checked | Combines A and B |
| 4 | **Post-close reconciliation.** After a bucket confirms, fetch the REST `time_series` bar. If it differs from the live-built bar, replace it, set `origin=merged` and mark it revised. On 1day, expect the close to differ from the last 1-min close. Keep rejecting *late WS ticks* to confirmed buckets, but let *REST corrections* through as revisions. *Repo check:* `mergeHistory` already lets REST bars replace confirmed buckets (DECISIONS.md D8). Three things are missing: an automatic fetch after each close, a check of whether the bar changed, and a visible "revised" mark. | High | Medium | Directly answers documented discrepancies | Twelve Data 141.71001 vs 141.66000; TradingView two-feed statement |
| 5 | **Feed-freshness badge.** Show the age of the last tick, the source, and a "stale" state when no update arrives for N × interval. | Medium | Low | Table stakes (TradingView "Data is delayed"); do not market as unique | TradingView Help; Twelve Data throttling note |
| 6 | **Settings persistence.** Save symbol, timeframe, visible range and gap policy to localStorage with a schema version. Use `storage` events and timestamps to avoid silent last-write-wins across tabs. | Medium | Low | amCharts does not persist zoom; TradingView documents overwrite losses. Do not claim "never loses settings" | TradingView Help folder; amCharts DataSaveControl |
| 7 | **Drag-to-select range** instead of visible-range-only, so stats work on an arbitrary span. | Medium | Medium | Competitors' measure tools are drag-based, so this is table stakes | Feature B table |
| 8 | **Hover overlay layer.** Do this only if hover currently repaints series: a second canvas or a DOM cursor, as in LWC and uPlot. | Medium | Medium | Engineering hygiene | LWC pane-widget; uPlot DOM cursor |
| 9 | **Pinch zoom** on touch, with a deliberate choice about page-scroll capture (LWC captures it by default). | Medium | Medium | Table stakes | LWC, ECharts, d3-zoom, amCharts |
| 10 | **Pixel-density OHLC grouping** (first / max / min / last / sum) at roughly ≥ 5 px per candle. Never use LTTB or average on candles. | Low–Medium (depends on dataset size) | Medium | Prior art: Highcharts, amCharts, LWC | Aggregation row |
| 11 | **Navigator** as a second instance of our own renderer, fed from the same store (amCharts makes users update the scrollbar series by hand). | Medium | Medium–High | Table stakes in stock libraries | Highcharts, amCharts, ECharts |
| 12 | **Plugin API.** Defer. If built, follow LWC's primitives (views → renderers, z-order) or ECharts `renderItem`; avoid `wrap`-style patching. | Low (for a hackathon) | High | N/A | Plugin row |

### Live-feed notes

- Bar time should mean the **bucket start**. TradingView's Charting Library requires exactly this and raises "time violation" errors on backward timestamps.
- Refining minute-truncated WS timestamps by arrival time puts network latency into intra-minute ordering. Record arrival-derived times as a separate provenance field, and never use them to move a tick into a different ≥ 1-minute bucket.
- Twelve Data WebSocket semantics (trade vs quote) are **unverified**; its WS docs were not opened.
- **Our own measurement, not a third-party source (2026-12-13, BTC/USD, one 150 s run; see DECISIONS.md D2):** the WebSocket stamps were minute-truncated. After stamp refinement, both full minutes built from live ticks had the same close as the REST `time_series` bar. Opens differed, because REST opens at the previous close. This is a single short run on one symbol, not a general accuracy claim.

### Flutter

A DOM-free core behind `Ctx2D` maps almost 1:1 onto `dart:ui` Canvas. The real work is in four places: TextPainter caching, physical-pixel snapping (multiply by DPR, round, divide), the gesture model, and rewriting the TypeScript core in Dart (or bridging it). This is a credible roadmap item, not a demo claim.

### Claims we must NOT make

- "First", "only", "novel" or "unique" for any of the following:
  - provisional or confirmed candles (TradingView has the concept, and community scripts draw it)
  - gap-aware axes (ECharts and Highcharts breaks; TradingView `inactivity_gaps`)
  - range measurement (TradingView, Highcharts and amCharts all have it)
  - OHLC aggregation (Highcharts, amCharts, LWC)
- "First native Flutter financial chart". `swm_chart` and `drafter_finance` already exist.
- "Real-time" without qualification. Twelve Data forex is a consensus mid-price, and feeds may throttle.
- "Matches exchange or broker prices".
- "Exact VWAP".
- "TradingView has no volatility or drawdown". It has a built-in Historical Volatility indicator and a drawdown-from-ATH metric. The defensible claim is only that these aren't computed for a *user-selected range* in its range tool.
- "Faster than Lightweight Charts or uPlot". We have no benchmark; if we publish one, state the date, CPU, browser, DPR and dataset size, as uPlot does.
- Safe phrasing: "We did not find this shown natively in the products we checked (list), as of 2026-12-13."

---

## Verification log (second pass, 2026-12-13)

The key claims were re-checked against primary sources after the report was written. `scripts/verify-research.mjs` holds the automated checks. Each one fetches an official page or repository file and asserts the exact wording or default value the claim rests on. Some also assert that a word is **absent**, for example that "drawdown" does not appear in TradingView's range-tool Stats list. Run it again with `node scripts/verify-research.mjs`. A failing check means "could not verify from that source on that day", not "false".

**Result: 42/42 automated checks found their evidence. Two claims were corrected and one label downgraded.**

| Claim | Result | Source checked | Date |
|---|---|---|---|
| LWC update() with an older time throws "Cannot update oldest data" | **verified** | https://raw.githubusercontent.com/tradingview/lightweight-charts/master/src/model/data-layer.ts | 2026-12-13 |
| LWC update(bar, historicalUpdate) exists for editing earlier bars | **verified** | https://tradingview.github.io/lightweight-charts/docs/api/interfaces/ISeriesApi | 2026-12-13 |
| LWC barSpacing default is 6 | **verified** | https://tradingview.github.io/lightweight-charts/docs/api/interfaces/HorzScaleOptions | 2026-12-13 |
| LWC is Apache-2.0 and requires TradingView attribution | **verified** | https://raw.githubusercontent.com/tradingview/lightweight-charts/master/NOTICE | 2026-12-13 |
| LWC LICENSE is Apache 2.0 | **verified** | https://raw.githubusercontent.com/tradingview/lightweight-charts/master/LICENSE | 2026-12-13 |
| LWC added data conflation in 5.1 | **verified** | https://tradingview.github.io/lightweight-charts/docs/release-notes | 2026-12-13 |
| LWC WhitespaceData represents a time with no value | **verified** | https://tradingview.github.io/lightweight-charts/docs/api/interfaces/WhitespaceData | 2026-12-13 |
| uPlot README states no built-in drag scrolling/panning | **verified** | https://raw.githubusercontent.com/leeoniya/uPlot/master/README.md | 2026-12-13 |
| uPlot README claims 166,650 points in 25ms and ~50 KB | **verified** | https://raw.githubusercontent.com/leeoniya/uPlot/master/README.md | 2026-12-13 |
| uPlot README lists non-features (no data aggregation, no animations) | **verified** | https://raw.githubusercontent.com/leeoniya/uPlot/master/README.md | 2026-12-13 |
| uPlot distr: 2 (ordinal) prevents temporal tick baselines | **verified** | https://raw.githubusercontent.com/leeoniya/uPlot/master/docs/README.md | 2026-12-13 |
| uPlot x values are seconds by default (ms option, 1e-3) | **verified** | https://raw.githubusercontent.com/leeoniya/uPlot/master/dist/uPlot.d.ts | 2026-12-13 |
| Highcharts dataGrouping groupPixelWidth 2 (candlestick 5), ohlc approximation | **verified** | https://raw.githubusercontent.com/highcharts/highcharts/master/ts/Extensions/DataGrouping/DataGroupingDefaults.ts | 2026-12-13 |
| Highcharts Boost supports line/area/column/scatter/heatmap-type series, not candlestick or OHLC | **verified** | https://raw.githubusercontent.com/highcharts/highcharts/master/ts/Extensions/Boost/Boostables.ts | 2026-12-13 |
| Highcharts Boost does not kick in while dataGrouping is on (the stockChart default) | **verified** | https://raw.githubusercontent.com/highcharts/highcharts/master/docs/advanced-chart-features/boost-module.md | 2026-12-13 |
| Highcharts Stock sets ordinal: true on the x-axis by default | **verified** | https://raw.githubusercontent.com/highcharts/highcharts/master/ts/Core/Chart/StockChart.ts | 2026-12-13 |
| Highcharts is sold per developer seat; Stock is a +366 USD add-on | **verified** | https://shop.highcharts.com/ | 2026-12-13 |
| amCharts DataSaveControl autoSave defaults to false and uses localStorage | **verified** | https://raw.githubusercontent.com/amcharts/amcharts5/master/src/.internal/charts/stock/toolbar/DataSaveControl.ts | 2026-12-13 |
| amCharts useSafeResolution forces resolution 1 on iOS | **verified** | https://raw.githubusercontent.com/amcharts/amcharts5/master/src/.internal/core/Root.ts | 2026-12-13 |
| amCharts DateAxis groupCount defaults to 500 | **verified** | https://raw.githubusercontent.com/amcharts/amcharts5/master/src/.internal/charts/xy/axes/DateAxis.ts | 2026-12-13 |
| amCharts LineSeries autoGapCount defaults to 1.1 | **verified** | https://raw.githubusercontent.com/amcharts/amcharts5/master/src/.internal/charts/xy/series/LineSeries.ts | 2026-12-13 |
| amCharts wheelX/wheelY default "none"; pinchZoomX/Y default false | **verified** | https://docs.amcharts.com/v5/charts/xy-chart/zoom-and-pan/ | 2026-12-13 |
| amCharts GaplessDateAxis removes periods without data | **verified** | https://raw.githubusercontent.com/amcharts/amcharts5/master/src/.internal/charts/xy/axes/GaplessDateAxis.ts | 2026-12-13 |
| amCharts free licence requires the branding link | **verified** | https://raw.githubusercontent.com/amcharts/amcharts5/master/LICENSE | 2026-12-13 |
| ECharts candlestick large: true, largeThreshold 600, progressive 3000, progressiveThreshold 10000 | **verified** | https://raw.githubusercontent.com/apache/echarts/master/src/chart/candlestick/CandlestickSeries.ts | 2026-12-13 |
| ECharts candlestick does not register the data sampler | **verified** | https://raw.githubusercontent.com/apache/echarts/master/src/chart/candlestick/install.ts | 2026-12-13 |
| ECharts recommends canvas above ~1k data items | **verified** | https://echarts.apache.org/handbook/en/best-practices/canvas-vs-svg/ | 2026-12-13 |
| ECharts line series registers dataSample (lttb etc.) | **verified** | https://raw.githubusercontent.com/apache/echarts/master/src/chart/line/install.ts | 2026-12-13 |
| ECharts is Apache-2.0 | **verified** | https://raw.githubusercontent.com/apache/echarts/master/LICENSE | 2026-12-13 |
| D3 is "not a charting library in the traditional sense" | **verified** | https://d3js.org/what-is-d3 | 2026-12-13 |
| Official D3 candlestick example uses scaleBand over weekdays to avoid weekend gaps | **verified** | https://api.observablehq.com/@d3/candlestick-chart.js?v=4 | 2026-12-13 |
| D3 is ISC licensed | **verified** | https://raw.githubusercontent.com/d3/d3/main/LICENSE | 2026-12-13 |
| TradingView lists data feed revisions as unavoidable repainting | **verified** | https://www.tradingview.com/pine-script-docs/concepts/repainting/ | 2026-12-13 |
| TradingView Date & Price Range stats: price range, % change, pips, bars, date/time range, volume (no drawdown/volatility) | **verified** | https://www.tradingview.com/support/solutions/43000516996-price-range/ | 2026-12-13 |
| TradingView has a built-in Historical Volatility indicator (rolling, set period) | **verified** | https://www.tradingview.com/support/solutions/43000589145-historical-volatility/ | 2026-12-13 |
| TradingView has a "Drawdown from all-time high" metric: (Price - ATH) / ATH | **verified** | https://www.tradingview.com/support/solutions/43000796656-drawdown-from-all-time-high/ | 2026-12-13 |
| Twelve Data forex/commodities price is a consensus price, not a broker quote | **verified** | https://support.twelvedata.com/en/articles/11850499-understanding-price-deviations-in-commodities-and-forex-data | 2026-12-13 |
| LWC 5.0 release notes claim a 35kB base bundle | **verified** | https://tradingview.github.io/lightweight-charts/docs/release-notes | 2026-12-13 |
| Pine barstate.isconfirmed exists (provisional vs confirmed bar) | **verified** | https://www.tradingview.com/pine-script-docs/concepts/bar-states/ | 2026-12-13 |
| Twelve Data: 1-min close 141.71001 vs daily 141.66 (intraday vs EOD) | **verified** | https://support.twelvedata.com/en/articles/6374888-why-close-and-ohlc-prices-can-differ | 2026-12-13 |
| highcharts_flutter is published by highcharts.com | **verified** | https://pub.dev/packages/highcharts_flutter | 2026-12-13 |
| Flutter devicePixelRatio is usually not read by the framework | **verified** | https://api.flutter.dev/flutter/widgets/MediaQueryData/devicePixelRatio.html | 2026-12-13 |
| uPlot README "~50 KB min" is out of date; current `dist/uPlot.iife.min.js` is 82.5 KB (35.0 KB gzip) | **verified** (re-measured: 82,514 B raw, 34,970 B gzip) | https://raw.githubusercontent.com/leeoniya/uPlot/master/dist/uPlot.iife.min.js | 2026-12-13 |
| TradingView offers realized volatility / drawdown only via community scripts | **corrected**: a built-in Historical Volatility indicator and a "Drawdown from all-time high" metric exist; neither is a selected-range statistic (see Feature B table) | https://www.tradingview.com/support/solutions/43000589145-historical-volatility/ , https://www.tradingview.com/support/solutions/43000796656-drawdown-from-all-time-high/ | 2026-12-13 |
| Max drawdown definition had no source | **corrected**: the drawdown building block (price − peak)/peak is published by TradingView; *maximum* drawdown over a range remains our definition (Inference) | https://www.tradingview.com/support/solutions/43000796656-drawdown-from-all-time-high/ | 2026-12-13 |
| Realized-volatility formula "Verified" | **corrected label** to Partially verified (search snippets only) | https://arxiv.org/pdf/1804.05279 | 2026-12-13 |
| Highcharts `gapSize` defaults to 0 and `gapUnit` to "relative" | could not verify: the API site renders with JavaScript, and the default wasn't found in the repository files checked | https://api.highcharts.com/highstock/plotOptions.series.gapSize | 2026-12-13 |
| Lightweight Charts has no built-in navigator | could not verify: a feature's absence can't be proven from docs; none was found | https://tradingview.github.io/lightweight-charts/docs | 2026-12-13 |
| Highcharts Stock pinch-zoom / touch panning defaults | could not verify: not checked | n/a | 2026-12-13 |
| Twelve Data WebSocket prices are trades vs quotes | could not verify: WS docs not opened | n/a | 2026-12-13 |

---

## Method and limitations

1. **No supplied claims text.** The requested "supplied claims" text was not provided. The research therefore checked each listed topic directly, not specific claim wording.
2. **Source code read for understanding only.** In addition to the docs, researchers read published source code to confirm behaviour:
   - Lightweight Charts: `data-layer.ts` and `pane-widget.ts`
   - uPlot: a shallow clone of the repo, mainly `src/` and `demos/`; the uPlot bundle size was measured locally
   - amCharts 5: a few source files (Root, CanvasRenderer, axes, series, drawing)

   This was for understanding only. **No code was copied into TwelvePilot, and the local copies were deleted.**
3. **Failed pages.**
   - 404: LWC `ISeriesPrimitive` and `type-aliases/WhitespaceData` API pages; Highcharts `api.highcharts.com/highstock/Series.addPoint`; amCharts `concepts/performance/`, `migrating-from-amcharts-4/` and a `packages/shared/.../CanvasRenderer.ts` path; TradingView Help `43000502324-date-and-price-range`; NinjaTrader forum thread 1338693 (redirect, then 404).
   - 403: the Interactive Brokers page "Understanding TradingView and delayed data".
   - 429: `observablehq.com/@d3/candlestick-chart` (the compiled notebook source was read instead).
   - Blocked: Investopedia's max-drawdown page.
   - No content: amCharts `?p=185924` (navigation stub only); ECharts `option.html` (JS-rendered); the LWC realtime-updates tutorial (said "moved").
4. **Areas not covered.**
   - No systematic GitHub-issue or Reddit surveys, so there are no friction frequency counts.
   - Bloomberg Terminal, Refinitiv/LSEG Workspace and thinkorswim were not checked.
   - Not opened: Sierra Chart official docs (only support-board snippets were seen), Twelve Data WebSocket docs, ECharts brush, `appendData` and the ZRender internals.
   - Not checked: Highcharts pinch and panning defaults, Highcharts and amCharts prices, the ECharts licence text, and the licences and fidelity of the Flutter community packages.
5. **Release dates and performance figures.** Release pages often omit years, so the ECharts 6.1.0 and D3 7.9.2 dates are inferred. All performance figures are vendor or maintainer claims; none was re-run.
6. **Search-snippet-only items** are labelled Partially verified or Anecdotal. They include amCharts Measure, the community Flutter packages, Sierra Chart and NinjaTrader 7 threads, and community Pine scripts.

---

## Sources

All accessed 2026-12-13. Items marked *(failed)* or *(snippet)* were not read as full pages.

**Link check (2026-12-13, automated GET of all 193 unique URLs in this file):**
- **180 load (HTTP 200) and 13 do not.** The 180 includes the Wikipedia URL, which the checker first misread at its closing parenthesis and which returns 200 on recheck.
- **Already marked *(failed)* above:** Investopedia (402), Highcharts `Series.addPoint`, the two amCharts pages, the two LWC API pages and the TradingView "Date and price range" article (all 404), and Observable (429, rate limit; read through its API source instead).
- **Snippet-only sources that no longer load:**
  - `mrchartist.com` and the two NinjaTrader 7 forum threads return **404**.
  - `futures.io` and `lightningchart.com` return **403** to automated requests.

  Nothing in this report rests on these five links alone; each is labelled Anecdotal or Partially verified.

**Repo checks.** Statements marked *Repo check:* in "Implications for TwelvePilot" were checked against the TwelvePilot source on the same date. They describe our code, not third-party products.

**TradingView Lightweight Charts**
- https://github.com/tradingview/lightweight-charts — accessed 2026-12-13
- https://tradingview.github.io/lightweight-charts/docs/release-notes — accessed 2026-12-13
- https://tradingview.github.io/lightweight-charts/docs/time-scale — accessed 2026-12-13
- https://tradingview.github.io/lightweight-charts/docs/api/interfaces/ISeriesApi — accessed 2026-12-13
- https://tradingview.github.io/lightweight-charts/docs/api/interfaces/TimeScaleOptions — accessed 2026-12-13
- https://tradingview.github.io/lightweight-charts/docs/api/interfaces/HandleScrollOptions — accessed 2026-12-13
- https://tradingview.github.io/lightweight-charts/docs/api/interfaces/HandleScaleOptions — accessed 2026-12-13
- https://tradingview.github.io/lightweight-charts/docs/api/interfaces/KineticScrollOptions — accessed 2026-12-13
- https://tradingview.github.io/lightweight-charts/docs/api/interfaces/ChartOptionsBase — accessed 2026-12-13
- https://tradingview.github.io/lightweight-charts/docs/api/type-aliases/Time — accessed 2026-12-13
- https://tradingview.github.io/lightweight-charts/docs/api/interfaces/WhitespaceData — accessed 2026-12-13
- https://tradingview.github.io/lightweight-charts/docs/plugins/intro — accessed 2026-12-13
- https://tradingview.github.io/lightweight-charts/docs/plugins/series-primitives — accessed 2026-12-13
- https://tradingview.github.io/lightweight-charts/docs/plugins/canvas-rendering-target — accessed 2026-12-13
- https://tradingview.github.io/lightweight-charts/docs/plugins/pixel-perfect-rendering — accessed 2026-12-13
- https://tradingview.github.io/lightweight-charts/docs/panes — accessed 2026-12-13
- https://tradingview.github.io/lightweight-charts/docs/product-comparison — accessed 2026-12-13
- https://raw.githubusercontent.com/tradingview/lightweight-charts/master/src/model/data-layer.ts — accessed 2026-12-13
- https://raw.githubusercontent.com/tradingview/lightweight-charts/master/src/gui/pane-widget.ts — accessed 2026-12-13
- https://raw.githubusercontent.com/tradingview/lightweight-charts/master/NOTICE — accessed 2026-12-13
- https://tradingview.github.io/lightweight-charts/tutorials/demos/realtime-updates *(moved notice only)* — accessed 2026-12-13
- https://tradingview.github.io/lightweight-charts/docs/api/interfaces/ISeriesPrimitive *(failed, 404)* — accessed 2026-12-13
- https://tradingview.github.io/lightweight-charts/docs/api/type-aliases/WhitespaceData *(failed, 404)* — accessed 2026-12-13
- https://www.tradingview.com/charting-library-docs/latest/product-comparison/ *(not opened; possible origin of an unverified snippet)* — accessed 2026-12-13

**uPlot**
- https://github.com/leeoniya/uPlot — accessed 2026-12-13
- https://github.com/leeoniya/uPlot/blob/master/README.md — accessed 2026-12-13
- https://github.com/leeoniya/uPlot/blob/master/docs/README.md — accessed 2026-12-13
- https://github.com/leeoniya/uPlot/blob/master/docs/paths-disp.md — accessed 2026-12-13
- https://github.com/leeoniya/uPlot/blob/master/dist/uPlot.d.ts — accessed 2026-12-13
- https://github.com/leeoniya/uPlot/tree/master/dist — accessed 2026-12-13
- https://github.com/leeoniya/uPlot/blob/master/src/uPlot.js — accessed 2026-12-13
- https://github.com/leeoniya/uPlot/blob/master/src/dom.js — accessed 2026-12-13
- https://github.com/leeoniya/uPlot/blob/master/src/paths/linear.js — accessed 2026-12-13
- https://github.com/leeoniya/uPlot/blob/master/src/paths/utils.js — accessed 2026-12-13
- https://github.com/leeoniya/uPlot/tree/master/src/paths — accessed 2026-12-13
- https://github.com/leeoniya/uPlot/tree/master/demos — accessed 2026-12-13
- https://github.com/leeoniya/uPlot/blob/master/demos/candlestick.js — accessed 2026-12-13
- https://github.com/leeoniya/uPlot/blob/master/demos/lib/candlestickPlugin.js — accessed 2026-12-13
- https://github.com/leeoniya/uPlot/blob/master/demos/zoom-wheel.html — accessed 2026-12-13
- https://github.com/leeoniya/uPlot/blob/master/demos/zoom-touch.html — accessed 2026-12-13
- https://github.com/leeoniya/uPlot/blob/master/demos/zoom-ranger.html — accessed 2026-12-13
- https://github.com/leeoniya/uPlot/blob/master/demos/zoom-ranger-grips.html — accessed 2026-12-13
- https://github.com/leeoniya/uPlot/blob/master/bench/demo.mjs — accessed 2026-12-13
- https://github.com/leeoniya/uPlot/blob/master/bench/uplot.mjs — accessed 2026-12-13
- https://github.com/leeoniya/uPlot/blob/master/bench/uPlot.html — accessed 2026-12-13
- https://github.com/leeoniya/uPlot/releases — accessed 2026-12-13
- https://github.com/leeoniya/uPlot/pull/1025 — accessed 2026-12-13
- https://github.com/leeoniya/uPlot/issues/60#issuecomment-561158077 — accessed 2026-12-13

**Highcharts Stock**
- https://api.highcharts.com/highstock/xAxis.ordinal — accessed 2026-12-13
- https://api.highcharts.com/highstock/plotOptions.series.gapSize — accessed 2026-12-13
- https://api.highcharts.com/highstock/plotOptions.series.gapUnit — accessed 2026-12-13
- https://api.highcharts.com/highstock/plotOptions.series.dataGrouping — accessed 2026-12-13
- https://api.highcharts.com/highstock/plotOptions.series.dataGrouping.approximation — accessed 2026-12-13
- https://api.highcharts.com/highstock/plotOptions.series.dataGrouping.units — accessed 2026-12-13
- https://api.highcharts.com/highstock/plotOptions.candlestick.dataGrouping.groupPixelWidth — accessed 2026-12-13
- https://api.highcharts.com/highstock/chart.zooming.mouseWheel — accessed 2026-12-13
- https://api.highcharts.com/highstock/xAxis.breaks — accessed 2026-12-13
- https://api.highcharts.com/highstock/stockTools.gui.buttons — accessed 2026-12-13
- https://api.highcharts.com/highstock/plotOptions.series.turboThreshold — accessed 2026-12-13
- https://api.highcharts.com/highstock/plotOptions.series.crisp — accessed 2026-12-13
- https://api.highcharts.com/highstock/navigation.bindings.measureXY — accessed 2026-12-13
- https://api.highcharts.com/highstock/annotations.measure.typeOptions.label.formatter — accessed 2026-12-13
- https://api.highcharts.com/class-reference/Highcharts.Series#addPoint — accessed 2026-12-13
- https://api.highcharts.com/highstock/Series.addPoint *(failed, 404)* — accessed 2026-12-13
- https://www.highcharts.com/docs/advanced-chart-features/boost-module — accessed 2026-12-13
- https://www.highcharts.com/docs/stock/navigator — accessed 2026-12-13
- https://www.highcharts.com/docs/stock/stock-tools — accessed 2026-12-13
- https://www.highcharts.com/docs/stock/technical-indicator-series — accessed 2026-12-13
- https://www.highcharts.com/docs/stock/range-selector — accessed 2026-12-13
- https://www.highcharts.com/docs/extending-highcharts/extending-highcharts — accessed 2026-12-13
- https://shop.highcharts.com/ — accessed 2026-12-13
- https://www.highcharts.com/license (redirects to https://shop.highcharts.com/license) — accessed 2026-12-13
- https://pub.dev/packages/highcharts_flutter — accessed 2026-12-13
- https://pub.dev/packages/highcharts_flutter_webwebview/install *(snippet)* — accessed 2026-12-13

**amCharts 5**
- https://api.github.com/repos/amcharts/amcharts5/releases?per_page=3 — accessed 2026-12-13
- https://docs.amcharts.com/v5/charts/stock/ — accessed 2026-12-13
- https://docs.amcharts.com/v5/charts/stock/toolbar/ — accessed 2026-12-13
- https://docs.amcharts.com/v5/charts/stock/toolbar/settings-control/ — accessed 2026-12-13
- https://docs.amcharts.com/v5/charts/stock/toolbar/data-save-control/ — accessed 2026-12-13
- https://docs.amcharts.com/v5/charts/stock/toolbar/period-selector/ — accessed 2026-12-13
- https://docs.amcharts.com/v5/charts/stock/serializing-indicators-annotations/ — accessed 2026-12-13
- https://docs.amcharts.com/v5/charts/stock/indicators/ — accessed 2026-12-13
- https://docs.amcharts.com/v5/charts/stock/stock-annotations/ — accessed 2026-12-13
- https://docs.amcharts.com/v5/charts/xy-chart/axes/date-axis/ — accessed 2026-12-13
- https://docs.amcharts.com/v5/charts/xy-chart/axes/gapless-date-axis/ — accessed 2026-12-13
- https://docs.amcharts.com/v5/charts/xy-chart/series/line-series/ — accessed 2026-12-13
- https://docs.amcharts.com/v5/charts/xy-chart/zoom-and-pan/ — accessed 2026-12-13
- https://docs.amcharts.com/v5/charts/xy-chart/scrollbars/ — accessed 2026-12-13
- https://docs.amcharts.com/v5/getting-started/root-element/ — accessed 2026-12-13
- https://docs.amcharts.com/v5/concepts/data/ — accessed 2026-12-13
- https://docs.amcharts.com/v5/concepts/settings/adapters/ — accessed 2026-12-13
- https://docs.amcharts.com/v5/concepts/performance/ *(failed, 404)* — accessed 2026-12-13
- https://docs.amcharts.com/v5/getting-started/migrating-from-amcharts-4/ *(failed, 404)* — accessed 2026-12-13
- https://www.amcharts.com/docs/v5/?p=185924 *(stub; snippet only)* — accessed 2026-12-13
- https://www.amcharts.com/docs/v5/?p=213076 *(snippet)* — accessed 2026-12-13
- https://cdn.jsdelivr.net/npm/@amcharts/amcharts5@5.17.2/CHANGELOG.md *(snippet)* — accessed 2026-12-13
- https://www.amcharts.com/online-store/licenses-explained/ — accessed 2026-12-13
- https://www.amcharts.com/demos/live-stock-data/ — accessed 2026-12-13
- https://github.com/amcharts/amcharts5/blob/master/LICENSE — accessed 2026-12-13
- https://github.com/amcharts/amcharts5/blob/master/src/.internal/core/Root.ts — accessed 2026-12-13
- https://github.com/amcharts/amcharts5/blob/master/src/.internal/core/render/backend/CanvasRenderer.ts — accessed 2026-12-13
- https://github.com/amcharts/amcharts5/blob/master/src/.internal/charts/xy/axes/GaplessDateAxis.ts — accessed 2026-12-13
- https://github.com/amcharts/amcharts5/blob/master/src/.internal/charts/xy/axes/DateAxis.ts — accessed 2026-12-13
- https://github.com/amcharts/amcharts5/blob/master/src/.internal/charts/xy/XYChart.ts — accessed 2026-12-13
- https://github.com/amcharts/amcharts5/blob/master/src/.internal/charts/xy/series/LineSeries.ts — accessed 2026-12-13
- https://github.com/amcharts/amcharts5/blob/master/src/.internal/charts/xy/series/XYSeries.ts — accessed 2026-12-13
- https://github.com/amcharts/amcharts5/blob/master/src/.internal/charts/xy/series/ColumnSeries.ts — accessed 2026-12-13
- https://github.com/amcharts/amcharts5/blob/master/src/.internal/charts/xy/series/CandlestickSeries.ts — accessed 2026-12-13
- https://github.com/amcharts/amcharts5/blob/master/src/.internal/charts/stock/drawing/DrawingSeries.ts — accessed 2026-12-13
- https://github.com/amcharts/amcharts5/blob/master/src/.internal/charts/stock/toolbar/DrawingControl.ts — accessed 2026-12-13
- https://github.com/amcharts/amcharts5/tree/master/src/.internal/charts/stock/drawing — accessed 2026-12-13
- https://lightningchart.com/blog/best-amcharts-alternatives-in-2026-no-watermark-faster-real-3d/ *(snippet; vendor marketing)* — accessed 2026-12-13

**Apache ECharts**
- https://echarts.apache.org/handbook/en/best-practices/canvas-vs-svg/ — accessed 2026-12-13
- https://echarts.apache.org/en/option.html#series-candlestick *(JS-rendered; no content)* — accessed 2026-12-13
- https://echarts.apache.org/en/llms.txt — accessed 2026-12-13
- https://echarts.apache.org/en/llms-documents/option-parts/option.series-candlestick.md — accessed 2026-12-13
- https://echarts.apache.org/en/llms-documents/option-parts/option.series-line.md — accessed 2026-12-13
- https://raw.githubusercontent.com/apache/echarts-doc/master/en/option/series/candlestick.md — accessed 2026-12-13
- https://raw.githubusercontent.com/apache/echarts-doc/master/en/option/series/line.md — accessed 2026-12-13
- https://raw.githubusercontent.com/apache/echarts-doc/master/en/option/component/data-zoom.md — accessed 2026-12-13
- https://raw.githubusercontent.com/apache/echarts-doc/master/en/option/component/data-zoom-inside.md — accessed 2026-12-13
- https://raw.githubusercontent.com/apache/echarts-doc/master/en/option/component/axis-common.md — accessed 2026-12-13
- https://raw.githubusercontent.com/apache/echarts-doc/master/en/api/echarts.md — accessed 2026-12-13
- https://raw.githubusercontent.com/apache/echarts/master/src/processor/dataSample.ts — accessed 2026-12-13
- https://raw.githubusercontent.com/apache/echarts/master/src/chart/bar/install.ts — accessed 2026-12-13
- https://raw.githubusercontent.com/apache/echarts/master/src/chart/candlestick/install.ts — accessed 2026-12-13
- https://raw.githubusercontent.com/apache/echarts-examples/gh-pages/public/examples/ts/candlestick-large.ts — accessed 2026-12-13
- https://raw.githubusercontent.com/apache/echarts-examples/gh-pages/public/examples/ts/candlestick-sh.ts — accessed 2026-12-13
- https://raw.githubusercontent.com/apache/echarts-examples/gh-pages/public/examples/ts/intraday-breaks-1.ts — accessed 2026-12-13
- https://raw.githubusercontent.com/apache/echarts-examples/gh-pages/public/examples/ts/custom-ohlc.ts — accessed 2026-12-13
- https://github.com/apache/echarts/releases — accessed 2026-12-13
- https://apache.cs.utah.edu/echarts/6.1.0/RELEASE_NOTE.txt — accessed 2026-12-13
- https://echarts.apache.org/handbook/en/basics/release-note/v6-feature — accessed 2026-12-13

**D3**
- https://d3js.org/what-is-d3 — accessed 2026-12-13
- https://d3js.org/d3-zoom — accessed 2026-12-13
- https://d3js.org/d3-scale/time — accessed 2026-12-13
- https://d3js.org/d3-scale/band — accessed 2026-12-13
- https://d3js.org/d3-shape/line — accessed 2026-12-13
- https://d3js.org/d3-array/group — accessed 2026-12-13
- https://d3js.org/d3-brush — accessed 2026-12-13
- https://github.com/d3/d3 — accessed 2026-12-13
- https://github.com/d3/d3/releases — accessed 2026-12-13
- https://observablehq.com/@d3/candlestick-chart *(failed, 429)* — accessed 2026-12-13
- https://api.observablehq.com/@d3/candlestick-chart.js?v=4 — accessed 2026-12-13

**User friction and data feeds**
- https://www.tradingview.com/pine-script-docs/concepts/repainting/ — accessed 2026-12-13
- https://www.tradingview.com/pine-script-docs/concepts/bar-states/ — accessed 2026-12-13
- https://www.tradingview.com/support/solutions/43000478429-script-or-strategy-gives-different-results-after-refreshing-the-page-repainting/ — accessed 2026-12-13
- https://www.tradingview.com/support/solutions/43000471705-how-to-get-real-time-data/ — accessed 2026-12-13
- https://www.tradingview.com/support/solutions/43000471705-what-does-the-letter-d-mean-near-the-symbol-name/ — accessed 2026-12-13
- https://www.tradingview.com/support/folders/43000547349-charts-are-not-saving-not-syncing — accessed 2026-12-13
- https://www.tradingview.com/support/solutions/43000472965-i-ve-lost-my-chart-drawings/ — accessed 2026-12-13
- https://www.tradingview.com/charting-library-docs/latest/connecting_data/Datafeed-Issues/ — accessed 2026-12-13
- https://www.tradingview.com/charting-library-docs/latest/saving_loading/save-load-adapter/ — accessed 2026-12-13
- https://support.twelvedata.com/en/articles/6374888-why-close-and-ohlc-prices-can-differ — accessed 2026-12-13
- https://support.twelvedata.com/en/articles/5183240-problems-with-data — accessed 2026-12-13
- https://support.twelvedata.com/en/articles/11850499-understanding-price-deviations-in-commodities-and-forex-data — accessed 2026-12-13
- https://forum.alpaca.markets/t/alpaca-alters-past-bars-trades-value/15456 — accessed 2026-12-13
- https://gist.github.com/databento-bot/8162c4b3dff5faa318c4421ddddfd3f0 — accessed 2026-12-13
- https://kite.trade/forum/discussion/3673/historic-data-kite-app-candle-data-is-different — accessed 2026-12-13
- https://kite.trade/forum/discussion/11949/incorrect-websocket-data — accessed 2026-12-13
- https://support.zerodha.com/category/trading-and-markets/charts-and-orders/charts/articles/drawings-getting-deleted-from-the-tradingview-chart — accessed 2026-12-13
- Interactive Brokers, "Understanding TradingView and delayed data" *(failed, 403; URL not recorded in notes)* — accessed 2026-12-13
- NinjaTrader forum thread 1338693, "candle data inconsistency" *(failed, 404; URL not recorded in notes)* — accessed 2026-12-13

**Differentiator prior art**
- https://www.tradingview.com/support/solutions/43000516996-price-range/ — accessed 2026-12-13
- https://www.tradingview.com/support/solutions/43000502324-date-and-price-range/ *(failed, 404)* — accessed 2026-12-13
- https://www.tradingview.com/blog/en/ai-range-in-ai-copilot-62954/ *(snippet, title only)* — accessed 2026-12-13
- https://in.tradingview.com/script/NxIt7szk-Candle-Close-Confirmation *(snippet)* — accessed 2026-12-13
- https://it.tradingview.com/script/ttq7BdK2-real-time-candles/ *(snippet)* — accessed 2026-12-13
- https://in.tradingview.com/script/XLV4MwjK-Time-Range-Statistics/ *(snippet)* — accessed 2026-12-13
- https://www.tradingview.com/script/eRUcrL9X/ *(snippet)* — accessed 2026-12-13
- https://mrchartist.com/learn/tradingview/forecasting-measuring-tools *(snippet)* — accessed 2026-12-13
- https://www.mql5.com/en/forum/46712 *(snippet)* — accessed 2026-12-13
- https://static.ninjatrader.com/support/helpGuides/nt8/tick_replay.htm — accessed 2026-12-13
- https://forum.ninjatrader.com/forum/ninjatrader-7/platform-technical-support/8459-opentick-backfill-gaps *(snippet)* — accessed 2026-12-13
- https://forum.ninjatrader.com/forum/ninjatrader-7/platform-technical-support/37003-backfill-behavior *(snippet)* — accessed 2026-12-13
- https://www.sierrachart.com/SupportBoard.php?ThreadID=64980 *(snippet; login-gated)* — accessed 2026-12-13
- https://futures.io/sierra-chart/57728-charts-missing-data.html *(snippet)* — accessed 2026-12-13
- https://help.tradestation.com/10_00/eng/TradeStationHelp/charting/candlestick_chart.htm *(snippet)* — accessed 2026-12-13
- https://arxiv.org/pdf/1804.05279 *(snippet; not read in full)* — accessed 2026-12-13
- https://en.wikipedia.org/wiki/Volatility_(finance) *(snippet)* — accessed 2026-12-13
- https://questdb.com/docs/cookbook/sql/finance/realized-volatility.md *(snippet)* — accessed 2026-12-13
- https://www.investopedia.com/terms/m/maximum-drawdown-mdd.asp *(failed, fetch blocked)* — accessed 2026-12-13

**Flutter**
- https://api.flutter.dev/flutter/dart-ui/Canvas-class.html — accessed 2026-12-13
- https://api.flutter.dev/flutter/painting/TextPainter-class.html — accessed 2026-12-13
- https://api.flutter.dev/flutter/widgets/MediaQueryData/devicePixelRatio.html — accessed 2026-12-13
- https://pub.dev/packages/flutter_echarts *(snippet)* — accessed 2026-12-13
- https://pub.dev/packages/fl_echarts *(snippet)* — accessed 2026-12-13
- https://pub.dev/documentation/echarts_flutter_plus/latest/ *(snippet)* — accessed 2026-12-13
- https://www.github.com/entronad/flutter_echarts *(snippet)* — accessed 2026-12-13
- https://pub.dev/documentation/swm_chart/0.21.0/ *(snippet)* — accessed 2026-12-13
- https://pub.dev/packages/trading_chart_flutter *(snippet)* — accessed 2026-12-13
- https://pub.dev/packages/trading_view_flutter/score *(snippet)* — accessed 2026-12-13
- https://pub.dev/packages/trading_view_charts *(snippet)* — accessed 2026-12-13
- https://pub.dev/packages/drafter_finance *(snippet)* — accessed 2026-12-13
