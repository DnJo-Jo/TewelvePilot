// Bundles the harness with esbuild (resolving chart-core from source) and copies static files.
import { cpSync, mkdirSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { context, build } from 'esbuild';

const root = dirname(fileURLToPath(import.meta.url));
const dist = join(root, 'dist');
const watch = process.argv.includes('--watch');

rmSync(dist, { recursive: true, force: true });
mkdirSync(dist, { recursive: true });
const copyStatic = () => cpSync(join(root, 'public'), dist, { recursive: true });
copyStatic();

const options = {
  entryPoints: [join(root, 'src/main.ts')],
  outfile: join(dist, 'main.js'),
  bundle: true,
  format: 'esm',
  target: 'es2022',
  platform: 'browser',
  conditions: ['source'],
  sourcemap: true,
  minify: !watch,
  logLevel: 'info',
  plugins: [{ name: 'copy-static', setup: (b) => b.onEnd(copyStatic) }],
};

// The single-file script bundle (window.TwelvePilotChart) for the plain-JS / iframe embed demo.
await build({
  entryPoints: [join(root, '../../packages/chart-core/src/dom/index.ts')],
  outfile: join(dist, 'twelvepilot-chart.min.js'),
  bundle: true, format: 'iife', globalName: 'TwelvePilotChart', target: 'es2022', minify: true, logLevel: 'warning',
});

if (watch) {
  const ctx = await context(options);
  await ctx.watch();
  console.log('[harness] watching for changes…');
} else {
  await build(options);
}
