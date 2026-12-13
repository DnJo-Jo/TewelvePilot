/**
 * Colours and font as plain strings. Pure data, so it lives in core: the scene builder resolves
 * colours into primitives and a port can parse the same CSS colour strings.
 */
export interface Theme {
  background: string;
  text: string;
  mutedText: string;
  grid: string;
  axisLine: string;
  up: string;
  down: string;
  upVolume: string;
  downVolume: string;
  /** Outline of the still-open (unconfirmed) candle. */
  pending: string;
  gap: string;
  crosshair: string;
  labelBackground: string;
  watermark: string;
  /** Fill of a selected time range (range analytics). */
  selection: string;
  /** Close line for seriesType 'line'. */
  line: string;
  /** Integrity marks: revised outline/dot, backfill band. */
  revised: string;
  backfill: string;
  /** Connection badge backgrounds. */
  statusOk: string;
  statusWarn: string;
  statusError: string;
  /** Tooltip background. */
  tooltipBackground: string;
  font: string;
}

export const darkTheme: Theme = {
  background: '#0d1117',
  text: '#c9d1d9',
  mutedText: '#7d8590',
  grid: '#161b22',
  axisLine: '#30363d',
  up: '#26a69a',
  down: '#ef5350',
  upVolume: 'rgba(38,166,154,0.35)',
  downVolume: 'rgba(239,83,80,0.35)',
  pending: '#e3b341',
  gap: 'rgba(125,133,144,0.45)',
  crosshair: '#6e7681',
  labelBackground: '#30363d',
  watermark: 'rgba(227,179,65,0.10)',
  selection: 'rgba(56,139,253,0.12)',
  line: '#58a6ff',
  revised: '#a371f7',
  backfill: 'rgba(56,139,253,0.10)',
  statusOk: '#238636',
  statusWarn: '#9e6a03',
  statusError: '#da3633',
  tooltipBackground: 'rgba(22,27,34,0.94)',
  font: '11px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
};

export const lightTheme: Theme = {
  ...darkTheme,
  background: '#ffffff',
  text: '#1f2328',
  mutedText: '#656d76',
  grid: '#f0f2f4',
  axisLine: '#d0d7de',
  crosshair: '#8c959f',
  labelBackground: '#d0d7de',
  watermark: 'rgba(154,103,0,0.10)',
  selection: 'rgba(9,105,218,0.10)',
  line: '#0969da',
  revised: '#8250df',
  backfill: 'rgba(9,105,218,0.08)',
  tooltipBackground: 'rgba(246,248,250,0.96)',
};
