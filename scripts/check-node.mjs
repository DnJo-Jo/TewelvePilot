// Preflight (runs before `npm start` and `npm test`): TwelvePilot runs its TypeScript directly
// through Node's built-in type stripping. Some distribution builds of Node (observed: Kali's
// nodejs 24.19.0 package, 2026-12-13) are compiled without it and would fail later with a
// cryptic ERR_UNKNOWN_FILE_EXTENSION. Fail fast with a clear message instead.
const [major] = process.versions.node.split('.').map(Number);
const problems = [];
if (major !== 24) problems.push(`Node ${process.version} found; this project is pinned to Node 24.x (package.json engines, .nvmrc).`);
if (!process.features?.typescript) problems.push(`This Node build (${process.execPath}) has no built-in TypeScript type stripping (process.features.typescript is false). Use an official Node.js 24 binary from nodejs.org (distribution packages may omit it).`);
if (problems.length) {
  console.error(`Unsupported Node runtime:\n${problems.map((p) => `  - ${p}`).join('\n')}`);
  process.exit(1);
}
