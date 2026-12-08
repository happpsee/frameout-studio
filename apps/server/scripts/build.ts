// Bundles the web server (Express included) into one dependency-free file for Docker.
import { build } from 'esbuild';

await build({
  entryPoints: ['src/index.ts'],
  outfile: 'dist/index.cjs',
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'cjs',
  // import.meta is empty in CommonJS; config.ts resolves paths from its own folder.
  define: { 'import.meta.dirname': '__dirname' },
  logLevel: 'warning',
});

// The studio's project rules from the web app, for the engine API's project routes: the server
// edits a stored project with the same code the page uses. Loaded beside index.cjs.
await build({
  entryPoints: ['../web/src/headless/project-ops.ts'],
  outfile: 'dist/project-ops.mjs',
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'esm',
  loader: { '.css': 'empty', '.png': 'empty', '.svg': 'empty', '.jpg': 'empty', '.webp': 'empty' },
  logLevel: 'warning',
});
