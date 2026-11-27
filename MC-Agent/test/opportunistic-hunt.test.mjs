import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';

import {
    shouldTakePassingPrey, selectPassingPrey,
    HUNT_STOCK_TARGET, HUNT_DETOUR, HUNT_MIN_HEALTH, HUNT_HOSTILE_RANGE
} from '../lib/opportunistic-hunt.js';
import { exploreRouteWaypoints } from '../lib/actions.js';

// THE HUMAN INSIGHT this exists for: you do not hunt when you are hungry, you hunt
// when the sheep is there. The agent only considered food at food < 10, so it walked
// past cows at full hunger and starved two days later with an empty pack — which is
// exactly what the live run did: 0 food items obtained across four days.
//
// Mirrors lib/prospecting.js ("passing lapis 6 blocks away — taking it"), including
// its safety thresholds, so food and ore stand down for danger on the same terms.

const safe = {
    portions: 0, health: 20, hostileNear: false,
    sheltered: false, hasWeapon: true, hostileTime: false
};

test('a full-hunger agent still takes a passing animal — the whole point', () => {
    assert.equal(shouldTakePassingPrey({ ...safe, food: 20 }), true,
        'meat banked now is the meal it will not have to find at hp 3');
});

test('it stops once the larder is stocked', () => {
    assert.equal(shouldTakePassingPrey({ ...safe, portions: HUNT_STOCK_TARGET }), false);
    assert.equal(shouldTakePassingPrey({ ...safe, portions: HUNT_STOCK_TARGET + 4 }), false);
    assert.equal(shouldTakePassingPrey({ ...safe, portions: HUNT_STOCK_TARGET - 1 }), true);
});

// Every gate below is borrowed from prospecting so the two opportunistic systems
// cannot disagree about when the world is too dangerous to detour.
test('a wounded body does not pick fights for food it does not need yet', () => {
    assert.equal(shouldTakePassingPrey({
        ...safe, portions: 2, food: 18, health: HUNT_MIN_HEALTH - 1
    }), false);
    assert.equal(shouldTakePassingPrey({ ...safe, health: HUNT_MIN_HEALTH }), true);
});

test('a hungry wounded body with no reserve takes safe passive prey already in its path', () => {
    assert.equal(shouldTakePassingPrey({
        ...safe, portions: 0, food: 9, health: 4
    }), true, 'food must be allowed to restore the health that optional hunting normally requires');
});

test('a wounded body with food in reserve keeps its current goal', () => {
    assert.equal(shouldTakePassingPrey({
        ...safe, portions: 1, food: 9, health: 4
    }), false, 'the eat reflex can use the reserve; another kill is unnecessary');
});

test('emergency hunger never bypasses the environmental safety vetoes', () => {
    const urgent = { ...safe, portions: 0, food: 2, health: 2 };
    assert.equal(shouldTakePassingPrey({ ...urgent, hostileNear: true }), false);
    assert.equal(shouldTakePassingPrey({ ...urgent, hostileTime: true }), false);
    assert.equal(shouldTakePassingPrey({ ...urgent, hasWeapon: false }), false);
    assert.equal(shouldTakePassingPrey({ ...urgent, sheltered: true }), false);
});

test('a hostile nearby cancels the detour', () => {
    assert.equal(shouldTakePassingPrey({ ...safe, hostileNear: true }), false);
});

test('sealed cover is a decision, never broken for an optional meal', () => {
    assert.equal(shouldTakePassingPrey({ ...safe, sheltered: true }), false);
});

test('bare-handed hunting is not worth the health it costs', () => {
    assert.equal(shouldTakePassingPrey({ ...safe, hasWeapon: false }), false);
});

// Night hunting is already on record as dangerous in this codebase's own comments.
test('it does not go hunting in the dark for food it does not yet need', () => {
    assert.equal(shouldTakePassingPrey({ ...safe, hostileTime: true }), false);
});

// STARVING is a different question, handled by the hunt_food action and its spine
// directive. This module must never veto that path.
test('an empty larder while starving is still governed by the real hunt action', () => {
    assert.equal(shouldTakePassingPrey({ ...safe, portions: 0 }), true,
        'opportunistic hunting simply agrees when the larder is empty');
});

// --- selection -----------------------------------------------------------------

const at = (name, x, type = 'animal') => ({ name, type, position: { x, y: 64, z: 0 } });
const origin = { x: 0, y: 64, z: 0 };
const isPrey = e => e?.type === 'animal' && ['cow', 'pig', 'sheep', 'chicken'].includes(e.name);

test('the nearest animal within the detour budget is chosen', () => {
    const pick = selectPassingPrey([at('cow', 9), at('pig', 3)], origin, { isPrey });
    assert.equal(pick.entity.name, 'pig');
    assert.equal(Math.round(pick.distance), 3);
});

// They move. A budget that grows into a cross-map chase is how a walk becomes a hunt.
test('an animal beyond the detour budget is left alone', () => {
    assert.equal(selectPassingPrey([at('cow', HUNT_DETOUR + 2)], origin, { isPrey }), null);
    assert.ok(selectPassingPrey([at('cow', HUNT_DETOUR - 1)], origin, { isPrey }));
});

test('non-prey entities are never targeted', () => {
    assert.equal(selectPassingPrey([at('zombie', 4, 'hostile'), at('villager', 3, 'villager')], origin, { isPrey }), null);
});

// Fish mean entering water; the live agent lost six health chasing salmon. An
// OPTIONAL meal never justifies that.
test('water creatures are not opportunistic targets', () => {
    const pick = selectPassingPrey([at('salmon', 3, 'water_creature')], origin,
        { isPrey: e => e.type === 'water_creature' });
    assert.equal(pick, null, 'swimming is a decision, not a detour');
});

test('an unreachable animal is skipped rather than chased', () => {
    const pick = selectPassingPrey([at('cow', 4)], origin, { isPrey, canReach: () => false });
    assert.equal(pick, null);
});

test('an empty or malformed world selects nothing', () => {
    assert.equal(selectPassingPrey([], origin, { isPrey }), null);
    assert.equal(selectPassingPrey(null, origin, { isPrey }), null);
    assert.equal(selectPassingPrey([at('cow', 3)], null, { isPrey }), null);
});

test('the thresholds match the prospecting ones they were borrowed from', () => {
    assert.equal(HUNT_MIN_HEALTH, 14);
    assert.equal(HUNT_HOSTILE_RANGE, 10);
});

test('long exploration is split into observation-sized legs without changing its destination', () => {
    const points = exploreRouteWaypoints({ x: 0, z: 0 }, { x: 32, z: 0 });
    assert.equal(points.length, 4);
    assert.deepEqual(points.at(-1), { x: 32, z: 0 });
    assert.ok(points.every((point, index) =>
        index === 0 || point.x - points[index - 1].x <= 10));
});

// WIRING. A capability the body never invokes is a capability the agent does not have.
// It rides the same checkpoint as harvestPassingOre so food and ore are taken on the
// same terms, at the same moments.
const planner = await fs.readFile(new URL('../lib/planner.js', import.meta.url), 'utf8');

test('the body actually hunts passing animals at its travel checkpoint', () => {
    assert.match(planner, /huntPassingAnimal\(/);
    assert.match(planner, /huntPassing:\s*\(\)\s*=>\s*huntPassingAnimal\(bot\)/);
});

test('it runs beside the ore prospecting it was modelled on', () => {
    const ore = planner.indexOf('harvestPassingOre(bot');
    const meat = planner.indexOf('huntPassingAnimal(bot', ore);
    assert.ok(ore > -1 && meat > -1 && Math.abs(meat - ore) < 900,
        'opportunistic food and opportunistic ore belong at the same checkpoint');
});

// No second combat implementation: the kill path is hunt_food's, reused.
const hunt = await fs.readFile(new URL('../lib/opportunistic-hunt.js', import.meta.url), 'utf8');

test('it reuses the existing combat path rather than growing another', () => {
    assert.match(hunt, /equipBestWeapon/);
    assert.match(hunt, /bot\.pvp\.attack/);
    assert.match(hunt, /waitForFightEnd/);
    assert.doesNotMatch(hunt, /new goals\./, 'goal shapes stay in actions.js');
});
