import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
    INVENTORY_SLOTS, slotsUsed, inventoryFull, isProtectedItem,
    shedOrder, depositOrder
} from '../lib/inventory-policy.js';

// THE SILENT CEILING. Measured from the live run: 34 distinct item types filling all
// 36 slots — 165 birch_log, 61 cobblestone, 32 dirt, and about seven slots of single
// oddments (one dripleaf, one sapling, one brown wool, three rabbit hide, two wheat
// seeds). Nothing in the agent had ANY notion of a full inventory, so every form of
// acquisition simply stopped working while continuing to report success: mining,
// foraging, hunting, and the opportunistic prospector all ran into a bag that could
// not accept anything. It had been accumulating since world start with no way to shed.
const live = () => ([
    { name: 'birch_log', count: 165 }, { name: 'spruce_log', count: 64 },
    { name: 'cobblestone', count: 61 }, { name: 'stone', count: 32 },
    { name: 'dirt', count: 32 }, { name: 'porkchop', count: 31 },
    { name: 'coal', count: 19 }, { name: 'torch', count: 16 },
    { name: 'stone_pickaxe', count: 1 }, { name: 'stone_sword', count: 1 },
    { name: 'white_bed', count: 1 }, { name: 'oak_sapling', count: 1 },
    { name: 'big_dripleaf', count: 1 }, { name: 'rabbit_hide', count: 3 },
    { name: 'wheat_seeds', count: 2 }, { name: 'granite', count: 4 }
]);

test('a stack-aware count notices the ceiling', () => {
    assert.equal(slotsUsed([{ name: 'birch_log', count: 165 }]), 3, '165 logs is three slots');
    assert.equal(slotsUsed([{ name: 'stone_pickaxe', count: 1 }]), 1);
    // Tools do not stack, so five of them is five slots, not one.
    assert.equal(slotsUsed([{ name: 'stone_pickaxe', count: 5 }]), 5);
    assert.equal(inventoryFull(Array.from({ length: INVENTORY_SLOTS },
        (_, i) => ({ name: `thing_${i}`, count: 1 }))), true);
    assert.equal(inventoryFull(live()), false, 'the sample is heavy but not yet at 36');
});

// The whole point of the floor: it may never cost the agent the things that keep it
// alive or working. An unlisted item is kept by default.
test('tools, weapons, food and fixtures are never shed', () => {
    for (const name of [
        'stone_pickaxe', 'iron_sword', 'diamond_shovel', 'iron_helmet', 'shield',
        'cooked_beef', 'porkchop', 'bread', 'glow_berries',
        'torch', 'coal', 'crafting_table', 'furnace', 'chest', 'white_bed', 'birch_door',
        'birch_log', 'cobblestone', 'iron_ingot', 'raw_copper', 'diamond'
    ]) {
        assert.equal(isProtectedItem(name), true, `${name} must never be dropped`);
    }
});

test('only decorative and freely re-gathered oddments are ever dropped', () => {
    const shed = shedOrder(live()).map(i => i.name);
    assert.ok(shed.includes('big_dripleaf'));
    assert.ok(shed.includes('oak_sapling'));
    assert.ok(shed.includes('wheat_seeds'));
    assert.ok(shed.includes('rabbit_hide'));
    assert.ok(shed.includes('granite'));
    assert.ok(shed.includes('dirt'));
    for (const kept of ['birch_log', 'cobblestone', 'stone_pickaxe', 'porkchop', 'torch', 'coal', 'white_bed']) {
        assert.ok(!shed.includes(kept), `${kept} must not be in the shed list`);
    }
});

test('the smallest piles go first — one dripleaf frees as much room as a stack', () => {
    const order = shedOrder(live()).map(i => i.count);
    assert.deepEqual(order, [...order].sort((a, b) => a - b),
        'shedding a 32-stack of dirt to save a single sapling wastes the slot it bought');
});

test('nothing is offered for shedding from a lean, working inventory', () => {
    assert.deepEqual(shedOrder([
        { name: 'stone_pickaxe', count: 1 },
        { name: 'cooked_beef', count: 4 },
        { name: 'cobblestone', count: 20 }
    ]), []);
});

// Chest policy: the body keeps what it works with, the box takes the surplus. This is
// a suggestion the agent may override — it exists so "put things away" is never
// blocked for want of a list.
test('bulk surplus is banked while tools and a working larder stay on the body', () => {
    const banked = depositOrder(live());
    const names = banked.map(i => i.name);
    assert.ok(names.includes('birch_log'), '165 logs is far more than anyone carries');
    assert.equal(banked.find(i => i.name === 'birch_log').count, 165 - 64);
    assert.ok(names.includes('porkchop'), 'surplus food banks, a working larder does not');
    assert.equal(banked.find(i => i.name === 'porkchop').count, 31 - 8);
    for (const carried of ['stone_pickaxe', 'stone_sword']) {
        assert.ok(!names.includes(carried), `${carried} is what it works with`);
    }
});

test('a body carrying only what it needs banks nothing', () => {
    assert.deepEqual(depositOrder([
        { name: 'stone_pickaxe', count: 1 },
        { name: 'cooked_beef', count: 5 },
        { name: 'cobblestone', count: 30 }
    ]), []);
});
