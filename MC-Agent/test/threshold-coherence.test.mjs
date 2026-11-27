import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
    SURVIVAL_THRESHOLDS, survivalReadiness, INTENT_PRIORITY,
    controlProposalAllowed, NIGHT_HOLD_INTERRUPT_FLOOR
} from '../lib/survival-control.js';
import { RECOVERY_FOOD, RESERVE_TARGET } from '../lib/food-policy.js';
import { computeNeeds } from '../lib/drives.js';

// Numbers that collide, and numbers that lie.
//
// The auto-eat target and the construction hunger gate were both 18, so the agent
// hovered exactly on the boundary and the gate chattered open and shut around a
// single hunger point — visible live as two different refusal strings seconds apart:
//   "survival_phase:food_reserve_low,hunger_below_regeneration"
//   "survival_phase:food_reserve_low"
// Separately, the drives food standard demanded eight edibles while the contract
// that actually gates building asks for three, so "food stock low" was in every
// prompt regardless of readiness.

test('the construction hunger floor sits clear of the eating threshold', () => {
    assert.ok(SURVIVAL_THRESHOLDS.CONSTRUCTION_HUNGER < RECOVERY_FOOD,
        'building must not require the exact hunger that eating drives at, or the gate chatters');

    const working = survivalReadiness({
        foodReserve: RESERVE_TARGET, hunger: RECOVERY_FOOD - 1, health: 20,
        constructionBlocks: 24, requiredConstructionBlocks: 24
    });
    assert.equal(working.canBuildHouse, true,
        'one hunger point below the eat target is a working body, not a blocked one');

    const genuinelyHungry = survivalReadiness({
        foodReserve: RESERVE_TARGET, hunger: 8, health: 20,
        constructionBlocks: 24, requiredConstructionBlocks: 24
    });
    assert.equal(genuinelyHungry.canBuildHouse, false);
    assert.ok(genuinelyHungry.buildHouseBlockedBy.includes('hunger_low'));
});

test('the readiness gate does not flicker across an ordinary eat cycle', () => {
    // Walk hunger down through the eat threshold and back up, as the reflex does.
    const verdicts = new Set();
    for (const hunger of [20, 19, 18, 17, 16, 15, 20]) {
        verdicts.add(survivalReadiness({
            foodReserve: RESERVE_TARGET, hunger, health: 20,
            constructionBlocks: 24, requiredConstructionBlocks: 24
        }).canBuildHouse);
    }
    assert.deepEqual([...verdicts], [true],
        'an eat cycle must not toggle whether a house may be built');
});

test('the drives food standard speaks the same number as the contract', () => {
    const bot = {
        food: 10,
        health: 20,
        inventory: { items: () => [{ name: 'cooked_beef', count: RESERVE_TARGET }], slots: [] },
        findBlock: () => null,
        entity: { position: { distanceTo: () => 999 } }
    };
    const needs = computeNeeds(bot);
    assert.ok(!needs.ids.includes('food'),
        `holding the reserve the contract asks for must satisfy the standard that reports it`);
});

test('the night hold advertises the priority it actually enforces', () => {
    // The table said 50 while the gate refused everything below COMBAT_FLEE, so the
    // survival spine at 60 could not interrupt a hold — correct behaviour, wrong
    // number. The floor is now named and testable.
    assert.equal(NIGHT_HOLD_INTERRUPT_FLOOR, INTENT_PRIORITY.COMBAT_FLEE);

    assert.equal(controlProposalAllowed({
        nightHoldActive: true, source: 'survival_spine',
        priority: INTENT_PRIORITY.SURVIVAL_SPINE
    }).allowed, false, 'hunger does not open a sealed door at night');

    assert.equal(controlProposalAllowed({
        nightHoldActive: true, source: 'brainstem:creeper',
        priority: INTENT_PRIORITY.COMBAT_FLEE
    }).allowed, true, 'a creeper does');
});

test('the priority ladder has no unreachable aliases', () => {
    const levels = Object.keys(INTENT_PRIORITY);
    for (const alias of ['CONSTRUCTION', 'CRITICAL_ESCAPE', 'SUFFOCATION']) {
        assert.ok(!levels.includes(alias),
            `${alias} is a duplicate no source resolves to — it can only mislead`);
    }
    assert.ok(levels.includes('COMMITTED_CONSTRUCTION'));
    assert.ok(levels.includes('DROWNING'));
});
