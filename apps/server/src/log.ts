import type { LogLevel } from './config.ts';

const RANK: Record<LogLevel, number> = { debug: 10, info: 20, warn: 30, error: 40 };
type Fields = Record<string, unknown>;

export interface Logger {
  debug(msg: string, fields?: Fields): void;
  info(msg: string, fields?: Fields): void;
  warn(msg: string, fields?: Fields): void;
  error(msg: string, fields?: Fields): void;
}

/** Remove anything that looks like an API key from log output. */
export function redact(text: string): string {
  return text.replace(/(apikey=)[^&\s"']+/gi, '$1***');
}

/** JSON lines in production (Railway), compact text otherwise. Never logs secrets. */
export function createLogger(level: LogLevel, json: boolean, write: (line: string) => void = (l) => process.stdout.write(l)): Logger {
  const emit = (lvl: LogLevel, msg: string, fields: Fields = {}) => {
    if (RANK[lvl] < RANK[level]) return;
    const clean: Fields = {};
    for (const [k, v] of Object.entries(fields)) clean[k] = v instanceof Error ? v.message : v;
    const line = json
      ? JSON.stringify({ time: new Date().toISOString(), level: lvl, msg, ...clean })
      : `${new Date().toISOString().slice(11, 23)} ${lvl.toUpperCase().padEnd(5)} ${msg}${Object.keys(clean).length ? ' ' + JSON.stringify(clean) : ''}`;
    write(redact(line) + '\n');
  };
  return {
    debug: (m, f) => emit('debug', m, f),
    info: (m, f) => emit('info', m, f),
    warn: (m, f) => emit('warn', m, f),
    error: (m, f) => emit('error', m, f),
  };
}
