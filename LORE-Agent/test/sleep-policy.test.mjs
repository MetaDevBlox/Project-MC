import { test } from 'node:test';
import assert from 'node:assert/strict';

import { sleepPlan } from '../lib/actions.js';

// sleep_in_bed: 2 attempts ever, both no-ops (4ms and 25ms) = "no bed within 24
// blocks". The ONLY code that places a bed is inside buildHouse (actions.js:468),
// and build_house has been attempted once in the agent's life. So sleeping was
// structurally unreachable: no house -> no placed bed -> sleep always bails.
//
// This is a competence fix, not a decision one. The mind still chooses to sleep;
// the action should be able to carry that out with a bed it is already carrying.

test('a bed already placed nearby: just sleep in it', () => {
    assert.equal(sleepPlan({ bedNearby: true, bedCarried: true, night: true }), 'sleep');
    assert.equal(sleepPlan({ bedNearby: true, bedCarried: false, night: true }), 'sleep');
});

test('carrying a bed with none placed: place it, then sleep', () => {
    assert.equal(sleepPlan({ bedNearby: false, bedCarried: true, night: true }), 'place',
        'the agent was carrying a bed and still reported "no bed within 24 blocks"');
});

test('no bed at all: refuse and say so, so the mind can go craft one', () => {
    assert.equal(sleepPlan({ bedNearby: false, bedCarried: false, night: true }), 'refuse');
});

// You cannot sleep during the day in Minecraft — bot.sleep() throws. Refusing up
// front gives the mind a usable reason instead of an opaque exception.
test('daytime: refuse rather than throwing from bot.sleep()', () => {
    assert.equal(sleepPlan({ bedNearby: true, bedCarried: true, night: false }), 'refuse');
    assert.equal(sleepPlan({ bedNearby: false, bedCarried: true, night: false }), 'refuse',
        'do not place a bed in daylight just to fail to sleep in it');
});
