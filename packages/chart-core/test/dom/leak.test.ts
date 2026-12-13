import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import { CandleSeries } from '../../src/core/series.ts';
import { createChart } from '../../src/dom/chart.ts';
import { FakeElement, FakeResizeObserver, fakeEnvironment } from '../helpers/fake-dom.ts';

// FakeResizeObserver.instances deliberately keeps every observer alive (like a host that
// never releases disconnected observers); the chart must still be collectable.
import { MIN, T0, tick } from '../helpers/fixtures.ts';

// Enable gc() without requiring --expose-gc on the command line.
setFlagsFromString('--expose-gc');
const gc = runInNewContext('gc') as () => void;

async function collect(): Promise<void> {
  for (let i = 0; i < 6; i++) {
    gc();
    await new Promise((r) => setImmediate(r));
  }
}

test('1000 create/destroy cycles against a long-lived series leak nothing', async () => {
  const series = new CandleSeries({ timeframe: '1m' });
  for (let i = 0; i < 500; i++) series.addTick(tick(T0 + i * MIN, 100 + (i % 9)));
  const container = new FakeElement();
  const refs: Array<WeakRef<object>> = [];

  await (async () => {
    for (let i = 0; i < 1000; i++) {
      const fx = fakeEnvironment();
      const chart = createChart(container as unknown as HTMLElement, { series, environment: fx.environment });
      chart.onCrosshairMove(() => {});
      chart.onViewportChange(() => {});
      fx.frames.flush();
      chart.destroy();
      refs.push(new WeakRef(chart), new WeakRef(fx.canvases[0]!));
    }
  })();

  await collect();
  const alive = refs.filter((r) => r.deref() !== undefined).length;
  assert.equal(container.children.length, 0);
  assert.ok(FakeResizeObserver.instances.length >= 1000, "observers were retained by the host");
  // The long-lived series must not retain destroyed charts through its listener set.
  assert.equal(alive, 0, `${alive} of ${refs.length} chart/canvas objects still reachable`);
});

test('control: a chart that is NOT destroyed stays reachable via the series subscription', async () => {
  const series = new CandleSeries({ timeframe: '1m' });
  series.addTick(tick(T0, 1));
  let ref: WeakRef<object>;
  (() => {
    const fx = fakeEnvironment();
    const chart = createChart(new FakeElement() as unknown as HTMLElement, { series, environment: fx.environment });
    ref = new WeakRef(fx.canvases[0]!);
    void chart;
  })();
  await collect();
  // Proves the leak test above can detect retention (it is not vacuously passing).
  assert.notEqual(ref!.deref(), undefined);
});
