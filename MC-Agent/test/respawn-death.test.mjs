import { test } from 'node:test';
import assert from 'node:assert/strict';

import { RECOVERABLE_DEATH_MS, shouldReplaceLastDeath } from '../lib/stats.js';

test('empty spawn-camp deaths preserve a recent recoverable corpse location', () => {
    const original = { x: 146, z: 166, items: ['stone_sword', 'spruce_log'], atMs: 1000 };
    const spawnDeath = { x: 64, z: -64, items: [], atMs: 2000 };
    assert.equal(shouldReplaceLastDeath(original, spawnDeath), false);
});

test('a new item-bearing death replaces the old corpse and stale records expire', () => {
    const original = { items: ['stone_sword'], atMs: 1000 };
    assert.equal(shouldReplaceLastDeath(original, { items: ['bread'], atMs: 2000 }), true);
    assert.equal(shouldReplaceLastDeath(original, {
        items: [], atMs: 1000 + RECOVERABLE_DEATH_MS + 1
    }), true);
});
