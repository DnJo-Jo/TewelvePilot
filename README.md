# TwelvePilot

A lean financial charting library written from scratch in vanilla TypeScript, with its own canvas
renderer. It is built for the Twelve Data Hackathon.

## Try it in a minute

Needs **Node 24 from [nodejs.org](https://nodejs.org)** (some Linux distribution packages of Node omit the TypeScript support this project uses; `npm start` tells you if yours does) and Chrome for the browser tests.

```bash
npm ci && npm run build && npm start      # → http://localhost:3001  (no API key needed)
```

On the page: **drag** to pan, **wheel** to zoom, **Shift+drag** to select a range (return, high/low with times, max drawdown, volatility, gaps). The right panel's buttons inject edge cases — duplicate, out-of-order, gap, revision, disconnect — and each logs what the library did with it.

Out of the box it **replays real Twelve Data messages** recorded on 2026-12-13 (they ship with the repo), so there is real market data on screen with no key and no internet. For a live feed, put `DATA_MODE=live` and `TWELVE_DATA_API_KEY=…` in `.env` (copy `.env.example`).

Prove it rather than trust it: `npm test` (213 + 39 tests), `npm run test:consumer`, `npm run e2e:lifecycle`, `npm run soak`, and `npm run e2e` while the server runs. **[docs/REQUIREMENTS.md](docs/REQUIREMENTS.md)** maps every requirement to the test that proves it, with the recorded outputs. **[docs/REFERENCE.md](docs/REFERENCE.md)** is the one-page list of every command and method.

---

- **No charting libraries and no UI frameworks.** Runtime dependencies are zero for the library and one (`ws`) for the server.
- **The core runs in Node without a DOM.** It turns ticks into candles, handles backfill merging, dedupe, confirmation, retention and range statistics, and holds the viewport math.
- **The canvas renderer** draws against a minimal context interface, so it can be tested in Node.
- **A DOM facade** (`createChart`) adds pointer, touch, wheel and keyboard input, HiDPI support and resizing, with a strict `destroy()` contract.
- **A thin server** keeps the Twelve Data key server-side, proxies history and relays the live WebSocket. It also hosts the harness.
- **Simulation mode** is clearly labelled everywhere: the badge, the chart watermark, and `source: "simulation"` on every tick and bar.

All behaviour rules are documented in **[DECISIONS.md](DECISIONS.md)**. The design is described in [docs/architecture.md](docs/architecture.md). [docs/RESEARCH.md](docs/RESEARCH.md) compares TwelvePilot with existing charting libraries, with sources; `node scripts/verify-research.mjs` re-checks its key claims against primary sources. [docs/FEATURE_MATRIX.md](docs/FEATURE_MATRIX.md) records what we build, defer and reject, with our non-goals. [docs/UPDATE_RULES.md](docs/UPDATE_RULES.md) maps every tick-update rule to its tests; [docs/PORTING.md](docs/PORTING.md) says which files a Flutter port keeps and which it rewrites; [docs/DATA_HYGIENE.md](docs/DATA_HYGIENE.md) says what is and is not protected client-side.

## Quick start

```bash
npm install
cp .env.example .env        # DATA_MODE=simulation works with no API key
npm run build               # library bundles + harness
npm start                   # http://localhost:3001
```

For development, run `npm run dev`. It rebuilds the harness on change and restarts the server.

To use real data, set `DATA_MODE=live` and `TWELVE_DATA_API_KEY=…` in `.env` (server-side only).

## Data modes

| `DATA_MODE` | Data | Key needed | Labelled |
|---|---|---|---|
| `live` | Twelve Data WebSocket and REST, through the provider adapter ([docs/PROVIDERS.md](docs/PROVIDERS.md)) | yes | `LIVE` badge |
| `replay` **(default)** | **Real** Twelve Data messages recorded on 2026-12-13 ([fixtures](apps/server/fixtures/twelvedata)), time-shifted and looped, for when markets are closed | no | purple `Replay` badge plus a `REPLAY` watermark |
| `simulation` | Synthetic random walk. Only the fallback when no recording is present | no | amber `Simulation` badge plus a `SIMULATION` watermark |

To record fresh fixtures from your own key, run `node scripts/record-twelvedata.mjs [seconds]`. It costs 3 REST credits, never prints or writes the key, and also writes a parser-comparison report. What we verified against the real service is in [docs/LIVE_VERIFICATION.md](docs/LIVE_VERIFICATION.md).

## Testing edge cases in the harness

The side panel lets you exercise every rule without touching code. Each action writes its outcome to the panel's log:

- **Feed:** switch symbol and timeframe; Disconnect / Reconnect (reconnecting backfills from the last candle and marks the region).
- **Test ticks:**
  - Send duplicate.
  - Out-of-order tick: older than the candle's last tick and above its high. The high extends; the close doesn't change.
  - Inject gap: real ticks are withheld for 2 buckets and nothing is fabricated.
  - Inject revision: a late tick for the newest confirmed live-built candle.
  - Self-test of dedupe and late.
- **Chart:** Resize, Recreate chart (destroy() then createChart()), the integrity-marks toggle, range selection (button, Shift+drag or <kbd>S</kbd>), candles/line, light/dark theme, range buttons.
- **Live panels:** Diagnostics (WS messages/s, ticks/s, drops, revisions, gaps, listeners/observers/timers/rAF, fps, data and overlay repaints per second), the Integrity report, Selection analytics.

## Scripts

| Command | What it does |
|---|---|
| `npm run build` | `packages/chart-core/dist` (ESM, single-file IIFE, `.d.ts`) and `apps/harness/dist` |
| `npm start` | Runs the server (`node apps/server/src/index.ts`; no build step, since Node strips the types) |
| `npm test` | Every `node:test` suite: core rules, renderer, DOM lifecycle and leaks, server |
| `npm run test:core` / `test:dom` | Pure core and renderer tests / DOM facade lifecycle and leak tests |
| `npm run typecheck` | Strict `tsc` for every workspace; the core is checked with **no DOM lib** |
| `npm run verify` | Typecheck, then build, then test (so the built bundle is tested too) |
| `npm run e2e` | Real-browser smoke test over the Chrome DevTools Protocol. Needs a running server and local Chrome (`CHROME_PATH`); `E2E_SLOW=1` adds the injected-gap check |
| `npm run e2e:lifecycle` | 100 create/destroy cycles with instrumented listeners, timers, rAF, observers and canvases, plus touch emulation (pinch, long-press). No server needed |
| `npm run test:consumer` | npm pack, then install into a throwaway project, type-check the .d.ts and load the script-tag bundle in a bare page |
| `npm run soak` | Accelerated 180-minute soak in Chrome: memory, frame time, layout stability, reconnects |

## Using the library

### Plain JavaScript (one script file, no build step)

```html
<div id="chart" style="height: 400px"></div>
<script src="twelvepilot-chart.min.js"></script>
<script>
  const chart = TwelvePilotChart.createChart(document.getElementById('chart'), { timeframe: '1m' });
  chart.setHistory(bars);                          // [{ time, open, high, low, close, volume? }], time = UTC ms
  socket.onmessage = (m) => {
    const t = JSON.parse(m.data);
    chart.update({ time: t.time, price: t.price, symbol: t.symbol }); // id and volume optional
  };
  setInterval(() => chart.advanceTime(Date.now()), 1000); // confirm candles in quiet markets (use a server-aligned clock)
  chart.on('selectionChange', (sel) => console.log(sel && sel.stats));
  // later: chart.destroy();  (idempotent, never throws)
</script>
```

The same file works inside an iframe: [apps/harness/public/embed.html](apps/harness/public/embed.html) is a complete example, and the e2e test loads it in an iframe.

### TypeScript / ES modules

```ts
import { createChart, type Chart, type RangeStats } from '@twelvepilot/chart-core/dom';

const chart: Chart = createChart(document.getElementById('chart')!, {
  timeframe: '1m',
  seriesOptions: { lateToleranceMs: 2000, revisionWindowMs: 5 * 60_000 },
  clock: () => serverNow(),                   // drives the bar-close countdown
});
chart.setHistory(bars);
chart.update({ time: Date.now(), price: 231.4, volume: 12 }); // 'accepted' | 'duplicate' | 'late' | 'invalid'
chart.setTimeframe('5m');                     // keeps the visible time range; listen for 'timeframeChange' to refetch history
chart.on('timeframeChange', ({ timeframe }) => fetchHistory(timeframe).then((b) => chart.setHistory(b)));
const stats: RangeStats | null = chart.getRangeStats({ from: t0, to: t1 });
chart.getIntegrityReport();                   // duplicates, late, retention drops, revisions, gaps, backfills...
```

In Node, without a DOM, import the main entry instead (`@twelvepilot/chart-core`). It gives you `CandleSeries`, the range statistics, the integrity report, the interaction reducer, the scene builder and `renderScene(ctx, scene)` for any 2D-context-like object.

### API

| Method | What it does |
|---|---|
| `createChart(container, options)` | Creates a chart. It works from plain JS, TypeScript or an iframe, because it uses the container's own document and window. |
| `setHistory(candles, timeframe?, { reason? })` | Load or correct history (merged idempotently, D8). `reason: 'reconnect'` marks the backfilled region. |
| `update(tick)` | Apply one tick ([update rules](docs/UPDATE_RULES.md)) |
| `setTimeframe(tf)` | Switch timeframe, keeping the visible time range. Emits `timeframeChange`. |
| `resize()` | Re-measure. This is automatic when `ResizeObserver` exists. |
| `getVisibleRange()` / `setVisibleRange({ from, to })` | The visible time span, in UTC ms |
| `on(event, fn)` / `off(event, fn)` | Events: `crosshairMove`, `visibleRangeChange`, `selectionChange`, `timeframeChange`, `liveChange` |
| `getIntegrityReport()` | Counts of duplicates dropped, late ticks, retention drops, invalid ticks, corrections, forming/confirmed/revised candles, gaps, backfills and evictions. Also checks that `received` balances. |
| `getRangeStats({ from, to })` | Range analytics (below) |
| `destroy()` | Removes the canvases and every listener, frame, timer and observer. It is idempotent and never throws. Afterwards, every other method throws `ChartDestroyedError` naming the method. `getResourceCounts()` stays callable and returns all zeros. |

There are also `setSelection`, `getSelection`, `setInteractionMode('select')`, `setStatus({ text, tone })`, `setOptions({ seriesType: 'line', integrity, theme })`, `jumpToLive()`, `fitContent()` and `advanceTime(now)`.

### What you see

- **Integrity layer.**
  - **States.** Forming candles have a gold outline. Confirmed candles are plain. Revised candles (changed after confirmation) have a purple outline and a dot.
  - **Gaps and backfills.** Short gaps are ticked empty slots, and long gaps get a labelled `gap 3h 20m` break. Regions refetched after a reconnect have a faint band.
  - **Legend and explanations.** A compact legend shows these marks, and hovering a candle explains its state and why.
  - **Toggle.** `setOptions({ integrity: false })` hides all of it.
- **Range analytics.**
  - **Selecting.** Shift+drag, or press <kbd>S</kbd> / `setInteractionMode('select')` and drag. On touch, long-press then drag.
  - **What it shows:** return %, high and low with their times, max drawdown, realized volatility, candle count, gaps inside the range, volume coverage and integrity counts. The figures update as data arrives.
  - **Definitions** are in DECISIONS.md D11:
    - Drawdown is peak-to-trough on closes.
    - Volatility is the sample standard deviation of log returns between adjacent buckets, per bar and **not annualized**.
- **Navigation.**
  - Pointer: wheel zoom at the cursor, drag to pan, pinch zoom, and a long-press crosshair on touch.
  - Keyboard: arrows, <kbd>+</kbd>/<kbd>−</kbd>, Home/End and Esc. Keyboard moves are announced in an aria-live summary.
  - A jump-to-live button appears when you scroll away.
  - The last-price line shows a countdown to the candle close.
  - A connection badge shows the feed status.
  - Light and dark theme tokens are included.

We have **not found** per-candle integrity states, or this set of selected-range statistics, built into the six charting tools we studied (TradingView Lightweight Charts, uPlot, Highcharts Stock, amCharts 5, ECharts and D3). That is "not found in the sources checked", not a claim of novelty. TradingView, for example, has a Historical Volatility indicator and a drawdown-from-ATH metric (see [docs/RESEARCH.md](docs/RESEARCH.md)).

The x-axis uses time slots. Short gaps stay visible as empty slots, and long gaps (more than 12 missing bars by default) are compressed to a labelled break. Bar width stays the same across pan and resize. A timeframe switch keeps the visible *time range* (D10). To tune gap handling, pass `createChart(el, { timeScale: { maxGapSlots, compressedGapSlots } })`.

## Troubleshooting

**"This Node build has no built-in TypeScript type stripping"** — the server and tests run TypeScript directly through Node, and some distribution packages of Node are compiled without that support (observed: Kali's `nodejs` 24.19.0). Install an official Node 24 from [nodejs.org](https://nodejs.org), or in a shell:

```bash
curl -fsSLO https://nodejs.org/dist/v24.21.0/node-v24.21.0-linux-x64.tar.xz
mkdir -p ~/.local/node24 && tar -xJf node-v24.21.0-linux-x64.tar.xz -C ~/.local/node24 --strip-components=1
export PATH="$HOME/.local/node24/bin:$PATH"     # add to ~/.bashrc or ~/.zshrc to keep it
```

**"You installed esbuild for another platform"** — `node_modules` holds platform-specific binaries, so it cannot be shared between Windows and WSL (or copied into a container). Run `npm ci` on the side you are using, and use that side only; switching back needs another `npm ci`.

## Repository layout

```
packages/chart-core/   the library
  src/core/            pure model + math (no DOM, no Node APIs)
  src/render-canvas/   stateless canvas renderer (Ctx2D interface)
  src/dom/             createChart() browser facade
  test/                node:test: core/, render/, dom/
packages/protocol/     types-only relay protocol (server ⇄ harness)
apps/server/           config, history proxy, WebSocket relay, static hosting
apps/harness/          vanilla TS demo and test page
scripts/               dev runner, browser smoke test
DECISIONS.md           every behavioural rule
```

## Deployment (one service: harness + API + WebSocket on one origin)

[`railway.json`](railway.json) builds with `npm run build`, starts with `node apps/server/start.mjs`, and health-checks `/api/health`.

**Why not `npm start`:** on Linux, a SIGTERM sent to an `npm start` wrapper did not reach the Node server, which kept its clients connected. Starting Node directly lets the graceful shutdown run (tested on Linux; see [docs/REQUIREMENTS.md](docs/REQUIREMENTS.md) §11). `start.mjs` also checks the runtime first and refuses Node builds without TypeScript type stripping, which some distribution packages omit.

1. Create a service from this repo with the root directory set to the repo root. Node is pinned to 24.x (`engines`, `.nvmrc`).
2. Set the variables `DATA_MODE` and, for live mode, `TWELVE_DATA_API_KEY`. Optionally set `NODE_ENV=production` for JSON logs. Railway provides `PORT`.
3. The harness, the API and `/ws` are all served from one origin, so no CORS setup is needed.

The server must run as a long-lived process because it holds WebSocket connections, so serverless hosting won't work.

### Render

[`render.yaml`](render.yaml) is a blueprint: **New → Blueprint** and point it at this repo. To configure a Web Service by hand instead:

| Field | Value |
|---|---|
| Build command | `npm ci --include=dev && npm run build` |
| Start command | `node apps/server/start.mjs` |
| Health check path | `/api/health` |
| Environment | `NODE_VERSION=24`, `DATA_MODE=replay` (or `live` plus `TWELVE_DATA_API_KEY`) |

**`--include=dev` is required.** Render sets `NODE_ENV=production`, so a plain `npm install` skips devDependencies, and the build needs esbuild and TypeScript from there. Without it the build fails with `Cannot find package 'esbuild'`; the build script now reports that reason directly.

**Not yet verified on Railway itself:** the deployment, `wss://` behind Railway's TLS edge, and SIGTERM delivery on redeploy. Locally verified equivalents: a clean Linux build with official Node 24, SIGTERM on Linux, and the full browser e2e over https/wss through a TLS-terminating proxy.
