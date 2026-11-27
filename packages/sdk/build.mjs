// SDK build (see src/build/bundle.ts). Node ≥ 24.12 strips TypeScript types natively.
import { bundleAll } from './src/build/bundle.ts';

const size = await bundleAll('dist');
for (const [f, s] of Object.entries(size)) console.log(`dist/${f} raw ${s.raw} B, gzip ${s.gzip} B, brotli ${s.brotli} B`);
