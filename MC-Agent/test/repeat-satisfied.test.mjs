import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';

import { repeatHasWorkLeft } from '../lib/planner.js';

// LIVE, 2026-07-24. build_shelter ran 43 times in one ledger; 41 completed in <=1ms
// having done nothing — identical position, no items, no yield. The gaps between them
// were a steady ~310ms, i.e. the body re-running it about three times a second.
//
// Every anti-spin guard in the loop keys off FAILURE: isNoOp() only fires on
// PRECONDITION_FAILED, and the REPEATABLE branch backs off only when `!productive`.
// build_shelter standing in finished cover returns COMPLETED, and its success rule is
// "sealed" — which is true. So it is a SUCCESS THAT CHANGES NOTHING, and nothing in
// the machinery was watching for that.
//
// The cost is not just noise: the habit tree records an outcome per run, so
// build_shelter was credited as succeeding three times a second for doing nothing —
// inflating exactly the action that already outnumbered build_house 138 to 1.
test('a repeatable action with work left keeps going', () => {
    assert.equal(repeatHasWorkLeft({}), true);
    assert.equal(repeatHasWorkLeft({ sealed: true }), true);
    assert.equal(repeatHasWorkLeft(undefined), true, 'no detail means no claim of satisfaction');
    assert.equal(repeatHasWorkLeft(null), true);
});

test('an action reporting its goal already met has nothing to repeat', () => {
    assert.equal(repeatHasWorkLeft({ alreadySatisfied: true }), false);
    assert.equal(repeatHasWorkLeft({ alreadySatisfied: true, sealed: true }), false);
});

test('an explicit false is not treated as satisfied', () => {
    assert.equal(repeatHasWorkLeft({ alreadySatisfied: false }), true);
});

const actions = await fs.readFile(new URL('../lib/actions.js', import.meta.url), 'utf8');
const planner = await fs.readFile(new URL('../lib/planner.js', import.meta.url), 'utf8');

test('build_shelter reports satisfaction when it is already in cover', () => {
    const start = actions.indexOf("case 'build_shelter':");
    assert.ok(start > -1, 'the case must exist');
    // Widened from 1200 when the guard gained its third condition (travelDoorOpen).
    // The invariant is unchanged: the refusal must still report alreadySatisfied.
    const block = actions.slice(start, start + 1800);
    assert.match(block, /alreadySatisfied/,
        'standing in finished cover must be distinguishable from having just built it');
});

test('the body loop stops repeating an action that is already satisfied', () => {
    assert.match(planner, /repeatHasWorkLeft\(/,
        'the guard has to actually be consulted in the repeat branch');
});

// The habit tree learns from these outcomes. Crediting a no-op as a win is how an
// action that does nothing becomes the agent's favourite.
test('a satisfied no-op is not recorded as a habit success', () => {
    const guard = planner.slice(planner.indexOf('HABITABLE.includes(act)'), planner.indexOf('HABITABLE.includes(act)') + 400);
    assert.match(guard, /repeatHasWorkLeft|alreadySatisfied/,
        'the outcome recorder must skip runs that changed nothing');
});
