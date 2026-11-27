// Bundles the SDK with esbuild (ADR-001/003). O1-A: src/constants.ts and src/stub-constants.ts are evaluated in Node
// at build time and reach the bundles as literal exports (build/serialize.ts; regexps as literals), so the contract
// objects are not bundled at all. Any other contract import would still get the pruned copies (keep.ts). Outputs:
// stub.min.js + stub.json (CSP sha256), tm.js (IIFE), index.js (ESM), size.json (raw/gzip/brotli bytes).
// O-O1: any esbuild warning fails the build before a file is written (a missing tsconfig base, for one, only warns
// and silently drops the "use strict" prologue).
import { build, type Plugin } from 'esbuild';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { brotliCompressSync, constants as zc, gzipSync } from 'node:zlib';
import { KEEP_COMMON, KEEP_COMMON_STUB, KEEP_CORE, KEEP_STUB, prune } from './keep.ts';
import { serializeModule } from './serialize.ts';

const pkgDir = fileURLToPath(new URL('../../', import.meta.url));
const req = createRequire(join(pkgDir, 'package.json'));
const readJson = (spec: string): unknown => JSON.parse(readFileSync(req.resolve(spec), 'utf8'));

function prunedContracts(keep: readonly string[], keepCommon: readonly string[]): Plugin {
  const constants = readJson('@trackmaru/contracts/schemas/constants.json');
  const common = readJson('@trackmaru/contracts/schemas/common.schema.json');
  return {
    name: 'tm-pruned-contracts',
    setup(b) {
      b.onResolve({ filter: /^@trackmaru\/contracts\/(constants|schemas\/common\.schema\.json)$/ }, (a) => ({ path: a.path, namespace: 'tm-pruned' }));
      b.onLoad({ filter: /.*/, namespace: 'tm-pruned' }, (a) =>
        a.path.endsWith('/constants')
          ? { contents: `export const CONSTANTS = ${JSON.stringify(prune(constants, keep))};`, loader: 'js' }
          : { contents: JSON.stringify(prune(common, keepCommon)), loader: 'json' },
      );
    },
  };
}

const SRC = join(pkgDir, 'src');
/** `./constants.ts` / `./stub-constants.ts` imported from src/ → the module evaluated in Node, serialized. */
function directConstants(): Plugin {
  return {
    name: 'tm-direct-constants',
    setup(b) {
      b.onResolve({ filter: /^\.\/(stub-)?constants\.ts$/ }, (a) =>
        dirname(a.importer) === SRC ? { path: join(SRC, a.path.slice(2)), namespace: 'tm-direct' } : undefined,
      );
      b.onLoad({ filter: /.*/, namespace: 'tm-direct' }, async (a) => ({
        contents: serializeModule((await import(pathToFileURL(a.path).href)) as Record<string, unknown>),
        loader: 'js',
      }));
    },
  };
}

export interface BundleOptions {
  /** esbuild `tsconfig` override (tests only); default = esbuild's own lookup from each source file. */
  tsconfig?: string;
}

async function bundle(entry: string, format: 'iife' | 'esm', keep: readonly string[], keepCommon: readonly string[], version: string, opts: BundleOptions): Promise<string> {
  const r = await build({
    entryPoints: [join(pkgDir, entry)],
    bundle: true,
    minify: true,
    format,
    platform: 'browser',
    target: ['es2020'],
    legalComments: 'none',
    define: { __TM_SDK_VERSION__: JSON.stringify(version) },
    plugins: [directConstants(), prunedContracts(keep, keepCommon)],
    write: false,
    logLevel: 'warning',
    ...(opts.tsconfig === undefined ? {} : { tsconfig: opts.tsconfig }),
  });
  if (r.warnings.length > 0) {
    const list = r.warnings.map((w) => `${w.location ? `${w.location.file}: ` : ''}${w.text}`).join('; ');
    throw new Error(`esbuild warning(s) in ${entry}: ${list}`);
  }
  return r.outputFiles[0]!.text.trim();
}

export type SizeReport = Record<string, { raw: number; gzip: number; brotli: number }>;

export async function bundleAll(outDir: string, opts: BundleOptions = {}): Promise<SizeReport> {
  const { version } = JSON.parse(readFileSync(join(pkgDir, 'package.json'), 'utf8')) as { version: string };
  const files: Record<string, string> = {
    'stub.min.js': await bundle('src/stub.ts', 'iife', KEEP_STUB, KEEP_COMMON_STUB, version, opts),
    'tm.js': await bundle('src/iife.ts', 'iife', KEEP_CORE, KEEP_COMMON, version, opts),
    'index.js': await bundle('src/index.ts', 'esm', KEEP_CORE, KEEP_COMMON, version, opts),
  };
  mkdirSync(outDir, { recursive: true });
  const size: SizeReport = {};
  for (const [name, code] of Object.entries(files)) {
    writeFileSync(join(outDir, name), code);
    const buf = Buffer.from(code, 'utf8');
    size[name] = {
      raw: buf.length,
      gzip: gzipSync(buf, { level: 9 }).length,
      brotli: brotliCompressSync(buf, { params: { [zc.BROTLI_PARAM_QUALITY]: 11 } }).length,
    };
  }
  const stub = files['stub.min.js']!;
  const integrity = `sha256-${createHash('sha256').update(stub, 'utf8').digest('base64')}`;
  writeFileSync(join(outDir, 'stub.json'), `${JSON.stringify({ code: stub, integrity, version, bytes: Buffer.byteLength(stub) }, null, 2)}\n`);
  writeFileSync(join(outDir, 'size.json'), `${JSON.stringify(size, null, 2)}\n`);
  return size;
}
