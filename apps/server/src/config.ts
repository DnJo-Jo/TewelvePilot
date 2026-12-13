import { existsSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { DataMode } from '@twelvepilot/protocol';

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

export interface Config {
  port: number;
  dataMode: DataMode;
  apiKey: string | undefined;
  allowedOrigins: string[];
  logLevel: LogLevel;
  symbols: string[];
  production: boolean;
  /** Directory of recorded fixtures for DATA_MODE=replay. */
  replayDir: string;
  /** Optional endpoint overrides (same protocol), e.g. a hackathon feed. */
  twelveDataWsUrl: string | undefined;
  twelveDataRestUrl: string | undefined;
}

export const DEFAULT_REPLAY_DIR = resolve(fileURLToPath(new URL('../fixtures/twelvedata/', import.meta.url)));

export const DEFAULT_SYMBOLS = ['AAPL', 'MSFT', 'NVDA', 'EUR/USD', 'BTC/USD'];

/** Parse and validate configuration. Returns readable errors instead of throwing. */
export function parseConfig(env: Record<string, string | undefined>): { config?: Config; errors: string[] } {
  const errors: string[] = [];

  const port = Number(env.PORT ?? 3001);
  if (!Number.isInteger(port) || port < 1 || port > 65_535) errors.push(`PORT must be an integer 1-65535 (got "${env.PORT}")`);

  // Default: REPLAY the recorded real Twelve Data messages that ship with the repo, so a fresh
  // clone shows real market data without an API key. Synthetic data is only the fallback when no
  // recording is present, and it is always labelled SIMULATION (badge + chart watermark).
  const replayDir = env.REPLAY_DIR?.trim() ? resolve(env.REPLAY_DIR.trim()) : DEFAULT_REPLAY_DIR;
  const hasRecording = existsSync(replayDir) && readdirSync(replayDir).some((f) => /^ws-\d{4}-\d{2}-\d{2}\.jsonl$/.test(f));
  const dataMode = (env.DATA_MODE ?? (hasRecording ? 'replay' : 'simulation')).trim();
  if (dataMode !== 'simulation' && dataMode !== 'live' && dataMode !== 'replay') errors.push(`DATA_MODE must be "simulation", "live" or "replay" (got "${dataMode}")`);

  const apiKey = env.TWELVE_DATA_API_KEY?.trim() || undefined;
  if (dataMode === 'live' && !apiKey) errors.push('TWELVE_DATA_API_KEY is required when DATA_MODE=live');
  if (apiKey && /\s/.test(apiKey)) errors.push('TWELVE_DATA_API_KEY contains whitespace (check for a stray quote or line break)');

  const urlVar = (name: string, protocols: string[]): string | undefined => {
    const v = env[name]?.trim();
    if (!v) return undefined;
    try {
      const u = new URL(v);
      if (!protocols.includes(u.protocol)) errors.push(`${name} must use ${protocols.join(' or ')} (got "${u.protocol}")`);
      if (u.searchParams.has('apikey')) errors.push(`${name} must not contain the API key; use TWELVE_DATA_API_KEY`);
    } catch {
      errors.push(`${name} is not a valid URL`);
    }
    return v;
  };
  const twelveDataWsUrl = urlVar('TWELVE_DATA_WS_URL', ['wss:', 'ws:']);
  const twelveDataRestUrl = urlVar('TWELVE_DATA_REST_URL', ['https:', 'http:']);
  if (dataMode === 'replay' && !existsSync(replayDir)) errors.push(`REPLAY_DIR does not exist: ${replayDir}`);

  const allowedOrigins = (env.ALLOWED_ORIGINS ?? '')
    .split(',')
    .map((o) => o.trim().replace(/\/$/, ''))
    .filter(Boolean);
  for (const origin of allowedOrigins) {
    if (!/^https?:\/\/[^/\s]+$/.test(origin)) errors.push(`ALLOWED_ORIGINS entry is not an origin: "${origin}"`);
  }

  const logLevel = (env.LOG_LEVEL ?? 'info').trim() as LogLevel;
  if (!['debug', 'info', 'warn', 'error'].includes(logLevel)) errors.push(`LOG_LEVEL must be debug|info|warn|error (got "${logLevel}")`);

  const symbols = (env.SYMBOLS ? env.SYMBOLS.split(',') : DEFAULT_SYMBOLS).map((s) => s.trim().toUpperCase()).filter(Boolean);
  for (const s of symbols) if (!isValidSymbol(s)) errors.push(`SYMBOLS entry is invalid: "${s}"`);

  if (errors.length) return { errors };
  return {
    errors,
    config: {
      port,
      dataMode: dataMode as DataMode,
      apiKey,
      allowedOrigins,
      logLevel,
      symbols,
      production: env.NODE_ENV === 'production',
      replayDir,
      twelveDataWsUrl,
      twelveDataRestUrl,
    },
  };
}

export function isValidSymbol(symbol: string): boolean {
  return /^[A-Z0-9][A-Z0-9.:/-]{0,19}$/.test(symbol);
}

/** Load .env from cwd or the repo root, if present (Node built-in; no dotenv). */
export function loadDotEnv(): void {
  for (const path of [resolve(process.cwd(), '.env'), resolve(process.cwd(), '../../.env')]) {
    if (existsSync(path)) {
      process.loadEnvFile(path);
      return;
    }
  }
}
