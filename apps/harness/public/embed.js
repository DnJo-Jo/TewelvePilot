// Plain-JS embed demo (also used as the iframe e2e target). Synthetic SAMPLE data generated here,
// so the page works without the server's feed; it is labelled as such on the chart.
(function () {
  'use strict';
  var TP = window.TwelvePilotChart;
  var chart = TP.createChart(document.getElementById('chart'), { timeframe: '1m', watermark: 'SAMPLE DATA' });
  var MIN = 60000;
  var now = Math.floor(Date.now() / MIN) * MIN;
  var price = 100;
  var bars = [];
  for (var i = 120; i >= 1; i--) {
    var open = price;
    price = Math.max(1, price + (Math.sin(i / 7) + Math.cos(i / 3)) * 0.4);
    bars.push({ time: now - i * MIN, open: open, high: Math.max(open, price) + 0.3, low: Math.min(open, price) - 0.3, close: price });
  }
  chart.setHistory(bars);
  chart.setStatus({ text: 'SAMPLE', tone: 'muted' });
  setInterval(function () {
    price += (Math.random() - 0.5) * 0.3;
    chart.update({ time: Date.now(), price: Math.round(price * 100) / 100 });
    chart.advanceTime(Date.now());
  }, 1000);
  document.documentElement.dataset.ready = 'true';
})();
