// In-memory esbuild bundle of the SYN-B React fixture (examples/synthetic/syn-b/src/main.jsx): React 19 production
// build, one IIFE, minified, no legal comments or source paths. Served by the synthetic server as /app.js.
// Test fixture only (e2e devDependencies react / react-dom / esbuild); nothing here ships.
import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';

const ENTRY = fileURLToPath(new URL('../../examples/synthetic/syn-b/src/main.jsx', import.meta.url));
/** react / react-dom resolve from the e2e package (examples/ has no node_modules). */
const NODE_PATHS = [fileURLToPath(new URL('../node_modules', import.meta.url))];

export async function buildSynBApp(): Promise<string> {
  const r = await build({
    entryPoints: [ENTRY],
    bundle: true,
    write: false,
    format: 'iife',
    platform: 'browser',
    target: 'es2022',
    minify: true,
    legalComments: 'none',
    jsx: 'automatic',
    define: { 'process.env.NODE_ENV': '"production"' },
    nodePaths: NODE_PATHS,
    logLevel: 'silent',
  });
  return r.outputFiles[0]!.text;
}
