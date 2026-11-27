import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isReplaceable } from '../lib/actions.js';

// The bug: every placement site required the target block to be exactly 'air'. The
// agent spawned in a JUNGLE, where the ground is carpeted in grass and ferns (name
// != 'air'), so it could not place a crafting table anywhere — which blocked crafting
// a pickaxe, which blocked mine_stone, which deadlocked the whole survival spine at
// 6/30 blocks. A block is "open to place into" if it is air OR a non-solid plant,
// never a fluid (we must not place into / flood from water or lava).
const b = (name, boundingBox) => ({ name, boundingBox });

test('air (and its variants) is placeable-into', () => {
    assert.equal(isReplaceable(b('air', 'empty')), true);
    assert.equal(isReplaceable(b('cave_air', 'empty')), true);
});

test('grass and ferns are placeable-into — this is the jungle fix', () => {
    assert.equal(isReplaceable(b('grass', 'empty')), true);       // 1.20.1 short grass plant
    assert.equal(isReplaceable(b('tall_grass', 'empty')), true);
    assert.equal(isReplaceable(b('fern', 'empty')), true);
    assert.equal(isReplaceable(b('large_fern', 'empty')), true);
    assert.equal(isReplaceable(b('dandelion', 'empty')), true);
});

test('solid blocks are NOT placeable-into (they are already filled)', () => {
    assert.equal(isReplaceable(b('stone', 'block')), false);
    assert.equal(isReplaceable(b('grass_block', 'block')), false); // the GROUND, not a plant
    assert.equal(isReplaceable(b('cobblestone', 'block')), false);
});

test('fluids are never placeable-into, even though their bounding box is empty', () => {
    assert.equal(isReplaceable(b('water', 'empty')), false);
    assert.equal(isReplaceable(b('lava', 'empty')), false);
    assert.equal(isReplaceable(b('flowing_water', 'empty')), false);
});

test('a missing block reads as not placeable (unloaded chunk / world edge)', () => {
    assert.equal(isReplaceable(null), false);
    assert.equal(isReplaceable(undefined), false);
});
