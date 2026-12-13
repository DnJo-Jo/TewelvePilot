# Update rules

These rules decide how one input (a tick, a history batch, or a clock advance) changes the candles. They are implemented in `packages/chart-core/src/core/series.ts`.

Every rule has tests:
- the U-rows are in `packages/chart-core/test/core/update-rules.test.ts`;
- the older R1–R11 suite in `series.test.ts` covers the same ground in more detail;
- the volume rules are in `apps/server/test/units.test.ts`, because the relay converts volume before it reaches the core.

Each row also names the decision it belongs to in [DECISIONS.md](../DECISIONS.md).

## Rules

**U1 — Tick in the current bucket** (D4)
- **Rule:**
  - `high` and `low` are extended.
  - `volume` is increased by the tick's volume, if the tick has one.
  - `close` changes only if `time >= lastTickTime`.
- **Result:** `'update'`
- **Tests:** U1 "extends high/low, adds volume; close moves only for a tick at or after the last tick time"

**U2 — Tick in a later bucket** (D6, D10)
- **Rule:**
  - A new candle is opened.
  - The previous candle is confirmed once `end + lateToleranceMs <= watermark`.
  - Skipped buckets are **not** filled in. They show up as `gapBefore` on the next candle and as empty or compressed slots on the axis.
- **Result:** `'append'`
- **Tests:**
  - U2 "opens a new candle; … never fabricated"
  - U2 "gapBefore is updated when a gap is later filled"

**U3 — Tick for an earlier bucket that already exists** (D7)
- **Rule:**
  - The candle is revised in place.
  - If it was already confirmed, it is flagged `revised` and `revisions` is incremented. The counters `revisions` and `corrections` are increased.
  - If it was still provisional, it is revised but not flagged.
- **Result:** `'revise'`
- **Tests:**
  - U3 "provisional earlier bucket: revised in place, counted, not flagged"
  - U3 "confirmed earlier bucket: revised, flagged, counters kept balanced"

**U3b — Tick for an earlier bucket that does not exist** (D7)
- **Rule:** the candle is inserted in sorted order. If its bucket has already closed, it is created confirmed and revised.
- **Result:** `'insert'`
- **Tests:**
  - `series.test.ts` R8 "a never-seen but already closed earlier bucket is inserted, confirmed and marked revised"
  - `series.test.ts` R8 "within tolerance, a missing earlier bucket is inserted in order"

**U4 — Out-of-order tick inside a candle** (D4)
- **Rule:**
  - `high` and `low` are extended.
  - `close` changes only if the tick is the newest so far.
  - `open` changes only if the tick is the oldest so far.
- **Result:** `'update'`
- **Tests:** U4 "extends high/low; close only if newer; open only if older"

**U5 — Duplicate** (D2)
- **Rule:**
  - Handling a duplicate is idempotent.
  - The tick's identity is its `id` if it has one. Otherwise it is `symbol|time:price:volume`, remembered within a bounded window (`dedupeWindow`, default 4096).
  - Duplicates are counted in `duplicates`.
- **Result:** `'duplicate'`
- **Tests:** U5 "idempotent with or without id; content key includes the symbol"

**U6 — Older than retention** (D12)
- **Rule:**
  - A tick whose bucket is older than the retention horizon (the oldest bucket ever evicted) is dropped and counted in `late`. It is never recreated.
  - History bars older than the horizon are rejected.
- **Result:** `'late'`
- **Tests:**
  - U6 "a tick for an evicted bucket is dropped…"
  - U6 "history older than the horizon is rejected"

**U6b — Older than the revision window** (D7)
- **Rule:** if `revisionWindowMs` is set (the harness uses 5 minutes), a tick for a bucket that ended more than that window before the watermark is dropped as `late`.
- **Result:** `'late'`
- **Tests:** `series.test.ts` R8 "older than retention: outside revisionWindowMs is dropped and counted"

**U6c — Late tick for a confirmed bucket that came from history** (D7, D8)
- **Rule:** the tick is dropped as `late`. History is authoritative for that bucket.
- **Result:** `'late'`
- **Tests:** `series.test.ts` R8 "a confirmed candle from history is authoritative: late ticks for it are dropped as late"

**U7 — Reconnect** (D8)
- **Rule:**
  - The host refetches history starting from the last known candle and calls `mergeHistory(bars, { reason: 'reconnect' })`.
  - The merge is idempotent: merging the same batch twice changes nothing.
  - The candles it touches are flagged `backfilled`, and the region is recorded in `getBackfills()` (at most 64 regions are kept).
- **Result:** history `applied`
- **Tests:**
  - U7 "merging from the last known time is idempotent and marks the backfilled region"
  - U7 "the initial load is not marked backfilled"

**U8 — Confirmation and correction** (D6, D8)
- **Rule:**
  - A candle is confirmed once `end + lateToleranceMs <= watermark`.
  - The watermark is raised by ticks, by history, and by the host calling `advanceTime(serverNow)`. The core never reads a clock itself.
  - If history later differs from a confirmed candle built from live ticks, that candle becomes `revised`. Identical history does not mark it revised.
- **Result:** `'confirm'` event
- **Tests:** U8 "history that differs from a confirmed live-built candle marks it revised; identical history does not"

**U9 — Property: shuffled, duplicated and delayed streams**
- **Rule:**
  - The final OHLCV values equal those built from the ordered stream.
  - Only buckets that received a tick after they were confirmed are flagged `revised`.
- **Tests:** U9, across 40 seeds

**U10 — Columnar store**
- **Rule:**
  - `columns()` gives zero-copy typed-array views that match the snapshots.
  - Unknown values are stored as `NaN`.
- **Tests:** U10 (2 tests)

**V1 — Volume: cumulative to delta** (D5)
- **Rule:**
  - Twelve Data's `day_volume` is converted to per-event deltas.
  - The first value, a decrease, or a missing value gives **no volume** (`undefined`), never 0.
- **Tests:** units "cumulative day_volume → per-event deltas…"

**V2 — Volume: day rollover** (D5)
- **Rule:** when the UTC day changes between events, the baseline is reset. The first event of the new day gives no delta, even if the new value is larger.
- **Tests:** units "a UTC day rollover resets the baseline…"

**V3 — Volume: negative deltas** (D5)
- **Rule:** a negative delta never occurs. A decrease gives `undefined`, and deltas resume from the new baseline.
- **Tests:** units "negative deltas never occur…"

**V4 — Volume: first tick after a reconnect** (D5)
- **Rule:** the relay calls `reset()` when the upstream socket opens. The first tick after a reconnect therefore gives no volume, rather than one huge delta covering everything missed.
- **Tests:** units "the first tick after a reconnect does not produce a huge fake delta"

Every rejected input is counted. The test suite checks that `received = accepted + duplicates + late + invalid` always holds (`series.test.ts` fuzz invariants, and the U3 counters test).

## Deliberate deviation: ties on `close`

The spec says the close moves "only if the tick timestamp is newer than the candle's last tick". We implement **newer or equal** (`time >= lastTickTime`): on a tie, the later arrival wins.

**Why:**
- Twelve Data stamps price events to the second, and some to the minute.
- With a strict "newer only" rule, every tick that shares the last tick's stamp would leave the close frozen at the first price seen in that second. During a busy second, the candle would show a close the market had already moved away from.
- Arrival order is the only tie-breaker the feed gives us.
- Exact replays of the same tick are already caught by dedupe (U5), so the tie rule only ever applies to genuinely different prices.

**Cost:** when two ticks with the same timestamp arrive out of order, the close shows whichever arrived last, which may not be the trade that happened last. Nothing in the feed can resolve this.

**Evidence:** U1 test; the live capture in DECISIONS D2 (71 events, only 2 distinct timestamps).
