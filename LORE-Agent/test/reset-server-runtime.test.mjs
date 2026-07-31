import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { planServerReset, performServerReset } from '../scripts/reset-server-runtime.mjs';

async function fixture() {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'lore-server-reset-'));
    await fs.writeFile(path.join(dir, 'server.properties'), 'level-name=lore-world-5\nserver-port=55555\n');
    await fs.writeFile(path.join(dir, 'usercache.json'), '[{"name":"old"}]');
    for (const name of ['logs', 'crash-reports', 'world', 'lore-world-4', 'lore-world-5', 'libraries', 'versions']) {
        await fs.mkdir(path.join(dir, name), { recursive: true });
        await fs.writeFile(path.join(dir, name, 'probe'), name);
    }
    return dir;
}

test('server reset preview removes generated history but preserves runtime dependencies and current world', async () => {
    const dir = await fixture();
    const plan = await planServerReset(dir);
    const names = plan.targets.map(target => path.basename(target)).sort();
    assert.deepEqual(names, ['crash-reports', 'logs', 'lore-world-4', 'world']);
    assert.equal(plan.currentLevel, 'lore-world-5');
});

test('include-current creates a true fresh-world reset and clears the player cache', async () => {
    const dir = await fixture();
    const plan = await performServerReset(dir, { includeCurrent: true });
    assert.ok(plan.targets.some(target => path.basename(target) === 'lore-world-5'));
    assert.equal(await fs.readFile(path.join(dir, 'usercache.json'), 'utf8'), '[]\n');
    await assert.rejects(fs.access(path.join(dir, 'lore-world-5')));
    await fs.access(path.join(dir, 'libraries', 'probe'));
    await fs.access(path.join(dir, 'versions', 'probe'));
});
