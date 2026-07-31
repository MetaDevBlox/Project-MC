import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
    FORAGE_SOURCES, forageYield, isForageable, ripeForageBlocks, FORAGE_RADIUS
} from '../lib/forage.js';
import { forageHarvestMethod } from '../lib/actions.js';

// LIVE, 2026-07-24: three in-game days, 0 food items obtained, death at food 0 / hp 1.
// The agent RECOGNISED 21 foods and could obtain exactly one way — killing an animal
// within 48 blocks. Standing beside a ripe berry bush it had no legal move, while its
// own inherited knowledge told it "berries, melons, carrots... support permanent food".
// This is the missing hand: food that grows, taken without combat.

const block = (name, props = {}) => ({
    name, position: { x: 0, y: 64, z: 0 },
    getProperties: () => props
});

test('a ripe berry bush yields berries', () => {
    assert.equal(forageYield(block('sweet_berry_bush', { age: '3' })), 'sweet_berries');
    assert.equal(forageYield(block('sweet_berry_bush', { age: '2' })), 'sweet_berries');
});

// Age 0-1 carry no berries. Breaking one destroys a renewable food source and returns
// nothing — strictly worse than walking past it.
test('an unripe berry bush yields nothing', () => {
    assert.equal(forageYield(block('sweet_berry_bush', { age: '1' })), null);
    assert.equal(forageYield(block('sweet_berry_bush', { age: '0' })), null);
});

test('mature root crops yield their food', () => {
    assert.equal(forageYield(block('carrots', { age: '7' })), 'carrot');
    assert.equal(forageYield(block('potatoes', { age: '7' })), 'potato');
    assert.equal(forageYield(block('beetroots', { age: '3' })), 'beetroot');
});

// Pulling a seedling wastes the crop and the trip.
test('immature crops are left to grow', () => {
    assert.equal(forageYield(block('carrots', { age: '6' })), null);
    assert.equal(forageYield(block('potatoes', { age: '0' })), null);
    assert.equal(forageYield(block('beetroots', { age: '2' })), null);
});

test('melon needs no ripeness and yields slices', () => {
    assert.equal(forageYield(block('melon')), 'melon_slice');
});

test('cave vines yield glow berries only when they are actually carrying them', () => {
    assert.equal(forageYield(block('cave_vines', { berries: 'true' })), 'glow_berries');
    assert.equal(forageYield(block('cave_vines_plant', { berries: true })), 'glow_berries');
    assert.equal(forageYield(block('cave_vines', { berries: 'false' })), null);
    assert.equal(forageYield(block('cave_vines', {})), null);
});

test('ordinary scenery is never mistaken for food', () => {
    for (const name of ['stone', 'dirt', 'oak_log', 'grass_block', 'wheat', 'brown_mushroom']) {
        assert.equal(forageYield(block(name, { age: '7' })), null, `${name} is not forage`);
        assert.equal(isForageable(block(name, { age: '7' })), false);
    }
});

test('a missing or malformed block is not forage', () => {
    assert.equal(forageYield(null), null);
    assert.equal(forageYield(undefined), null);
    assert.equal(forageYield({}), null);
    assert.equal(forageYield({ name: 'carrots' }), null, 'no properties means no proven ripeness');
});

// Some servers/versions hand back the raw state index instead of named properties.
test('ripeness still reads when only raw metadata is present', () => {
    assert.equal(forageYield({ name: 'carrots', metadata: 7 }), 'carrot');
    assert.equal(forageYield({ name: 'carrots', metadata: 3 }), null);
});

test('everything declared forageable is something the agent can actually eat', () => {
    for (const [name, spec] of Object.entries(FORAGE_SOURCES)) {
        assert.ok(spec.item, `${name} must name its yield`);
    }
});

// Selection: nearest ripe wins, unripe never enters the list.
test('ripe blocks are ranked by distance, unripe are excluded', () => {
    const at = (name, props, x) => ({ name, position: { x, y: 64, z: 0 }, getProperties: () => props });
    const found = ripeForageBlocks([
        at('carrots', { age: '7' }, 12),
        at('carrots', { age: '2' }, 1),          // unripe and close — must be skipped
        at('sweet_berry_bush', { age: '3' }, 4),
        at('stone', {}, 2)
    ], { x: 0, y: 64, z: 0 });
    assert.deepEqual(found.map(f => f.item), ['sweet_berries', 'carrot'],
        'nearest ripe first; the unripe crop and the stone are not food');
    assert.equal(found.length, 2);
});

test('an empty world yields an empty list, not a crash', () => {
    assert.deepEqual(ripeForageBlocks([], { x: 0, y: 64, z: 0 }), []);
    assert.deepEqual(ripeForageBlocks(null, null), []);
});

test('the search radius is a sane, stated number', () => {
    assert.ok(FORAGE_RADIUS >= 16 && FORAGE_RADIUS <= 64, 'must be reachable but worth the walk');
});

// LIVE, 2026-07-24, immediately after forage shipped. The agent oscillated: hunt_food
// requires the surface so it climbed to Y74; forage targeted glow-berry vines in the
// cave below so it walked back down to Y60; neither succeeded; repeat. The user saw it
// "hop to the top, run back down inside the area, and repeat".
//
// Cause: every ripe block it chose was UNREACHABLE. digBlockAndCollect blacklists a
// target whose route A* cannot solve — 8 targets failing at ~50ms each is the observed
// 452ms run — but the selection never consulted that blacklist, so it re-picked the
// same vines every cycle and kept reporting "food within reach" to the spine.
//
// Exposed is not reachable. A target already proven unroutable must leave the list.
test('a target already proven unreachable is not offered again', () => {
    const at = (name, props, x) => ({ name, position: { x, y: 64, z: 0 }, getProperties: () => props });
    const blocks = [
        at('sweet_berry_bush', { age: '3' }, 5),
        at('carrots', { age: '7' }, 9)
    ];
    const banned = new Set(['5,64,0']);
    const found = ripeForageBlocks(blocks, { x: 0, y: 64, z: 0 },
        { exclude: pos => banned.has(`${pos.x},${pos.y},${pos.z}`) });
    assert.deepEqual(found.map(f => f.item), ['carrot'],
        'the blacklisted bush is gone; the reachable crop remains');
});

test('damaging and renewable berry plants are activated from beside them, not broken', () => {
    assert.equal(forageHarvestMethod({ name: 'sweet_berry_bush' }), 'activate');
    assert.equal(forageHarvestMethod({ name: 'cave_vines' }), 'activate');
    assert.equal(forageHarvestMethod({ name: 'cave_vines_plant' }), 'activate');
});

test('ordinary mature crops and melons keep their dig harvest', () => {
    for (const name of ['carrots', 'potatoes', 'beetroots', 'melon']) {
        assert.equal(forageHarvestMethod({ name }), 'dig', name);
    }
});

test('with every ripe target blacklisted the list is empty, not stale', () => {
    const at = (name, props, x) => ({ name, position: { x, y: 64, z: 0 }, getProperties: () => props });
    const found = ripeForageBlocks(
        [at('cave_vines', { berries: 'true' }, 3), at('cave_vines', { berries: 'true' }, 6)],
        { x: 0, y: 64, z: 0 },
        { exclude: () => true }
    );
    assert.deepEqual(found, [],
        'an empty list is what stops the spine claiming food is within reach');
});

test('no exclude predicate keeps the previous behaviour exactly', () => {
    const at = (name, props, x) => ({ name, position: { x, y: 64, z: 0 }, getProperties: () => props });
    const blocks = [at('carrots', { age: '7' }, 4)];
    assert.equal(ripeForageBlocks(blocks, { x: 0, y: 64, z: 0 }).length, 1);
    assert.equal(ripeForageBlocks(blocks, { x: 0, y: 64, z: 0 }, {}).length, 1);
});
