import { test } from 'node:test';
import assert from 'node:assert/strict';

import { computeNeeds, HOUSE_BLOCKS } from '../lib/drives.js';

// Bot with controllable satiation. The live agent sat at food 18-20/20 for days
// while carrying ZERO edible items.
function mockBot(items, food = 20) {
    return {
        inventory: { items: () => items, slots: [] },
        findBlock: () => null,
        entity: { position: { distanceTo: () => 999 } },
        health: 20,
        food
    };
}

const SWORD = { name: 'stone_sword', count: 1 };
const BLOCKS = { name: 'cobblestone', count: 60 };

// --- the permanent-GAP bug -----------------------------------------------------
// drives.js required edibleCount >= 8. The agent carried 0 edibles, so
// "Need: food stock low" was injected into EVERY prompt for days. That drove it to
// pick hunt_food over and over — an action that cannot succeed underground, where
// nearestEntity(type:'animal', 32) finds nothing. active_objective was frozen at
// "Stock food for a night" across day 4 and day 5 while it starved for deliberation
// budget it could have spent building.

test('a well-fed bot with no food reserves does not report a food gap', () => {
    const r = computeNeeds(mockBot([SWORD, BLOCKS], 20));
    assert.ok(!r.needs.some(n => /food stock/i.test(n)),
        'permanent food GAP at full satiation — this is what froze the objective');
});

test('a hungry bot with no reserves still reports a food gap', () => {
    const r = computeNeeds(mockBot([SWORD, BLOCKS], 10));
    assert.ok(r.needs.some(n => /food stock/i.test(n)),
        'a genuinely hungry agent must still be told to eat');
});

test('a hungry bot carrying reserves does not report a food gap', () => {
    const r = computeNeeds(mockBot([SWORD, BLOCKS, { name: 'bread', count: 8 }], 10));
    assert.ok(!r.needs.some(n => /food stock/i.test(n)));
});

// --- the missing building drive ------------------------------------------------
// Five days of ledger: build_house attempted ONCE, build_shelter 28 times, while
// carrying 215 placeable blocks (7x what build_house needs). Nothing in the prompt
// ever told it that having no permanent home was a gap worth closing.

test('a homeless bot carrying plenty of blocks is told to build a house', () => {
    const r = computeNeeds(mockBot([SWORD, BLOCKS, { name: 'bread', count: 8 }], 20));
    const home = r.needs.find(n => /home/i.test(n));
    assert.ok(home, 'no home gap reported despite having no home and 60 blocks');
    assert.match(home, /build_house/, 'the need must name the action that closes it');
});

test('the home need reports how many blocks are carried against the construction-pass threshold', () => {
    const r = computeNeeds(mockBot([SWORD, BLOCKS, { name: 'bread', count: 8 }], 20));
    const home = r.needs.find(n => /home/i.test(n));
    assert.match(home, /60/, 'the agent should see it already has the materials');
    assert.match(home, new RegExp(String(HOUSE_BLOCKS)), 'and what the next-pass threshold is');
});

test('a homeless bot without enough blocks is told to gather, not to build', () => {
    const r = computeNeeds(mockBot([SWORD, { name: 'cobblestone', count: 5 }], 20));
    const home = r.needs.find(n => /home/i.test(n));
    assert.ok(home, 'home gap should still be reported');
    assert.ok(!/build_house/.test(home) || /gather|mine|need/i.test(home),
        'with 5 blocks it must not simply say "build_house now"');
});

// Having no home is not a survival emergency — it must not gate the Lab's
// "all standards met" signal the way weapon/food/blocks do.
test('a missing home does not make the agent non-green', () => {
    const r = computeNeeds(mockBot([SWORD, BLOCKS, { name: 'bread', count: 8 }], 20));
    assert.equal(r.green, true,
        'home is an ambition, not a survival standard — it must not block allGreen()');
});

// The auto-act drive fires craft_tools. A house is not craftable, so the home gap
// must never trigger that path or it would spin craft_tools forever.
test('the home gap is never auto-closable by crafting', () => {
    const r = computeNeeds(mockBot([SWORD, BLOCKS, { name: 'bread', count: 8 }], 20));
    assert.equal(r.closable, false,
        'home must not route into the craft_tools auto-act');
});
