import { test } from 'node:test';
import assert from 'node:assert/strict';

import { computeNeeds, unmetNeedIds } from '../lib/drives.js';

// computeNeeds reports prose need LINES for the prompt. Prospecting has to decide
// whether an ore serves a live need, which needs the machine-readable standard id.
function bareBot() {
    return {
        inventory: { items: () => [], slots: [] },
        food: 20,
        findBlock: () => null
    };
}

test('computeNeeds reports the ids of unmet standards alongside the prose', () => {
    const { ids } = computeNeeds(bareBot());
    assert.ok(Array.isArray(ids), 'ids must be an array');
    assert.ok(ids.includes('weapon'), 'a bot with no sword has an open weapon need');
    assert.ok(ids.includes('blocks'), 'a bot with no blocks has an open blocks need');
    assert.ok(ids.includes('armor'), 'a bot with no armor has an open armor need');
});

test('a satisfied standard does not appear in ids', () => {
    const armed = {
        inventory: {
            items: () => [{ name: 'stone_sword', count: 1, type: 1 }],
            slots: []
        },
        food: 20,
        findBlock: () => null
    };
    assert.ok(!computeNeeds(armed).ids.includes('weapon'));
});

test('every reported id is a real standard id', () => {
    const valid = new Set(['weapon', 'food', 'blocks', 'home', 'armor', 'bed', 'shield']);
    for (const id of computeNeeds(bareBot()).ids) {
        assert.ok(valid.has(id), `unexpected standard id: ${id}`);
    }
});

test('unmetNeedIds hands out a copy — mutations do not corrupt the internal cache', () => {
    // The implementation must return a shallow copy via spread (`[...cached.ids]`)
    // rather than the internal array itself. If a caller mutates the returned
    // reference (e.g. `first.push('injected')`), the cache must remain pristine
    // for the next query. This guards against silent breakage if a future
    // simplification removed the spread operator without a failing test.
    const first = unmetNeedIds();
    first.push('hacked');
    const second = unmetNeedIds();
    assert.ok(!second.includes('hacked'),
        'the accessor must hand out a copy — a caller must not be able to corrupt the cache');
});

test('unmetNeedIds returns an array in the pre-spawn state', () => {
    // Before startDrives runs and bot.on("spawn") fires its first computation,
    // the module-level cache defaults to `{ ids: [], ... }`. This test verifies
    // that unmetNeedIds() returns the empty array (not undefined, not null, not
    // throwing) in the initial state before any bot has driven a tick. A future
    // refactor that returns undefined instead would fail this, as code relying
    // on Array methods (e.g. `.includes()` downstream) would break.
    const preTick = unmetNeedIds();
    assert.ok(Array.isArray(preTick),
        'unmetNeedIds must return an array even before drives have ticked');
    assert.strictEqual(preTick.length, 0,
        'the default cache state holds an empty needs array at module load');
});
