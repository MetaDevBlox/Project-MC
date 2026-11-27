// When to eat, and when to bank.
//
// There used to be one number: tryEat fired whenever food < 18, and the reflex
// called it every ten seconds. So a single cooked beef was spent lifting 17 to 20,
// the agent finished every hunt holding nothing, and survivalReadiness — which
// requires three edibles in reserve before a house may be built — was never
// satisfiable. survivalPhaseState gated design_blueprint, build_blueprint,
// write_skill and use_skill on the same number, so the entire thrive layer stayed
// dark too. One policy was consuming exactly what another required.
//
// Hunger is three questions, not one:
//
//   EMERGENCY  am I dying, or unable to heal while hurt?  eat anything, reserve included
//   RECOVERY   am I merely hungry?                        eat the surplus, keep the reserve
//   SURPLUS    am I fine?                                 bank it
//
// Pure and import-free: the reflex, the executor and the tests all ask the same
// function, so no two of them can disagree about what "hungry" means.

export const FOOD_TIER = Object.freeze({
    EMERGENCY: 'emergency',
    RECOVERY: 'recovery',
    SURPLUS: 'surplus'
});

// At or below this the body is in real trouble: starvation damage begins at 0 and
// sprinting has already stopped. Nothing is worth saving here.
export const EMERGENCY_FOOD = 6;
// Below this Minecraft grants no health regeneration, so eating is medicine rather
// than housekeeping — but a healthy body can wait, which is what banking a reserve
// requires.
export const RECOVERY_FOOD = 18;
// Hurt this badly, calories are the only healing available.
export const EMERGENCY_HEALTH = 8;
// What emergencyPlan calls "starving": hungry enough that a distant mob must stop
// vetoing the hunt. Deliberately lower than EMERGENCY_FOOD — that tier decides
// whether to SPEND the reserve, this one decides how far a threat may push the body
// off a food run. Both call sites of emergencyPlan read this so they cannot drift.
export const EMERGENCY_PLAN_STARVING_FOOD = 4;

// Matches SURVIVAL_THRESHOLDS.FOOD_RESERVE — the contract construction readiness
// enforces. Kept as its own constant so this module stays import-free; the two are
// pinned together by test/food-policy-contract.test.mjs.
export const RESERVE_TARGET = 3;

export function foodPolicy({
    food = 20,
    health = 20,
    edibles = 0,
    reserveTarget = RESERVE_TARGET,
    emergencyFood = EMERGENCY_FOOD,
    recoveryFood = RECOVERY_FOOD,
    emergencyHealth = EMERGENCY_HEALTH
} = {}) {
    const held = Math.max(0, Number(edibles) || 0);
    const tierOf = () => {
        if (food <= emergencyFood) return FOOD_TIER.EMERGENCY;
        if (health <= emergencyHealth && food < recoveryFood) return FOOD_TIER.EMERGENCY;
        if (food < recoveryFood) return FOOD_TIER.RECOVERY;
        return FOOD_TIER.SURPLUS;
    };
    const tier = tierOf();

    if (held <= 0) {
        return { eat: false, tier, reason: 'no_food_held', held, reserveTarget };
    }
    if (tier === FOOD_TIER.SURPLUS) {
        return { eat: false, tier, reason: 'satiated', held, reserveTarget };
    }
    if (tier === FOOD_TIER.EMERGENCY) {
        // A reserve is worth nothing to a corpse.
        return {
            eat: true,
            tier,
            reason: food <= emergencyFood ? 'starving' : 'health_recovery',
            held,
            reserveTarget
        };
    }
    // RECOVERY: spend what is above the reserve, keep the reserve itself.
    return held > reserveTarget
        ? { eat: true, tier, reason: 'surplus_above_reserve', held, reserveTarget }
        : { eat: false, tier, reason: 'protecting_reserve', held, reserveTarget };
}
