import { test } from 'node:test';
import assert from 'node:assert/strict';

import { huntFoodPlan, isSafeFoodPreyNow } from '../lib/actions.js';

// FREE WILL BOUNDARY.
// The MIND decides *what* to do; this policy only decides *how* the chosen action
// executes. It never picks hunt_food for the agent and never overrides a decision.
//
// The bug: underground there are no animals, ever. hunt_food fell through to
// explore, which walks a horizontal GoalXZ — so it tunnelled sideways at Y:48-49
// while food fell 5 -> 4 -> 2. It correctly decided "I must eat", then executed
// something that could not possibly find food.

test('prey in range during safe daylight: hunt it, no detour', () => {
    assert.equal(huntFoodPlan({ hasPrey: true, underground: false, night: false, sealed: false }), 'hunt');
});

test('even visible prey does not override hostile-time cover', () => {
    assert.equal(huntFoodPlan({ hasPrey: true, underground: false, night: true, sealed: false }), 'refuse');
});

test('no prey on the surface: explore, as before', () => {
    assert.equal(huntFoodPlan({ hasPrey: false, underground: false, night: false, sealed: false }), 'explore');
});

test('no prey underground in daylight: climb to the surface where animals exist', () => {
    assert.equal(huntFoodPlan({ hasPrey: false, underground: true, night: false, sealed: false }), 'surface',
        'exploring horizontally underground can never find an animal');
});

// The agent deliberately seals itself in at night. Breaching that to chase food is
// how it dies — and it is the agent's own choice to be in there. Report the
// precondition instead and let the mind decide what to do about it.
test('no prey, sealed into a shelter at night: refuse rather than breach it', () => {
    assert.equal(huntFoodPlan({ hasPrey: false, underground: true, night: true, sealed: true }), 'refuse',
        'the agent chose that shelter — the action must not override it');
});

test('no prey, underground at night but NOT sealed in: refuse a food expedition', () => {
    assert.equal(huntFoodPlan({ hasPrey: false, underground: true, night: true, sealed: false }), 'refuse');
});

test('no prey, sealed in during the DAY: still refuse to breach', () => {
    assert.equal(huntFoodPlan({ hasPrey: false, underground: true, night: false, sealed: true }), 'refuse',
        'a sealed shelter is a deliberate state whatever the hour');
});

// Starvation amendment. "Respect the sealed shelter" assumed the agent could afford
// to wait. At food 0 it cannot heal, sits at 1 HP, and dies to the first hit after
// breaching anyway — starving to death inside a box is not agency, it is a livelock.
test('sealed but STARVING: dig out to the surface rather than starve inside', () => {
    assert.equal(huntFoodPlan({ hasPrey: false, underground: true, night: false, sealed: true, starving: true }), 'surface',
        'survival overrides the sealed-shelter courtesy once food is critically gone');
});

test('sealed and merely peckish: the refusal still stands', () => {
    assert.equal(huntFoodPlan({ hasPrey: false, underground: true, night: true, sealed: true, starving: false }), 'refuse');
});

// THE STARVATION DEADLOCK, caught live: health 1/20, food 0/20, standing on a
// cobblestone bridge with cod 9m away in shallow water — and the agent refused every
// one of them, because water prey required health >= 10. To raise health it needed
// food; to reach that food it needed health. It starved beside its dinner.
//
// The rule was right for its original purpose (do not chase fish underwater while
// wounded) and wrong at the extreme: at 0 food, starving is CERTAIN and the fish is
// merely risky. Certain death loses to risky food.
test('a starving agent may hunt fish even at low health — starving is the bigger risk', () => {
    const cod = { name: 'cod', type: 'water_creature' };
    assert.equal(isSafeFoodPreyNow(cod, { health: 1, oxygen: 20, food: 0 }), true,
        'at zero food, the fish 9m away is the only chance it has');
});

test('a wounded but FED agent still leaves fish alone', () => {
    const cod = { name: 'cod', type: 'water_creature' };
    assert.equal(isSafeFoodPreyNow(cod, { health: 4, oxygen: 20, food: 15 }), false,
        'with food in reserve, chasing fish while wounded is the old, correct caution');
});

test('drowning still outranks hunger — low air refuses fish at any hunger', () => {
    const cod = { name: 'cod', type: 'water_creature' };
    assert.equal(isSafeFoodPreyNow(cod, { health: 1, oxygen: 6, food: 0 }), false,
        'no meal is worth drowning for');
});

test('land prey is unaffected by any of this', () => {
    const pig = { name: 'pig', type: 'animal' };
    assert.equal(isSafeFoodPreyNow(pig, { health: 1, oxygen: 20, food: 0 }), true);
    assert.equal(isSafeFoodPreyNow(pig, { health: 20, oxygen: 20, food: 20 }), true);
});

test('hostile water mobs are never food, however hungry it gets', () => {
    for (const name of ['drowned', 'guardian', 'pufferfish']) {
        assert.equal(isSafeFoodPreyNow({ name, type: 'water_creature' },
            { health: 1, oxygen: 20, food: 0 }), false, `${name} is not dinner`);
    }
});
