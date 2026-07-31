import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs/promises';
import { fileURLToPath } from 'url';
import path from 'path';

const here = path.dirname(fileURLToPath(import.meta.url));
const read = f => fs.readFile(path.join(here, '..', f), 'utf-8');

test('spawn bootstrap resumes prior objective and stamps a fresh matrix (Task 3 wiring)', async () => {
    const bot = await read('bot.js');
    assert.ok(bot.includes('readLatestMatrix'), 'cold boot must read the last trusted matrix');
    assert.ok(/status\.currentGoal = prior\.active_objective/.test(bot), 'prior objective must be resumed');
    assert.ok(/appendMatrix\(journalPath, memDir, buildMatrix\(bot/.test(bot),
        'spawn must stamp a fresh matrix through the validating appendMatrix path');
});

test('spawn stamp retries on missed world-state packets instead of giving up or stamping placeholders', async () => {
    const bot = await read('bot.js');
    assert.ok(bot.includes('⚠️ Telemetry Bootstrap Delayed — Retrying...'),
        'a delayed bootstrap must log the retry warning, not throw');
    assert.ok(/if \(!bot\.entity\) throw/.test(bot),
        'a not-yet-loaded entity must trigger a retry — buildMatrix would otherwise stamp a fake [0,0,0] snapshot');
    assert.ok(/SPAWN_STAMP_RETRIES/.test(bot), 'retries must be bounded, not infinite');
});

test('dawn rollover seals the day into the Chronicle through the anchored matrix block', async () => {
    const planner = await read('lib/planner.js');
    assert.ok(/dayNumber > lastJournalDay/.test(planner), 'dawn transition must be detected in the mind loop');
    assert.ok(/writeDawnJournal\(bot, systemPrompt\)/.test(planner), 'dawn must write the prose journal');
    assert.ok(/appendMatrix\(path\.join\(memDir, filename\), memDir, buildMatrix\(bot/.test(planner),
        'the dawn journal must receive the deterministic matrix block');
    const tm = await read('lib/telemetry-matrix.js');
    assert.ok(tm.includes('<!-- TELEMETRY MATRIX'), 'appendMatrix owns the strict comment anchor');
});
