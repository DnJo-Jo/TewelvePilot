# DECISIONS

Every behaviour of TwelvePilot is decided here. Each entry has five parts:

- **Decision:** the rule as implemented.
- **Alternatives considered:** only alternatives that were actually considered or tried. "None recorded" means none was weighed; no alternatives were invented after the fact.
- **Why chosen.**
- **Evidence:** a test, a benchmark, a research row ([docs/RESEARCH.md](docs/RESEARCH.md), [docs/FEATURE_MATRIX.md](docs/FEATURE_MATRIX.md)), or a dated live observation.
- **Status:**
  - **default**: picked as the simplest reliable rule and not yet re-examined.
  - **confirmed**: re-checked after it was set against an independent source (live data, a real browser, a clean consumer project, or research) and kept unchanged.
  - **changed-after-research**: changed because of evidence gathered after the default was set.

  D10 changed on the project owner's direction, not because of research, and is labelled that way.

The project owner has not yet reviewed these choices.

**Conventions used everywhere:**
- **Time** is UTC epoch **milliseconds**, internally and on the wire. The relay converts Twelve Data's coarse timestamps once and refines them (D2).
- **Buckets** are half-open `[start, start + timeframe)`, aligned to the UTC epoch, with a timeframe as a fixed duration in ms.
- **Tests** live in `packages/chart-core/test/core/series.test.ts` (rules R1–R11) unless another file is named.

---

## D1. Bucket alignment and boundaries (R1)
- **Decision:**
  - `bucketStart = floor(time / tf) * tf`.
  - A tick exactly on a boundary belongs to the **new** bucket.
  - Daily buckets start at UTC midnight. Weekly buckets align to the epoch (a Thursday), not to Monday.
- **Alternatives considered:**
  1. Exchange-session alignment: not supported, and listed as non-goal 6 in FEATURE_MATRIX.
  2. Using the provider's own 1h bars: rejected because US-equity 1h bars start at :30 and don't fit the UTC grid. The harness fetches aligned 30-minute bars and aggregates them (`aggregateHistory`).
- **Why chosen:** it is deterministic and timezone-free, and identical in Node and the browser.
- **Evidence:** R1 tests in `series.test.ts`; `aggregateHistory` tests in `modules.test.ts`.
- **Status:** default.

## D2. Event identity and deduplication (R5)
- **Decision:**
  - `Tick.id` is **optional**. Identity is the `id` when the provider supplies one, and otherwise the content key `symbol|time:price:volume` (the symbol was added on the owner's change request, so one series fed by several symbols cannot cross-dedupe).
  - Seen identities are kept in a bounded FIFO window (`dedupeWindow`, default 4096; 0 disables it). A repeat inside it is `'duplicate'`. Only accepted ticks are remembered.
  - Twelve Data supplies no id, so the relay sends none. Instead it **refines the timestamp**: `time = clamp(arrival, stamp, stamp + resolution − 1)`, where resolution is 60 s for minute-aligned stamps and 1 s otherwise. A tick therefore never leaves the bucket its provider stamp names.
- **Alternatives considered:**
  1. **Content key on raw provider stamps (tried, rejected).** With minute-truncated stamps, the sequence 100 → 101 → 100 inside one minute drops the final 100 as a "duplicate" and leaves the close at 101, a silent OHLC corruption.
  2. **Relay-assigned ids `<bootId>:<seq>` (implemented first, rejected).** Every upstream message got a fresh id, so upstream re-sends could never be caught and dedupe protected nothing on the real feed. Relay ids were originally chosen to avoid merging genuinely identical trades in the same second.
- **Why chosen:** the content key works for any provider. The refinement removes the coarse-stamp collision without moving a tick to another bucket.
- **Evidence:**
  - *Live capture, 2026-12-13, BTC/USD:*
    - The raw stream had 71 events in 75 s with only 2 distinct timestamps, both on exact minutes.
    - 23 of the 71 events (32 %) repeated an earlier `(timestamp, price)` pair.
    - After the change, a 150 s run through the relay gave 134 ticks with 0 duplicates and 0 late, and the minute closes equalled the REST `/time_series` close in that run.
    - **Correction (10-minute recording, 2026-12-13):** the tick-built close equalled the REST close in only **6 / 10** BTC/USD minutes, though the tick ranges always lay inside the REST bars. The stream is a sample, so history must stay authoritative (D8), and corrected candles are flagged revised ([docs/LIVE_VERIFICATION.md](docs/LIVE_VERIFICATION.md) item 8).
  - *Tests:*
    - `series.test.ts` "content-key fallback is unsafe on coarse timestamps: A-B-A…" and the R5 cases.
    - `apps/server/test/units.test.ts` "minute-truncated stamps are refined…" and "real captured price event…".
    - `integration.test.ts` "…no synthetic ids, time-ordered".
  - *Accepted trade-off:* `tickCount` counts returns to an earlier price, because they are real price updates.
  - *Accepted trade-off (owner change request):* two genuinely identical trades (same symbol, refined time, price and volume) inside the window are merged into one. With the timestamp refinement this needs two identical trades in the same millisecond. It is counted in `duplicates`, never silent.
  - `update-rules.test.ts` U5 "idempotent with or without id; content key includes the symbol".
- **Status:** changed-after-research (live-feed probe); symbol added on owner change request.

## D3. Validation (R6)
- **Decision:**
  - Rejected as `'invalid'`: a non-object, a non-finite `time` or `price`, and a non-finite or negative `volume`.
  - Zero and negative prices are allowed.
  - Nothing throws.
- **Alternatives considered:**
  1. Rejecting non-positive prices: rejected because spreads and some futures go negative.
  2. Throwing on bad input: rejected because every input must be counted for the invariant `received = accepted + duplicates + late + invalid` (D12).
- **Why chosen:** a bad feed message must never crash the chart, and it must stay visible in the counters.
- **Evidence:** the R6 validation table in `series.test.ts`; the fuzz invariant.
- **Status:** default.

## D4. Open and close by event time, not arrival (R3)
- **Decision:**
  - Within a bucket, `open` is the price of the earliest-timestamped tick and `close` the price of the latest.
  - With equal times, the earlier arrival keeps the open and the later arrival sets the close.
  - `high` and `low` take every accepted tick.
- **Alternatives considered:** open and close by arrival order: rejected because the candle would then depend on network ordering.
- **Why chosen:** for distinct timestamps the result doesn't depend on arrival order.
- **Evidence:** the R3 tests; a property test of shuffled input across 50 seeds in `series.test.ts`.
- **Status:** default.

## D5. Tick volume semantics (R4)
- **Decision:**
  - `Tick.volume` is the quantity of **this event** (a delta).
  - `Candle.volume` is the sum of the deltas, or `undefined` if no tick carried one. Unknown volume is never 0.
  - The relay turns Twelve Data's cumulative `day_volume` into deltas. The first event, a decrease and a missing value give **no volume**.
  - The baseline resets on a **UTC day rollover** (detected from event time) and on every upstream **reconnect** (`VolumeDeltaTracker.reset()` on socket open), so the first tick after either gives no volume, never a huge fake delta.
- **Alternatives considered:**
  1. Cumulative volume on ticks: rejected because it is ambiguous across session resets.
  2. Showing unknown volume as 0: rejected because it is misleading.
  3. Guessing a delta after a decrease: rejected, so no number is invented.
- **Why chosen:** volume must never be shown with more confidence than the data supports.
- **Evidence:**
  - `apps/server/test/units.test.ts` "cumulative day_volume → per-event deltas…", plus the owner-requested tests for day rollover, negative deltas and the first tick after a reconnect ([docs/UPDATE_RULES.md](docs/UPDATE_RULES.md) V1–V4).
  - *Assumption, unverified live:* Twelve Data's `day_volume` resets at UTC midnight. For an exchange-local session reset the rollover check is too early or too late; the decrease rule still prevents a negative delta.
  - e2e "forex candle shows no volume (undefined, not 0)".
  - *Live, 2026-12-13:* BTC/USD and EUR/USD carry no `day_volume`, and their REST bars have no volume. AAPL's streamed `day_volume` is **unverified** because the market was closed.
- **Status:** confirmed (the live probe exercised the no-volume path; the AAPL delta path is still unverified live).

## D6. Candle confirmation (R7)
- **Decision:**
  - A watermark records the highest event time observed: ticks, the start of the last backfill bar, and `advanceTime(now)`.
  - A bucket is **confirmed** when `start + timeframe + lateToleranceMs <= watermark`. Confirmed candles are final and always form a prefix.
  - The core never reads a clock. The host calls `advanceTime()` with a server-aligned clock.
- **Alternatives considered:** `lateToleranceMs = 0` in the harness: rejected because network delay and coarse upstream stamps would turn on-time ticks into "late". The harness uses 2000 ms, and the core default stays 0.
- **Why chosen:** it is deterministic and testable without timers, and it gives a clear point at which a candle stops changing.
- **Evidence:** the R7 tests; the live run (0 late in 134 ticks with 2000 ms, D2).
- **Status:** default.

## D7. Late ticks and earlier-bucket revisions (R8, U3, U6)
- **Decision:**
  - A tick for an earlier bucket **revises** it (or inserts it in order) and emits `revise` or `insert`.
  - If that bucket was already **confirmed**, the candle is flagged `revised`, its `revisions` count goes up and the `corrections` counter goes up. A late tick that changes nothing does not flag it.
  - A never-seen bucket that has already closed is inserted as confirmed and revised.
  - Dropped as `'late'` (counted) instead: buckets older than the retention horizon (D12); buckets that ended more than `revisionWindowMs` before the watermark (default Infinity, harness 5 min); and confirmed buckets that came from history, which is authoritative (D8).
- **Alternatives considered:** dropping every tick for a confirmed bucket as `'late'`. This was the previous rule (implemented and tested). It was replaced on the owner's spec ("earlier existing bucket: revise it, mark it revised"), because silently ignoring a real late trade hides a correction the user should see.
- **Why chosen:** confirmed now means "closed on time", and `revised` honestly marks that the candle changed afterwards. That is the integrity state the D17 differentiator draws. The revision window keeps very old ticks from rewriting history.
- **Evidence:** [docs/UPDATE_RULES.md](docs/UPDATE_RULES.md) U3, U3b, U6, U6b, U6c; `series.test.ts` R8; the U9 property test (40 seeds: only buckets that received ticks after confirmation are flagged).
- **Status:** changed on the **project owner's spec**, not because of research.

## D8. Backfill merging (R10)
- **Decision:** `mergeHistory(bars)`:
  - Rejects and counts invalid or misaligned bars. When bar times repeat, the last one wins.
  - A confirmed bucket that exists live is **replaced** by history, with `tickCount` kept.
  - For the open bucket:
    - `open` comes from history and `high`/`low` are combined.
    - `close` comes from live data if any live tick exists.
    - `volume = max(history, live)`, and the origin becomes `merged`.
  - Buckets that appear only in history are inserted.
  - The watermark is raised to the start of the last history bar.
  - Only the **newest** history bar can still be forming. Every bar followed by a later bar is authoritative and replaces live values outright. This makes a merge **idempotent**: merging the same batch twice changes nothing.
  - `mergeHistory(bars, { reason })`: any reason other than `'initial'` (the harness uses `'reconnect'`) flags the touched candles `backfilled` and records a region in `getBackfills()` (at most 64 regions kept). History that changes a confirmed live-built candle marks it `revised`.
  - On reconnect the harness refetches only the bars needed since its last candle.
- **Alternatives considered:**
  1. Summing history and live volume in the open bucket: rejected because both are partial counts of the same bucket.
  2. Keeping live candles over history for confirmed buckets: rejected because history is authoritative and includes trades we missed.
- **Why chosen:** history wins wherever it is complete. Live data wins only where history can't know yet.
- **Evidence:**
  - The R10 tests; U7 and U8 in `update-rules.test.ts`. The U7 idempotency test found a real bug: the newest live bucket kept its live close and the next merge then replaced it. That bug led to the newest-bar rule above.
  - Twelve Data documents that intraday and EOD closes differ (RESEARCH "Live vs historical", verification `td-close-differ`).
  - *Known limitation:* a live tick stamped before the provider cut the bar can count twice in volume, because the provider gives no cut-off time.
- **Status:** default.

## D9. Timeframe switching and history replacement (R11)
- **Decision:**
  - `setTimeframe(tf)` replaces the history: it clears the candles, the watermark and the dedupe memory, keeps the cumulative counters, and emits `reset`.
  - With `{ resample: true }`, a whole-multiple target is aggregated as an interim view until the backfill arrives.
  - The harness drops stale history responses using a request token.
- **Alternatives considered:**
  1. Retaining raw ticks to rebuild any timeframe: rejected as a memory and retention trade-off.
  2. Deriving a finer timeframe from a coarser one: not possible, so it starts empty until the backfill arrives.
- **Why chosen:** one authoritative source per timeframe, with an instant interim view when it is mathematically valid.
- **Evidence:** the R11 tests; e2e "panel updates after timeframe switch".
- **Status:** default. FEATURE_MATRIX plans to preserve the viewed time range across a switch.

## D10. Gaps and x positioning (`buildTimeScale`, scene builder)
- **Decision:**
  - The x-axis uses **time slots**: one slot per bucket. Synthetic candles are never added.
  - Gaps of at most `maxGapSlots` missing buckets (**default 12**, changed from 5 on the owner's change request) stay as **empty slots**, so real outages are visible at true scale.
  - Longer gaps are **compressed** to `compressedGapSlots` (default 1) and drawn as a dashed break labelled with the hidden duration, e.g. `gap 3h 20m`.
  - Over an empty slot the crosshair returns `null`.
  - Both options can be set through `createChart({ timeScale })` and `setOptions`. The scale is cached on `series.version`.
  - **Exact coordinate mapping:** `timeToSlot`/`slotToTime` (core) and `timeToX`/`xToTime` (per frame) are exact inverses. They are linear at one slot per bucket across data and short gaps, and squeeze a long gap's whole duration into its compressed slots. `priceToY`/`yToPrice` are inverses too.
  - **Consistent candle width:** every candle in a frame has the same width (`0.7 × plot.width / viewport slots`). Pan never changes it. Once the user zooms, that bar width is kept across **resize** (more width shows more bars and the right edge stays) and data reloads. `fitContent()` / double-click forget it and fit the content again (reducer `preferredSlots`, D14).
  - **Timeframe switch keeps the visible TIME range** (owner spec §6). When following live, the span is kept and the view stays right-aligned on live. Otherwise the same from/to times are shown. Bars therefore widen or narrow by the timeframe ratio, which is unavoidable when the time range is fixed. This replaces the short-lived "keep the bar width across a timeframe switch" rule from the §5 change request; §6 is the more specific requirement. The selection is stored by time, so it survives the switch too.
- **Alternatives considered:**
  1. **Gapless (index) axis**: candle i at x = i, every gap collapsed. It was implemented first and rejected. It hides non-trading time and outages; bars on either side of a gap look adjacent; and spacing disagrees with the time labels. The research row "Logical index vs timestamp" (RESEARCH comparison table, **Verified**) shows this is the default in five of six tools. RESEARCH also verified that ECharts' candlestick examples use a category axis "so non-trading days take no space", and uPlot's docs say index mode loses calendar tick baselines. "Hiding non-trading time is a problem for our users" is our **Inference**, not a cited finding.
  2. **Evenly spaced, purely time-proportional axis** (every bucket a slot, no compression), as in uPlot's default and amCharts `DateAxis`. Rejected: a 1-minute stock chart would be mostly empty overnight and over weekends. Compression keeps the honesty of empty slots for short gaps without that cost.
  3. **Threshold 5** (the previous default). Changed to 12 on the owner's change request: 6–12 missing minutes are typical feed hiccups and stay visible at true scale.
  4. **Refitting to `initialBars` on every resize or timeframe switch** (the previous behaviour). Rejected on the owner's change request because candles jumped in width.
  5. **Keeping the bar width (slots) across a timeframe switch**: implemented for §5, then replaced by keeping the time range for §6 (see the decision above).
- **Why chosen:** it shows missing time honestly, and long closures stay readable. The mapping stays exact, so hover, selection and labels agree.
- **Evidence:**
  - `timescale.test.ts`; `coordinates.test.ts`: threshold 12/13 boundary, the "gap 3h 20m" label, time/slot/x and price/y round trips across empty slots, compressed gaps, beyond the data, and several zooms, pans and sizes; one candle width per frame.
  - `interaction.test.ts` (resize, pan, reset and fit widths) and `layers.test.ts` "consistent candle width": ResizeObserver; "timeframe switch keeps the visible TIME range" (exact from/to after 1m → 5m while scrolled back); "…while live keeps the time SPAN and stays on the live edge".
  - `renderer.test.ts` gap tests; `chart.test.ts` "time-slot view…".
  - Research found related gap-threshold prior art (Highcharts `gapSize`, amCharts `autoGapCount`, TradingView `inactivity_gaps`), so **no novelty is claimed**.
- **Status:** changed on the **project owner's direction** (time slots, then threshold 12 and stable widths). The research checked afterwards is consistent with it.

## D11. Range analytics (`computeRangeStats`, `test/core/analytics.test.ts`, `test/core/modules.test.ts`)
- **Decision:** `computeRangeStats(candles, from, to)` is pure. It runs over candles `[from..to]` (inclusive, clamped); the chart exposes it as `getRangeStats({from, to})` (by time), `getVisibleStats()` and the selection. Definitions:
  - **Return %** = (last close − first open) / first open × 100, or `undefined` when open is 0.
  - **High / low** are wick extremes, with the open time of the **first** candle that reached them.
  - **Max drawdown** is the largest peak-to-trough decline of **closes** in the range, as a fraction of the peak close: max over j of (max_{i≤j} close_i − close_j) / max_{i≤j} close_i. The peak and trough times are reported. It is 0 when closes never fall, and undefined for a single candle. Wicks are not used, so one spike cannot dominate.
  - **Realized volatility** is the sample standard deviation (n − 1) of ln(close_i / close_{i−1}) between **adjacent** buckets, **per bar, not annualized**. A return across a gap spans several bars and is skipped (`returnsSkippedForGaps`). It is undefined with fewer than 2 returns.
  - **Gaps inside the range**: the count and the missing bars, from `gapBefore`. A gap before the first candle is outside the range.
  - Volume is summed only over candles that have it, with `volumeCoverage` reported. Unknown volume is never 0.
  - `vwap ≈ Σ(typical × volume) / Σ volume`, labelled `VWAP≈`.
  - Integrity counts in the range: forming, revised and backfilled.
  - The selection is stored by time, so the figures update as data arrives, while panning, and across a timeframe switch (`selectionChange` fires after data changes).
- **Alternatives considered:**
  1. An exact VWAP. Rejected: it needs per-trade data, which bars don't carry, so the approximation is labelled instead.
  2. **Annualized volatility** (× √(bars per year)). Rejected: it needs a trading calendar (24/7 crypto vs exchange hours, holidays) the chart does not know, and a wrong assumption would be silently wrong. The spec allowed "state the assumption or omit it"; we omit it.
  3. **Drawdown on wicks (high → low).** Rejected: the spec asks for closes, and one bad print would set it.
  4. **Including returns across gaps.** Rejected: one return spanning a 3-hour halt would dominate a per-bar figure.
- **Why chosen:** every figure has a precise, testable definition and states its own limits (coverage, approximation, unconfirmed data, gaps).
- **Evidence:** `analytics.test.ts`:
  - hand-computed drawdown (120 → 80 = 33.33 %, ignoring lower wicks);
  - volatility equal to a reference computation to within 1e-15;
  - gaps and skipped returns;
  - unknown and partial volume;
  - single candle and two candles.

  Also `modules.test.ts`; `api.test.ts` `getRangeStats`; the e2e drag-select check in Chrome.

  **Prior art** (RESEARCH "(B)", verified 2026-12-13):
  - TradingView's range tool shows price range, % change, bars, time and volume.
  - TradingView has a rolling Historical Volatility *indicator* and a drawdown-from-ATH metric.
  - None of the six tools studied offers this set *for a selected range* as a built-in; that is "not found in the sources checked".
- **Status:** default (extended on the owner's spec §6).

## D12. Retention and dropped-event counters (R9)
- **Decision:**
  - `maxCandles` (default 10 000) evicts from the oldest end, with a count and an `evict` event.
  - Eviction raises a **retention horizon**. Ticks and history bars older than it are dropped as `late` or rejected, and never recreated.
  - Counters cover received, accepted, duplicates, late, invalid, revisions, evicted, historyApplied, historyRejected and resets.
  - The invariant `received = accepted + duplicates + late + invalid` must hold.
  - The relay drops ticks for clients whose send buffer exceeds 1 MiB (`droppedForBackpressure`).
- **Alternatives considered:** none recorded.
- **Why chosen:** memory stays bounded, and every dropped event is counted, never lost silently.
- **Evidence:** the R9 tests; U6; the seeded fuzz invariant.
- **Status:** default. The horizon replaced an earlier behaviour where an evicted bucket could be recreated by a late tick and then evicted again.

## D13. `destroy()` lifecycle guarantees (`test/dom/chart.test.ts`, `test/dom/leak.test.ts`)
- **Decision:**
  - `destroy()` is idempotent.
  - It removes the wrapper (both canvases), every listener, the ResizeObserver and the pending frame, and unsubscribes from the series.
  - Every listener, observer, timer and animation frame is registered through **one `ResourceTracker`** (`src/dom/tracker.ts`). `destroy()` disposes it, and `getResourceCounts()` (callable after destroy) returns all zeros as proof. After disposal, registration is refused and late frame or timer callbacks are ignored.
  - **Owner change request:** `destroy()` itself **never throws**. A host object that throws during cleanup (e.g. a broken `removeEventListener`) is reported through `reportError` and cleanup continues; the DOM is always removed.
  - Afterwards every other method throws `ChartDestroyedError`, whose message names the method ("update() cannot be called after destroy()"). The exceptions are `destroyed` and `getResourceCounts()`, which exist to inspect a destroyed chart.
  - A series the caller passed in is not destroyed. A series the chart created itself is cleared.
  - The ResizeObserver callback holds only a holder object that destroy clears.
- **Alternatives considered:**
  1. Destroying the series together with the chart: rejected because the caller owns the series.
  2. jsdom for lifecycle tests: rejected in favour of a hand-written fake DOM. That fake can deliberately *retain* observers, which is how the leak hardening was found and tested.
- **Why chosen:** recreating charts on one series must leak nothing, even in a host that keeps disconnected observers.
- **Evidence:**
  - `chart.test.ts` destroy tests.
  - `leak.test.ts`: 1000 cycles collected under GC, plus a control test.
  - `layers.test.ts` ResourceTracker tests; `api.test.ts` "destroy() is idempotent and never throws…" and "…even if a host listener removal throws".
  - e2e "50× destroy/recreate leaves exactly one chart (two canvases)".
  - The clean-consumer browser check (D15).
- **Status:** confirmed (a real browser and a clean consumer project, 2026-12-13).

## D14. Viewport behaviour (DOM facade)
- **Decision:**
  - Until the user pans or zooms, every data change refits the latest `initialBars` (default 150).
  - After user interaction, the view follows new candles if the newest is in view. Otherwise it stays anchored on the left-edge candle's time.
  - `fitContent()`, a double-click, `setSeries()` and a reset re-enable auto-fit.
  - The bar width the user chose by zooming (or kept through a resize) is preserved by later refits, including a reset or timeframe switch. Only `fitContent()` or a double-click returns to fitting `initialBars` (D10).
  - The viewport is measured in slots (D10).
  - This policy now lives in the pure **interaction reducer** (`src/core/interaction.ts`), driven by abstract inputs (`panBy`, `panBars`, `zoomAt`, `pointerAt`, `selectRange`, `fit`, `jumpToLive`, `sync`). The DOM facade only translates events into them.
  - Keyboard: arrows pan 10 % of the view, `+`/`-` zoom around the centre, Home/End go to the start or to live, <kbd>S</kbd> toggles select mode, Esc clears the selection. Each move is announced in an `aria-live` region ("Showing 03:21 to 05:54, 154 bars, return +1.56%. Not live.").
  - Mouse: drag pans, wheel zooms at the cursor, Shift+drag (or select mode) selects.
  - **Touch** (Pointer Events, `touch-action: none`): one finger pans with no crosshair; two fingers pinch-zoom around their midpoint and pan; a **long-press** (450 ms, 8 px slop) shows the crosshair, and dragging after it selects a range. Lifting the finger hides the crosshair.
  - A **jump-to-live** button appears when the newest candle is out of view (`liveChange` event).
  - `setPointerCapture` failures (an inactive pointer raises NotFoundError) are non-fatal. The real-browser e2e found this bug.
- **Alternatives considered:** fitting once on the first render and then only following: tried and rejected. In a real browser, a live tick that arrived before the backfill left the view stuck at about 5 bars.
- **Why chosen:** the backfill must be shown in full whatever order the data arrives in, and user navigation must never be overridden.
- **Evidence:** `interaction.test.ts` (reducer in isolation); `layers.test.ts` keyboard and selection; `api.test.ts` pinch, touch pan, long-press crosshair and selection, select mode, jump-to-live, aria-live, and the pointer-capture regression; e2e in Chrome (drag-select, jump-to-live, aria-live text); `chart.test.ts` "live tick before backfill: the view still fits the backfill…" (regression test) and "after the user zooms, auto-fit stops; fitContent() re-enables it".
- **Status:** changed-after-research (real-browser test).

## D15. Packaging and runtime
- **Decision:**
  - The main entry has **zero DOM access**. `./dom` adds `createChart`, which reads globals only when called.
  - Outputs: ESM `dist/index.js` and `dist/dom.js`, the IIFE `dist/twelvepilot-chart.min.js` (global `TwelvePilotChart`), and `.d.ts` files with `.js` specifiers.
  - The server and tests run as TypeScript through Node type stripping (`erasableSyntaxOnly`). Node is **pinned to 24.x** (`engines`, `.nvmrc`), which Railway and the Linux check both use.
  - Runtime dependencies: `ws` only.
- **Alternatives considered:**
  1. TypeScript 7.0, which npm installed by default: rejected because it is a brand-new major release (the native compiler). Pinned `~6.0.3` for predictable declaration output.
  2. `.d.ts` files that keep `.ts` import specifiers (first build): rejected because consumers can't resolve them. A post-build rewrite to `.js` replaced them.
  3. A build step for the server: rejected because type stripping runs it directly.
  4. Playwright or Puppeteer for the e2e test: not used. Chrome is driven over CDP with `ws`, which is already a dependency.
- **Why chosen:** it is the smallest toolchain that gives ESM, a single-file bundle and real declarations.
- **Evidence:**
  - `node-safety.test.ts`.
  - *Clean-consumer check, 2026-12-13:*
    - `npm pack` produced 67 files and no tests.
    - The `.d.ts` files typecheck under NodeNext and Bundler with `skipLibCheck: false`, and `@ts-expect-error` guards hold.
    - The main entry runs in plain Node.
    - The IIFE and ESM bundles paint in headless Chrome.
- **Status:** confirmed (clean consumer project).

## D16. Price precision inference (`inferPrecision`, `test/core/modules.test.ts`)
- **Decision:**
  - `precision: 'auto'` uses the **mode** of the per-value decimal count (ties go to more decimals), clamped to [2, 8].
  - Decimal counting tolerates float noise up to 1 % of one unit in the last place.
- **Alternatives considered:** the maximum decimal count: tried and rejected. A single noisy value such as `339.042206` pushed AAPL to 6 decimals.
- **Why chosen:** real feeds carry float noise, so displayed precision has to follow the typical value, not the worst one.
- **Evidence:** real Twelve Data REST values (`338.92001`, `339.042206`). The tests use real values: AAPL → 2, EUR/USD → 5, BTC/USD → 2.
- **Status:** changed-after-research (live data).

## D17. Feature scope and the two differentiators ([docs/FEATURE_MATRIX.md](docs/FEATURE_MATRIX.md))
- **Decision:**
  - Build two capabilities that were not found built in in the tools checked:
    1. **Integrity layer**: provisional, confirmed, revised, gap and backfill drawn per candle, plus a feed-freshness badge and a bar-close countdown.
    2. **Selected-range analytics**: return, high/low with timestamps, max drawdown and realized volatility, plus integrity counts.
  - Everything else follows the matrix's build, defer and reject decisions and the Non-goals list.
- **Alternatives considered:**
  1. Breadth parity: drawings and 40+ indicators. Rejected: out of scope for the roughly 7-hour budget, and low value next to correctness.
  2. A navigator as the headline feature: deferred, because it is built into Highcharts, amCharts and ECharts.
  3. Zoom-level OHLC aggregation as a differentiator: deferred, because prior art exists in Highcharts, amCharts and LWC, and aggregated candles would blur integrity states.
  4. A ghost higher-timeframe candle: deferred because it wasn't researched.
- **Why chosen:**
  - Both differentiators reuse state the core already tracks.
  - Both are testable in the pure core.
  - Both answer friction backed by primary sources: feed revisions, and intraday vs EOD differences.
  - Novelty is claimed only as "not found in the sources checked".
- **Evidence:** RESEARCH "(A)" and "(B)" with the verification log (42/42 automated checks, 2 corrections); the FEATURE_MATRIX rows.
- **Status:** default. **Both differentiators are implemented and visible in the UI** (D11, D21). Not done: a feed-*freshness* indicator (time since the last tick) beyond the connection badge, and the stretch goal (ghost higher-timeframe candle). From the "cheap wins", range buttons (harness) and keyboard navigation with aria-live are built. The navigator strip and zoom-level aggregation are **not built**.

## D18. Columnar candle store (`src/core/store.ts`, U10)
- **Decision:** candles live in one typed array per field (`Float64Array` for times and prices, `Uint8Array` for origin and flags), using `NaN` for unknown volume and tick times. Rows occupy `[head, head+len)`: front eviction only moves `head`, inserts shift the tail, and growth doubles and compacts. `CandleSeries` keeps frozen snapshot objects in sync row by row for the public API, and `columns()` returns zero-copy views.
- **Alternatives considered:** an array of mutable candle objects. That was the previous implementation; it was replaced on the owner's spec ("series store (typed arrays/columnar)").
- **Why chosen:** predictable memory per candle, O(1) eviction, and a layout a port maps directly (`Float64List`, [docs/PORTING.md](docs/PORTING.md)).
- **Evidence:** U10 "columns() mirrors the snapshots…" and "store insert, front removal, compaction and growth…"; the whole R and U suites run on it. No benchmark of memory or speed against the old store has been run (**unverified**).
- **Status:** changed on the **project owner's spec**.

## D19. Scene builder and two render layers (`src/core/scene.ts`, `src/render-canvas`, `src/dom/chart.ts`)
- **Decision:**
  - Core builds the frame as a list of plain primitives (`rect`, `strokeRect`, `lines`, `text`, `label`, `clip`, `unclip`) with resolved colours and device-pixel-snapped coordinates. render-canvas only executes them.
  - Two canvases: a **data** layer (grid, axes, gaps, volume, candles, last price) and a transparent **overlay** (crosshair, labels, legend, selection band and stats). Each has a dirty flag, and both draw on the next animation frame. There is no continuous loop.
  - A pointer move dirties only the overlay, which reuses the data frame's geometry and touches only the hovered or selected candles.
  - The price axis has a **fixed** width (default 68 px, `priceAxisWidth` option), so labels never shift the plot.
  - Price ticks are strictly **1-2-5 × 10^k** (owner spec §6). The earlier 2.5 step was removed. The scale auto-fits to the visible candles' wicks plus 8 % padding.
  - Line primitives may carry a CSS-px `width`. The close line in `seriesType: 'line'` uses 1.5 px, so it stays visible on any DPR.
  - `renderScene(ctx, scene)` remains as a one-canvas composition for Node probes and simple hosts.
- **Alternatives considered:** the previous single `renderScene` that drew straight to one canvas, so every hover redrew every candle. It was replaced on the owner's spec.
- **Why chosen:** hover cost stops depending on how many candles are visible; the scene is testable without a canvas; and a port reimplements only the ~100-line executor.
- **Evidence:** `scene.test.ts` (JSON round trip, O(visible), overlay is the same size for 1k and 20k candles, fixed axis, balanced clips); `layers.test.ts` "hover redraws only the overlay"; e2e in real Chrome, 2026-12-13: 30 hover moves drew the overlay 30 times and the data layer once (one live tick arrived).
- **Status:** changed on the **project owner's spec**; confirmed in a real browser.

## D20. Close on equal timestamps (U1, U4)
- **Decision:** `close` follows a tick when `time >= lastTickTime`, so on a tie the later arrival wins.
- **Alternatives considered:** the spec's literal "only if newer" (`>`).
- **Why chosen:** Twelve Data stamps events to the second or the minute (D2: 71 live events with only 2 distinct raw stamps). With a strict rule, the close would freeze at the first price of each stamp. Exact replays are already caught by dedupe. The cost is documented in [docs/UPDATE_RULES.md](docs/UPDATE_RULES.md).
- **Evidence:** U1 and U4 tests; the D2 live capture.
- **Status:** **deviation from the owner's spec**, kept deliberately, pending the owner's review.

## D21. Integrity layer rendering (WOW 1; `src/core/integrity.ts`, `src/core/scene.ts`)
- **Decision:**
  - Each state is drawn so it can be told apart from the others at any zoom:
    - **forming**: a gold outline;
    - **confirmed**: plain;
    - **revised**: a purple outline plus a dot above the high, so it still shows when bodies collapse to wicks and in line mode;
    - **short gap**: a small tick on the bottom edge of the empty slots;
    - **long gap**: a dashed break labelled `gap 3h 20m`;
    - **backfilled after a reconnect**: a faint band behind the run of candles.
  - A compact legend under the OHLC line names the four marks.
  - `setOptions({ integrity: false })` hides the marks, the legend and the explanations; the harness has a toggle.
  - Hovering a candle shows `explainCandle()`:
    - its state and **why** ("Revised ×2: changed after it was confirmed (late tick or corrected history)");
    - whether it was backfilled;
    - the gap before it, "nothing invented";
    - unknown volume, "not zero".
    Hovering an empty slot says "No data for this bucket (gap), nothing invented."
  - `getIntegrityReport()` returns the counts:
    - duplicates dropped, late ticks, **retention drops** (a new counter, a subset of late), invalid ticks and corrections;
    - forming, confirmed and revised candles;
    - gaps and missing bars, backfills and backfilled candles;
    - evicted candles;
    - plus `balanced` (received = accepted + duplicates + late + invalid).
  - The harness shows the report as a panel.
- **Alternatives considered:** colouring revised candles differently (changing the up/down fill). Rejected: it would hide direction, the most important reading of a candle. Outlines and dots add information without removing any.
- **Why chosen:** the states come from rules the core already enforces (D6–D8, D10, D12). Drawing them makes the feed's corrections visible instead of silent.
- **Evidence:** `analytics.test.ts`:
  - "report counts every drop, revision, gap and backfill and stays balanced";
  - the explanation tests;
  - "revised marker, backfill band, short-gap tick and the legend are drawn";
  - "integrity: false hides…".

  Also `api.test.ts` `getIntegrityReport`; the e2e check "integrity report is balanced" in Chrome. Prior art: RESEARCH "(A)" found no built-in per-candle integrity state in the six tools ("not found in sources checked").
- **Status:** default; built on the owner's spec §6.

## D22. Public API shape (owner spec §7; `src/dom/chart.ts`)
- **Decision:**
  - `createChart(container, options)` returns one object with:
    - `setHistory(candles, timeframe?, {reason?})`, `update(tick)` and `setTimeframe(tf)`;
    - `resize()`, `getVisibleRange()` and `setVisibleRange({from,to})` (UTC ms);
    - `on/off(event, fn)`, `getIntegrityReport()`, `getRangeStats({from,to})` and `destroy()`.
  - The chart **creates its own series** when none is passed. Passing a `CandleSeries` (the earlier API) still works, so one series can drive several charts.
  - Events: `crosshairMove`, `visibleRangeChange`, `selectionChange`, `timeframeChange`, `liveChange`. The older `onCrosshairMove`/`onViewportChange`/`onSelectionChange` remain as thin aliases.
  - Globals are taken from the **container's own document and window**, so a parent page or the iframe itself can create the chart. Injected `environment` still wins, which is how tests run in Node.
  - Shipped as an ES module, a single-file IIFE (`window.TwelvePilotChart`) and `.d.ts` files. The README has vanilla JS and TypeScript quick starts, and [apps/harness/public/embed.html](apps/harness/public/embed.html) is a plain-JS page that the e2e loads **inside an iframe**.
- **Alternatives considered:** keeping the series-only API (the host calls `series.addTick`). Kept as an option, but not the main path, because the spec asks for `update` and `setHistory` on the chart and a host shouldn't need two objects.
- **Why chosen:** the API works without framework lock-in. Every method is plain data in and out.
- **Evidence:** `api.test.ts`:
  - setHistory/update/report/rangeStats;
  - the visible-range round trip;
  - on/off;
  - destroy semantics;
  - ownerDocument (iframe).

  Also the e2e check "iframe embed with the single-file bundle paints" in Chrome, 2026-12-13. The server's CSP now allows `frame-ancestors 'self'` (it was `'none'`), so same-origin embedding works; other origins are still refused.
- **Status:** default; built on the owner's spec §7.

## D23. Bar-close countdown and the "no continuous loop" rule
- **Decision:** the countdown under the last-price label is drawn in the **overlay**. While the newest candle is forming, one tracked `setTimeout` aligned to the next second dirties only the overlay. It stops as soon as the candle is confirmed. The clock is `options.clock` (the harness passes its server-aligned clock); core receives `now` as data.
- **Alternatives considered:** a `setInterval`, or redrawing the data layer each second. Rejected: the interval would run forever, and the redraw would repaint every candle once a second.
- **Why chosen:** the chart is idle when nothing changes, apart from one overlay frame per second while a bar is open.
- **Evidence:** `api.test.ts` "countdown: a 1 Hz overlay refresh runs through the tracker only while a candle is forming" (data layer untouched; the timer stops after confirmation); `analytics.test.ts` countdown label.
- **Status:** default.

## D24. Provider adapter (owner spec §9; `apps/server/src/sources.ts`, `upstream.ts`, `replay.ts`)
- **Decision:**
  - The server uses one `MarketDataProvider` interface for stream, history, status, labels and available symbols. The relay and the HTTP layer depend only on it.
  - Twelve Data, replay and simulation implement it. See [docs/PROVIDERS.md](docs/PROVIDERS.md).
  - The REST cache moved from the HTTP layer into the Twelve Data provider: a 30 s TTL intraday, 10 min daily, and in-flight coalescing. Only a metered vendor needs it.
  - `TWELVE_DATA_WS_URL` and `TWELVE_DATA_REST_URL` point the adapter at a feed that speaks the same protocol. They are validated, and a URL that contains the key is refused.
  - Reconnects use exponential backoff with **equal jitter**, `min(30 s, 1 s·2^n)·[0.5, 1]`. The old delay was plain exponential with no jitter.
  - A **heartbeat watchdog** treats 3 silent heartbeat periods as a dead socket.
  - Upstream status changes are broadcast to browsers. The harness shows "UPSTREAM DISCONNECTED/CONNECTING" on the chart badge.
- **Alternatives considered:**
  1. Keep the vendor-specific branches in the HTTP layer (`if simulation … else fetchTimeSeries`), the previous code. Rejected: a second vendor would add a third branch to every route.
  2. Full jitter (`random(0, cap)`). Rejected: it can reconnect immediately after a server-side kick, which can hammer a recovering upstream.
- **Why chosen:** the spec says the hackathon feed may differ from the public API. With this design, swapping it is a class plus one config line, and the browser protocol does not change.
- **Evidence:** `apps/server/test/providers.test.ts`:
  - backoff bounds;
  - against a local fake of the Twelve Data protocol: the subscribe action and its parameters, the heartbeat, a dropped socket followed by a **re-subscribe of every symbol** on the new connection, the status sequence, and the watchdog on a silent socket;
  - REST caching and coalescing (one call for concurrent and repeated requests, expiry after 30 s, base path kept).
  Against the real service, see D25. A hackathon-specific endpoint was not available to test (**unverified**).
- **Status:** default; built on the owner's spec §9.

## D25. Verification against the real Twelve Data service, and replay mode
- **Decision:**
  - `scripts/record-twelvedata.mjs` records REAL messages using the key in `.env`. The key is never printed or written, and every fixture is checked for it before saving.
  - It records REST `/time_series` (BTC/USD 1min and 1day, ETH/USD 1min) and the WebSocket for BTC/USD, ETH/USD, EUR/USD and AAPL. It then runs our parsers over every message and reports mismatches.
  - The fixtures are committed and drive tests: every recorded price event and REST body must parse exactly.
  - `DATA_MODE=replay` replays the recording through the same parser for when markets are closed. It is labelled REPLAY everywhere, with the recording date, "time-shifted and looped".
- **Alternatives considered:**
  1. Hand-written sample messages only (the earlier unit tests). Kept, but they can't reveal fields or behaviours we didn't know about.
  2. Replay as client-side synthetic data. Rejected: section 8 asks for *recorded real ticks*, and replaying through the server's parser exercises the real path.
  3. Replay without a time shift. Rejected: the chart's confirmation watermark uses the clock, so old timestamps would be "late".
- **Why chosen:** it is the only way to compare the parsers with what the service actually sends. The fixtures make that comparison repeatable offline.
- **Evidence:** [docs/LIVE_VERIFICATION.md](docs/LIVE_VERIFICATION.md) (findings and mismatches); `providers.test.ts` fixture and replay tests; the e2e run in replay mode.
  - **Replay is the default data mode** when a recording is present, which it is in this repo. A fresh clone therefore shows real market data with no API key, instead of a synthetic random walk. Synthetic data remains the fallback and is always labelled SIMULATION on the badge and as a chart watermark, as the owner's spec §8 requires.
- **Status:** confirmed against the live service on 2026-12-13 (crypto and EUR/USD). AAPL `day_volume` is **unverified**: the market was closed, so no AAPL events arrived.

## D26. Harness test controls (owner spec §8)
- **Decision:** the harness side panel exposes every edge case as a button that logs its outcome:
  - disconnect and reconnect (exercises the reconnect backfill and the region marking);
  - send duplicate;
  - out-of-order tick (inside the forming candle, older than its last tick, above its high);
  - inject gap: withhold real ticks for 2 buckets. Nothing fabricated; a later reconnect would backfill it;
  - inject revision: a late tick for the newest confirmed **live-built** candle. History candles are authoritative (D7), so the button says why when none exists yet;
  - resize, destroy/recreate, and toggles for integrity marks, range selection, series type and theme;
  - live panels: diagnostics (WS messages/s, ticks/s, drops, revisions, gaps, listeners/observers/timers/rAF from `getResourceCounts()`, fps and per-layer repaints from the new `getRenderStats()`), the integrity report and selection analytics.

  Injected ticks carry `test-…` ids and are logged as `TEST`.
- **Alternatives considered:** a gap injected by fabricating a future tick. Rejected: it would create a candle that never traded, which violates "never fabricate".
- **Why chosen:** judges can test every rule from the UI without touching internals.
- **Evidence:** e2e checks in Chrome, 2026-12-13:
  - "Send duplicate → rejected as duplicate";
  - "Out-of-order tick extends the high and leaves the close";
  - "Inject revision → candle revised";
  - "reconnect backfills";
  - "diagnostics panel live".
  "Inject gap" is covered by an opt-in slow check (`E2E_SLOW=1`, up to 3 minutes on 1m). It passed in replay mode on 2026-12-13: 161 real ticks were withheld, the gap was counted, and nothing was fabricated. The full e2e passed 22 / 22 checks in replay mode.
- **Status:** default.

## D27. Deployment entry point, Node pin and Linux findings (owner spec §11)
- **Decision:**
  - Railway (and `npm start`) runs **`node apps/server/start.mjs`**, a plain-JS entry that first checks the runtime (`scripts/check-node.mjs`: Node 24.x **with** built-in type stripping) and then loads the server **in the same process**.
  - Node is pinned to `24.x` (`engines`, `.nvmrc`).
  - The static-file guard now rejects any `..` path segment explicitly.
- **Alternatives considered:**
  1. `npm start` as the Railway start command (the previous setting). Rejected after a Linux test: SIGTERM sent to the `npm start` process left the Node server running, with its WebSocket client still connected after 8 s. Sent directly to Node, it shut down gracefully in 8 ms and the client got close code 1001.
  2. A build step that compiles the server to JS, so any Node works. Not chosen: it would add a toolchain step for one problem the preflight already reports clearly. It remains an option if a host only offers distribution Node.
  3. Relying on `path.normalize` for traversal. Rejected: on POSIX it clamps `/../x` to `/x` (a harmless 404), while on Windows the guard returned 400. The behaviour should not depend on the platform.
- **Why chosen:** graceful shutdown is only real if the signal reaches the process that implements it. A runtime that cannot run the code must fail with a message that names the problem.
- **Evidence:** [docs/REQUIREMENTS.md](docs/REQUIREMENTS.md) log §7 (WSL2 Linux, 2026-12-13):
  - the Kali distro `nodejs` 24.19.0 has `process.features.typescript === false`, so every test file failed with `ERR_UNKNOWN_FILE_EXTENSION`;
  - with official Node 24.21.0 (checksum verified), a clean `npm ci`, typecheck and build passed, and 213 + 39 tests pass after the traversal fix;
  - the SIGTERM process-tree comparison.
- **Status:** changed after testing. **Unverified on Railway:** whether its start command runs under a shell that forwards signals, `wss://` at its edge (verified only behind a local TLS proxy), and the deployment itself.
