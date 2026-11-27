import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';

import { confinedFleeResponse } from '../lib/actions.js';

// LIVE, 2026-08-01 16:33 (memory/ledger-24.jsonl): 27 consecutive
//   flee / failed_verification
//   "no legal route exists from this position — the body cannot move"
//   moved 0, damage 0, every one.
//
// The body was mining — 13 mine_stone completed in the same window — so it was in
// a dug pocket with a mob somewhere nearby and nowhere to run. flee DOES have an
// answer for that: carve out is impossible, so wall in. But the fallback was gated
// on isHostileTime(bot), and this was daylight, so the branch was skipped and the
// NavigationImpossibleError was rethrown. Twenty-seven times.
//
// The clock is the wrong question. A zombie in a cave at noon is exactly as close
// as one at midnight, and underground the light does not care what time it is.
// What matters is whether the body has something to seal the gap with.

test('confined with blocks in hand, the answer is to wall in', () => {
    const response = confinedFleeResponse({ hasPlaceable: true });
    assert.equal(response.action, 'emergency_cover');
});

test('the response does not depend on the time of day', () => {
    for (const night of [true, false]) {
        assert.equal(
            confinedFleeResponse({ hasPlaceable: true, night }).action,
            'emergency_cover',
            'a threat that has cornered the body is a threat at any hour');
    }
});

test('confined with nothing to build with reports a terminal fact, not an exception', () => {
    const response = confinedFleeResponse({ hasPlaceable: false });
    assert.equal(response.action, 'hold');
    assert.equal(response.reason, 'confined_without_sealing_material',
        'the spine needs a typed outcome it can act on, not a thrown error');
});

test('flee routes an impossible escape through the shared decision (wiring)', async () => {
    const src = await fs.readFile(new URL('../lib/actions.js', import.meta.url), 'utf8');
    const fleeAt = src.indexOf("case 'flee': {");
    const block = src.slice(fleeAt, fleeAt + 2600);

    assert.match(block, /confinedFleeResponse\(/,
        'the confined branch must consult one decision');
    assert.doesNotMatch(block, /NavigationImpossibleError\s*&&\s*isHostileTime\(bot\)/,
        'the daylight gate is what made 27 flees rethrow instead of sealing');
    // Inside the impossible-route branch specifically: it must return an outcome.
    // Other error types are still rethrown, which is correct.
    const branchStart = block.indexOf('if (err instanceof NavigationImpossibleError)');
    const branch = block.slice(branchStart, block.indexOf('throw err;', branchStart));
    assert.match(branch, /return noProgressActionStep\(/,
        'a cornered body with nothing to build with must report a typed outcome');
    assert.match(branch, /return coverResult;/,
        'and a cornered body with blocks must return the shelter result');
});
