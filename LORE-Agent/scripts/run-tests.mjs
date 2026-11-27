// Run the suite against a disposable data vault.  Tests exercise real action
// executors, so importing them in the repository's live memory directory is not
// safe: a fixture can otherwise become the running agent's home or ledger.
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const root = process.cwd();
const scratch = await fs.mkdtemp(path.join(os.tmpdir(), 'lore-test-run-'));
await fs.mkdir(path.join(scratch, 'memory'), { recursive: true });
await fs.mkdir(path.join(scratch, 'logs'), { recursive: true });
const env = {
    ...process.env,
    LORE_DATA_DIR: path.join(scratch, 'memory'),
    LORE_LOG_DIR: path.join(scratch, 'logs')
};

let exitCode = 1;
try {
    const entries = (await fs.readdir(path.join(root, 'test')))
        .filter(name => name.endsWith('.mjs'))
        .sort()
        .map(name => path.join('test', name));
    const result = spawnSync(process.execPath,
        ['--test', '--test-concurrency=1', ...entries],
        { cwd: root, env, stdio: 'inherit' });
    exitCode = result.status ?? 1;
    if (result.error) console.error(result.error);
} finally {
    await fs.rm(scratch, { recursive: true, force: true }).catch(() => {});
}
process.exitCode = exitCode;
