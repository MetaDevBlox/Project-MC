import { test } from 'node:test';
import assert from 'node:assert/strict';

import { shouldSprint, SPRINT_FOOD_FLOOR } from '../lib/navigation.js';

// LIVE, 2026-07-24: 519 blocks of travel in ten minutes, most of it sprinting.
// Sprinting drains hunger roughly four times faster than walking, so the agent was
// burning the food it then had to stop and hunt for. mineflayer-pathfinder sprints by
// default and nothing here had ever said otherwise.
//
// The rule is the one a person uses: run while well fed, walk when the meter is
// dropping. Speed is worth food only when food is not the scarce thing.
test('a well-fed agent sprints — speed is free when the meter is full', () => {
    assert.equal(shouldSprint({ food: 20 }), true);
    assert.equal(shouldSprint({ food: 15 }), true);
});

test('a hungry agent walks instead of burning the food it is short of', () => {
    assert.equal(shouldSprint({ food: SPRINT_FOOD_FLOOR - 1 }), false);
    assert.equal(shouldSprint({ food: 6 }), false);
    assert.equal(shouldSprint({ food: 0 }), false);
});

test('the floor itself still sprints — the gate is below it, not at it', () => {
    assert.equal(shouldSprint({ food: SPRINT_FOOD_FLOOR }), true);
});

// Fleeing a creeper on an empty stomach is not the moment to conserve calories.
test('escaping always sprints, however hungry', () => {
    assert.equal(shouldSprint({ food: 0, mode: 'escape' }), true);
    assert.equal(shouldSprint({ food: 3, mode: 'escape' }), true);
});

test('an unknown food level does not silently disable sprinting', () => {
    assert.equal(shouldSprint({}), true, 'missing telemetry must not cripple travel');
    assert.equal(shouldSprint(), true);
});
