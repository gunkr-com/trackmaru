// M2-10 run plan and CLI arguments (harness §2, ADR-016 measurement conditions).
import type { Mode } from './analyze.ts';

export type Engine = 'chromium' | 'webkit' | 'firefox';
export type Env = 'darwin' | 'linux';
export interface Args {
  engines: Engine[];
  env: Env;
  bundles: number;
  sections: 50 | 200;
  windowMs: number;
  settleMs: number;
  cpu: Array<1 | 4>;
  smoke: boolean;
  out: string;
  expectSha: string | null;
  errors: boolean;
}
export interface PlanItem {
  engine: Engine;
  cpu: 1 | 4;
  bundle: number;
  order: Mode[];
}

const MODES: Mode[] = ['A', 'B', 'C', 'D'];
export const rotation = (i: number): Mode[] => MODES.map((_, k) => MODES[(k + i) % 4]!);

export function parseArgs(argv: readonly string[]): Args {
  const get = (k: string) => {
    const i = argv.indexOf(k);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const has = (k: string) => argv.includes(k);
  const engines = (get('--engines') ?? '').split(',').filter(Boolean) as Engine[];
  if (engines.length === 0 || engines.some((e) => !['chromium', 'webkit', 'firefox'].includes(e))) throw new Error(`--engines must list chromium,webkit,firefox: ${get('--engines')}`);
  const env = get('--env') as Env;
  if (env !== 'darwin' && env !== 'linux') throw new Error(`--env must be darwin or linux: ${env}`);
  const out = get('--out');
  if (!out) throw new Error('--out is required');
  const sections = Number(get('--sections') ?? 200);
  if (sections !== 50 && sections !== 200) throw new Error(`--sections must be 50 or 200: ${sections}`);
  const expectSha = get('--expect-sha') ?? null;
  if (expectSha !== null && !/^[0-9a-f]{64}$/.test(expectSha)) throw new Error('--expect-sha must be 64 lowercase hex chars');
  const smoke = has('--smoke');
  return {
    engines,
    env,
    out,
    sections,
    expectSha,
    smoke,
    errors: has('--errors'),
    bundles: smoke ? 1 : Number(get('--bundles') ?? 5),
    windowMs: smoke ? 1000 : 5000,
    settleMs: 1000,
    cpu: smoke ? [1] : [1, 4],
  };
}

export function buildPlan(a: Args): PlanItem[] {
  if (a.env === 'darwin' && a.engines.includes('firefox')) throw new Error('firefox runs only in the Linux container (macOS Playwright Firefox cannot launch): unsupported environment');
  const out: PlanItem[] = [];
  for (const engine of a.engines)
    for (const cpu of a.cpu) {
      if (cpu === 4 && engine !== 'chromium') continue;
      for (let b = 0; b < a.bundles; b++) out.push({ engine, cpu, bundle: b, order: rotation(b) });
    }
  return out;
}
