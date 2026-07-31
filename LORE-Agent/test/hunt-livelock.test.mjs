import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';

import {
    createPreyCooldown, homeFurnishingProgress, huntMethodForPrey, isSafeFoodPrey,
    plankCraftsNeeded, PREY_RETRY_COOLDOWN_MS
} from '../lib/actions.js';
import {
    createActiveClock, createEmergencyFixtureGate, createFoodSearchNavigator, foodOutlook,
    createHuntFailureCircuit, didGainFood,
    foodSearchWaypoint, FOOD_SEARCH_BASE_RADIUS, FOOD_SEARCH_RING_STEP,
    FOOD_ROUTE_COOLDOWN_MS, HUNT_FAILURE_LIMIT
} from '../lib/planner.js';
import { survivalDirective } from '../lib/drives.js';

test('hunt_food targets only mobs that yield safe calories', () => {
    for (const name of ['cow', 'pig', 'sheep', 'rabbit', 'mooshroom']) {
        assert.equal(isSafeFoodPrey({ name, type: 'animal' }), true, `${name} should be safe prey`);
    }
    for (const name of ['salmon', 'cod']) {
        assert.equal(isSafeFoodPrey({ name, type: 'water_creature' }), true, `${name} should be fishable prey`);
    }
});

test('polar bears and non-food animals are never hunt_food targets', () => {
    for (const name of ['polar_bear', 'wolf', 'horse', 'goat', 'llama', 'chicken']) {
        assert.equal(isSafeFoodPrey({ name, type: 'animal' }), false, `${name} must not be hunted for food`);
    }
    for (const name of ['pufferfish', 'tropical_fish']) {
        assert.equal(isSafeFoodPrey({ name, type: 'water_creature' }), false, `${name} is unsafe or useless food`);
    }
});

test('fish use deliberate close-range capture while land prey keep PvP pursuit', () => {
    assert.equal(huntMethodForPrey({ name: 'salmon', type: 'water_creature' }), 'direct_capture');
    assert.equal(huntMethodForPrey({ name: 'cod', type: 'water_creature' }), 'direct_capture');
    assert.equal(huntMethodForPrey({ name: 'cow', type: 'animal' }), 'pvp');
});

test('an unreachable prey entity is skipped until its retry cooldown expires', () => {
    let now = 1000;
    const cooldown = createPreyCooldown({ now: () => now });
    const salmon = { id: 42, name: 'salmon', type: 'water_creature' };

    assert.equal(cooldown.isBlocked(salmon), false);
    cooldown.block(salmon);
    assert.equal(cooldown.isBlocked(salmon), true);
    now += PREY_RETRY_COOLDOWN_MS - 1;
    assert.equal(cooldown.isBlocked(salmon), true);
    now += 1;
    assert.equal(cooldown.isBlocked(salmon), false);
});

test('three failed hunts open recovery until relocation completes; food resets it', () => {
    const circuit = createHuntFailureCircuit();
    for (let i = 1; i < HUNT_FAILURE_LIMIT; i++) {
        assert.equal(circuit.record(false), false);
    }
    assert.equal(circuit.record(false), true);
    assert.equal(circuit.isOpen(), true);
    circuit.completeRecovery();
    assert.equal(circuit.isOpen(), false);
    assert.equal(circuit.failures(), HUNT_FAILURE_LIMIT - 1,
        'one empty probe in the new sector should expand the search again');
    assert.equal(circuit.record(false), true);

    circuit.record(true);
    assert.equal(circuit.failures(), 0);
    assert.equal(circuit.isOpen(), false);
});

test('food search uses one stable waypoint and expands rings instead of returning to the cabin', () => {
    const origin = { x: 110, z: -58 };
    assert.deepEqual(foodSearchWaypoint(origin, 0), { x: 110 + FOOD_SEARCH_BASE_RADIUS, z: -58 });
    assert.deepEqual(foodSearchWaypoint(origin, 8), {
        x: 110 + FOOD_SEARCH_BASE_RADIUS + FOOD_SEARCH_RING_STEP, z: -58
    });

    const search = createFoodSearchNavigator();
    const first = search.begin(origin);
    assert.deepEqual(search.begin(origin), first, 'every controller must receive the same persistent target');
    assert.equal(search.reached({ x: first.x - 11, z: first.z }), false);
    assert.equal(search.reached({ x: first.x - 9, z: first.z }), true);
    search.complete();
    assert.notDeepEqual(search.begin(origin), first, 'the next failed sector advances instead of ping-ponging home');
});

test('water-blocked food bearings are cooled down by sector and retried only after expiry', () => {
    let now = 1_000;
    const origin = { x: 0, z: 0 };
    const search = createFoodSearchNavigator({ now: () => now });
    const blockedTarget = search.begin(origin);
    const rejected = search.rejectCurrent('water_boundary');
    assert.equal(rejected.reason, 'water_boundary');
    assert.equal(search.isBlocked(blockedTarget), true);

    const alternate = search.begin(origin);
    assert.notDeepEqual(alternate, blockedTarget);
    assert.equal(search.blockedCount(), 1);
    now += FOOD_ROUTE_COOLDOWN_MS;
    assert.equal(search.isBlocked(blockedTarget), false);
});

test('food scarcity becomes evidence for a free relocation choice, not a biome command', () => {
    assert.equal(foodOutlook(7), '');
    assert.match(foodOutlook(8), /evidence.*food-poor/i);
    assert.match(foodOutlook(8), /decide for yourself/i);
});

test('the starvation spine relocates during the hunt circuit break', () => {
    const directive = survivalDirective({
        hasHome: false,
        hasConstructionSite: true,
        placeableBlocks: 0,
        food: 0,
        hasEdible: false,
        huntCoolingDown: true,
        huntRecoveryTarget: { x: 110, y: 68, z: -58 }
    });
    assert.equal(directive.action, 'explore');
    assert.deepEqual(directive.args, { x: 110, z: -58, safeGround: true });
    assert.match(directive.reason, /relocating/i);
});

test('safe cabin furnishing outranks starvation when the completed structure is underfoot', () => {
    const directive = survivalDirective({
        hasHome: false,
        hasConstructionSite: true,
        remainingConstructionBlocks: 0,
        placeableBlocks: 0,
        food: 0,
        hasEdible: false,
        finishHomeNow: true
    });
    assert.equal(directive.action, 'build_house');
    assert.equal(directive.force, true);
    assert.match(directive.reason, /fixtures/i);
});

test('logs counted as fixture materials are converted into enough planks', () => {
    assert.equal(plankCraftsNeeded(2, 8), 2,
        'two log crafts turn the live 2-plank + 4-log inventory into chest materials');
    assert.equal(plankCraftsNeeded(8, 8), 0);
    assert.equal(plankCraftsNeeded(0, 4), 1);
});

test('emergency cabin furnishing gets one attempt, then food regains priority', () => {
    const gate = createEmergencyFixtureGate();
    assert.equal(gate.canAttempt(), true);
    assert.equal(gate.begin(), true);
    assert.equal(gate.canAttempt(), false);
    assert.equal(gate.begin(), false);
    gate.reset();
    assert.equal(gate.canAttempt(), true, 'actual food recovery permits a future emergency attempt');
});

test('home furnishing reports only verified fixture changes as progress', () => {
    assert.deepEqual(homeFurnishingProgress(['crafting_table', 'chest'], ['chest']), {
        installedFixtures: ['crafting_table'], fixtureProgress: true
    });
    assert.deepEqual(homeFurnishingProgress(['chest'], ['chest']), {
        installedFixtures: [], fixtureProgress: false
    });
});

test('eating the acquired drop counts as a successful hunt', () => {
    assert.equal(didGainFood(0, 0, 6), true, 'hunger rose even though the drop was consumed');
    assert.equal(didGainFood(0, 1, 0), true, 'food remained in inventory');
    assert.equal(didGainFood(0, 0, 0), false);
});

test('active action timing excludes a multi-hour suspension gap', () => {
    let now = 0;
    const clock = createActiveClock({ now: () => now, maxSampleGapMs: 5000 });
    const start = clock.mark();
    now = 1000;
    clock.sample();
    now += 3 * 60 * 60 * 1000;
    assert.equal(clock.elapsedSince(start), 6000,
        'one normal second plus the capped resume gap should be charged, not three hours');
});

test('the low-health reflex honors the hunt circuit breaker (wiring)', async () => {
    const src = await fs.readFile(new URL('../lib/reflex.js', import.meta.url), 'utf8');
    assert.match(src, /isHuntCoolingDown/);
    assert.match(src, /recoverFromFailedHunts/);
    assert.match(src, /shouldFinishHomeBeforeHunt/);
});

test('food expeditions stay centered on verified home and spawn threats favor shelter (wiring)', async () => {
    const planner = await fs.readFile(new URL('../lib/planner.js', import.meta.url), 'utf8');
    const origin = planner.slice(planner.indexOf('function foodSearchOrigin'), planner.indexOf('function isSecureAtHome'));
    assert.ok(origin.indexOf('getHome()') < origin.indexOf('siteState()'),
        'home must anchor the search before a temporary construction site or current position');
    const stem = await fs.readFile(new URL('../lib/brainstem.js', import.meta.url), 'utf8');
    assert.match(stem, /needsSpawnShelter/);
    assert.match(stem, /setIntent\?\.\('build_shelter'/);
});

test('a no-progress hunt feeds the repeated-failure circuit (wiring)', async () => {
    const src = await fs.readFile(new URL('../lib/planner.js', import.meta.url), 'utf8');
    assert.match(src, /actionResult\.status === ACTION_STATUS\.NO_PROGRESS/);
    assert.match(src, /huntCircuit\.record\(productive\)/);
    // Sector selection goes through one guarded helper now. The direct
    // foodSearch.begin() calls this used to pin are exactly what returned null and
    // got dereferenced — see null-explore-softlock.test.mjs.
    assert.match(src, /rotateFoodSector\(/);
    assert.match(src, /foodSearch\.nextTarget\(/);
});

test('fish capture approaches, attacks directly, and sweeps drops (wiring)', async () => {
    const src = await fs.readFile(new URL('../lib/actions.js', import.meta.url), 'utf8');
    assert.match(src, /async function captureWaterPrey/);
    assert.match(src, /bot\.attack\(live\)/);
    assert.match(src, /collectNearbyItems\(bot, 8, 6\)/);
    assert.match(src, /no safe food prey exists within 48 blocks[\s\S]*?noProgressActionStep/,
        'an empty sector must hand control to systematic search, not random exploration');
});

test('a blocked food-search route advances to another persistent sector (wiring)', async () => {
    const src = await fs.readFile(new URL('../lib/planner.js', import.meta.url), 'utf8');
    assert.match(src, /act === 'explore' && huntCircuit\.isOpen\(\)/);
    assert.match(src, /Food-search route blocked/);
});
