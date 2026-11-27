// Per-test-file isolated database cloned from the project template.
import { randomBytes } from 'node:crypto';
import { inject } from 'vitest';
import { APP_CRED, MIGRATOR_CRED, adminQuery, cloneDatabase, dropDatabase, urlFor } from './pg-templates.ts';

export interface TestDb {
  name: string;
  appUrl: string;
  migratorUrl: string;
  admin(sql: string, params?: unknown[]): Promise<{ rows: Record<string, unknown>[]; rowCount: number | null }>;
  drop(): Promise<void>;
}

export async function createTestDb({ migrated = true } = {}): Promise<TestDb> {
  const prefix = inject('tplPrefix');
  const name = `${prefix}_c${randomBytes(4).toString('hex')}`;
  await cloneDatabase(`${prefix}_${migrated ? 'mig' : 'base'}`, name);
  return {
    name,
    appUrl: urlFor(name, APP_CRED),
    migratorUrl: urlFor(name, MIGRATOR_CRED),
    admin: (sql, params = []) => adminQuery(name, sql, params),
    drop: () => dropDatabase(name),
  };
}

// Point-in-time copy of an isolated test DB (M3 backup / restore rehearsals). The source must have no open
// connections (close servers and pools first). The copy shares the run prefix, so the run cleanup drops it too.
export async function snapshotDb(src: TestDb): Promise<TestDb> {
  const name = `${src.name}_s${randomBytes(3).toString('hex')}`;
  await cloneDatabase(src.name, name);
  return {
    name,
    appUrl: urlFor(name, APP_CRED),
    migratorUrl: urlFor(name, MIGRATOR_CRED),
    admin: (sql, params = []) => adminQuery(name, sql, params),
    drop: () => dropDatabase(name),
  };
}
