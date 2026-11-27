import { reachableBlockCandidates } from './perception.js';
import {
    digBlockAndCollect, activeConstructionArea, canHarvestBlock,
    fluidNeighbour, isProtectedShelter, isProtectedConstructionCell, isSealedIn
} from './actions.js';
import { nearestHostile } from './telemetry.js';
import { getHome } from './stats.js';
import { getSurfaceRecovery } from './survival-control.js';

// Opportunistic ore prospecting: the value judgement, and the ore vocabulary itself.
//
// Before this module the agent's entire ore vocabulary was three names — iron_ore,
// deepslate_iron_ore and coal_ore, all inside mine_iron's matcher. It tunnelled
// straight past exposed lapis because lapis was not a word it knew. Ore was mined
// only when a geometric excavation plan happened to run through it.
//
// This file is deliberately import-free: it is a table and a pure function, so the
// policy can be reasoned about and tested without a world.

// Minimum pickaxe tier that yields a drop. Mining above your tier destroys the ore
// and gives nothing, which is the silent-loss case the safety gates exist to prevent.

// `serves` holds REAL Drives standard ids (weapon, food, blocks, home, armor, bed,
// shield) and nothing else. Coal and iron both map to armor/shield: those are the
// standards whose canCloseNow() requires iron_ingot, which is what iron ore supplies
// and coal smelts. Every other ore serves no current standard and relies on the
// rarity floor — because "no current need" is not "no future need".
export const ORES = Object.freeze({
    coal_ore: { tier: 'wooden', rarity: 'common', serves: ['armor', 'shield'] },
    deepslate_coal_ore: { tier: 'wooden', rarity: 'common', serves: ['armor', 'shield'] },

    copper_ore: { tier: 'stone', rarity: 'common', serves: [] },
    deepslate_copper_ore: { tier: 'stone', rarity: 'common', serves: [] },

    iron_ore: { tier: 'stone', rarity: 'common', serves: ['armor', 'shield'] },
    deepslate_iron_ore: { tier: 'stone', rarity: 'common', serves: ['armor', 'shield'] },

    lapis_ore: { tier: 'stone', rarity: 'rare', serves: [] },
    deepslate_lapis_ore: { tier: 'stone', rarity: 'rare', serves: [] },

    redstone_ore: { tier: 'iron', rarity: 'rare', serves: [] },
    deepslate_redstone_ore: { tier: 'iron', rarity: 'rare', serves: [] },

    gold_ore: { tier: 'iron', rarity: 'rare', serves: [] },
    deepslate_gold_ore: { tier: 'iron', rarity: 'rare', serves: [] },
    nether_gold_ore: { tier: 'iron', rarity: 'rare', serves: [] },

    emerald_ore: { tier: 'iron', rarity: 'very_rare', serves: [] },
    deepslate_emerald_ore: { tier: 'iron', rarity: 'very_rare', serves: [] },

    diamond_ore: { tier: 'iron', rarity: 'very_rare', serves: [] },
    deepslate_diamond_ore: { tier: 'iron', rarity: 'very_rare', serves: [] },

    ancient_debris: { tier: 'diamond', rarity: 'very_rare', serves: [] },
    nether_quartz_ore: { tier: 'wooden', rarity: 'common', serves: [] }
});

export const ORE_NAMES = Object.freeze(Object.keys(ORES));

// Maximum straight-line detour, in blocks, that each signal justifies. These are
// starting values and are expected to need tuning against real runs — they are
// gathered here so tuning is a one-line change rather than a code hunt.
export const DETOUR_BUDGET = Object.freeze({
    veryRare: 20,   // diamond, emerald, ancient debris — always worth going for
    rare: 10,       // lapis, redstone, gold — always worth a short detour
    needed: 12,     // serves a currently-open readiness need
    common: 4       // common ore with nothing needing it: effectively adjacent only
});

// A rich cave must not indefinitely derail the action that was actually chosen.
export const MAX_ORES_PER_CHECKPOINT = 2;

// Two independent signals, combined by taking the LARGER budget: what the agent
// currently needs, and what it may never walk past again.
//
// Pulled out of oreUrgency so the max() can be exercised directly: in the real ORES
// table above, nothing both has non-common rarity AND serves a need (coal and iron
// are the only servers, and both are common), so through oreUrgency's own surface
// the two branches never compete against differing non-zero budgets. Only a direct
// call with fabricated inputs can prove which one wins.
export function combineBudget({ rarity, servesOpenNeed = false } = {}) {
    let budget = DETOUR_BUDGET.common;
    if (rarity === 'very_rare') budget = Math.max(budget, DETOUR_BUDGET.veryRare);
    else if (rarity === 'rare') budget = Math.max(budget, DETOUR_BUDGET.rare);
    if (servesOpenNeed) budget = Math.max(budget, DETOUR_BUDGET.needed);
    return budget;
}

export function oreUrgency({ ore, unmetNeeds = [], distance = 0 } = {}) {
    const entry = ORES[ore];
    if (!entry) return { worthIt: false, budget: 0 };

    const servesOpenNeed = entry.serves.some(need => unmetNeeds.includes(need));
    const budget = combineBudget({ rarity: entry.rarity, servesOpenNeed });
    return { worthIt: distance <= budget, budget };
}

// The widest budget any signal can produce — the scan radius. Candidates are then
// filtered down by their own per-ore budget.
const SCAN_RADIUS = Math.max(...Object.values(DETOUR_BUDGET));

// The best ore worth breaking stride for, or null.
//
// `canHarvest` and `isSafe` are injected rather than imported so this stays testable
// without a live bot, and so prospecting never has to reach back into actions.js for
// them mid-selection.
export function selectPassingOre(bot, {
    unmetNeeds = [],
    canHarvest = () => true,
    isSafe = () => true
} = {}) {
    if (!bot?.entity?.position) return null;
    // Exposure-based, not line-of-sight: ore sealed in untouched rock has six solid
    // faces and never becomes a candidate, so this grants no x-ray vision.
    const candidates = reachableBlockCandidates(bot, {
        matching: block => !!block && Object.prototype.hasOwnProperty.call(ORES, block.name),
        maxDistance: SCAN_RADIUS,
        count: 48
    });
    for (const block of candidates) {
        const distance = bot.entity.position.distanceTo(block.position);
        const { worthIt, budget } = oreUrgency({ ore: block.name, unmetNeeds, distance });
        if (!worthIt) continue;
        // Tool tier first: breaking what we cannot collect destroys it outright.
        if (!canHarvest(block)) continue;
        if (!isSafe(block)) continue;
        return { block, budget, distance };
    }
    return null;
}

// Thresholds borrowed verbatim from the auto-act guard in startDrives, so prospecting
// stands down for danger on exactly the same terms as the rest of the agent.
export const PROSPECT_HOSTILE_RANGE = 10;
export const PROSPECT_MIN_HEALTH = 14;

// Mine up to `limit` worthwhile ores near the body, then return. Never throws: this
// is an opportunistic extra, and a failed detour must not fail the action that was
// actually chosen.
export async function harvestPassingOre(bot, {
    unmetNeeds = [],
    limit = MAX_ORES_PER_CHECKPOINT
} = {}) {
    const mined = [];
    try {
        if (!bot?.entity?.position) return { mined };
        // Sealed cover is a decision, not an obstacle. Never dig out of it for ore.
        // A deliberately sealed emergency pocket is being preserved as cover.
        // A roofed mining tunnel can also satisfy the broader shelter verifier,
        // but it remains a valid place for the enclosed night work this module
        // exists to perform.
        if (isProtectedShelter(bot) && isSealedIn(bot)) return { mined };
        if ((bot.health ?? 20) < PROSPECT_MIN_HEALTH) return { mined };
        if (nearestHostile(bot, PROSPECT_HOSTILE_RANGE)) return { mined };
        // A climb out of the ground must not be spent going back down for ore. Live,
        // buried 11 blocks under a mountain, the console alternated "climbed 1
        // deliberate steps" with "Passing coal_ore 3 blocks away — taking it" for 40
        // consecutive failed escapes and zero net movement. Deliberately keyed to an
        // ACTIVE recovery episode rather than to being underground: prospecting inside
        // a mining tunnel is exactly what this module is for.
        if (getSurfaceRecovery()) return { mined };

        const protectedArea = await activeConstructionArea();
        const home = getHome();

        for (let taken = 0; taken < limit; taken++) {
            const pick = selectPassingOre(bot, {
                unmetNeeds,
                canHarvest: block => canHarvestBlock(bot, block),
                isSafe: block => !fluidNeighbour(bot, block.position)
                    && !isProtectedConstructionCell(block.position, protectedArea, home)
            });
            if (!pick) break;
            const name = pick.block.name;
            console.log(`⛏️ Passing ${name} ${Math.round(pick.distance)} blocks away — taking it.`);
            if (!await digBlockAndCollect(bot, pick.block.position)) break;
            mined.push(name);
        }
    } catch (err) {
        // An opportunistic detour must never break the real action.
        console.log(`⛏️ Prospecting stopped: ${err.message}`);
    }
    return { mined };
}
