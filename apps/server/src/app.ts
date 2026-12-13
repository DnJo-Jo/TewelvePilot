import { createServer, type Server } from 'node:http';
import { fileURLToPath } from 'node:url';
import type { Config } from './config.ts';
import { createRequestHandler } from './http.ts';
import type { Logger } from './log.ts';
import { createRelay, type Relay } from './relay.ts';
import { ReplayProvider, loadReplayFixture } from './replay.ts';
import { SimulationSource, type MarketDataProvider } from './sources.ts';
import { TwelveDataProvider } from './upstream.ts';

export interface App {
  server: Server;
  relay: Relay;
  source: MarketDataProvider;
  close(): Promise<void>;
}

/** Pick the provider for the data mode. Throws a readable Error on unusable configuration (fail fast). */
export function createProvider(config: Config, log: Logger, fetchImpl?: typeof fetch): MarketDataProvider {
  switch (config.dataMode) {
    case 'simulation':
      return new SimulationSource();
    case 'replay':
      return new ReplayProvider(loadReplayFixture(config.replayDir), { log });
    case 'live':
      return new TwelveDataProvider({
        apiKey: config.apiKey!,
        log,
        ...(config.twelveDataWsUrl ? { wsUrl: config.twelveDataWsUrl } : {}),
        ...(config.twelveDataRestUrl ? { restUrl: config.twelveDataRestUrl } : {}),
        ...(fetchImpl ? { fetchImpl } : {}),
      });
  }
}

export const DEFAULT_STATIC_DIR = fileURLToPath(new URL('../../harness/dist/', import.meta.url));

/** Build the whole server without listening, so tests can start it on an ephemeral port. */
export function createApp(config: Config, log: Logger, options: { staticDir?: string; source?: MarketDataProvider; fetchImpl?: typeof fetch } = {}): App {
  const source: MarketDataProvider = options.source ?? createProvider(config, log, options.fetchImpl);
  const server = createServer();
  const relay = createRelay({ server, source, dataMode: config.dataMode, allowedOrigins: config.allowedOrigins, log });
  const handler = createRequestHandler({
    config,
    log,
    source,
    staticDir: options.staticDir ?? DEFAULT_STATIC_DIR,
    clientCount: () => relay.clientCount(),
    startedAt: Date.now(),
  });
  server.on('request', (req, res) => void handler(req, res));
  server.keepAliveTimeout = 65_000;
  server.headersTimeout = 66_000;

  return {
    server,
    relay,
    source,
    async close() {
      source.close();
      await relay.close();
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeIdleConnections();
      });
    },
  };
}
