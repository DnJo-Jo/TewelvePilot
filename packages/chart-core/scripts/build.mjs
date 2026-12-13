// Build: esbuild bundles (ESM + single-file IIFE) and tsc declarations. No other tooling.
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * esbuild and typescript are devDependencies. Hosts that set NODE_ENV=production (Render does)
 * make `npm install`/`npm ci` skip them, so say that plainly instead of failing with
 * ERR_MODULE_NOT_FOUND deep in the module loader.
 */
async function requireBuildTool(name) {
  try {
    return await import(name);
  } catch (err) {
    if (err?.code !== 'ERR_MODULE_NOT_FOUND') throw err;
    console.error(
      `\nBuild tool "${name}" is not installed.\n` +
      `It is a devDependency, and this install skipped devDependencies ` +
      `(NODE_ENV=${process.env.NODE_ENV ?? 'unset'}).\n` +
      `Install them explicitly:  npm ci --include=dev\n`,
    );
    process.exit(1);
  }
}

const { build } = await requireBuildTool('esbuild');

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const dist = join(root, 'dist');
rmSync(dist, { recursive: true, force: true });

const common = { bundle: true, platform: 'neutral', target: 'es2022', sourcemap: true, legalComments: 'none', logLevel: 'warning' };

await Promise.all([
  // Main entry: core + renderer, DOM-free (safe in Node).
  build({ ...common, entryPoints: [join(root, 'src/index.ts')], format: 'esm', outfile: join(dist, 'index.js') }),
  // Everything incl. DOM facade, as one ES module file.
  build({ ...common, entryPoints: [join(root, 'src/dom/index.ts')], format: 'esm', outfile: join(dist, 'dom.js') }),
  // Same, as a single minified <script> file exposing window.TwelvePilotChart.
  build({
    ...common,
    entryPoints: [join(root, 'src/dom/index.ts')],
    format: 'iife',
    globalName: 'TwelvePilotChart',
    minify: true,
    outfile: join(dist, 'twelvepilot-chart.min.js'),
  }),
]);

const require = createRequire(import.meta.url);
let tsc;
try {
  tsc = require.resolve('typescript/bin/tsc');
} catch {
  console.error('\nBuild tool 	ypescript is not installed (a devDependency). Install them explicitly:  npm ci --include=dev\n');
  process.exit(1);
}
execFileSync(process.execPath, [tsc, '-p', join(root, 'tsconfig.build.json')], { stdio: 'inherit' });

// tsc keeps the `.ts` specifiers we use in source (Node runs .ts natively); published
// declarations must use `.js` so any consumer's TypeScript can resolve them.
const rewrite = (dir) => {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) rewrite(path);
    else if (entry.name.endsWith('.d.ts')) {
      const text = readFileSync(path, 'utf8');
      writeFileSync(path, text.replace(/(from\s+['"]\.{1,2}\/[^'"]+)\.ts(['"])/g, '$1.js$2'));
    }
  }
};
rewrite(join(dist, 'types'));

for (const file of ['index.js', 'dom.js', 'twelvepilot-chart.min.js', 'types/index.d.ts', 'types/dom/index.d.ts']) {
  console.log(`  dist/${file}  ${(statSync(join(dist, file)).size / 1024).toFixed(1)} kB`);
}
