import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs/promises';
import os from 'os';
import path from 'path';

import * as ledger from '../lib/ledger.js';

async function freshLedger() {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'meta-ledger-'));
    await fs.mkdir(path.join(dir, 'memory'), { recursive: true });
    await ledger.initLedger(dir);
    return dir;
}

test('record aggregates into statsFor', async () => {
    await freshLedger();
    ledger.setDay(0);
    await ledger.record({ action: 'gather_wood', ms: 60000, yield: 6, damage: 0, moved: true, night: false, productive: true });
    await ledger.record({ action: 'gather_wood', ms: 60000, yield: 0, damage: 4, moved: false, night: true, productive: false });
    const s = ledger.statsFor('gather_wood');
    assert.equal(s.tries, 2);
    assert.equal(s.productiveRate, 0.5);
    assert.equal(s.yieldPerMin, 3); // 6 items over 2 minutes
    assert.equal(s.damagePerTry, 2);
    assert.equal(s.deaths, 0);
});

test('statsFor returns null for unknown action', async () => {
    await freshLedger();
    assert.equal(ledger.statsFor('never_ran'), null);
});

test('recordDeath attributes to the most recent action', async () => {
    await freshLedger();
    ledger.setDay(0);
    await ledger.record({ action: 'fight', ms: 5000, yield: 0, damage: 10, moved: false, night: true, productive: false });
    await ledger.recordDeath();
    assert.equal(ledger.statsFor('fight').deaths, 1);
});

test('countTrials counts records for an action since a day', async () => {
    await freshLedger();
    ledger.setDay(0);
    await ledger.record({ action: 'skill:night_moat', ms: 1000, yield: 0, damage: 0, moved: false, night: false, productive: true });
    ledger.setDay(1);
    await ledger.record({ action: 'skill:night_moat', ms: 1000, yield: 2, damage: 0, moved: false, night: false, productive: true });
    await ledger.record({ action: 'gather_wood', ms: 1000, yield: 2, damage: 0, moved: false, night: false, productive: true });
    assert.equal(await ledger.countTrials('skill:night_moat', 0), 2);
    assert.equal(await ledger.countTrials('skill:night_moat', 1), 1);
});

test('formatForPrompt lists worst performers with >=3 tries', async () => {
    await freshLedger();
    ledger.setDay(0);
    for (let i = 0; i < 3; i++) await ledger.record({ action: 'explore', ms: 30000, yield: 0, damage: 3, moved: true, night: false, productive: false });
    for (let i = 0; i < 3; i++) await ledger.record({ action: 'mine_stone', ms: 30000, yield: 8, damage: 0, moved: false, night: false, productive: true });
    const text = ledger.formatForPrompt(1);
    assert.ok(text.includes('explore'), `worst first: ${text}`);
    assert.ok(!text.includes('mine_stone'));
});

test('formatForPrompt with no data explains itself', async () => {
    await freshLedger();
    assert.equal(ledger.formatForPrompt(3), 'No actions with enough data yet.');
});

// --- no-op integrity ------------------------------------------------------------
// Measured: reflex-forced flee left `flee: 57 tries, 3 productive` in the lifetime
// summary — 54 of those were 0ms "nothing to flee from" returns. That artifact made
// flee a permanent "worst performer" in Lab prompts, spending real experiment budget
// on a statistic. No-ops stay in the day files as diagnostics; they are not attempts.

test('noop records are kept as evidence but never pollute the stats', async () => {
    const dir = await freshLedger();
    ledger.setDay(0);
    await ledger.record({ action: 'flee', ms: 0, yield: 0, damage: 0, moved: false, night: true, productive: false, noop: true });
    await ledger.record({ action: 'flee', ms: 4000, yield: 0, damage: 0, moved: true, night: true, productive: true });
    const s = ledger.statsFor('flee');
    assert.equal(s.tries, 1, 'a 0ms nothing-to-flee-from no-op must not count as a flee attempt');
    assert.equal(s.productiveRate, 1);
    const day = await fs.readFile(path.join(dir, 'memory', 'ledger-0.jsonl'), 'utf-8');
    assert.equal(day.trim().split('\n').length, 2, 'the no-op still lands in the day file for diagnostics');
    assert.equal((await ledger.statsSince('flee', 0)).tries, 1, 'windowed stats skip no-ops too');
    assert.equal(await ledger.countTrials('flee', 0), 1, 'a no-op is not a trial');
});

test('a noop is not a death-attribution target', async () => {
    await freshLedger();
    ledger.setDay(0);
    await ledger.record({ action: 'mine_stone', ms: 9000, yield: 3, damage: 0, moved: false, night: false, productive: true });
    await ledger.record({ action: 'flee', ms: 0, yield: 0, damage: 0, moved: false, night: true, productive: false, noop: true });
    await ledger.recordDeath();
    assert.equal(ledger.statsFor('mine_stone').deaths, 1,
        'the death belongs to the last REAL action, not the instant no-op that ran after it');
});

// --- windowed deaths --------------------------------------------------------------
// statsSince hardcoded deaths: 0, so a Lab experiment that killed the agent during
// its trial window could still clear the adopt floors on yield alone.

test('recordDeath writes a windowed marker so experiment judging can see deaths', async () => {
    await freshLedger();
    ledger.setDay(3);
    await ledger.record({ action: 'skill:moat', ms: 5000, yield: 2, damage: 0, moved: false, night: true, productive: true });
    await ledger.recordDeath();
    const windowed = await ledger.statsSince('skill:moat', 3);
    assert.equal(windowed.deaths, 1, 'statsSince must report deaths inside the window, not hardcode 0');
    assert.equal(windowed.tries, 1, 'the death marker itself is not an extra try');
    assert.equal(await ledger.countTrials('skill:moat', 3), 1, 'death markers are not trials');
});

test('statsSince aggregates only records from the given day onward', async () => {
    await freshLedger();
    ledger.setDay(0);
    await ledger.record({ action: 'skill:moat', ms: 60000, yield: 0, damage: 5, moved: false, night: true, productive: false });
    ledger.setDay(1);
    await ledger.record({ action: 'skill:moat', ms: 60000, yield: 6, damage: 0, moved: false, night: false, productive: true });
    const windowed = await ledger.statsSince('skill:moat', 1);
    assert.equal(windowed.tries, 1);
    assert.equal(windowed.productiveRate, 1);
    assert.equal(windowed.yieldPerMin, 6);
    const lifetime = ledger.statsFor('skill:moat');
    assert.equal(lifetime.tries, 2);
});
