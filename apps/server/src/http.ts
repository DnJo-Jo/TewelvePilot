import { createReadStream, existsSync, statSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { extname, join, normalize, resolve, sep } from 'node:path';
import type { ApiError, ConfigResponse, HealthResponse, HistoryResponse, WireCandle } from '@twelvepilot/protocol';
import { isValidSymbol, type Config } from './config.ts';
import type { Logger } from './log.ts';
import type { MarketDataProvider } from './sources.ts';
import { HISTORY_INTERVALS, UpstreamError, isHistoryInterval } from './twelvedata.ts';

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
};

const SECURITY_HEADERS: Record<string, string> = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Content-Security-Policy': "default-src 'self'; connect-src 'self' ws: wss:; img-src 'self' data:; style-src 'self'; script-src 'self'; frame-ancestors 'self'",
};

const MAX_LIMIT = 2_000;

export interface HttpDeps {
  config: Config;
  log: Logger;
  source: MarketDataProvider;
  staticDir: string;
  clientCount: () => number;
  startedAt: number;
}

function json(res: ServerResponse, status: number, body: unknown, cache = 'no-store'): void {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': cache, ...SECURITY_HEADERS });
  res.end(JSON.stringify(body));
}

function fail(res: ServerResponse, status: number, code: string, message: string): void {
  json(res, status, { error: { code, message } } satisfies ApiError);
}

/** Resolve a URL path inside `root`, or null if it escapes it (path traversal). */
export function safeStaticPath(root: string, urlPath: string): string | null {
  let decoded: string;
  try {
    decoded = decodeURIComponent(urlPath);
  } catch {
    return null;
  }
  if (decoded.includes('\0')) return null;
  // Reject any '..' segment outright (either slash). path.normalize would clamp '/../x' to '/x' on
  // POSIX but not on Windows; refusing it keeps the behaviour identical on every platform.
  if (/(^|[\\/])\.\.([\\/]|$)/.test(decoded)) return null;
  const base = resolve(root);
  const target = resolve(base, '.' + normalize('/' + decoded));
  return target === base || target.startsWith(base + sep) ? target : null;
}

export function createRequestHandler(deps: HttpDeps) {
  const { config, log } = deps;

  async function history(url: URL, res: ServerResponse): Promise<void> {
    const symbol = (url.searchParams.get('symbol') ?? '').trim().toUpperCase();
    const interval = url.searchParams.get('interval') ?? '';
    const limit = Number(url.searchParams.get('limit') ?? 500);
    if (!isValidSymbol(symbol)) return fail(res, 400, 'invalid_symbol', 'Query parameter "symbol" is missing or invalid');
    if (!isHistoryInterval(interval)) return fail(res, 400, 'invalid_interval', `interval must be one of ${HISTORY_INTERVALS.join(', ')}`);
    if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) return fail(res, 400, 'invalid_limit', `limit must be 1-${MAX_LIMIT}`);

    // Caching / coalescing (quota protection) is the provider's job: only metered providers need it.
    const candles: WireCandle[] = await deps.source.history(symbol, interval, limit);
    const body: HistoryResponse = { symbol, interval, source: deps.source.kind, candles };
    json(res, 200, body);
  }

  function serveStatic(pathname: string, res: ServerResponse): void {
    const file = safeStaticPath(deps.staticDir, pathname === '/' ? '/index.html' : pathname);
    if (!file) return fail(res, 400, 'bad_path', 'Invalid path');
    const target = existsSync(file) && statSync(file).isFile() ? file : null;
    if (!target) {
      if (!existsSync(join(deps.staticDir, 'index.html'))) {
        return fail(res, 404, 'harness_not_built', 'Harness not built: run `npm run build`');
      }
      return fail(res, 404, 'not_found', `No route for ${pathname}`);
    }
    res.writeHead(200, {
      'Content-Type': MIME[extname(target)] ?? 'application/octet-stream',
      'Cache-Control': 'no-cache',
      ...SECURITY_HEADERS,
    });
    createReadStream(target).pipe(res);
  }

  return async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const started = performance.now();
    const url = new URL(req.url ?? '/', 'http://localhost');
    res.on('finish', () => {
      if (url.pathname.startsWith('/api/')) {
        log.info(`${req.method} ${url.pathname} ${res.statusCode}`, { ms: Math.round(performance.now() - started) });
      }
    });
    try {
      if (req.method !== 'GET' && req.method !== 'HEAD') return fail(res, 405, 'method_not_allowed', 'Only GET is supported');
      switch (url.pathname) {
        case '/api/health':
          return json(res, 200, {
            status: 'ok',
            dataMode: config.dataMode,
            uptimeSeconds: Math.round((Date.now() - deps.startedAt) / 1000),
            clients: deps.clientCount(),
            upstream: deps.source.status(),
          } satisfies HealthResponse);
        case '/api/config':
          return json(res, 200, {
            dataMode: config.dataMode,
            sourceLabel: deps.source.label,
            intervals: [...HISTORY_INTERVALS],
            symbols: deps.source.availableSymbols?.() ?? config.symbols,
          } satisfies ConfigResponse);
        case '/api/history':
          return await history(url, res);
      }
      if (url.pathname.startsWith('/api/')) return fail(res, 404, 'not_found', `No route for ${url.pathname}`);
      return serveStatic(url.pathname, res);
    } catch (err) {
      if (err instanceof UpstreamError) {
        log.warn('Upstream error', { code: err.code, err });
        return fail(res, err.status, err.code, err.message);
      }
      log.error('Request failed', { err });
      if (!res.headersSent) fail(res, 500, 'internal_error', 'Internal server error');
      else res.end();
    }
  };
}
