/**
 * @twelvepilot/chart-core/dom — browser facade. Re-exports the whole library so a
 * single import (or the single-file bundle) gives you everything.
 */
export * from '../index.ts';
export { ChartDestroyedError, createChart } from './chart.ts';
export type {
  Chart,
  ChartEnvironment,
  ChartEventName,
  ChartEvents,
  ChartOptions,
  CrosshairInfo,
  InteractionMode,
  RenderStats,
  Selection,
  StatusBadge,
  TimeRange,
  UpdatableOptions,
} from './chart.ts';
export { ResourceTracker, type ResourceCounts, type TrackerHost } from './tracker.ts';
