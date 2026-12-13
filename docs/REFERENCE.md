# Reference: commands and API

One page with every command and every public method. Background and reasoning live in
[DECISIONS.md](../DECISIONS.md); proof for each requirement is in [REQUIREMENTS.md](REQUIREMENTS.md).

## Commands

Run from the repo root. Needs **Node 24 from [nodejs.org](https://nodejs.org)**.

| Command | What it does |
|---|---|
| `npm ci` | Install exactly what the lockfile pins. On a host that sets `NODE_ENV=production`, use `npm ci --include=dev` |
| `npm run build` | Library bundles (`packages/chart-core/dist`) and the harness (`apps/harness/dist`) |
| `npm start` | Serve harness + API + WebSocket on http://localhost:3001 |
| `npm run dev` | Rebuild the harness on change and restart the server |
| `npm test` | Every `node:test` suite: 213 library + 40 server |
| `npm run test:core` / `test:dom` | Core and renderer tests / DOM lifecycle and leak tests |
| `npm run typecheck` | Strict `tsc` for every workspace; the core is checked with no DOM lib |
| `npm run verify` | typecheck → build → test |
| `npm run e2e` | Real-browser test of the harness. Needs a running server and Chrome. `E2E_SLOW=1` adds the injected-gap check |
| `npm run e2e:lifecycle` | 100 create/destroy cycles with instrumented browser APIs, plus touch emulation. No server needed |
| `npm run test:consumer` | `npm pack`, install into a throwaway project, type-check the `.d.ts`, load the script-tag bundle in a bare page |
| `npm run soak` | Accelerated 180-minute soak: memory, frame time, layout stability, reconnects |
| `node scripts/record-twelvedata.mjs [seconds]` | Record real Twelve Data messages to fixtures and report parser mismatches. Needs `TWELVE_DATA_API_KEY` |
| `node scripts/verify-research.mjs` | Re-check the research claims against their primary sources |

### Environment (`.env`, copy from `.env.example`)

| Variable | Values |
|---|---|
| `DATA_MODE` | `replay` (default when a recording is present), `live`, `simulation` |
| `TWELVE_DATA_API_KEY` | Required for `live`. Server-side only; never sent to the browser |
| `PORT` | Default 3001 |
| `ALLOWED_ORIGINS` | Extra browser origins allowed on `/ws`; same-origin is always allowed |
| `LOG_LEVEL` | `debug` \| `info` \| `warn` \| `error` |
| `SYMBOLS` | Comma-separated; defaults to AAPL, MSFT, NVDA, EUR/USD, BTC/USD |
| `REPLAY_DIR` | Fixture folder for replay mode |
| `TWELVE_DATA_WS_URL` / `TWELVE_DATA_REST_URL` | Point the adapter at another endpoint speaking the same protocol |

## Server routes

| Route | Returns |
|---|---|
| `GET /api/health` | Status, data mode, uptime, client count, upstream state |
| `GET /api/config` | Data mode, source label, intervals, symbols. Never the key |
| `GET /api/history?symbol=&interval=&limit=` | Ascending UTC bars. Intervals: 1min, 5min, 15min, 30min, 1day |
| `WS /ws` | Client sends `subscribe`, `unsubscribe`, `ping`; server sends `hello`, `subscribed`, `tick`, `pong`, `status`, `error` |
| `/*` | The built harness, with a path-traversal guard and a CSP |

## Chart API

`createChart(container, options)` → `Chart`. Imports:

```js
// ES module
import { createChart } from '@twelvepilot/chart-core/dom';
// script tag: dist/twelvepilot-chart.min.js → window.TwelvePilotChart.createChart
```

### Data

| Method | Notes |
|---|---|
| `setHistory(candles, timeframe?, { reason? })` | Merged idempotently. `reason: 'reconnect'` marks the region as backfilled |
| `update(tick)` | → `'accepted'` \| `'duplicate'` \| `'late'` \| `'invalid'` |
| `advanceTime(now)` | Raise the confirmation watermark with a server-aligned clock |
| `setTimeframe(tf)` / `getTimeframe()` | Switching keeps the visible time range and emits `timeframeChange` |
| `setSeries(series)` / `getSeries()` | Use your own `CandleSeries`, e.g. to drive several charts |

### View

| Method | Notes |
|---|---|
| `resize()` | Automatic when `ResizeObserver` exists |
| `getVisibleRange()` / `setVisibleRange({ from, to })` | UTC ms |
| `getViewport()` / `setViewport({ from, to })` | Slot space |
| `fitContent()` / `jumpToLive()` | |
| `setOptions({ theme, precision, watermark, showVolume, seriesType, integrity, timeScale })` | `seriesType`: `'candles'` \| `'line'` |
| `setStatus({ text, tone })` | `tone`: `'ok'` \| `'warn'` \| `'error'` \| `'muted'` |
| `setInteractionMode('navigate' \| 'select')` | In `select`, a plain drag selects a range |

### Analytics and integrity

| Method | Returns |
|---|---|
| `getIntegrityReport()` | duplicatesDropped, lateTicks, retentionDrops, invalidTicks, corrections, provisional / confirmed / revised, gaps, missingBars, backfills, evicted, `balanced` |
| `getRangeStats({ from, to })` | count, open, close, high/low with `highTime`/`lowTime`, change, changePercent, `maxDrawdown`, `volatility` (per bar, not annualized), gaps, volume, volumeCoverage, vwap, integrity counts |
| `getVisibleStats()` | The same, over what is on screen |
| `setSelection({ fromTime, toTime } \| null)` / `getSelection()` | Stored by time, so it survives inserts and evictions |

### Events

`on(event, fn)` returns an unsubscribe function; `off(event, fn)` also works.

| Event | Payload |
|---|---|
| `crosshairMove` | `{ index, candle, x, y }` or `null` |
| `visibleRangeChange` | `{ from, to }` or `null` |
| `selectionChange` | `{ fromTime, toTime, stats }` or `null` |
| `timeframeChange` | `{ timeframe }` |
| `liveChange` | `true` when following the newest candle |

### Lifecycle

| Method | Notes |
|---|---|
| `redraw()` / `renderNow()` | Schedule a frame / draw synchronously |
| `getRenderStats()` | `{ frames, dataFrames, overlayFrames }`, for an fps meter |
| `getResourceCounts()` | `{ listeners, observers, frames, timers }`. All zero after destroy |
| `destroy()` | Idempotent, never throws. Other methods then throw `ChartDestroyedError` |

### Input

Drag to pan · wheel to zoom at the cursor · Shift+drag or <kbd>S</kbd> to select · double-click to fit.
Keyboard: arrows pan, <kbd>+</kbd>/<kbd>−</kbd> zoom, <kbd>Home</kbd>/<kbd>End</kbd> jump, <kbd>Esc</kbd> clears.
Touch: one finger pans, two pinch, long-press shows the crosshair and then drags to select.

## Core API (no DOM, `@twelvepilot/chart-core`)

```js
import { CandleSeries, computeRangeStats, buildIntegrityReport, renderScene, darkTheme } from '@twelvepilot/chart-core';
```

| Area | Exports |
|---|---|
| Series | `CandleSeries` (`addTick`, `mergeHistory`, `advanceTime`, `setTimeframe`, `subscribe`, `getCandles`, `getCounters`, `getBackfills`, `columns`), `CandleStore` |
| Analytics | `computeRangeStats`, `buildIntegrityReport`, `explainCandle`, `integrityState`, `rangeStatsLines` |
| Time axis | `buildTimeScale`, `timeToSlot`, `slotToTime`, `visibleIndices`, `candleAtPosition`, `findGaps` |
| Scene | `buildDataScene`, `buildOverlayScene`, `hitTest`, `timeToX`, `xToTime` |
| Interaction | `initialInteraction`, `reduceInteraction`, `selectionIndices`, `viewportTimeRange` |
| Viewport / scale | `fitViewport`, `zoomViewport`, `panViewport`, `clampViewport`, `priceExtent`, `niceTicks`, `inferPrecision`, `priceToY`, `yToPrice`, `computeLayout` |
| Aggregation | `resample`, `aggregateHistory` |
| Format (UTC) | `formatPrice`, `formatVolume`, `formatAxisTime`, `formatFullTime`, `formatDuration`, `formatCountdown` |
| Render | `renderScene`, `drawPrimitives`, `darkTheme`, `lightTheme` |

## Document map

| File | Contents |
|---|---|
| [README.md](../README.md) | Quick start, data modes, harness controls, deployment |
| [DECISIONS.md](../DECISIONS.md) | Every rule D1–D27: decision, alternatives, why, evidence, status |
| [REQUIREMENTS.md](REQUIREMENTS.md) | Requirement → status → test, with recorded outputs |
| [UPDATE_RULES.md](UPDATE_RULES.md) | Every tick rule mapped to its test |
| [architecture.md](architecture.md) | Layers and dependency direction |
| [PORTING.md](PORTING.md) | What a Flutter port keeps and what it rewrites |
| [PROVIDERS.md](PROVIDERS.md) | The provider interface and the three implementations |
| [LIVE_VERIFICATION.md](LIVE_VERIFICATION.md) | Findings from the real Twelve Data service |
| [DATA_HYGIENE.md](DATA_HYGIENE.md) | What is protected, and what cannot be client-side |
| [RESEARCH.md](RESEARCH.md) / [FEATURE_MATRIX.md](FEATURE_MATRIX.md) | Tool study with sources; build / defer / reject |
