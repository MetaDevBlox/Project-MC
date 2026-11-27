import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
    FOOD_TIER, foodPolicy, EMERGENCY_FOOD, RECOVERY_FOOD, RESERVE_TARGET
} from '../lib/food-policy.js';

// LIVE, 2026-07-31. The agent ate every calorie it ever found and banked nothing:
//
//   milestone food_acquired  -> {"target":"cow","foodGained":1,"reserveAfterEating":0}
//   9 of 11 build_blueprint  -> "unavailable while survival_phase:food_reserve_low"
//
// tryEat fired whenever food < 18 and the reflex called it every ten seconds, so a
// single cooked beef was spent topping 17 up to 20. survivalReadiness meanwhile
// demanded three edibles in reserve before a house could be built, and
// survivalPhaseState gated write_skill/use_skill/design_blueprint/build_blueprint
// on the same number. One policy consumed the reserve; another required it. The
// cabin sat at 0/80 and the whole thrive layer stayed dark.
//
// Hunger is not one threshold. It is three questions:
//   am I dying?          -> eat anything
//   am I unable to heal? -> eat, but keep the reserve intact
//   am I fine?           -> bank it

test('the three tiers are ordered and distinct', () => {
    assert.ok(EMERGENCY_FOOD < RECOVERY_FOOD, 'emergency is hungrier than recovery');
    assert.ok(RESERVE_TARGET > 0);
});

test('starving spends the last morsel — a reserve is worth nothing to a corpse', () => {
    const decision = foodPolicy({ food: 3, health: 20, edibles: 1 });
    assert.equal(decision.eat, true);
    assert.equal(decision.tier, FOOD_TIER.EMERGENCY);
    assert.equal(decision.reason, 'starving');
});

test('badly hurt and unable to regenerate also spends the reserve', () => {
    // Below the regeneration threshold the body cannot heal at all, so at low health
    // holding food back is holding back the only medicine there is.
    const decision = foodPolicy({ food: 12, health: 5, edibles: 2 });
    assert.equal(decision.eat, true);
    assert.equal(decision.tier, FOOD_TIER.EMERGENCY);
    assert.equal(decision.reason, 'health_recovery');
});

test('ordinary hunger eats the surplus and stops at the reserve', () => {
    const spare = foodPolicy({ food: 14, health: 20, edibles: 5 });
    assert.equal(spare.eat, true);
    assert.equal(spare.tier, FOOD_TIER.RECOVERY);

    const atReserve = foodPolicy({ food: 14, health: 20, edibles: RESERVE_TARGET });
    assert.equal(atReserve.eat, false,
        'this is the exact bite that kept the reserve at zero and the cabin at 0/80');
    assert.equal(atReserve.reason, 'protecting_reserve');
});

test('a satiated body never eats, however much it carries', () => {
    const decision = foodPolicy({ food: 19, health: 20, edibles: 12 });
    assert.equal(decision.eat, false);
    assert.equal(decision.tier, FOOD_TIER.SURPLUS);
    assert.equal(decision.reason, 'satiated');
});

test('with nothing to eat the policy says so instead of pretending', () => {
    const decision = foodPolicy({ food: 2, health: 4, edibles: 0 });
    assert.equal(decision.eat, false);
    assert.equal(decision.reason, 'no_food_held');
});

test('the reserve can actually accumulate under this policy', () => {
    // Walk the loop that used to be unwinnable: hunt one item at a time while
    // hunger drains, and check the bank grows instead of emptying.
    let edibles = 0;
    let food = 20;
    for (let minute = 0; minute < 12; minute++) {
        food -= 2;                                    // ordinary drain
        edibles += 1;                                 // one kill's worth
        while (foodPolicy({ food, health: 20, edibles }).eat) {
            edibles -= 1;
            food = Math.min(20, food + 6);
        }
    }
    assert.ok(edibles >= RESERVE_TARGET,
        `a working food system banks its reserve (ended with ${edibles})`);
    assert.ok(food > EMERGENCY_FOOD, 'and does not starve doing it');
});

test('emergency still wins over the reserve when both apply', () => {
    const decision = foodPolicy({ food: EMERGENCY_FOOD, health: 20, edibles: RESERVE_TARGET });
    assert.equal(decision.eat, true, 'the reserve is not a suicide pact');
    assert.equal(decision.tier, FOOD_TIER.EMERGENCY);
});

test('the reserve constant matches the contract construction enforces', async () => {
    const { SURVIVAL_THRESHOLDS } = await import('../lib/survival-control.js');
    assert.equal(RESERVE_TARGET, SURVIVAL_THRESHOLDS.FOOD_RESERVE,
        'the policy protecting the reserve and the gate demanding it must agree');
});

test('every eating path consults the tiered policy (wiring)', async () => {
    const fs = await import('node:fs/promises');
    const actions = await fs.readFile(new URL('../lib/actions.js', import.meta.url), 'utf8');
    const reflex = await fs.readFile(new URL('../lib/reflex.js', import.meta.url), 'utf8');

    assert.match(actions, /foodPolicy\(/, 'tryEat must ask the policy, not a bare threshold');
    assert.doesNotMatch(actions, /if \(eating \|\| bot\.food >= 18\) return false;/,
        'the single hard-coded 18 is what emptied the reserve');
    assert.match(reflex, /foodPolicy\(|eatForRecovery\(/,
        'the 10s auto-eat reflex must go through the same policy');
});
