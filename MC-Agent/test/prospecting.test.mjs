import { test } from 'node:test';
import assert from 'node:assert/strict';

import { ORES, ORE_NAMES, DETOUR_BUDGET, oreUrgency, combineBudget } from '../lib/prospecting.js';

const VALID_NEED_IDS = new Set(['weapon', 'food', 'blocks', 'home', 'armor', 'bed', 'shield']);

test('the table covers every ore the overworld and nether can present', () => {
    for (const name of [
        'coal_ore', 'copper_ore', 'iron_ore', 'lapis_ore', 'redstone_ore',
        'gold_ore', 'emerald_ore', 'diamond_ore',
        'deepslate_coal_ore', 'deepslate_copper_ore', 'deepslate_iron_ore',
        'deepslate_lapis_ore', 'deepslate_redstone_ore', 'deepslate_gold_ore',
        'deepslate_emerald_ore', 'deepslate_diamond_ore',
        'nether_gold_ore', 'nether_quartz_ore', 'ancient_debris'
    ]) {
        assert.ok(ORES[name], `${name} missing from the ore table`);
    }
});

test('every entry is internally valid', () => {
    for (const [name, entry] of Object.entries(ORES)) {
        assert.ok(['wooden', 'stone', 'iron', 'diamond'].includes(entry.tier), `${name} bad tier`);
        assert.ok(['common', 'rare', 'very_rare'].includes(entry.rarity), `${name} bad rarity`);
        assert.ok(Array.isArray(entry.serves), `${name} serves must be an array`);
        for (const id of entry.serves) {
            assert.ok(VALID_NEED_IDS.has(id), `${name} serves unknown need id "${id}"`);
        }
    }
});

test('a deepslate variant matches its base ore', () => {
    for (const base of [
        'coal_ore', 'copper_ore', 'iron_ore', 'lapis_ore', 'redstone_ore',
        'gold_ore', 'emerald_ore', 'diamond_ore'
    ]) {
        const deep = ORES[`deepslate_${base}`];
        assert.deepEqual(deep, ORES[base], `deepslate_${base} must value the same as ${base}`);
    }
});

test('ORE_NAMES lists exactly the table keys', () => {
    assert.deepEqual([...ORE_NAMES].sort(), Object.keys(ORES).sort());
});

// DETOUR_BUDGET's literal values, pinned directly: assertions elsewhere in this file
// that compare against DETOUR_BUDGET.x would move in lockstep with a swapped constant
// and could never catch one being swapped with another.
test('DETOUR_BUDGET holds its tuned literal values', () => {
    assert.deepEqual(DETOUR_BUDGET, { veryRare: 20, rare: 10, needed: 12, common: 4 });
});

// combineBudget is oreUrgency's max() rule in isolation. No entry in the real ORES
// table is both non-common rarity and need-serving (only coal and iron serve
// anything, and both are common), so oreUrgency's own surface never pits a rarity
// floor against a need budget that differ — these calls fabricate that combination
// directly, against literal numbers so a swapped constant cannot pass silently.
test('combineBudget: an open need beats a rare floor', () => {
    assert.equal(combineBudget({ rarity: 'rare', servesOpenNeed: true }), 12);
});

test('combineBudget: a very-rare floor beats an open need', () => {
    assert.equal(combineBudget({ rarity: 'very_rare', servesOpenNeed: true }), 20);
});

test('combineBudget: an open need raises a common ore', () => {
    assert.equal(combineBudget({ rarity: 'common', servesOpenNeed: true }), 12);
});

test('combineBudget: common with no open need is the floor', () => {
    assert.equal(combineBudget({ rarity: 'common', servesOpenNeed: false }), 4);
});

// Rarity floor: worth a detour with every readiness standard already green.
test('rare ore is always worth a detour even with no open need', () => {
    assert.equal(oreUrgency({ ore: 'lapis_ore', unmetNeeds: [], distance: 8 }).worthIt, true);
    assert.equal(oreUrgency({ ore: 'lapis_ore', unmetNeeds: [] }).budget, DETOUR_BUDGET.rare);
});

test('very rare ore earns the largest budget of all', () => {
    assert.equal(oreUrgency({ ore: 'diamond_ore', unmetNeeds: [] }).budget, DETOUR_BUDGET.veryRare);
    assert.equal(oreUrgency({ ore: 'emerald_ore', unmetNeeds: [], distance: 18 }).worthIt, true);
});

// Drives coupling: iron serves armor and shield.
test('an open armor need raises iron above its common floor', () => {
    assert.equal(oreUrgency({ ore: 'iron_ore', unmetNeeds: [] }).budget, DETOUR_BUDGET.common);
    assert.equal(oreUrgency({ ore: 'iron_ore', unmetNeeds: ['armor'] }).budget, DETOUR_BUDGET.needed);
});

test('an unrelated open need does not raise an ore that cannot serve it', () => {
    assert.equal(oreUrgency({ ore: 'copper_ore', unmetNeeds: ['armor', 'food'] }).budget,
        DETOUR_BUDGET.common);
});

test('the larger of the two signals wins', () => {
    // diamond serves nothing, but very_rare (20) must beat needed (12).
    assert.equal(oreUrgency({ ore: 'diamond_ore', unmetNeeds: ['armor'] }).budget,
        DETOUR_BUDGET.veryRare);
});

test('distance beyond the budget is not worth it', () => {
    assert.equal(oreUrgency({ ore: 'lapis_ore', distance: DETOUR_BUDGET.rare + 1 }).worthIt, false);
    assert.equal(oreUrgency({ ore: 'lapis_ore', distance: DETOUR_BUDGET.rare }).worthIt, true);
});

test('common ore with no need is effectively adjacent-only', () => {
    assert.equal(oreUrgency({ ore: 'copper_ore', distance: 5 }).worthIt, false);
    assert.equal(oreUrgency({ ore: 'copper_ore', distance: 4 }).worthIt, true);
});

test('a block that is not an ore is never worth anything', () => {
    assert.deepEqual(oreUrgency({ ore: 'stone', distance: 0 }), { worthIt: false, budget: 0 });
    assert.deepEqual(oreUrgency({ ore: undefined }), { worthIt: false, budget: 0 });
});
