import { test } from 'node:test';
import assert from 'node:assert/strict';

import { computeNeeds } from '../lib/drives.js';

function mockBot(items) {
    return {
        inventory: { items: () => items, slots: [] },
        findBlock: () => null,
        entity: { position: { distanceTo: () => 999 } },
        health: 20
    };
}

test('naked bot: all core standards unmet, not green', () => {
    const r = computeNeeds(mockBot([]));
    assert.equal(r.green, false);
    assert.ok(r.needs.some(n => n.includes('SWORD')));
    assert.ok(r.needs.some(n => n.includes('food')));
    assert.ok(r.needs.some(n => n.includes('blocks')));
});

test('sword+food+blocks: green even without armor/bed/shield', () => {
    const items = [
        { name: 'stone_sword', count: 1 },
        { name: 'bread', count: 8 },
        { name: 'cobblestone', count: 20 }
    ];
    const r = computeNeeds(mockBot(items));
    assert.equal(r.green, true);
    assert.ok(r.needs.length > 0); // armor, bed, shield still listed
});

test('weapon gap is closable with logs in hand', () => {
    const r = computeNeeds(mockBot([{ name: 'oak_log', count: 4 }]));
    assert.equal(r.closable, true);
});

test('food gap is never auto-closable (needs hunting)', () => {
    const items = [
        { name: 'stone_sword', count: 1 },
        { name: 'cobblestone', count: 20 }
    ];
    const r = computeNeeds(mockBot(items));
    assert.equal(r.green, false);        // food missing
    assert.equal(r.closable, false);     // nothing craftable closes it
});

test('bed gap is closable with three matching colored wool', () => {
    const items = [
        { name: 'stone_sword', count: 1 }, { name: 'bread', count: 8 },
        { name: 'cobblestone', count: 20 }, { name: 'black_wool', count: 3 },
        { name: 'oak_planks', count: 4 }
    ];
    const r = computeNeeds(mockBot(items));
    assert.equal(r.closable, true);
});

test('bed gap is closable with 3 white wool and planks', () => {
    const items = [
        { name: 'stone_sword', count: 1 }, { name: 'bread', count: 8 },
        { name: 'cobblestone', count: 20 }, { name: 'white_wool', count: 3 },
        { name: 'oak_planks', count: 4 }
    ];
    const r = computeNeeds(mockBot(items));
    assert.equal(r.closable, true);
});

test('shield gap closable with iron and planks', () => {
    const items = [
        { name: 'stone_sword', count: 1 }, { name: 'bread', count: 8 },
        { name: 'cobblestone', count: 20 }, { name: 'iron_ingot', count: 1 },
        { name: 'oak_planks', count: 6 },
        { name: 'iron_helmet', count: 1 }, { name: 'iron_chestplate', count: 1 },
        { name: 'white_bed', count: 1 }
    ];
    const r = computeNeeds(mockBot(items));
    assert.equal(r.green, true);
    assert.equal(r.closable, true);      // shield is the only CRAFTABLE gap
    // The 'home' standard was added after this test was written: a bot with no home
    // now always reports that gap too. It is deliberately not craftable, so it never
    // affects `closable` — the assertion below narrows to what this test is about.
    const craftableGaps = r.needs.filter(n => !/HOME/.test(n));
    assert.ok(craftableGaps.every(n => n.includes('shield')),
        `expected shield to be the only non-home gap, got: ${craftableGaps.join(' | ')}`);
    assert.ok(r.needs.some(n => /HOME/.test(n)), 'homeless bot should still report the home gap');
});
