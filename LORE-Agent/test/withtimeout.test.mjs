import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';

import { withTimeout } from '../lib/util.js';

const run = promisify(execFile);

async function runScript(source) {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'lore-timeout-'));
    const file = path.join(dir, 'probe.mjs');
    await fs.writeFile(file, source);
    try {
        const startedAt = Date.now();
        const { stdout } = await run(process.execPath, [file], { timeout: 30000 });
        return { stdout, elapsed: Date.now() - startedAt };
    } finally {
        await fs.rm(dir, { recursive: true, force: true });
    }
}

const utilUrl = () => JSON.stringify(new URL('../lib/util.js', import.meta.url).href);

// An uncleared timer keeps the event loop alive for its full duration. The agent
// uses 60s ceilings (skill runs, corpse runs), so every call pins its closure and
// blocks clean shutdown long after the raced promise already settled.
test('a settled withTimeout does not keep the event loop alive', async () => {
    const { stdout, elapsed } = await runScript(`
        const { withTimeout } = await import(${utilUrl()});
        await withTimeout(Promise.resolve('fast'), 60000, 'probe');
        console.log('DONE');
    `);
    assert.match(stdout, /DONE/);
    assert.ok(elapsed < 10000,
        `process stayed alive ${elapsed}ms after settling — the 60s timer was never cleared`);
});

test('withTimeout still resolves the underlying value', async () => {
    assert.equal(await withTimeout(Promise.resolve('value'), 1000, 'probe'), 'value');
});

test('withTimeout still rejects when the operation exceeds its ceiling', async () => {
    await assert.rejects(
        withTimeout(new Promise(r => setTimeout(r, 500)), 50, 'slow-op'),
        /slow-op timed out after 50ms/
    );
});

test('withTimeout propagates the underlying rejection unchanged', async () => {
    await assert.rejects(
        withTimeout(Promise.reject(new Error('real failure')), 1000, 'probe'),
        /real failure/
    );
});
