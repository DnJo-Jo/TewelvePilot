# Data hygiene

This page lists what the library and server do to keep market data contained, and what they cannot do. That limit is set by the browser, not by our code.

## What is enforced

| Measure | How | Evidence |
|---|---|---|
| The API key stays on the server | It is read only from server environment variables. It is never sent to the browser, never logged (redacted), and never in client code or docs. `GET /api/config` returns the data mode and symbols, not the key. | `apps/server/test/units.test.ts` (log redaction, config); the pre-commit secret scan (0 of 77 files contain the key) |
| The raw series is not on globals or DOM nodes | The chart keeps the series in closure scope. Canvases and the wrapper hold only pixels and styles. The harness keeps its series in module scope, not on `window`. | `test/dom/layers.test.ts` "no series data is attached to DOM nodes or globals" |
| Only what the view needs is rendered | The scene builder visits only visible candles (binary search). The overlay touches only the hovered or selected candles. | `test/core/scene.test.ts` "O(visible)" and "overlay never visits the visible slice" |
| Memory is bounded and every drop is counted | `maxCandles` (default 10 000; harness 5 000), the retention horizon, `dedupeWindow` (4096), 64 backfill regions, and the relay's 1 MiB send-buffer cut-off. Every drop is counted in `evicted`, `late`, `duplicates` or `droppedForBackpressure`. | R9 and U6 tests; the counter invariant `received = accepted + duplicates + late + invalid` |
| Nothing is left behind after `destroy()` | Every listener, observer, frame and timer goes through one `ResourceTracker`. `getResourceCounts()` returns all zeros after destroy. | `test/dom/layers.test.ts`, `test/dom/leak.test.ts` (1000 cycles under GC) |
| Browser origins are restricted | The WebSocket relay accepts the same origin or `ALLOWED_ORIGINS` only. Static files are served with a CSP. | `apps/server/test` origin-policy tests |

## What cannot be protected on the client

- **Anything drawn or sent to the browser can be copied by the user.** That includes every price and candle the chart receives, which they can read from DevTools (network tab, memory snapshots, a breakpoint inside the closure). They can also simply read the pixels. Keeping the data in closure scope keeps it off *accidental* paths (globals, DOM attributes, extensions that read the DOM). It does not stop a determined user. If a data licence forbids redistribution, the only real control is on the server: send fewer symbols, a shorter history or delayed data.
- **Browser extensions** with page access can read canvas pixels and hook `WebSocket` messages.
- **The relay is reachable by any non-browser client.** The `Origin` check only stops other *websites* from using a visitor's browser. Scripts can send any `Origin` header. With no authentication, anyone who can reach the server can use the relay, which spends the operator's Twelve Data credits. Rate limiting and authentication are **not implemented**.
- **Integrity flags rely on trusting the feed.** `confirmed`, `revised` and `backfilled` describe what *this client* received. They cannot detect a provider that sends wrong prices consistently.
