# Porting TwelvePilot (e.g. to Flutter)

The library is split so that a port mostly **translates** code rather than redesigning it.
- **Portable as-is:** everything that decides behaviour (update rules, scales, viewport policy, what to draw). It is plain data plus pure functions in `packages/chart-core/src/core/`.
- **Reimplement:** only two thin, platform-specific layers need rewriting.
  - The primitive executor, about 100 lines.
  - The input/lifecycle facade, about 300 lines.

**Status:** no port has been attempted. Everything below comes from reading the code. Nothing here has been checked by actually porting it.

## Layer map

| Layer | Files | Platform APIs used | In a Flutter port |
|---|---|---|---|
| **core** | `src/core/*.ts` | None. No DOM, no timers, no clock (enforced by `tsconfig.core.json` `lib: ["ES2023"]`, `types: []` and `test/core/node-safety.test.ts`) | **Translate line by line to Dart** |
| **render-canvas** | `src/render-canvas/renderer.ts`, `context.ts` | A 2D context (`Ctx2D`, a structural subset of `CanvasRenderingContext2D`) | **Reimplement** `drawPrimitives` as a `CustomPainter` |
| **dom** | `src/dom/chart.ts`, `tracker.ts` | `document`, two canvases, pointer, wheel and keyboard events, `ResizeObserver`, `requestAnimationFrame` | **Reimplement** as a widget: `GestureDetector`/`Listener`, `Focus`/`Shortcuts`, `LayoutBuilder`, two `CustomPaint` layers |

## core: file by file

| File | What it is | Port notes |
|---|---|---|
| `types.ts` | `Tick`, `Candle`, counters, change events | Dart classes. `undefined` volume maps to `double?` (never 0). |
| `timeframe.ts` | Parses `'1m'` etc. into ms | Direct |
| `dedupe.ts` | Bounded FIFO identity window | `LinkedHashSet<String>` plus a capacity check |
| `store.ts` | Columnar candle store: one typed array per field, ring-like head plus length | `Float64List` / `Uint8List`. `NaN` means unknown in the volume and tick-time columns. |
| `series.ts` | `CandleSeries`: every update rule ([UPDATE_RULES.md](UPDATE_RULES.md)) | Direct. Synchronous; no clock (the host calls `advanceTime`). Snapshots are frozen objects; Dart would use immutable classes. |
| `resample.ts`, `gaps.ts`, `stats.ts` | Pure functions over candle lists | Direct |
| `timescale.ts` | Candle index ↔ slot position, gap compression, binary search | Direct. `positions` is a `Float64Array`, so `Float64List`. |
| `viewport.ts`, `layout.ts`, `scale.ts` | Viewport math, rectangles, price mapping, nice ticks | Direct |
| `format.ts` | UTC labels | Uses `Date` (`getUTC*`, `toISOString`). Use `DateTime.fromMillisecondsSinceEpoch(t, isUtc: true)`. The only place that needs date APIs. |
| `theme.ts` | Colours as CSS strings, plus the font | Parse `#rrggbb` / `rgba(...)` into `Color` once |
| `interaction.ts` | Reducer: `(state, input, context) → state` | Direct. The inputs are already abstract (`panBy`, `zoomAt`, `pointerAt`, `selectRange`, …). |
| `scene.ts` | Scene builder: candles + viewport into a list of plain primitives | Direct. The output is JSON-serialisable (tested). |

### Coordinate mapping (identical in every port)

All coordinates are logical pixels: CSS px on the web, logical px in Flutter. The origin is top-left and y grows downwards.

```
slot(i)   = timeScale.positions[i]                // candle i's slot; long gaps compressed
spacing   = plot.width / (viewport.to - viewport.from)
x(slot)   = plot.x + (slot - viewport.from) * spacing
y(price)  = priceArea.y + (extent.max - price) / (extent.max - extent.min) * priceArea.height
crisp(v)  = (round(v * dpr) + 0.5) / dpr          // 1-device-pixel lines
```

- `plot`: the full width minus a **fixed** price-axis width (default 68), and the full height minus the time axis (24).
- `priceArea`: `plot` minus the volume band (18 % of the plot height, only when the visible candles have volume).
- Visible candles are found by binary search on `positions` (`visibleIndices`). A frame touches O(visible) candles.

## render-canvas: what to reimplement

`drawPrimitives(ctx, primitives, {pixelRatio, font, clear?})` runs seven primitive kinds:

| Primitive | Canvas 2D | Flutter `Canvas` |
|---|---|---|
| `rect {x,y,w,h,fill}` | `fillRect` | `drawRect(Rect.fromLTWH, Paint()..color)` |
| `strokeRect {…, stroke}` | `strokeRect` | `drawRect` with `PaintingStyle.stroke`, width 1/dpr |
| `lines {stroke, dash, coords}` | one path of `moveTo`/`lineTo` pairs | `drawLine` per pair (or one `Path`). Dashes need a small helper (Flutter has no built-in dash). |
| `text {x,y,text,color,align,font?}` | `fillText`, `textBaseline = 'middle'` | `TextPainter`; offset by half its height to centre on y |
| `label {x,y,text,color,background,align}` | `measureText`, `fillRect` (width + 8, 16 px high), `fillText` | `TextPainter.layout()` then `drawRect` + `paint` |
| `clip {x,y,w,h}` / `unclip` | `save`, `rect`, `clip` / `restore` | `save()`, `clipRect` / `restore()` |

- **Device pixel ratio.** On the web, the executor calls `setTransform(dpr)` once per layer. In Flutter, the framework already scales, so the executor ignores the dpr, but `crisp()` in core still needs it to snap lines.
- **Text measurement.** Only the executor measures text (`label`). Core never does, so it stays font-agnostic.

## dom: what to reimplement

| Web facade (`dom/chart.ts`) | Flutter equivalent |
|---|---|
| Wrapper `div` + data `canvas` + overlay `canvas` | `Stack` of two `CustomPaint`s, wrapping the data layer in a `RepaintBoundary` so hover never repaints it |
| `dataDirty` / `overlayDirty` + one `requestAnimationFrame` | Two `ChangeNotifier`s passed as `repaint:` (each layer repaints only when its notifier fires) |
| Pointer drag → `panBy(dx)`, shift+drag → `selectRange` | `onHorizontalDragUpdate` → `panBy(details.delta.dx)` |
| Wheel → `zoomAt(exp(deltaY·0.0015), x)` | `Listener.onPointerSignal` (`PointerScrollEvent`); pinch: `ScaleGestureRecognizer` → `zoomAt(1/scale, focalPoint.dx)` |
| Keyboard (arrows, +/−, Home, End, Esc) | `Shortcuts` + `Actions` on a `Focus` |
| `ResizeObserver` | `LayoutBuilder` constraints |
| `ResourceTracker` + `destroy()` | `State.dispose()`: cancel subscriptions, dispose notifiers and recognisers |

## What does not port
- **`test/` helpers** (fake DOM, recording context). The *tests themselves* are the porting spec: the U1–U10 tables and the scene tests should be translated into Dart tests first, and the port is done when they pass.
- **The esbuild bundle and the browser harness.**
