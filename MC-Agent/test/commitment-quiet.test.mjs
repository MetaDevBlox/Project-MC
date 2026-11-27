import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { isCommittedAction } from '../lib/planner.js';

// The bug this guards against, from a live Peaceful run: the mind re-planned every ~2s,
// bumping intent.version, which marked the in-flight build_house as "superseded". It
// placed 14 of ~30 blocks and wandered off — every time. Constructive multi-step
// actions must hold the intent until they finish.
test('constructive multi-step actions are committed; routine actions are not', () => {
    assert.equal(isCommittedAction('build_house'), true);
    assert.equal(isCommittedAction('build_blueprint'), true);
    assert.equal(isCommittedAction('fortify_camp'), true);
    assert.equal(isCommittedAction('return_home'), true);
    assert.equal(isCommittedAction('sleep_in_bed'), true);
    assert.equal(isCommittedAction('smelt_iron'), true);
    assert.equal(isCommittedAction('process_materials'), true);
    assert.equal(isCommittedAction('mine_stone'), false);
    assert.equal(isCommittedAction('hunt_food'), false);
    assert.equal(isCommittedAction('flee'), false);
});

const planner = () => fs.readFile(new URL('../lib/planner.js', import.meta.url), 'utf-8');

test('a committed action blocks non-forced intent switches, but never a forced reflex (wiring)', async () => {
    const src = await planner();
    // setIntent drops a non-force switch while committed, so the mind cannot supersede
    // an in-flight build; a forced emergency reflex still gets through.
    assert.match(src, /if \(committed && !force\) \{[\s\S]*?reason = 'committed_transaction';[\s\S]*?return false;[\s\S]*?\}/);
    // The lock is armed around the body's executeAction, keyed on the committed set.
    assert.match(src, /committed = COMMITTED\.has\(act\)/);
    // ...and always released afterwards, so a finished build hands control back.
    assert.match(src, /committed = false/);
});

test('bring-up quiet gates the Lab, Projects, and journal noise (wiring)', async () => {
    const src = await planner();
    assert.match(src, /const QUIET_MIND = true/);
    // The three dawn rituals are behind the quiet gate.
    assert.match(src, /if \(!QUIET_MIND\) \{/);
    // Competing-goal prompt blocks are emptied when quiet, so nothing but the survival
    // job reaches the model.
    assert.match(src, /QUIET_MIND \? '' : formatProjectPrompt/);
    assert.match(src, /QUIET_MIND \? '' : experimentPromptLine/);
});
