// Re-runnable check of key docs/RESEARCH.md claims against primary sources.
// Each check fetches one official page or repository file and looks for the exact wording or default
// value that the claim rests on. Usage: node scripts/verify-research.mjs [--json]
// A failed check means "could not verify from this source today", not that the claim is false.
const UA = { 'user-agent': 'Mozilla/5.0 (research-verification script)' };
const GH = 'https://raw.githubusercontent.com';

/** @type {{id: string, claim: string, url: string, expect: RegExp[], absent?: RegExp[], scope?: RegExp, strip?: boolean}[]} */
export const checks = [
  // TradingView Lightweight Charts
  { id: 'lwc-oldest', claim: 'LWC update() with an older time throws "Cannot update oldest data"', url: `${GH}/tradingview/lightweight-charts/master/src/model/data-layer.ts`, expect: [/Cannot update oldest data/] },
  { id: 'lwc-historical', claim: 'LWC update(bar, historicalUpdate) exists for editing earlier bars', url: 'https://tradingview.github.io/lightweight-charts/docs/api/interfaces/ISeriesApi', expect: [/historicalUpdate/] },
  { id: 'lwc-barspacing', claim: 'LWC barSpacing default is 6', url: 'https://tradingview.github.io/lightweight-charts/docs/api/interfaces/HorzScaleOptions', expect: [/barSpacing\s*:\s*number\s*The space between bars in pixels\.\s*Default Value\s*\S*\s*6\b/] , strip: true },
  { id: 'lwc-licence', claim: 'LWC is Apache-2.0 and requires TradingView attribution', url: `${GH}/tradingview/lightweight-charts/master/NOTICE`, expect: [/TradingView/i, /tradingview\.com/i] },
  { id: 'lwc-license-file', claim: 'LWC LICENSE is Apache 2.0', url: `${GH}/tradingview/lightweight-charts/master/LICENSE`, expect: [/Apache License/] },
  { id: 'lwc-conflation', claim: 'LWC added data conflation in 5.1', url: 'https://tradingview.github.io/lightweight-charts/docs/release-notes', expect: [/5\.1\.0/, /[Cc]onflation/] },
  { id: 'lwc-whitespace', claim: 'LWC WhitespaceData represents a time with no value', url: 'https://tradingview.github.io/lightweight-charts/docs/api/interfaces/WhitespaceData', expect: [/WhitespaceData/] },
  // uPlot
  { id: 'uplot-nopan', claim: 'uPlot README states no built-in drag scrolling/panning', url: `${GH}/leeoniya/uPlot/master/README.md`, expect: [/No built-in drag scrolling\/panning/i] },
  { id: 'uplot-speed', claim: 'uPlot README claims 166,650 points in 25ms and ~50 KB', url: `${GH}/leeoniya/uPlot/master/README.md`, expect: [/166,650/, /25\s*ms/, /50\s*KB/i] },
  { id: 'uplot-nonfeatures', claim: 'uPlot README lists non-features (no data aggregation, no animations)', url: `${GH}/leeoniya/uPlot/master/README.md`, expect: [/[Nn]on-[Ff]eatures/, /[Aa]nimations/] },
  { id: 'uplot-ordinal', claim: 'uPlot distr: 2 (ordinal) prevents temporal tick baselines', url: `${GH}/leeoniya/uPlot/master/docs/README.md`, expect: [/distr:\s*2/, /start of day/i] },
  { id: 'uplot-ms', claim: 'uPlot x values are seconds by default (ms option, 1e-3)', url: `${GH}/leeoniya/uPlot/master/dist/uPlot.d.ts`, expect: [/ms\?:\s*1e-3\s*\|\s*1/] },
  // Highcharts Stock
  { id: 'hc-grouping-defaults', claim: 'Highcharts dataGrouping groupPixelWidth 2 (candlestick 5), ohlc approximation', url: `${GH}/highcharts/highcharts/master/ts/Extensions/DataGrouping/DataGroupingDefaults.ts`, expect: [/groupPixelWidth:\s*2/, /groupPixelWidth:\s*5/, /ohlc/] },
  { id: 'hc-boost-types', claim: 'Highcharts Boost supports line/area/column/scatter/heatmap-type series, not candlestick or OHLC', url: `${GH}/highcharts/highcharts/master/ts/Extensions/Boost/Boostables.ts`, expect: [/'line'/, /'column'/, /'scatter'/], absent: [/'candlestick'/, /'ohlc'/] },
  { id: 'hc-boost-grouping', claim: 'Highcharts Boost does not kick in while dataGrouping is on (the stockChart default)', url: `${GH}/highcharts/highcharts/master/docs/advanced-chart-features/boost-module.md`, expect: [/when `dataGrouping` is enabled \(default in `stockChart`\), boost mode will not kick in/] },
  { id: 'hc-ordinal', claim: 'Highcharts Stock sets ordinal: true on the x-axis by default', url: `${GH}/highcharts/highcharts/master/ts/Core/Chart/StockChart.ts`, expect: [/ordinal:\s*true/] },
  { id: 'hc-licence', claim: 'Highcharts is sold per developer seat; Stock is a +366 USD add-on', url: 'https://shop.highcharts.com/', expect: [/per developer seat/, /\+ 366 USD/] },
  // amCharts 5
  { id: 'am-datasave', claim: 'amCharts DataSaveControl autoSave defaults to false and uses localStorage', url: `${GH}/amcharts/amcharts5/master/src/.internal/charts/stock/toolbar/DataSaveControl.ts`, expect: [/@default false\s*\*\/\s*autoSave\?: boolean/, /localStorage/] },
  { id: 'am-safe-resolution', claim: 'amCharts useSafeResolution forces resolution 1 on iOS', url: `${GH}/amcharts/amcharts5/master/src/.internal/core/Root.ts`, expect: [/resolution of `1` on iOS and iPadOS/, /useSafeResolution = true/] },
  { id: 'am-groupcount', claim: 'amCharts DateAxis groupCount defaults to 500', url: `${GH}/amcharts/amcharts5/master/src/.internal/charts/xy/axes/DateAxis.ts`, expect: [/@default 500[\s\S]{0,200}?groupCount\?: number/] },
  { id: 'am-autogap', claim: 'amCharts LineSeries autoGapCount defaults to 1.1', url: `${GH}/amcharts/amcharts5/master/src/.internal/charts/xy/series/LineSeries.ts`, expect: [/@default 1\.1\s*\*\/\s*autoGapCount\?: number/] },
  { id: 'am-wheel-pinch', claim: 'amCharts wheelX/wheelY default "none"; pinchZoomX/Y default false', url: 'https://docs.amcharts.com/v5/charts/xy-chart/zoom-and-pan/', expect: [/"none" \(default\)/, /set to false by default/], strip: true },
  { id: 'am-gapless', claim: 'amCharts GaplessDateAxis removes periods without data', url: `${GH}/amcharts/amcharts5/master/src/.internal/charts/xy/axes/GaplessDateAxis.ts`, expect: [/class GaplessDateAxis/] },
  { id: 'am-licence', claim: 'amCharts free licence requires the branding link', url: `${GH}/amcharts/amcharts5/master/LICENSE`, expect: [/linkware license/, /do not disable, hide or alter the branding link/i] },
  // Apache ECharts
  { id: 'ec-candle-defaults', claim: 'ECharts candlestick large: true, largeThreshold 600, progressive 3000, progressiveThreshold 10000', url: `${GH}/apache/echarts/master/src/chart/candlestick/CandlestickSeries.ts`, expect: [/large:\s*true/, /largeThreshold:\s*600/, /progressive:\s*3e3|progressive:\s*3000/, /progressiveThreshold:\s*1e4|progressiveThreshold:\s*10000/] },
  { id: 'ec-candle-nosampling', claim: 'ECharts candlestick does not register the data sampler', url: `${GH}/apache/echarts/master/src/chart/candlestick/install.ts`, expect: [/registerSeriesModel/], absent: [/dataSample/] },
  { id: 'ec-canvas-1k', claim: 'ECharts recommends canvas above ~1k data items', url: 'https://echarts.apache.org/handbook/en/best-practices/canvas-vs-svg/', expect: [/>1k is an experience value\), canvas renderer is always recommended/], strip: true },
  { id: 'ec-line-sampling', claim: 'ECharts line series registers dataSample (lttb etc.)', url: `${GH}/apache/echarts/master/src/chart/line/install.ts`, expect: [/dataSample/] },
  { id: 'ec-licence', claim: 'ECharts is Apache-2.0', url: `${GH}/apache/echarts/master/LICENSE`, expect: [/Apache License/] },
  // D3
  { id: 'd3-not-charting', claim: 'D3 is "not a charting library in the traditional sense"', url: 'https://d3js.org/what-is-d3', expect: [/not a charting library/i] },
  { id: 'd3-candle-band', claim: 'Official D3 candlestick example uses scaleBand over weekdays to avoid weekend gaps', url: 'https://api.observablehq.com/@d3/candlestick-chart.js?v=4', expect: [/scaleBand/, /weekend/i] },
  { id: 'd3-licence', claim: 'D3 is ISC licensed', url: `${GH}/d3/d3/main/LICENSE`, expect: [/Permission to use, copy, modify, and\/or distribute/] },
  // Cross-cutting / friction / Flutter
  { id: 'tv-revisions', claim: 'TradingView lists data feed revisions as unavoidable repainting', url: 'https://www.tradingview.com/pine-script-docs/concepts/repainting/', expect: [/Unavoidable\s*:\s*Revisions of the data feed/] , strip: true },
  { id: 'tv-range-stats', claim: 'TradingView Date & Price Range stats: price range, % change, pips, bars, date/time range, volume (no drawdown/volatility)', url: 'https://www.tradingview.com/support/solutions/43000516996-price-range/', expect: [/Percent change: Displays/, /Bars range: Displays/, /Volume: Displays/], absent: [/drawdown/i, /volatility/i], scope: /Stats: Provides a dropdown[\s\S]*?Label: Sets/, strip: true },
  { id: 'tv-hv-indicator', claim: 'TradingView has a built-in Historical Volatility indicator (rolling, set period)', url: 'https://www.tradingview.com/support/solutions/43000589145-historical-volatility/', expect: [/Built-in Indicators/, /Historical volatility is a statistical measure/], strip: true },
  { id: 'tv-dd-ath', claim: 'TradingView has a "Drawdown from all-time high" metric: (Price - ATH) / ATH', url: 'https://www.tradingview.com/support/solutions/43000796656-drawdown-from-all-time-high/', expect: [/Drawdown = \(Price - ATH\) \/ ATH/], strip: true },
  { id: 'td-consensus', claim: 'Twelve Data forex/commodities price is a consensus price, not a broker quote', url: 'https://support.twelvedata.com/en/articles/11850499-understanding-price-deviations-in-commodities-and-forex-data', expect: [/consensus price/] },
  { id: 'lwc-35kb', claim: 'LWC 5.0 release notes claim a 35kB base bundle', url: 'https://tradingview.github.io/lightweight-charts/docs/release-notes', expect: [/base bundle size down to just 35kB/] },
  { id: 'tv-isconfirmed', claim: 'Pine barstate.isconfirmed exists (provisional vs confirmed bar)', url: 'https://www.tradingview.com/pine-script-docs/concepts/bar-states/', expect: [/barstate\.isconfirmed/] },
  { id: 'td-close-differ', claim: 'Twelve Data: 1-min close 141.71001 vs daily 141.66 (intraday vs EOD)', url: 'https://support.twelvedata.com/en/articles/6374888-why-close-and-ohlc-prices-can-differ', expect: [/141\.71001/, /141\.66/] },
  { id: 'flutter-hc', claim: 'highcharts_flutter is published by highcharts.com', url: 'https://pub.dev/packages/highcharts_flutter', expect: [/highcharts\.com/] },
  { id: 'flutter-dpr', claim: 'Flutter devicePixelRatio is usually not read by the framework', url: 'https://api.flutter.dev/flutter/widgets/MediaQueryData/devicePixelRatio.html', expect: [/does not read this value|usually does not/i] },
];

async function run(c) {
  try {
    const r = await fetch(c.url, { headers: UA, redirect: 'follow', signal: AbortSignal.timeout(25_000) });
    if (!r.ok) return { ...c, ok: false, detail: `HTTP ${r.status}` };
    let body = await r.text();
    if (c.strip) body = body.replace(/<script[\s\S]*?<\/script>/g, ' ').replace(/<[^>]+>/g, ' ').replace(/&gt;/g, '>').replace(/&#39;|&#x27;/g, "'").replace(/&quot;/g, '"').replace(/\u200b/g, '').replace(/\s+/g, ' ');
    if (c.scope) body = body.match(c.scope)?.[0] ?? '';
    const missing = c.expect.filter((re) => !re.test(body));
    const present = (c.absent ?? []).filter((re) => re.test(body));
    const ok = missing.length === 0 && present.length === 0;
    const detail = ok ? 'found' : [missing.length && `missing ${missing.map(String).join(', ')}`, present.length && `unexpectedly present ${present.map(String).join(', ')}`].filter(Boolean).join('; ');
    return { ...c, ok, detail };
  } catch (e) {
    return { ...c, ok: false, detail: `fetch error ${e.cause?.code ?? e.name}` };
  }
}

const results = await Promise.all(checks.map(run));
if (process.argv.includes('--json')) console.log(JSON.stringify(results.map(({ id, claim, ok, detail, url }) => ({ id, claim, ok, detail, url })), null, 1));
else for (const r of results) console.log(`${r.ok ? '✔' : '✖'} ${r.id.padEnd(22)} ${r.detail.padEnd(10)} ${r.url}`);
console.log(`\n${results.filter((r) => r.ok).length}/${results.length} checks found their evidence (${new Date().toISOString().slice(0, 10)})`);
