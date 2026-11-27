import { test } from 'node:test';
import assert from 'node:assert/strict';

import { EDIBLE } from '../lib/actions.js';

// The agent starved at 1 HP standing 6 metres from salmon. Two separate gaps:
// hunt_food's prey filter (type 'animal') excludes water_creature, AND the EDIBLE
// list had no fish at all — so a salmon drop, however obtained, was invisible as
// food. Fish are among the easiest early-game calories in Minecraft.

test('raw fish counts as food', () => {
    for (const f of ['salmon', 'cod']) {
        assert.ok(EDIBLE.includes(f), `${f} is edible in Minecraft but not in EDIBLE`);
    }
});

test('cooked fish counts as food', () => {
    for (const f of ['cooked_salmon', 'cooked_cod']) {
        assert.ok(EDIBLE.includes(f), `${f} is edible in Minecraft but not in EDIBLE`);
    }
});

// Guard against a careless "add every item" edit: these are genuinely harmful or
// non-food and must never enter the eat list.
test('food poisoning and non-food items stay excluded', () => {
    for (const bad of ['rotten_flesh', 'spider_eye', 'pufferfish', 'chicken', 'tropical_fish', 'poisonous_potato']) {
        assert.ok(!EDIBLE.includes(bad), `${bad} must not be treated as safe food`);
    }
});

test('the existing safe staples are still present', () => {
    for (const good of ['bread', 'cooked_beef', 'apple', 'carrot']) {
        assert.ok(EDIBLE.includes(good), `${good} was dropped from EDIBLE`);
    }
});
