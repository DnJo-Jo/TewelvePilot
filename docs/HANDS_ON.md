# Hands-on evaluation (template: to be filled in by the project owner)

> **Status: not filled in.** The human team member completes this after trying each tool themselves.
> DECISIONS.md will reference this file only once it has been filled in. Until then, nothing here
> counts as evidence.

**Tester:** ______ **Date(s):** ______ **Machine / OS:** ______ **Browser + version:** ______
**Display DPR:** ______ **Touch device used (if any):** ______

## How to fill this in

- Use the official demo or a minimal page for each tool, and record its URL and version.
- Write what you **observed**, not what the docs say. Where an observation contradicts [RESEARCH.md](RESEARCH.md), note it under "Surprises".
- Score each cell 1–5 (1 = broken or absent, 5 = excellent) and add a one-line note. Write **n/t** for "not tried".

## Tools tried

| Tool | Version | Demo / page URL | Date tried |
|---|---|---|---|
| TradingView Lightweight Charts | | | |
| uPlot | | | |
| Highcharts Stock | | | |
| amCharts 5 Stock | | | |
| Apache ECharts | | | |
| D3 (official candlestick example) | | | |
| TradingView (main app, for comparison) | | | |
| TwelvePilot (this repo) | | | |

## Tasks (try each in every tool)

| # | Task | What to look for |
|---|---|---|
| T1 | Load a candlestick chart with a weekend or overnight gap | Is the gap collapsed, shown at true width, or marked? Can you tell time is missing? |
| T2 | Zoom with the mouse wheel, then trackpad pinch, then touch pinch | Does it zoom around the cursor? Does the page scroll by accident? |
| T3 | Pan by drag and by touch; flick quickly | Is there inertia? Does it fight with live updates? |
| T4 | Watch a live or forming candle for 2 minutes | Can you tell which candle is still forming? When does it become final? |
| T5 | Reload the page during a live session | Do the candles you saw live match the reloaded history? Note any that changed. |
| T6 | Switch timeframe (e.g. 1m → 5m → 1m) | Is your viewed time range kept or reset? |
| T7 | Scroll back in time, then return to live | Is there a jump-to-live control? How did you find it? |
| T8 | Measure a range (whatever tool exists) | Which statistics are shown? Return, high/low, *when* the high/low happened, drawdown, volatility? |
| T9 | Change a setting (timeframe, theme, a drawing), then reload | What persisted? |
| T10 | Use the keyboard only | Can you pan or zoom without a mouse? |
| T11 | Resize the window and move it to another monitor or zoom level | Do lines stay crisp? Any blur or layout jump? |
| T12 | Disconnect the network for 30 s, then reconnect | Is the outage visible? Does the chart recover? Is staleness indicated? |

## Scores

| Task | LWC | uPlot | HC Stock | am5 Stock | ECharts | D3 | TradingView | TwelvePilot |
|---|---|---|---|---|---|---|---|---|
| T1 gaps | | | | | | | | |
| T2 zoom | | | | | | | | |
| T3 pan | | | | | | | | |
| T4 forming candle | | | | | | | | |
| T5 live vs reload | | | | | | | | |
| T6 timeframe switch | | | | | | | | |
| T7 jump-to-live | | | | | | | | |
| T8 range stats | | | | | | | | |
| T9 persistence | | | | | | | | |
| T10 keyboard | | | | | | | | |
| T11 resize / DPR | | | | | | | | |
| T12 outage | | | | | | | | |

## Friction observed (one row per issue)

| Tool | Task | What happened | Severity (low/med/high) | Screenshot / note |
|---|---|---|---|---|
| | | | | |

## Surprises (observations that contradict RESEARCH.md or FEATURE_MATRIX.md)

| Claim in our docs | What I observed | Tool / version |
|---|---|---|
| | | |

## Conclusions for our decisions

- Features that confirmed a **build** decision:
- Features that should change from **defer** to **build** (or the reverse):
- Anything we should stop claiming:
