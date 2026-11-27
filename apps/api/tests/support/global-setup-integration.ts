// Vitest globalSetup for the `integration` project: builds this invocation's own template DBs once and removes
// them (and any leftover clones of this run) at the end. Fails (never skips) without DB (ADR-005).
import type { TestProject } from 'vitest/node';
import { cleanupPrefix, newRunPrefix, prepareTemplates } from './pg-templates.ts';

export default async function setup(project: TestProject): Promise<() => Promise<void>> {
  const prefix = newRunPrefix('int');
  await prepareTemplates(prefix);
  project.provide('tplPrefix', prefix);
  return () => cleanupPrefix(prefix);
}

declare module 'vitest' {
  export interface ProvidedContext {
    tplPrefix: string;
  }
}
