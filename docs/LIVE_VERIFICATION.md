# Verification against the real Twelve Data service

**Run:** 2026-12-13, 13:32–13:42 UTC (a Sunday). Tool: `node scripts/record-twelvedata.mjs 600`, using the key from `.env`. The key is never printed, and every fixture was checked for it before saving (it was found in 0 files). An earlier 180 s run the same day gave the same findings.

**What was recorded** (all in [apps/server/fixtures/twelvedata](../apps/server/fixtures/twelvedata)):
- REST `/time_series`, `timezone=UTC`: BTC/USD 1min (2000 bars), ETH/USD 1min (2000 bars), BTC/USD 1day (400 bars).
- WebSocket `wss://ws.twelvedata.com/v1/quotes/price`, subscribed to `BTC/USD,ETH/USD,EUR/USD,AAPL`, heartbeat every 10 s, 600 s.

The machine-generated summary is `report-2026-12-13.json`. The parser tests in [providers.test.ts](../apps/server/test/providers.test.ts) re-run every recorded message on each `npm test`.

## Parser comparison

| Check | Result |
|---|---|
| Price events parsed by `parsePriceEvent` | **1262 / 1262**. Price, timestamp and symbol match exactly; **0 mismatches** |
| REST bodies parsed by `parseTimeSeries` | **4400 / 4400 bars**, ascending, none dropped; **0 mismatches** |
| Inbound event types | `price` (1262), `heartbeat` (59), `subscribe-status` (1). No other types appeared |
| Heartbeats | 59 sent, 59 `{"event":"heartbeat","status":"ok"}` replies |
| Socket | Closed cleanly with code 1000 at the end; no errors |

## Mismatches and surprises (what the parser or our assumptions did not match)

No parser output was wrong. The differences below are between the real messages and our earlier assumptions or documentation:

1. **Extra fields we ignore.** Price events carry `currency_base`, `currency_quote`, `exchange` and `type`. EUR/USD events have **no `exchange` field**. Our parser does not need any of them, and the omission is harmless.
2. **`subscribe-status.fails` is `null`, not `[]`,** when nothing failed. Our code already used `fails?.length`. The behaviour is now pinned by a test, and the adapter's comment documents it.
3. **No `day_volume` at all** for BTC/USD, ETH/USD or EUR/USD, and **no `volume` field in the REST bars** for the crypto pairs (`datetime, open, high, low, close` only). The chart therefore shows volume as unknown ("—"), never 0, as designed (D5). The volume-delta path stays **unverified live**: AAPL subscribed successfully but sent no events on a Sunday.
4. **Timestamps are minute-truncated.** All 1262 events are on exact minutes; each symbol had 11 distinct stamps in 10 minutes. Arrival lag behind the stamp ranged from 0.9 s to 60.2 s (median 30.9 s). This confirms why the relay refines stamps with arrival time inside the stamped minute (D2).
5. **Event rate** is about 1 per second per active symbol: 541 BTC/USD, 427 ETH/USD and 294 EUR/USD. The longest silence per symbol was 7–9 s.
6. **EUR/USD streamed on a Sunday** at 13:30 UTC, when spot forex is normally closed. We did not investigate where these quotes come from (**unverified**).
7. **The newest REST 1-minute bar lagged by about 2 minutes.** At 13:32:15, the newest bar was 13:30. In replay this shows up as one honest gap (the 13:31 bucket) between history and the first replayed tick. In live mode the reconnect and backfill logic tolerates this, because the newest history bar is treated as still forming (D8).
8. **Live ticks vs REST bars for the same minutes** (BTC/USD, 13:32–13:41; one extra REST call after the recording, not saved):
   - **Range:** the ticks' high/low lay **inside** the REST bar's range in **10 / 10** minutes. The stream is a sample of trades, not every trade.
   - **Close:** the close built from ticks **equalled** the REST close in **6 / 10** minutes; the others differed by up to about 1.6 USD.
   - **Open:** it almost never matched.

   **Consequence:** candles built from the stream are approximations. When history is merged, they are corrected and flagged **revised** (D7, D8, D21), which is exactly what the integrity layer is for. This corrects an earlier claim in D2, based on a 150 s run, that minute closes matched REST.

## Through our own server (the refactored adapter)

On 2026-12-13 we ran the server with `DATA_MODE=live` (port 3019) for a 30 s check:
- **`/api/history` for BTC/USD 1min, 50 bars.** The first call took 809 ms. A second identical call came from the provider cache in 6 ms with an identical body, so it cost one credit.
- **WebSocket relay.** It sent 30 BTC/USD ticks in 30 s, all with `source: "twelvedata"`, no invented ids and no volume. All 30 timestamps were refined off the minute boundary, and they were monotonic.
- **Status.** The upstream sequence broadcast to the browser was `connecting → connected`, and `/api/health` reported `upstream: connected`.
- **Logging.** The server log contains no API key and no errors.

## What could not be verified

- AAPL streaming and `day_volume` deltas: the market was closed.
- Behaviour across a real upstream disconnect. It was simulated against a local fake of the protocol (re-subscribe, watchdog, backoff), not provoked on the real service.
- A hackathon-specific feed endpoint: none was available. `TWELVE_DATA_WS_URL` / `TWELVE_DATA_REST_URL` exist for it.
