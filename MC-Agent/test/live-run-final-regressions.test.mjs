import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import vec3Pkg from 'vec3';
const Vec3 = vec3Pkg.Vec3;

import {
    bunkerExcavationPlan, isConstructionMaterial, isEdibleDropEntity,
    isPlaceable, isSafeFoodPreyNow, shelterFailureDelay
} from '../lib/actions.js';
import { forwardPlanningLine, survivalDirective } from '../lib/drives.js';
import { shouldMonitorMovement } from '../lib/brainstem.js';

test('sandstone inventory funds shelter and construction after the live desert run', () => {
    for (const name of ['sandstone', 'cut_sandstone', 'red_sandstone', 'packed_mud', 'mud_bricks']) {
        assert.equal(isPlaceable(name), true, `${name} should be placeable`);
        assert.equal(isConstructionMaterial(name), true, `${name} should count as sound construction stock`);
    }
    assert.equal(isPlaceable('mud'), false, 'ordinary mud is not a reliable full-cube wall');
    assert.equal(isConstructionMaterial('dirt'), false, 'dirt remains temporary-shelter stock only');
});

test('water prey is rejected when entering water would gamble critical health', () => {
    const salmon = { name: 'salmon', type: 'water_creature' };
    const rabbit = { name: 'rabbit', type: 'animal' };
    assert.equal(isSafeFoodPreyNow(salmon, { health: 1.3, oxygen: 20 }), false);
    assert.equal(isSafeFoodPreyNow(salmon, { health: 20, oxygen: 20 }), true);
    assert.equal(isSafeFoodPreyNow(salmon, { health: 20, oxygen: 12 }), false);
    assert.equal(isSafeFoodPreyNow(rabbit, { health: 1.3, oxygen: 20 }), true,
        'safe land prey remains a possible recovery target');
});

test('food drops are distinguishable before the agent starts a new hunt', () => {
    const rabbitDrop = { getDroppedItem: () => ({ name: 'rabbit' }) };
    const sandDrop = { getDroppedItem: () => ({ name: 'sand' }) };
    assert.equal(isEdibleDropEntity(rabbitDrop), true);
    assert.equal(isEdibleDropEntity(sandDrop), false);
});

test('the bunker plan widens a room and descends instead of mining one straight line', () => {
    const start = new Vec3(10, 64, -5);
    const plan = bunkerExcavationPlan(start, [1, 0]);
    assert.equal(plan.room.length, 4);
    assert.equal(plan.stairs.length, 3);
    assert.deepEqual(plan.stairs.map(s => [s.feet.x, s.feet.y, s.feet.z]), [
        [11, 63, -5], [12, 62, -5], [13, 61, -5]
    ]);
    assert.equal(plan.pockets.length, 2);
    assert.notEqual(plan.pockets[0].feet.z, plan.pockets[1].feet.z,
        'the landing opens sideways into useful workspace');
});

test('an impossible shelter site backs off instead of filling the terminal', () => {
    assert.deepEqual([1, 2, 3, 4, 20].map(shelterFailureDelay),
        [5000, 10000, 20000, 30000, 30000]);
});

test('foresight exposes dependencies and options without selecting a personal goal', () => {
    const line = forwardPlanningLine({
        timeOfDay: 10000, hasPickaxe: true, temporaryShelterDistance: 30,
        health: 12, food: 15
    });
    assert.match(line, /ticks remain before the hostile period/i);
    assert.match(line, /choose the sequence/i);
    assert.match(line, /outpost rather than becoming the permanent home/i);
});

test('edible ground loot wins over a dangerous replacement hunt', () => {
    const directive = survivalDirective({
        hasHome: false, placeableBlocks: 0, health: 1.3, food: 0,
        hasEdible: false, nearbyDrops: true, nearbyEdibleDrop: true
    });
    assert.equal(directive.action, 'collect_items');
});

test('the live-run fixes are connected to the body and planner', async () => {
    const [actions, brainstem, planner] = await Promise.all([
        fs.readFile(new URL('../lib/actions.js', import.meta.url), 'utf8'),
        fs.readFile(new URL('../lib/brainstem.js', import.meta.url), 'utf8'),
        fs.readFile(new URL('../lib/planner.js', import.meta.url), 'utf8')
    ]);
    assert.match(actions, /collectNearbyItems\(bot, 20, 12\)/,
        'a kill performs a wide post-combat drop sweep');
    assert.match(actions, /eatForRecovery\(bot\)/,
        'recovered calories are eaten far enough to restore regeneration');
    assert.match(actions, /setTemporaryShelter/,
        'the reusable bunker survives an agent restart');
    // Same invariant as before, asserted against the behaviour instead of the source
    // text: the gate is now a pure function, so it can be exercised directly.
    for (const stationary of ['fighting', 'collecting', 'climbing', 'digging']) {
        assert.equal(shouldMonitorMovement({ action: 'explore', [stationary]: true }), false,
            `UNSTICK must not interrupt ${stationary} work`);
    }
    assert.match(brainstem, /shouldMonitorMovement\(\{/,
        'the UNSTICK loop consults the movement-expectation gate');
    assert.doesNotMatch(brainstem, /Date\.now\(\) < .*shelterState\.until/,
        'leaving a remembered bunker must immediately restore surface flee and UNSTICK reflexes');
    assert.match(planner, /'recover_items', 'build_shelter', 'build_blueprint'/,
        'failed shelter work remains repeatable long enough to try another site');
    assert.match(planner, /knownTemporaryShelter = shelterState\.site \?\? getTemporaryShelter\(\)/,
        'dusk planning can see a bunker persisted before restart');
    assert.match(planner, /next_step:[\s\S]*?after_that:/,
        'the model must form a revisable multi-step horizon rather than one isolated move');
    assert.match(planner, /🧭 horizon: next/,
        'accepted foresight should be visible once in the terminal for live assessment');
});
