// Opportunistic hunting: take the animal you are PASSING, not the one you need.
//
// The agent only thought about food once food < 10 — by which point it was already in
// trouble. It walked past cows at full hunger and starved two days later with an empty
// pack: four live days, zero food items obtained, dead at food 0 / hp 1. A person does
// the opposite. You kill the sheep because the sheep is there, and the meat is in your
// pack when a creeper takes half your health at midnight.
//
// This is the food twin of lib/prospecting.js ("passing lapis 6 blocks away — taking
// it"), and it deliberately borrows that module's safety thresholds verbatim so the
// two opportunistic systems stand down for danger on identical terms.
//
// The decision half is import-free on purpose: pure functions testable without a
// world. Only huntPassingAnimal at the bottom touches the bot, and it reuses the
// existing combat path rather than growing a second one.

import {
    edibleCount, isProtectedShelter, isSafeFoodPrey, invItem,
    equipBestWeapon, waitForFightEnd, collectNearbyItems, approachDropSite,
    eatForRecovery
} from './actions.js';
import { nearestHostile, isHostileTime } from './telemetry.js';
import { canSeeEntity } from './perception.js';

// Stop bothering once the larder holds this much. Enough to survive a bad night or a
// fight; not so much that every walk becomes a hunt.
export const HUNT_STOCK_TARGET = 8;

// How far the body will break stride. Tighter than the ore budget because animals
// MOVE — a generous radius turns a detour into a cross-map chase after a chicken.
export const HUNT_DETOUR = 12;

// Bounded per checkpoint so a herd cannot consume the whole trip.
export const MAX_KILLS_PER_CHECKPOINT = 2;

// Borrowed verbatim from prospecting's PROSPECT_MIN_HEALTH / PROSPECT_HOSTILE_RANGE.
export const HUNT_MIN_HEALTH = 14;
export const HUNT_HOSTILE_RANGE = 10;
export const HUNT_URGENT_FOOD = 10;
export const HUNT_HEALING_HEALTH = 10;
export const HUNT_HEALING_FOOD = 18;

// Is this a moment to take an optional meal?
//
// Note what is NOT here: hunger. That is the entire point — being fed is not a reason
// to walk past meat. Actual starvation is a different question, owned by the hunt_food
// action and its spine directive; this never vetoes that path.
export function shouldTakePassingPrey({
    portions = 0,
    food = 20,
    health = 20,
    hostileNear = false,
    sheltered = false,
    hasWeapon = false,
    hostileTime = false
} = {}) {
    if (sheltered) return false;          // sealed cover is a decision, not an obstacle
    if (hostileTime) return false;        // night hunting is on record as dangerous here
    if (hostileNear) return false;
    if (!hasWeapon) return false;         // bare-handed costs more health than the meal returns
    if (portions >= HUNT_STOCK_TARGET) return false;

    // Below the biological floor this is no longer an optional stock-building
    // detour. Passive land prey already in reach is the safest available way to
    // restore regeneration. Keep every environmental safety veto above, but do
    // not require the health that only eating can restore.
    const survivalUrgent = portions === 0
        && (food < HUNT_URGENT_FOOD
            || (health < HUNT_HEALING_HEALTH && food < HUNT_HEALING_FOOD));
    if (survivalUrgent) return true;

    // A discretionary kill is only justified while healthy. Once stocked, or
    // while wounded but fed, the current goal keeps priority.
    return health >= HUNT_MIN_HEALTH;
}

// The nearest animal worth breaking stride for, or null.
//
// `isPrey` and `canReach` are injected rather than imported so this stays testable
// without a live bot, matching selectPassingOre's shape.
export function selectPassingPrey(entities, position, {
    maxDistance = HUNT_DETOUR,
    isPrey = () => false,
    canReach = () => true
} = {}) {
    if (!Array.isArray(entities) || !position) return null;
    let best = null;
    for (const entity of entities) {
        // Water prey is excluded outright: reaching it means entering water, and the
        // live agent lost six health chasing salmon. An OPTIONAL meal never justifies
        // swimming — starving does, and that is hunt_food's call, not this one.
        if (!entity?.position || entity.type === 'water_creature') continue;
        if (!isPrey(entity)) continue;
        const distance = Math.hypot(
            entity.position.x - position.x,
            entity.position.y - position.y,
            entity.position.z - position.z
        );
        if (distance > maxDistance) continue;
        if (!canReach(entity)) continue;
        if (!best || distance < best.distance) best = { entity, distance };
    }
    return best;
}

// Take up to `limit` passing animals, then return. Never throws: this is an
// opportunistic extra, and a failed detour must not fail the action that was actually
// chosen — the same contract harvestPassingOre holds.
export async function huntPassingAnimal(bot, { limit = MAX_KILLS_PER_CHECKPOINT } = {}) {
    const killed = [];
    try {
        if (!bot?.entity?.position) return { killed };
        for (let taken = 0; taken < limit; taken++) {
            const gate = {
                portions: edibleCount(bot),
                food: bot.food ?? 20,
                health: bot.health ?? 20,
                hostileNear: !!nearestHostile(bot, HUNT_HOSTILE_RANGE),
                sheltered: isProtectedShelter(bot),
                hasWeapon: !!invItem(bot, i => i.name.endsWith('_sword')),
                hostileTime: isHostileTime(bot)
            };
            if (!shouldTakePassingPrey(gate)) break;

            const pick = selectPassingPrey(Object.values(bot.entities ?? {}), bot.entity.position, {
                isPrey: isSafeFoodPrey,
                // Entities loaded through rock are not reachable prey — the same
                // lesson hunt_food learned the hard way.
                canReach: entity => canSeeEntity(bot, entity)
            });
            if (!pick) break;

            const portionsBefore = edibleCount(bot);
            const hungerBefore = bot.food ?? 20;
            console.log(`🍖 Passing ${pick.entity.name} ${Math.round(pick.distance)} blocks away — taking it while it is here.`);
            await equipBestWeapon(bot);
            bot.pvp.attack(pick.entity);
            await waitForFightEnd(bot, 15000);
            if (pick.entity.position) {
                await approachDropSite(bot, pick.entity.position);
            }
            await new Promise(r => setTimeout(r, 750));   // the drop packet follows the death
            await collectNearbyItems(bot, 12, 8);
            // In an emergency, eat immediately instead of relying on the 10-second
            // reflex timer. Eating may return the carried count to zero, so hunger
            // gain is also proof that the animal produced usable food.
            await eatForRecovery(bot);
            const foodSecured = edibleCount(bot) > portionsBefore
                || (bot.food ?? 0) > hungerBefore;
            if (!foodSecured) break;   // yielded nothing — stop trying
            killed.push(pick.entity.name);
        }
    } catch (err) {
        // An opportunistic detour must never break the real action.
        console.log(`🍖 Opportunistic hunt stopped: ${err.message}`);
    }
    return { killed };
}
