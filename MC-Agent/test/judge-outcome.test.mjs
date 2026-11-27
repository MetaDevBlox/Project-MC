import { test } from 'node:test';
import assert from 'node:assert/strict';

import { judgeOutcome } from '../lib/planner.js';

// THE BROKEN REWARD, measured:
//   const productive = grew || moved || sealed;   // moved = distanceTo(before) > 5
//
//   night hunt_food attempts        : 92
//   scored "productive"             : 55  (60%)
//     ...actually gained items      : 13
//     ...credited purely for WALKING: 42   <- 76% of its "successes"
//
// hunt_food finds no animals -> delegates to explore -> walks 32 blocks -> logged
// as a win. The habit tree therefore learned hunt_food 26/31 = 84% at night and
// fires it as a habit, while build_shelter sits at 0% because sheltering does not
// move you. The agent optimises the number it is given; the number was wrong.

const base = {
    grew: false, moved: false, sealed: false, foodGained: false,
    atHome: false, inventoryDropped: false, slept: false, threatCleared: false,
    itemDeltas: {}, actionDetails: {}
};
const m = (over) => ({ ...base, ...over });

// --- the headline fix ---------------------------------------------------------
test('hunt_food succeeds only when FOOD is gained, not when it wandered', () => {
    assert.equal(judgeOutcome('hunt_food', m({ moved: true })), false,
        'walking 32 blocks and finding nothing is not a successful hunt');
    assert.equal(judgeOutcome('hunt_food', m({ foodGained: true })), true);
});

test('hunt_food that picked up non-food items is still not a successful hunt', () => {
    assert.equal(judgeOutcome('hunt_food', m({ grew: true, moved: true })), false,
        'grabbing a stray item while wandering is not hunting');
});

// --- movement is the point for exactly two actions -----------------------------
test('explore genuinely succeeds by moving', () => {
    assert.equal(judgeOutcome('explore', m({ moved: true })), true);
    assert.equal(judgeOutcome('explore', m({})), false);
});

test('flee genuinely succeeds by moving', () => {
    assert.equal(judgeOutcome('flee', m({ moved: true })), true);
    assert.equal(judgeOutcome('flee', m({})), false);
});

// --- gathering succeeds by gathering ------------------------------------------
test('mining and gathering require the intended item type, not a generic inventory increase', () => {
    for (const a of ['gather_wood', 'mine_stone', 'mine_iron', 'mine_tunnel', 'smelt_iron']) {
        assert.equal(judgeOutcome(a, m({ moved: true })), false, `${a} credited for walking`);
    }
    assert.equal(judgeOutcome('gather_wood', m({ itemDeltas: { oak_log: 2 } })), true);
    assert.equal(judgeOutcome('mine_stone', m({ itemDeltas: { cobblestone: 4 } })), true);
    assert.equal(judgeOutcome('mine_iron', m({ itemDeltas: { raw_iron: 2 } })), true);
    assert.equal(judgeOutcome('mine_tunnel', m({ itemDeltas: { stone: 6 } })), true);
    assert.equal(judgeOutcome('smelt_iron', m({ itemDeltas: { raw_iron: -2, iron_ingot: 2 } })), true);
    assert.equal(judgeOutcome('recover_items', m({ grew: true })), true);
    assert.equal(judgeOutcome('collect_items', m({ grew: true })), true);
    assert.equal(judgeOutcome('collect_items', m({ moved: true })), false,
        'walking toward loot without acquiring it is not a successful sweep');
});

// --- BUILDING SPENDS inventory: 'grew' can never be its success test ------------
test('building succeeds by consuming blocks, not by acquiring them', () => {
    assert.equal(judgeOutcome('build_shelter', m({ sealed: true })), true);
    assert.equal(judgeOutcome('build_shelter', m({ moved: true })), false);
    // fortify_camp / build_house spend blocks — inventory DROPS on success.
    assert.equal(judgeOutcome('fortify_camp', m({ inventoryDropped: true })), true,
        'walls cost blocks; a shrinking inventory is the evidence of building');
    assert.equal(judgeOutcome('build_house', m({ inventoryDropped: true })), true);
    assert.equal(judgeOutcome('build_house', m({ moved: true })), false);
    assert.equal(judgeOutcome('build_house', m({ actionDetails: { homeVerified: true } })), true,
        'a no-placement verification pass can establish a physically complete home');
    assert.equal(judgeOutcome('build_blueprint', m({
        actionDetails: { structureVerified: true, homeRequired: false }
    })), true);
    assert.equal(judgeOutcome('build_blueprint', m({
        actionDetails: { structureVerified: true, homeRequired: true, homeVerified: false }
    })), false, 'an unchanged cabin missing its chest is not productive');
    assert.equal(judgeOutcome('build_blueprint', m({
        actionDetails: { structureVerified: true, homeRequired: true, fixtureProgress: true }
    })), true, 'installing a verified fixture is real partial progress');
});

test('deposit_items succeeds by shedding inventory into a chest', () => {
    assert.equal(judgeOutcome('deposit_items', m({ inventoryDropped: true })), true);
    assert.equal(judgeOutcome('deposit_items', m({ moved: true })), false);
});

test('secure_home succeeds only when the entrance is physically secured', () => {
    assert.equal(judgeOutcome('secure_home', m({ actionDetails: { homeSecured: true } })), true);
    assert.equal(judgeOutcome('secure_home', m({ actionDetails: { homeSecured: false } })), false);
});

test('return_home succeeds by ARRIVING, not by travelling', () => {
    assert.equal(judgeOutcome('return_home', m({ moved: true })), false,
        'walking away from home for 30s must not count as returning home');
    assert.equal(judgeOutcome('return_home', m({ atHome: true })), false,
        'distance to the saved point is not proof that the body entered the room');
    assert.equal(judgeOutcome('return_home', m({
        actionDetails: { insideHome: true }
    })), true);
});

test('sleep_in_bed succeeds only by actually sleeping', () => {
    assert.equal(judgeOutcome('sleep_in_bed', m({ moved: true })), false);
    assert.equal(judgeOutcome('sleep_in_bed', m({ slept: true })), true);
});

test('fight succeeds by clearing the threat or taking loot', () => {
    assert.equal(judgeOutcome('fight', m({ moved: true })), false);
    assert.equal(judgeOutcome('fight', m({ threatCleared: true })), true);
    assert.equal(judgeOutcome('fight', m({ grew: true })), true); // mob drops
});

test('craft_tools succeeds by producing the intended item even when total inventory shrinks', () => {
    assert.equal(judgeOutcome('craft_tools', m({
        grew: false,
        itemDeltas: { cobblestone: -3, stick: -2, stone_pickaxe: 1 }
    })), true);
    assert.equal(judgeOutcome('craft_tools', m({ moved: true })), false);
});

test('design_blueprint requires a verified saved blueprint result', () => {
    assert.equal(judgeOutcome('design_blueprint', m({})), false);
    assert.equal(judgeOutcome('design_blueprint', m({ actionDetails: { blueprint: 'starter_cabin' } })), true);
});

test('idle is never a success', () => {
    assert.equal(judgeOutcome('idle', m({ moved: true, grew: true })), false);
});

// An unknown/generated action must not silently score as success on movement.
test('unknown actions fall back to real acquisition, never to movement', () => {
    assert.equal(judgeOutcome('use_skill', m({ moved: true })), false);
    assert.equal(judgeOutcome('use_skill', m({ grew: true })), true);
});

// --- the regression that started this -----------------------------------------
test('REGRESSION: the 42 night hunts credited for walking now score as failures', () => {
    // yield<=0, moved=true — the exact shape of those 42 ledger rows.
    assert.equal(judgeOutcome('hunt_food', m({ moved: true, grew: false })), false);
});
