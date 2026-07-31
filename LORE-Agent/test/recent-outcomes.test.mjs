import { test } from 'node:test';
import assert from 'node:assert/strict';

import { createOutcomeLog, OUTCOME_WINDOW } from '../lib/recent-outcomes.js';

test('an empty log renders nothing rather than a misleading heading', () => {
    assert.equal(createOutcomeLog().format(), '');
});

test('recent attempts are rendered newest first so the latest evidence leads', () => {
    const log = createOutcomeLog();
    log.record({ action: 'gather_wood', note: 'no trees in reach', productive: false });
    log.record({ action: 'craft_tools', note: 'made a pickaxe', productive: true });
    const lines = log.format().split('\n');
    assert.match(lines[1], /craft_tools/);
    assert.match(lines[2], /gather_wood/);
});

test('the window is bounded so the prompt cannot grow without limit', () => {
    const log = createOutcomeLog();
    for (let i = 0; i < 50; i++) {
        log.record({ action: `action_${i}`, note: 'x', productive: false });
    }
    assert.equal(log.entries().length, OUTCOME_WINDOW);
    assert.equal(log.entries()[0].action, 'action_49');
});

// The live loop: smelt_iron chosen 10 times in a row, each failing its precondition,
// while the prompt showed only ONE previous result. The model could not perceive
// its own repetition, so "stubbornness" was structurally guaranteed amnesia.
test('a repeated failing action is called out with its streak', () => {
    const log = createOutcomeLog();
    for (let i = 0; i < 4; i++) {
        log.record({ action: 'smelt_iron', note: 'raw iron, fuel and a furnace are required', productive: false });
    }
    assert.equal(log.consecutiveFailures('smelt_iron'), 4);
    assert.match(log.format(), /4 times in a row/);
});

test('one success resets the streak — the loop is genuinely broken', () => {
    const log = createOutcomeLog();
    log.record({ action: 'gather_wood', note: 'nothing', productive: false });
    log.record({ action: 'gather_wood', note: 'nothing', productive: false });
    log.record({ action: 'gather_wood', note: 'got 4 logs', productive: true });
    assert.equal(log.consecutiveFailures('gather_wood'), 0);
});

test('a different action in between does not break the streak of a repeated failure', () => {
    const log = createOutcomeLog();
    log.record({ action: 'smelt_iron', note: 'no iron', productive: false });
    log.record({ action: 'craft_tools', note: 'nothing craftable', productive: false });
    log.record({ action: 'smelt_iron', note: 'no iron', productive: false });
    assert.equal(log.consecutiveFailures('smelt_iron'), 2);
});

test('streaks are tracked per action, not globally', () => {
    const log = createOutcomeLog();
    log.record({ action: 'smelt_iron', note: 'no iron', productive: false });
    log.record({ action: 'smelt_iron', note: 'no iron', productive: false });
    assert.equal(log.consecutiveFailures('gather_wood'), 0);
});

test('a successful attempt is visibly marked so the record is not read as all failure', () => {
    const log = createOutcomeLog();
    log.record({ action: 'craft_tools', note: 'made a wooden pickaxe', productive: true });
    assert.match(log.format(), /worked/i);
});

test('the rendered window stays token-lean', () => {
    const log = createOutcomeLog();
    for (let i = 0; i < OUTCOME_WINDOW; i++) {
        log.record({ action: 'smelt_iron', note: 'x'.repeat(400), productive: false });
    }
    assert.ok(log.format().length < 900, `window rendered ${log.format().length} chars`);
});

// The survival spine needs every streak at once as a plain snapshot, since it is a
// pure function that receives its history as an input.
test('streaks are exposed as a snapshot keyed by action', () => {
    const log = createOutcomeLog();
    log.record({ action: 'smelt_iron', note: 'no iron', productive: false });
    log.record({ action: 'smelt_iron', note: 'no iron', productive: false });
    log.record({ action: 'craft_tools', note: 'made a pickaxe', productive: true });
    assert.deepEqual(log.streaks(), { smelt_iron: 2 });
});

test('a log with no failures yields an empty streak snapshot', () => {
    const log = createOutcomeLog();
    log.record({ action: 'gather_wood', note: 'got logs', productive: true });
    assert.deepEqual(log.streaks(), {});
});
