import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';

import { atomicWriteJSON } from '../lib/util.js';

let dir;
before(async () => { dir = await fs.mkdtemp(path.join(os.tmpdir(), 'lore-atomic-')); });
after(async () => { await fs.rm(dir, { recursive: true, force: true }); });

// NOTE ON WHAT THIS FILE PROVES.
// The DEMONSTRATED defect is write reordering: concurrent fs.writeFile calls to
// one path complete out of order, so a stale summary can overwrite a newer one.
// ledger.record() fires un-awaited from the body loop on every action while
// recordDeath() fires from the death handler, so this genuinely happens.
//
// A torn READ (a reader seeing a half-written file) is the other classic hazard
// of write-in-place. It did NOT reproduce on this platform even under a hammering
// reader — fs.writeFile is evidently atomic enough here at this payload size. The
// read test below is kept as a standing invariant guard, not as evidence of a bug
// that was observed. Writing via temp-file + rename removes the truncate window
// entirely regardless, which is why the fix uses it.
function bigSummary(tag) {
    const o = {};
    for (let i = 0; i < 4000; i++) {
        o[`action_${tag}_${i}`] = { tries: i, productive: i, totalMs: i * 100, totalYield: i, totalDamage: 0, deaths: 0 };
    }
    return o;
}

test('invariant: concurrent writers never leave the target file unparseable', async () => {
    const file = path.join(dir, 'summary.json');
    await atomicWriteJSON(file, bigSummary('seed'));

    let readsAttempted = 0;
    let readFailures = 0;
    let stop = false;

    // Hammer the file with reads while writers race on it.
    const reader = (async () => {
        while (!stop) {
            try {
                const raw = await fs.readFile(file, 'utf-8');
                readsAttempted++;
                JSON.parse(raw); // a torn write throws here — that is the production bug
            } catch (err) {
                if (err.code === 'ENOENT') continue; // rename window is acceptable
                readFailures++;
            }
        }
    })();

    const writers = [];
    for (let i = 0; i < 25; i++) writers.push(atomicWriteJSON(file, bigSummary(`w${i}`)));
    // A write may legitimately REJECT under sustained reader contention (Windows
    // refuses rename onto an open handle). That is the accepted trade: these files
    // are rewritten every few seconds, so dropping one beats publishing a torn one.
    const outcomes = await Promise.allSettled(writers);
    stop = true;
    await reader;

    assert.ok(readsAttempted > 0, 'reader never observed the file — test proved nothing');
    assert.equal(readFailures, 0,
        `${readFailures}/${readsAttempted} reads saw a torn file — a reader could parse half a write`);
    assert.ok(outcomes.some(o => o.status === 'fulfilled'),
        'every write failed — retry/backoff is too aggressive to make progress');
});

test('atomicWriteJSON round-trips the value', async () => {
    const file = path.join(dir, 'roundtrip.json');
    await atomicWriteJSON(file, { gather_wood: { tries: 7, productive: 4 } });
    assert.deepEqual(JSON.parse(await fs.readFile(file, 'utf-8')), { gather_wood: { tries: 7, productive: 4 } });
});

test('the last concurrent write wins and no temp files are left behind', async () => {
    const file = path.join(dir, 'final.json');
    await Promise.all([
        atomicWriteJSON(file, { n: 1 }),
        atomicWriteJSON(file, { n: 2 }),
        atomicWriteJSON(file, { n: 3 })
    ]);
    assert.deepEqual(JSON.parse(await fs.readFile(file, 'utf-8')), { n: 3 },
        'writes must apply in call order, not race');

    const leftovers = (await fs.readdir(dir)).filter(f => f.includes('.tmp'));
    assert.deepEqual(leftovers, [], `temp files leaked: ${leftovers.join(', ')}`);
});
