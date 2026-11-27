import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import {
    initFlightRecorder, recordDecision, resolveDecision, cancelDecision, pendingCount, PENDING_CAP
} from '../lib/flight-recorder.js';

// The flight recorder: every LLM planning decision (full prompts + raw reply)
// joined with its measured outcome, appended to memory/decisions-<day>.jsonl.
// This is the training-data engine for the fine-tuning flywheel — the agent's
// lived experience becoming weights. Every day it doesn't exist is data lost.

let dir;

async function readDay(day) {
    const text = await fs.readFile(path.join(dir, 'memory', `decisions-${day}.jsonl`), 'utf-8');
    return text.trim().split('\n').map(l => JSON.parse(l));
}

before(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'lore-flight-'));
    await initFlightRecorder(dir);
});

test('a decision resolves into one joined line with prompts, reply, and outcome', async () => {
    const id = recordDecision({
        day: 3, sig: 'day|exposed|clear', system: 'PERSONA A', state: 'STATE 1',
        raw: '{"action":"gather_wood"}', action: 'gather_wood', goal: 'stockpile'
    });
    assert.ok(Number.isInteger(id));
    assert.equal(pendingCount(), 1);
    await resolveDecision(id, { productive: true, ms: 9000, yield: 4, damage: 0, noop: false });
    assert.equal(pendingCount(), 0);
    const rows = await readDay(3);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].resolution, 'resolved');
    assert.equal(rows[0].action, 'gather_wood');
    assert.equal(rows[0].system, 'PERSONA A');
    assert.equal(rows[0].state, 'STATE 1');
    assert.equal(rows[0].raw, '{"action":"gather_wood"}');
    assert.equal(rows[0].outcome.productive, true);
});

test('resolution preserves requested action, actual primitive, and typed evidence', async () => {
    const id = recordDecision({
        day: 7, sig: 'day|surface', system: 'PERSONA', state: 'hungry',
        raw: '{"action":"hunt_food"}', action: 'hunt_food', goal: 'eat'
    });
    await resolveDecision(id, {
        productive: false, ms: 4000, yield: 0, damage: 0, noop: false,
        requestedAction: 'hunt_food', actualAction: 'explore', status: 'completed',
        itemDeltas: {}, trace: [
            { action: 'hunt_food', status: 'delegated', delegatedTo: 'explore' },
            { action: 'explore', status: 'completed' }
        ]
    });
    const [row] = await readDay(7);
    assert.equal(row.outcome.requestedAction, 'hunt_food');
    assert.equal(row.outcome.actualAction, 'explore');
    assert.equal(row.outcome.status, 'completed');
    assert.equal(row.outcome.trace[0].delegatedTo, 'explore');
});

test('resolving twice writes once — supersede races cannot duplicate data', async () => {
    const id = recordDecision({ day: 4, sig: 's', system: 'P', state: 'S', raw: 'R', action: 'explore', goal: '' });
    await resolveDecision(id, { productive: false, ms: 100, yield: 0, damage: 0, noop: false });
    await resolveDecision(id, { productive: true, ms: 100, yield: 9, damage: 0, noop: false });
    const rows = await readDay(4);
    assert.equal(rows.length, 1, 'second resolve is a no-op');
    assert.equal(rows[0].outcome.productive, false, 'first outcome wins');
});

test('resolving an unknown or null id is a safe no-op', async () => {
    await resolveDecision(null, { productive: true, ms: 1, yield: 0, damage: 0 });
    await resolveDecision(99999, { productive: true, ms: 1, yield: 0, damage: 0 });
});

test('a superseded decision closes as cancelled, never as a training failure', async () => {
    const id = recordDecision({
        day: 8, sig: 'day|surface', system: 'P', state: 'S', raw: 'R',
        action: 'explore', goal: 'find shelter'
    });
    await cancelDecision(id, 'new emergency intent');
    const [row] = await readDay(8);
    assert.equal(row.resolution, 'cancelled');
    assert.equal(row.outcome.status, 'cancelled');
    assert.equal(row.outcome.reason, 'new emergency intent');
    assert.equal(pendingCount(), 0);
});

test('unresolved decisions are evicted to disk as unresolved when the pending cap fills', async () => {
    await initFlightRecorder(dir); // clear pending from earlier tests
    const first = recordDecision({ day: 5, sig: 's', system: 'P', state: 'S0', raw: 'R0', action: 'explore', goal: '' });
    for (let i = 1; i <= PENDING_CAP; i++) {
        recordDecision({ day: 5, sig: 's', system: 'P', state: `S${i}`, raw: `R${i}`, action: 'explore', goal: '' });
    }
    assert.equal(pendingCount(), PENDING_CAP, 'cap held');
    await new Promise(r => setTimeout(r, 100)); // eviction write is fire-and-forget
    const rows = await readDay(5);
    assert.equal(rows.length, 1, 'the overflowed decision landed on disk');
    assert.equal(rows[0].resolution, 'unresolved');
    assert.equal(rows[0].state, 'S0', 'oldest evicted first');
    await resolveDecision(first, { productive: true, ms: 1, yield: 0, damage: 0 });
    assert.equal((await readDay(5)).length, 1, 'an evicted id can no longer resolve');
});

test('planner records LLM decisions, body resolves them, boot inits, reset archives (wiring)', async () => {
    const planner = await fs.readFile(new URL('../lib/planner.js', import.meta.url), 'utf-8');
    assert.match(planner, /recordDecision\(\{/, 'each LLM plan is recorded with its prompts');
    assert.match(planner, /intent\.decisionId = decisionId/, 'the id rides the intent to the body');
    assert.match(planner, /intent\.decisionId = null/, 'setIntent clears stale ids so outcomes cannot misattribute');
    assert.match(planner, /resolveDecision\(decId,/, 'the body attributes the measured outcome');
    assert.match(planner, /cancelDecision\(decId,/, 'superseded runs are closed without a false failure label');
    const bot = await fs.readFile(new URL('../bot.js', import.meta.url), 'utf-8');
    assert.match(bot, /initFlightRecorder\(\)/);
    const reset = await fs.readFile(new URL('../scripts/reset-world.mjs', import.meta.url), 'utf-8');
    assert.match(reset, /'decisions-'/, 'world resets archive the training data, never delete it');
});

test('consecutive identical system prompts are stored once (systemRef dedupe)', async () => {
    await initFlightRecorder(dir);
    const a = recordDecision({ day: 6, sig: 's', system: 'SAME PERSONA', state: 'S1', raw: 'R1', action: 'explore', goal: '' });
    const b = recordDecision({ day: 6, sig: 's', system: 'SAME PERSONA', state: 'S2', raw: 'R2', action: 'explore', goal: '' });
    const c = recordDecision({ day: 6, sig: 's', system: 'NEW PERSONA', state: 'S3', raw: 'R3', action: 'explore', goal: '' });
    await resolveDecision(a, { productive: true, ms: 1, yield: 0, damage: 0 });
    await resolveDecision(b, { productive: true, ms: 1, yield: 0, damage: 0 });
    await resolveDecision(c, { productive: true, ms: 1, yield: 0, damage: 0 });
    const rows = await readDay(6);
    assert.equal(rows[0].system, 'SAME PERSONA');
    assert.equal(rows[1].system, undefined, 'repeat persona not duplicated');
    assert.equal(rows[1].systemRef, rows[0].id, 'repeat points at the record that carries it');
    assert.equal(rows[2].system, 'NEW PERSONA', 'a changed persona is stored in full');
});
