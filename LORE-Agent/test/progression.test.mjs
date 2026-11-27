import { test } from 'node:test';
import assert from 'node:assert/strict';

import { createProgressionMemory, DEPENDENCY_ATTEMPT_LIMIT } from '../lib/progression.js';

// Every long stall in this project has been the same shape: a dependency guard that
// returns early, re-derived from scratch ~30 times a minute, with no memory that the
// answer has not changed. The cabin sat finished-but-unentered for hours because a
// torch check above the door install could never be satisfied and kept returning.
//
// This memory does not make the chain smarter. It notices that the SAME dependency
// has been demanded over and over, says so, and stops letting it block everything
// downstream.

test('an ordinary dependency is pursued while it is still plausible', () => {
    const memory = createProgressionMemory();
    for (let i = 0; i < DEPENDENCY_ATTEMPT_LIMIT; i++) {
        assert.equal(memory.demand('furnishing', 'mine_iron'), 'mine_iron');
    }
    assert.equal(memory.stalled(), false);
});

test('a dependency nothing can satisfy stops holding the plan hostage', () => {
    const memory = createProgressionMemory();
    for (let i = 0; i < DEPENDENCY_ATTEMPT_LIMIT; i++) memory.demand('furnishing', 'mine_iron');
    assert.equal(memory.demand('furnishing', 'mine_iron'), null,
        'past the limit the caller must proceed without it, not return forever');
    assert.equal(memory.stalled(), true);
    assert.equal(memory.current().dependency, 'mine_iron');
});

test('switching to a different dependency is real progress and resets the count', () => {
    const memory = createProgressionMemory();
    for (let i = 0; i < DEPENDENCY_ATTEMPT_LIMIT + 5; i++) memory.demand('furnishing', 'mine_iron');
    assert.equal(memory.stalled(), true);
    assert.equal(memory.demand('furnishing', 'gather_wood'), 'gather_wood');
    assert.equal(memory.stalled(), false);
    assert.equal(memory.current().attempts, 1);
});

test('owing nothing clears the step entirely', () => {
    const memory = createProgressionMemory();
    memory.demand('furnishing', 'mine_iron');
    assert.equal(memory.demand('furnishing', null), null);
    assert.equal(memory.current(), null);
    assert.equal(memory.stalled(), false);
});

test('a satisfied dependency is forgotten so the next demand starts fresh', () => {
    const memory = createProgressionMemory();
    for (let i = 0; i < DEPENDENCY_ATTEMPT_LIMIT + 1; i++) memory.demand('furnishing', 'mine_iron');
    memory.satisfied('furnishing', 'mine_iron');
    assert.equal(memory.current(), null);
    assert.equal(memory.demand('furnishing', 'mine_iron'), 'mine_iron');
});

test('the same dependency under a different goal is a different step', () => {
    const memory = createProgressionMemory();
    for (let i = 0; i < DEPENDENCY_ATTEMPT_LIMIT + 1; i++) memory.demand('furnishing', 'mine_stone');
    assert.equal(memory.demand('building', 'mine_stone'), 'mine_stone');
    assert.equal(memory.current().goal, 'building');
});

test('how long a step has been held is reported for an honest log line', () => {
    const memory = createProgressionMemory();
    memory.demand('furnishing', 'mine_iron', 1_000);
    memory.demand('furnishing', 'mine_iron', 61_000);
    assert.equal(memory.heldMs(61_000), 60_000);
    assert.equal(createProgressionMemory().heldMs(61_000), 0);
});
