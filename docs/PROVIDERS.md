# Market-data providers

The server talks to market data through one interface, `MarketDataProvider` in [apps/server/src/sources.ts](../apps/server/src/sources.ts). The relay (WebSocket to browsers) and the HTTP layer (`/api/history`, `/api/config`) only use this interface. A different feed, such as a hackathon-specific endpoint, therefore needs one new class plus one line in `createProvider()` ([app.ts](../apps/server/src/app.ts)).

```ts
interface MarketDataProvider {
  readonly kind: 'twelvedata' | 'simulation' | 'replay';
  readonly label: string;                       // provenance shown in the UI
  subscribe(symbol: string): void;              // idempotent; the relay ref-counts clients
  unsubscribe(symbol: string): void;
  onTick(listener: (t: { symbol; time; price; volume? }) => void): void;
  onStatus?(listener: (s: 'connected' | 'connecting' | 'disconnected' | 'not-used') => void): void;
  status(): 'connected' | 'connecting' | 'disconnected' | 'not-used';
  history(symbol: string, interval: '1min' | '5min' | '15min' | '30min' | '1day', limit: number): Promise<WireCandle[]>;
  availableSymbols?(): string[];
  close(): void;
}
```

## The contract

The relay and the chart rely on these rules:

- **Time** is UTC epoch milliseconds. Bars are aligned to their bucket start.
- **Volume:**
  - a tick's volume is the quantity of **that event** (a delta);
  - when volume is unknown it is omitted, never sent as 0;
  - convert cumulative volumes with `VolumeDeltaTracker`.
- **Subscriptions survive reconnects.** The provider re-subscribes everything after every reconnect, because Twelve Data drops subscriptions with the socket.
- **Metered vendors are protected by the provider.** It caches and coalesces `history()` requests, so many browsers cost one API call.
- **No ids are invented.** If the vendor sends no event id, none is sent; the chart dedupes by content key (DECISIONS D2).

## Implementations

| `DATA_MODE` | Class | What it is | Labelled as |
|---|---|---|---|
| `live` | `TwelveDataProvider` ([upstream.ts](../apps/server/src/upstream.ts)) | The real Twelve Data WebSocket and REST APIs | `LIVE · Twelve Data` |
| `replay` | `ReplayProvider` ([replay.ts](../apps/server/src/replay.ts)) | **Real** Twelve Data messages recorded by `scripts/record-twelvedata.mjs`, replayed through the same parser | `REPLAY · real Twelve Data messages recorded <date>, time-shifted and looped`, a REPLAY watermark and a purple badge |
| `simulation` | `SimulationSource` ([sources.ts](../apps/server/src/sources.ts)) | Synthetic random walk | `SIMULATION · synthetic data`, a SIMULATION watermark and an amber badge |

### Twelve Data adapter behaviour

- **One upstream WebSocket** for the whole server. The API key stays server-side.
- **Subscribing:** `{"action":"subscribe","params":{"symbols":"A,B"}}`.
- **Heartbeat** every 10 s.
- **Watchdog:** Twelve Data answers every heartbeat (`{"event":"heartbeat","status":"ok"}`, observed live), so 30 s without any inbound message means the socket is dead. The adapter then terminates it and reconnects.
- **Reconnect delay:** exponential backoff with equal jitter, `min(30 s, 1 s × 2^n) × [0.5, 1]`.
- **On every reconnect:** re-subscribe all symbols, and reset the volume baselines so no fake delta appears.
- **Endpoint overrides** for a feed that speaks the same protocol: `TWELVE_DATA_WS_URL` and `TWELVE_DATA_REST_URL`. They are validated at startup and must not contain the key.
- **REST `/time_series`** is requested with `timezone=UTC`. Caching:
  - responses are cached for 30 s for intraday intervals and 10 min for daily;
  - concurrent identical requests share one call;
  - `stats.restCalls`, `cacheHits` and `coalesced` count what happened.

The tests run all of this against a **local fake** of the Twelve Data protocol ([providers.test.ts](../apps/server/test/providers.test.ts)): subscribe, heartbeat, a dropped socket, re-subscribe of every symbol, the watchdog on a silent socket, and caching and coalescing. Against the **real** service, see [LIVE_VERIFICATION.md](LIVE_VERIFICATION.md).

### Replay

- **Shifting time.** The replay is shifted by **whole minutes**, so the provider's minute-truncated stamps still fall on bucket boundaries, and its end lands near "now".
- **Looping.** The recording loops, and each loop is shifted further, so time only moves forward. A loop boundary resets the volume baselines.
- **History** comes from the recorded REST bars, shifted so that it ends where the current loop's ticks begin. 5, 15 and 30 min bars are aggregated from the recorded 1-minute bars. Daily bars are shifted by whole days.
- **What is not real** is labelled: the wall-clock times. Price **values and their spacing** are exactly as recorded.
- **Startup.** The server refuses to start in replay mode if the fixture directory or the recording is missing.

## Failing fast

`parseConfig` reports **every** problem at once, and the server exits with code 1 before listening. Checks:
- unknown `DATA_MODE`;
- `live` without a key;
- whitespace in the key;
- bad or key-bearing endpoint URLs;
- missing `REPLAY_DIR`;
- bad `PORT`, `LOG_LEVEL`, `SYMBOLS` or `ALLOWED_ORIGINS`.

Provider construction errors (such as a recording missing from `REPLAY_DIR`) are reported the same way.
