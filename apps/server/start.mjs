// Production entry point. Plain JavaScript on purpose:
//  1. it can check the runtime BEFORE any .ts file is loaded (fail fast with a clear message on a
//     Node build without type stripping, see scripts/check-node.mjs);
//  2. it runs the server in THIS process, so a platform's SIGTERM reaches the graceful-shutdown
//     handler directly. Verified on Linux (2026-12-13): SIGTERM sent to an `npm start` wrapper did
//     NOT reach the Node server, which kept running with its clients connected.
import '../../scripts/check-node.mjs';
await import('./src/index.ts');
