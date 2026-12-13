import { createApp } from './app.ts';
import { loadDotEnv, parseConfig } from './config.ts';
import { createLogger } from './log.ts';

loadDotEnv();
const { config, errors } = parseConfig(process.env);
if (!config) {
  console.error(`Invalid configuration:\n${errors.map((e) => `  - ${e}`).join('\n')}`);
  process.exit(1);
}

const log = createLogger(config.logLevel, config.production);
let app: ReturnType<typeof createApp>;
try {
  app = createApp(config, log);
} catch (err) {
  // e.g. DATA_MODE=replay without recorded fixtures: refuse to start rather than serve nothing.
  console.error(`Invalid configuration:\n  - ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
}

app.server.on('error', (err: NodeJS.ErrnoException) => {
  log.error(err.code === 'EADDRINUSE' ? `Port ${config.port} is already in use` : 'Server error', { err });
  process.exit(1);
});

app.server.listen(config.port, () => {
  log.info('TwelvePilot server listening', {
    url: `http://localhost:${config.port}`,
    dataMode: config.dataMode,
    symbols: config.symbols,
  });
  if (config.dataMode === 'simulation') log.info('SIMULATION mode: all ticks and history are synthetic and labelled as such (no recording found; set DATA_MODE=live for real data)');
  if (config.dataMode === 'replay') log.info(`REPLAY mode: ${app.source.label}`);
});

let stopping = false;
async function shutdown(signal: string): Promise<void> {
  if (stopping) return;
  stopping = true;
  log.info(`${signal} received, shutting down`);
  const force = setTimeout(() => process.exit(1), 10_000);
  force.unref();
  await app.close();
  log.info('Shutdown complete');
  process.exit(0);
}
process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));
