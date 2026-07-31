import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
    isProperMaterial, isProvisionalMaterial, materialTier, bestAvailableMaterial, furthestMaterial,
    buildableStock
} from '../lib/materials.js';

// THE PRINCIPLE. A dirt box is a legitimate first night and is NOT a finished house.
// The tiers are what let the agent have a roof tonight and still know it owes itself
// a proper one.
test('stone-family blocks and wood are proper building material', () => {
    for (const name of ['cobblestone', 'stone', 'andesite', 'sandstone',
        'deepslate', 'cobbled_deepslate', 'deepslate_bricks', 'bricks',
        'stone_bricks', 'oak_planks', 'acacia_planks', 'oak_log', 'mud_bricks']) {
        assert.equal(isProperMaterial(name), true, `${name} should build a finished house`);
        assert.equal(materialTier(name), 'proper');
    }
});

test('dirt and its relatives are provisional — a roof, not a finished house', () => {
    for (const name of ['dirt', 'coarse_dirt', 'grass_block', 'rooted_dirt']) {
        assert.equal(isProvisionalMaterial(name), true);
        assert.equal(isProperMaterial(name), false, 'a dirt house is never FINISHED');
        assert.equal(materialTier(name), 'provisional');
    }
});

// Gravity blocks fall out of walls and onto the builder; fluids are not blocks.
test('gravity blocks and non-blocks are neither tier', () => {
    for (const name of ['sand', 'gravel', 'water', 'lava', 'torch', 'wheat_seeds']) {
        assert.equal(materialTier(name), null, `${name} must never be built with`);
        assert.equal(isProperMaterial(name), false);
        assert.equal(isProvisionalMaterial(name), false);
    }
});

// The agent builds in the best thing it actually HAS. With 80 cobblestone in the pack
// it builds in stone immediately, exactly as a person would — dirt is the floor of the
// choice, never the default.
test('the best available proper material wins when there is enough of it', () => {
    assert.equal(bestAvailableMaterial({ cobblestone: 90, dirt: 200 }, 80), 'cobblestone');
    assert.equal(bestAvailableMaterial({ oak_planks: 90, dirt: 200 }, 80), 'oak_planks');
});

test('proper material outranks dirt even when dirt is far more plentiful', () => {
    assert.equal(bestAvailableMaterial({ cobblestone: 80, dirt: 999 }, 80), 'cobblestone');
});

test('dirt is chosen only when no proper material covers the build', () => {
    assert.equal(bestAvailableMaterial({ cobblestone: 12, dirt: 200 }, 80), 'dirt',
        'twelve cobble cannot build an eighty-cell house; dirt can, tonight');
});

test('the largest sufficient proper stack wins over a smaller sufficient one', () => {
    assert.equal(bestAvailableMaterial({ cobblestone: 81, oak_planks: 200 }, 80), 'oak_planks');
});

test('nothing sufficient yields nothing — never a half-material house', () => {
    assert.equal(bestAvailableMaterial({ cobblestone: 5, dirt: 9 }, 80), null);
    assert.equal(bestAvailableMaterial({}, 80), null);
});

test('gravity blocks are never selected however many are held', () => {
    assert.equal(bestAvailableMaterial({ sand: 999, gravel: 999 }, 80), null);
});

// THE GATE BUG. buildHouse measured its stock with a proper-material-only count, so an
// agent holding a full stack of dirt measured ZERO, went mining, and never sited a
// house at all. This is the arithmetic that decides whether the dirt path is even
// reachable.
test('a stack of dirt is buildable stock, not nothing', () => {
    const items = [{ name: 'dirt', count: 96 }];
    assert.equal(buildableStock(items), 96,
        'dirt is a wall — measuring it as zero is what blocked every dirt house');
});

test('buildable stock counts both tiers when no material is pinned', () => {
    const items = [{ name: 'dirt', count: 40 }, { name: 'cobblestone', count: 20 }];
    assert.equal(buildableStock(items), 60);
});

test('a pinned material counts only itself — one structure, one block', () => {
    const items = [{ name: 'dirt', count: 40 }, { name: 'cobblestone', count: 20 }];
    assert.equal(buildableStock(items, 'dirt'), 40);
    assert.equal(buildableStock(items, 'cobblestone'), 20);
    assert.equal(buildableStock(items, 'oak_planks'), 0);
});

test('unbuildable blocks never inflate the stock', () => {
    const items = [{ name: 'sand', count: 200 }, { name: 'torch', count: 64 },
        { name: 'dirt', count: 12 }];
    assert.equal(buildableStock(items), 12,
        'two hundred sand is not a house, however encouraging the number looks');
});

test('an empty pack is zero, not a crash', () => {
    assert.equal(buildableStock([]), 0);
    assert.equal(buildableStock(), 0);
});

// LIVE, 2026-07-24: "Sited starter_cabin (80 blocks of cobblestone)" while carrying 61.
// It placed 24, ran dry at 7/24, went mining, got stuck, and the site was abandoned —
// the wasted cobblestone the user saw.
//
// When NOTHING covers the whole build, the tier preference is the wrong tie-break:
// picking the better material over the more plentiful one maximises the shortfall and
// the number of supply runs. Get as far as possible in one material instead.
test('when nothing covers the build, the material that gets furthest wins', () => {
    assert.equal(furthestMaterial({ cobblestone: 25, dirt: 60 }, 24), 'dirt',
        'sixty of eighty beats twenty-five of eighty, whatever the tier');
});

test('tier still breaks a tie between equal stacks', () => {
    assert.equal(furthestMaterial({ cobblestone: 40, dirt: 40 }, 24), 'cobblestone',
        'same distance, so build in the one that finishes the house');
});

test('a material below the minimum batch is not worth committing to', () => {
    assert.equal(furthestMaterial({ cobblestone: 10, dirt: 12 }, 24), null,
        'starting a house on twelve blocks is how a site gets abandoned');
});

test('unbuildable blocks never win on sheer quantity', () => {
    assert.equal(furthestMaterial({ sand: 400, dirt: 30 }, 24), 'dirt');
    assert.equal(furthestMaterial({ sand: 400 }, 24), null);
});
