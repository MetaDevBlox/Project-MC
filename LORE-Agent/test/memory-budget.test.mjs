import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';

import { capMemoryText, formatGroundedDeathRecord, MAX_INJECT_CHARS } from '../lib/memory.js';

const run = promisify(execFile);
const memoryUrl = JSON.stringify(new URL('../lib/memory.js', import.meta.url).href);

// memory.js resolves MEMORY_DIR from process.cwd() at module load, so any test that
// exercises its filesystem paths MUST run in a child process with an isolated cwd.
// Running them in-process reads and writes the LIVE vault that the agent uses —
// which corrupts a running agent's context and can delete its embedding cache.
async function inIsolatedVault(body) {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'lore-vault-'));
    await fs.mkdir(path.join(dir, 'memory'), { recursive: true });
    const probe = path.join(dir, 'probe.mjs');
    await fs.writeFile(probe, `
        const memory = await import(${memoryUrl});
        const fs = await import('node:fs/promises');
        const path = await import('node:path');
        const MEM = path.join(process.cwd(), 'memory');
        ${body}
    `);
    try {
        const { stdout } = await run(process.execPath, [probe], {
            cwd: dir, timeout: 20000,
            env: {
                ...process.env,
                LORE_DATA_DIR: path.join(dir, 'memory'),
                LORE_LOG_DIR: path.join(dir, 'logs')
            }
        });
        return JSON.parse(stdout.trim().split('\n').pop());
    } finally {
        await fs.rm(dir, { recursive: true, force: true });
    }
}

// --- #8: prompt budget -------------------------------------------------------
// Measured against num_ctx 4096: persona ~1169 tokens + statePrompt ~600 + matrix
// ~125 leaves roughly 2200 for memory. retrieveRelevant injects 3 files from each
// of 3 prefixes; reflections are generated at maxTokens 400 and journals at 250, so
// uncapped injection overruns the window. Ollama then truncates from the front,
// dropping the persona and the PHYSICAL STATE MATRIX the firewall depends on.

test('capMemoryText leaves short memories untouched', () => {
    const short = '## Journal\nQuiet day. Chopped wood.';
    assert.equal(capMemoryText(short), short);
});

test('capMemoryText truncates an oversized memory and marks it', () => {
    const huge = 'x'.repeat(MAX_INJECT_CHARS * 3);
    const out = capMemoryText(huge);
    assert.ok(out.length < huge.length, 'oversized memory was not truncated');
    assert.ok(out.length <= MAX_INJECT_CHARS + 40, `cap overshot: ${out.length} chars`);
    assert.match(out, /truncated/i, 'truncation must be visible to the model, not silent');
});

test('death memory contains only supplied telemetry and explicitly rejects inferred tactics', () => {
    const record = formatGroundedDeathRecord({
        cause: 'LORE was shot by Skeleton', timeOfDay: 18000,
        position: { x: 12.4, y: 64, z: -8.7 },
        inventory: ['1x wooden_sword'], nearbyEntities: ['skeleton at 7 blocks']
    });
    assert.match(record, /LORE was shot by Skeleton/);
    assert.match(record, /X:12 Y:64 Z:-9/);
    assert.match(record, /1x wooden_sword/);
    assert.match(record, /observations only/i);
    assert.match(record, /No mechanic.*tactical rule is inferred/i);
    assert.ok(!/should|always|better defense|carry a/i.test(record),
        'the record must not manufacture a behavioral command');
});

test('compileMemory caps each injected file so a runaway reflection cannot eat num_ctx', async () => {
    const result = await inIsolatedVault(`
        const big = 'y'.repeat(${MAX_INJECT_CHARS} * 4);
        await fs.writeFile(path.join(MEM, 'failure_reflection_1.md'), '# tragedy\\n' + big);
        await fs.writeFile(path.join(MEM, 'breakthrough_1_probe.md'), '# breakthrough\\n' + big);
        const out = await memory.compileMemory({ maxTragedies: 8, maxBreakthroughs: 8 });
        console.log(JSON.stringify({ t: out.tragedies.length, b: out.breakthroughs.length }));
    `);
    assert.ok(result.t < MAX_INJECT_CHARS * 4, `tragedy text injected uncapped (${result.t} chars)`);
    assert.ok(result.b < MAX_INJECT_CHARS * 4, `breakthrough text injected uncapped (${result.b} chars)`);
});

// --- #11: embedding cache ----------------------------------------------------
// Measured on this project's own archived cache: 126 files, 1.2 MB, 10.96 ms per
// JSON.parse — and that parse ran on EVERY retrieval while the vault only grows.

test('loadEmbedCache parses the cache once per process, not once per retrieval', async () => {
    const result = await inIsolatedVault(`
        await fs.writeFile(path.join(MEM, '.embeddings.json'), JSON.stringify({ 'seed.md': [0.1, 0.2] }));
        const first = await memory.loadEmbedCache();
        // Change the file underneath: a memoized loader must not observe this.
        await fs.writeFile(path.join(MEM, '.embeddings.json'), JSON.stringify({ 'other.md': [9, 9] }));
        const second = await memory.loadEmbedCache();
        console.log(JSON.stringify({
            sameObject: first === second,
            keptSeed: !!second['seed.md'],
            sawOther: !!second['other.md']
        }));
    `);
    assert.equal(result.sameObject, true, 'each call allocated a fresh parse of the whole cache');
    assert.equal(result.keptSeed, true, 're-read the cache from disk instead of reusing the parsed copy');
    assert.equal(result.sawOther, false, 'observed a disk change it should have been holding in memory');
});
