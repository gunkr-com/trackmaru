// Vitest globalSetup for the serial `ops` project (own per-invocation prefix, own cleanup).
import type { TestProject } from 'vitest/node';
import { cleanupPrefix, newRunPrefix, prepareTemplates } from './pg-templates.ts';

export default async function setup(project: TestProject): Promise<() => Promise<void>> {
  const prefix = newRunPrefix('ops');
  await prepareTemplates(prefix);
  project.provide('tplPrefix', prefix);
  return () => cleanupPrefix(prefix);
}
