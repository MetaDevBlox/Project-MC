import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spatialSimilarity, inventorySimilarity, shouldFlush, FLUSH_THRESHOLD, minimalSystemPrompt } from '../lib/stagnation.js';

test('spatialSimilarity is 1 at same point, decays to 0 past the scale', () => {
    assert.equal(spatialSimilarity([0, 0, 0], [0, 0, 0]), 1);
    assert.equal(spatialSimilarity([0, 0, 0], [64, 0, 0]), 0);
    assert.ok(spatialSimilarity([0, 0, 0], [4, 0, 0]) > 0.9);
});

test('inventorySimilarity is weighted Jaccard over counts', () => {
    assert.equal(inventorySimilarity({}, {}), 1);
    assert.equal(inventorySimilarity({ log: 10 }, { log: 10 }), 1);
    // intersection 5, union 15 => 1/3
    assert.ok(Math.abs(inventorySimilarity({ log: 5 }, { log: 5, stone: 10 }) - 1 / 3) < 1e-9);
});

test('shouldFlush true only when BOTH spatial and inventory are >= 0.85', () => {
    const near = { last_known_gps: [0, 0, 0], actual_inventory: { log: 10, stone: 5 } };
    const nearlyIdentical = { last_known_gps: [2, 0, 1], actual_inventory: { log: 10, stone: 4 } };
    assert.equal(shouldFlush(near, nearlyIdentical), true);

    const movedFar = { last_known_gps: [200, 0, 0], actual_inventory: { log: 10, stone: 5 } };
    assert.equal(shouldFlush(near, movedFar), false);

    const invChanged = { last_known_gps: [1, 0, 0], actual_inventory: { diamond: 40 } };
    assert.equal(shouldFlush(near, invChanged), false);

    assert.equal(shouldFlush(null, near), false);
});

test('threshold constant is 0.85 per spec', () => {
    assert.equal(FLUSH_THRESHOLD, 0.85);
});

test('minimalSystemPrompt contains only coords and inventory, no memory lore', () => {
    const p = minimalSystemPrompt({ last_known_gps: [12, 64, -8], actual_inventory: { oak_log: 6 } });
    assert.ok(p.includes('12') && p.includes('64') && p.includes('-8'));
    assert.ok(p.includes('oak_log') && p.includes('6'));
    assert.ok(!/TRAGEDIES|BREAKTHROUGHS|JOURNAL/i.test(p), 'stale memory lore must be flushed out');
});
