// Ops test child (I-DEL-04 / FX-15(a)): the real production server, but the process SIGKILLs itself right after the
// ledger line is fsynced and before the DB transaction. Test-only hook passed in code, never through env.
import { loadConfig } from '../../src/config.ts';
import { startServer } from '../../src/server.ts';

await startServer(loadConfig(process.env), { ledgerHooks: { afterFsync: () => void process.kill(process.pid, 'SIGKILL') } });
