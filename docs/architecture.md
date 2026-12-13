# Architecture

## Layers and dependency direction

```
            ┌───────────────────────── packages/chart-core ─────────────────────────┐
            │  core/  ◀── render-canvas/  ◀── dom/                                   │
            │  (pure)     (Ctx2D only)       (createChart: canvas, input, lifecycle) │
            └────────────────────────────────────────────▲──────────────────────────┘
                                                         │ bundled by esbuild
 Twelve Data ──REST──▶ apps/server ──/api/history──▶ apps/harness (vanilla TS)
 Twelve Data ──WSS───▶ apps/server ──/ws (relay)───▶   └─ CandleSeries.addTick / mergeHistory
                       │
                       └─ packages/protocol (types only, shared with the harness)
```

- `core` imports nothing outside itself. `render-canvas` imports only `core`, and `dom` imports both.
- The server never imports `chart-core`: building candles is the library's job, not the server's.
- **DOM-free guarantee.** `tsconfig.core.json` compiles `core` and `render-canvas` with `lib: ["ES2023"]` and `types: []`, so any `window`, `document` or Node global is a compile error. `test/core/node-safety.test.ts` imports the source entry and the built `dist/index.js` in a fresh Node process, and renders a frame there.

## Core model (`src/core`)

`CandleSeries` is synchronous, deterministic and clock-free:

| API | Effect |
|---|---|
| `addTick(tick)` | Validate → dedupe → late check → apply → raise the watermark → confirm → retain |
| `mergeHistory(bars)` | Validate, sort and collapse the bars, then do one linear merge with the live candles (D8) |
| `advanceTime(now)` | Raise the watermark using the host's (server-aligned) clock |
| `setTimeframe(tf, {resample})` | Replace the history, optionally with an interim resample (D9) |
| `subscribe(fn)` | Change events: `tick` (append, update, revise, insert), `confirm`, `history`, `evict`, `reset` |

`buildTimeScale(candles, tf, options)` maps each candle to an x slot (D10):
- Short gaps stay as empty slots.
- Long gaps are compressed and reported as markers.
- The scale is cached on `series.version`, which counts structural changes only.

The viewport, auto-fit and anchoring all work in slot space.

The pure helpers are `computeRangeStats`, `findGaps`, `resample`, `aggregateHistory`, the viewport
math (`fitViewport`, `zoomViewport`, `panViewport`, `clampViewport`, `visibleRange`), the scales
(`priceExtent`, `niceTicks`, `inferPrecision`), the layout mapping, and the UTC formatting functions.

## Interaction and scene (`src/core/interaction.ts`, `src/core/scene.ts`)

- `reduceInteraction(state, input, context)` is a pure reducer that holds the viewport policy (auto-fit, follow, anchor; D14), the pointer and the selection (stored by candle time). Its inputs are abstract: `panBy`, `panBars`, `zoomAt`, `pointerAt`, `pointerLeave`, `selectRange`, `selectTimes`, `clearSelection`, `setViewport`, `resize`, `keepTimeRange`, `fit`, `jumpToLive`, `dataReset` and `sync`.
- `computeRangeStats` (range analytics, D11) and `buildIntegrityReport` / `explainCandle` (integrity layer, D21) are pure and shared by the chart, the harness and tests.
- `buildDataScene(input)` turns candles and a viewport into plain primitives (`rect`, `strokeRect`, `lines`, `text`, `label`, `clip`, `unclip`) plus a `FrameGeometry`. It visits only the visible slice (binary search on slot positions).
- `buildOverlayScene(geometry, candles, theme, {pointer, selection})` builds the crosshair, labels, legend and the selection band with stats. It reuses the geometry, so it never re-visits the visible candles.
- The coordinate mapping is documented in `scene.ts` and [PORTING.md](PORTING.md).

## Renderer (`src/render-canvas`)

`drawPrimitives(ctx, primitives, {pixelRatio, font, clear?})` is the only drawing code. It knows nothing about candles: it applies `setTransform(dpr)`, runs the primitives, and balances every clip with save/restore. `drawDataLayer` and `drawOverlayLayer` wrap it; the overlay layer is cleared first because it is transparent. `renderScene(ctx, scene)` composes both layers onto one context, for Node probes and single-canvas hosts.

## DOM facade (`src/dom`)

`createChart(container, options)` appends one wrapper holding two stacked canvases (**data** and **overlay**), a jump-to-live button and an `aria-live` region. Its public API is listed in the README and D22. Each backing store is sized to CSS pixels × `devicePixelRatio`. The facade:

- translates input into reducer inputs: drag → `panBy`, shift+drag → `selectRange`, wheel → `zoomAt` (or horizontal `panBy`), double-click → `fit`, and keys (arrows, `+`/`-`, Home, End, Esc);
- keeps a dirty flag per layer and draws on one `requestAnimationFrame`. Data, viewport, size and option changes dirty both layers; pointer moves dirty only the overlay. There is no continuous loop;
- registers every listener, observer, frame and timer through one `ResourceTracker`. `destroy()` disposes it, and `getResourceCounts()` proves that all counts are zero.

Browser globals are injected through `environment`, defaulting to `globalThis` at call time. That is what lets the lifecycle tests run in Node with a hand-written fake DOM, with no jsdom.

See also [UPDATE_RULES.md](UPDATE_RULES.md), [PORTING.md](PORTING.md) and [DATA_HYGIENE.md](DATA_HYGIENE.md).

## Server (`apps/server`)

The server is `node:http` plus `ws`, run directly from TypeScript.

| Route | Purpose |
|---|---|
| `GET /api/health` | Status, data mode, uptime, client count, upstream state |
| `GET /api/config` | Data mode, allowed history intervals, symbol list. Never the key. |
| `GET /api/history?symbol&interval&limit` | Twelve Data `/time_series` (UTC, ascending, cached for 30 s to save credits) or synthetic bars |
| `WS /ws` | Relay. Client sends: `subscribe`, `unsubscribe`, `ping`. Server sends: `hello`, `subscribed`, `tick`, `pong`, `error` |
| `/*` | The built harness, with a path-traversal guard and a CSP |

- **One upstream connection.** The relay holds a single Twelve Data socket and ref-counts symbols across clients.
- **Upstream upkeep.** It sends the 10-second heartbeat, reconnects with backoff, and re-subscribes after a reconnect.
- **Normalisation.** It converts `day_volume` deltas (D5). Ticks are sent **without an id**. Instead, each minute-truncated provider stamp is refined with the arrival time, clamped into that stamp's interval, so the content key dedupes safely (D2).
- **Origin check.** Browser WebSockets are accepted from the same origin or from `ALLOWED_ORIGINS`.
- **Secrets.** The API key is redacted from all log output.

## Testing strategy

| Suite | Runs in | What it proves |
|---|---|---|
| `chart-core/test/core` | Node | Every update rule (R1–R11, U1–U10) as table-driven tests, the interaction reducer, the scene builder (plain primitives, O(visible)), a property test (order independence), a seeded fuzz test (invariants), and every math helper |
| `chart-core/test/render` | Node + recording context | Draw calls, visible-only work, the pending outline, gaps, the watermark, crosshair snapping, and balanced save/restore |
| `chart-core/test/dom` | Node + fake DOM | Hover redraws only the overlay; keyboard and selection; the ResourceTracker reaching zero; no data on DOM nodes; listener, observer and frame cleanup; idempotent destroy; throw-after-destroy; recreate; follow and anchor viewport; auto-fit |
| `chart-core/test/dom/leak.test.ts` | Node with `gc` | 1000 create/destroy cycles are all collected, and a control test proves detection works |
| `server/test` | Node | Config, Twelve Data parsing, volume deltas, origin policy, path traversal, log redaction, and end-to-end HTTP + WS on an ephemeral port |
| `scripts/e2e-smoke.mjs` | Real Chrome (CDP) | Pixels actually painted, hover redraws only the overlay, 50× recreate leaves one chart, dedupe and late self-test, timeframe and symbol switches, no console errors |
