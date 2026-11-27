// Built-in primitive actions: the reliable physical vocabulary the planner can always
// use, and the helper API surface exposed to LORE-generated skills.

import fs from 'node:fs';   // TEMPORARY: quarry diagnostics only
import pathfinderPkg from 'mineflayer-pathfinder';
const { goals } = pathfinderPkg;
import vec3Pkg from 'vec3';
const Vec3 = vec3Pkg.Vec3;

import { sleep, createMutex } from './util.js';
import {
    beginActionRun, beginActionStep, completeActionStep,
    failPrecondition, failActionStep, noProgressActionStep, isActionResult
} from './action-result.js';
import { nearestEntity, nearestHostile, isNight, isHostileTime } from './telemetry.js';
import { logBreakthrough, breakthroughKey } from './memory.js';
import {
    getLastDeath, clearLastDeath, noteLastDeath, setHome, getHome,
    setHomeSecured, getHomeSecured, setTemporaryShelter, getTemporaryShelter,
    setHomeOutstanding
} from './stats.js';
// The two accessors adopt_home needs. people.js deliberately does NOT import
// stats.js — the free-will invariant is enforced by the import graph — so the
// dependency runs this way round: the executor knows about relationships, never
// the reverse.
import { verifiedHomeOffer, setCommitmentStatus } from './people.js';
import { resolvePlace, recordPlace } from './places.js';
import { getSelfOxygen } from './oxygen.js';
import {
    classifyPosition, POSITION_KIND, estimateLocalSurfaceY,
    needsSurfaceRecovery, isDrySurfacePosition, inspectStableSurface,
    isStableSurfacePosition,
    visibleBlockCandidates, reachableBlockCandidates, isExposedBlock, nearestVisibleEntity,
    canSeeEntity
} from './perception.js';
import { createResourceMemory } from './resource-memory.js';
import { createProgressionMemory } from './progression.js';
import { inventoryFull, shedOrder } from './inventory-policy.js';
import { nearestSurfaceCrumb, routeToSurface } from './trail.js';
import {
    navigate, interruptNavigation, NAV_PRIORITY,
    navigationSnapshot, NavigationImpossibleError, NavigationIncompleteError,
    NavigationInterruptedError, NavigationBusyError, escapeConfinement
} from './navigation.js';
import {
    findReusableInfrastructure, registerInfrastructure
} from './infrastructure.js';
import {
    compileLayout, paletteFor, loadBlueprint, designBlueprint, BUILTIN_BLUEPRINTS,
    siteState, updateSite, completeSite, clearSite,
    verifyStructure, homeFixtureTargets, doorwayCells, preferredMaterialForRole, surveyBuildSite,
    lockSite, saveBlueprint, completionNear, layoutPalette, isVegetationObstruction,
    abandonSite
} from './architecture.js';
import {
    buildableStock, isProperMaterial, isProvisionalMaterial, bestAvailableMaterial, materialTier
} from './materials.js';
import { FORAGE_SOURCES, FORAGE_RADIUS, forageYield, ripeForageBlocks } from './forage.js';
import { terraformPlan } from './site-prep.js';
import { placementReferences } from './shelter-geometry.js';
import { cellsNeedingTorch, TORCH_REACH, TORCH_RECIPE } from './lighting.js';
import { foodPolicy, EMERGENCY_PLAN_STARVING_FOOD } from './food-policy.js';
import {
    assessLocalDanger, DANGER, maxSafeDisplacement
} from './local-danger.js';
import {
    recordPhysicalMilestone, recordCabinProgress
} from './survival-milestones.js';
import {
    failedShelterSite, recordFailedShelterSite, setLastStableSurface,
    incrementControlMetric, recordKnownShelter, getKnownShelter,
    clearKnownShelter, getSurvivalControlState,
    survivalPhaseState, survivalActionAllowed, survivalReadiness,
    beginSurfaceRecovery, updateSurfaceRecovery, getSurfaceRecovery,
    endSurfaceRecovery, beginSiteEstablishment, getSiteEstablishment,
    recordSiteReturnAttempt, endSiteEstablishment, siteEstablishmentExhausted,
    SITE_RETURN_ATTEMPT_LIMIT,
    siteEstablishmentPhase
} from './survival-control.js';

export { estimateLocalSurfaceY, isUnderground, needsSurfaceRecovery, isDrySurfacePosition } from './perception.js';

let activeBodyAction = null;

function bodyNavigate(bot, goal, timeoutMs = 30000, label = 'body navigation', options = {}) {
    const recovery = getSurfaceRecovery();
    const minimumY = options.minimumY ?? recovery?.floorY ?? null;
    return navigate(bot, goal, {
        owner: options.owner ?? `body:${activeBodyAction ?? label}`,
        priority: options.priority ?? NAV_PRIORITY.BODY,
        timeoutMs,
        label,
        mode: options.mode ?? 'land',
        verifyGoal: options.verifyGoal ?? true,
        minimumY
    });
}

export const VALID_ACTIONS = ['gather_wood', 'mine_stone', 'mine_iron', 'mine_tunnel', 'craft_tools', 'smelt_iron',
    'process_materials',
    'build_shelter', 'fortify_camp', 'build_house', 'deposit_items', 'return_home', 'recover_items', 'collect_items',
    'secure_home', 'maintain_home', 'adopt_home', 'upgrade_home',
    'sleep_in_bed', 'fight', 'hunt_food', 'forage', 'explore', 'flee', 'idle', 'use_skill', 'write_skill',
    'place_torches',
    'design_blueprint', 'build_blueprint'];

// One construction trip should accomplish a visible section of a building. The
// first live trial used an 8-block threshold while the mining primitive gathered
// four blocks per pass. That made the agent commute between its mine and cabin
// after only a handful of blocks. Twenty-four matches the builder's pass size and
// turns the 80-block starter cabin into roughly four useful supply trips.
export const CONSTRUCTION_BATCH_BLOCKS = 24;
// Close enough to survey, prepare and place. Beyond it, build_house walks back to
// the site instead of reasoning about a structure it cannot see.
export const SITE_WORKING_RADIUS = 24;
export const REQUIRED_HOME_FIXTURES = ['crafting_table', 'furnace', 'chest', 'torch'];

// Raw chicken excluded: causes food poisoning. Pufferfish (poison) and
// tropical_fish (trivial nutrition, decorative) likewise excluded.
// Fish added after the agent starved at 1 HP standing 6m from salmon: cod and
// salmon are safe raw and are among the easiest early-game calories there are.
export const EDIBLE = ['cooked_beef', 'cooked_porkchop', 'cooked_mutton', 'cooked_chicken', 'cooked_rabbit',
    'cooked_salmon', 'cooked_cod',
    'bread', 'apple', 'baked_potato', 'beef', 'porkchop', 'mutton', 'rabbit',
    'salmon', 'cod',
    // Foraged food. glow_berries and beetroot were missing, so the agent could have
    // harvested them and still reported carrying nothing to eat.
    'carrot', 'potato', 'melon_slice', 'sweet_berries', 'glow_berries', 'beetroot',
    'dried_kelp', 'golden_apple', 'golden_carrot'];

// One trip's worth of picking. Bounded so a hungry body eats and moves on rather than
// stripping a whole berry field while night falls.
export const FORAGE_BATCH = 8;

// hunt_food is a calorie-gathering action, not a generic attack command. Restrict
// it to mobs that actually yield safe food. This deliberately excludes neutral or
// dangerous animals such as wolves, horses, goats, and polar bears.
export const SAFE_LAND_PREY = new Set(['cow', 'pig', 'sheep', 'rabbit', 'mooshroom']);
export const SAFE_WATER_PREY = new Set(['salmon', 'cod']);
export function isSafeFoodPrey(entity) {
    if (!entity?.name) return false;
    if (entity.type === 'animal') return SAFE_LAND_PREY.has(entity.name);
    if (entity.type === 'water_creature') return SAFE_WATER_PREY.has(entity.name);
    return false;
}

// One evidence structure for every supported calorie source. Selection order is
// encoded by risk/path score rather than by separate planner and executor filters,
// so forage and dropped food cannot disappear merely because no prey entity exists.
export function enumerateFoodSources(bot, { preferredPrey = null } = {}) {
    const origin = bot?.entity?.position;
    if (!origin) return [];
    const sources = [];
    for (const item of bot.inventory?.items?.() ?? []) {
        if (!EDIBLE.includes(item.name)) continue;
        sources.push({
            type: 'inventory', position: null, foodValue: item.count,
            risk: 0, pathCost: 0, reachable: true, safeExit: null,
            item
        });
    }
    for (const entity of Object.values(bot.entities ?? {})) {
        if (!entity?.position) continue;
        const pathCost = origin.distanceTo(entity.position);
        if (isEdibleDropEntity(entity) && pathCost <= 20) {
            sources.push({
                type: 'drop', position: entity.position, foodValue: 1,
                risk: nearestHostile(bot, 10) ? 10 : 1,
                pathCost, reachable: !nearestHostile(bot, 10), safeExit: null,
                entity
            });
            continue;
        }
        if (!isEligibleFoodPreyNow(bot, entity)
            || (preferredPrey && entity.name !== preferredPrey)
            || pathCost > 48) continue;
        const shoreSafety = entity.type === 'water_creature'
            ? classifyShoreSafeCod(bot, entity)
            : null;
        sources.push({
            type: entity.type === 'water_creature' ? 'shore_fish' : 'land_animal',
            position: entity.position,
            foodValue: entity.name === 'cow' || entity.name === 'pig' ? 3 : 2,
            risk: entity.type === 'water_creature' ? 5 : 3,
            pathCost,
            reachable: entity.type !== 'water_creature' || shoreSafety?.safe === true,
            safeExit: shoreSafety?.exit ?? null,
            shoreSafety,
            entity
        });
    }
    const growing = reachableBlockCandidates(bot, {
        matching: candidate => !!FORAGE_SOURCES[candidate?.name],
        maxDistance: FORAGE_RADIUS,
        count: 64
    });
    for (const target of ripeForageBlocks(growing, origin, { exclude: isBlacklisted })) {
        sources.push({
            type: 'forage', position: target.block.position,
            foodValue: 1, risk: 2,
            pathCost: origin.distanceTo(target.block.position),
            reachable: true, safeExit: null, block: target.block
        });
    }
    const order = { inventory: 0, drop: 1, forage: 2, land_animal: 3, shore_fish: 4 };
    return sources.sort((a, b) =>
        (order[a.type] ?? 9) - (order[b.type] ?? 9)
        || Number(!a.reachable) - Number(!b.reachable)
        || a.risk - b.risk
        || a.pathCost - b.pathCost);
}

// "Safe food" is contextual. Fish are harmless as mobs but reaching them means
// entering water; the live run lost six health chasing salmon at critical health.
// Land prey remains available while hurt, but water capture requires a healthy,
// fully breathing body.
// Water prey is normally refused while wounded — chasing fish underwater at low
// health is how the agent used to drown. But that guard produced a starvation
// deadlock live: at health 1 and food 0, standing on its own bridge with cod 9m away,
// it refused every fish because health < 10. Food would have raised health; health
// was required to get food. It starved beside its dinner.
//
// So the caution stands EXCEPT when there is no food at all, because then the
// comparison changes: starving is certain, the fish is merely risky. Air is the one
// thing that still vetoes outright — no meal is worth drowning for.
export const STARVING_FOOD = 2;
export const FISH_MIN_OXYGEN = 12;
export const SHORE_COD_MAX_HORIZONTAL_DISTANCE = 3;
export const SHORE_COD_MAX_WATER_DEPTH = 2;
export const SHORE_COD_MIN_OXYGEN_RESERVE = 12;
export const SHORE_COD_MAX_PURSUIT_MS = 5000;
export const SHORE_COD_MAX_DAMAGE_BUDGET = 2;

export function shoreCodAbortReason({
    elapsedMs = 0,
    oxygen = 20,
    damageTaken = 0,
    hostileNearby = false,
    shoreSafety = { safe: true },
    healthy = true
} = {}) {
    if (elapsedMs > SHORE_COD_MAX_PURSUIT_MS) return 'pursuit_timeout';
    if (oxygen < SHORE_COD_MIN_OXYGEN_RESERVE) return 'oxygen_reserve';
    if (hostileNearby) return 'hostile_arrival';
    if (damageTaken > SHORE_COD_MAX_DAMAGE_BUDGET) return 'damage_budget';
    if (!shoreSafety?.safe) return shoreSafety?.reason ?? 'dry_exit_lost';
    if (!healthy) return 'health_budget';
    return null;
}

export function isSafeFoodPreyNow(entity, { health = 20, oxygen = 20, food = 20 } = {}) {
    if (!isSafeFoodPrey(entity)) return false;
    if (entity.type !== 'water_creature') return true;
    if (oxygen < FISH_MIN_OXYGEN) return false;
    if (food <= STARVING_FOOD) return true;   // certain death outranks risky food
    return health >= 10 && oxygen >= 18;
}

export function huntMethodForPrey(entity) {
    return entity?.type === 'water_creature' && SAFE_WATER_PREY.has(entity.name)
        ? 'direct_capture'
        : 'pvp';
}

function dryExitNearPrey(bot, position, radius = SHORE_COD_MAX_HORIZONTAL_DISTANCE) {
    if (!position) return null;
    const base = position.floored();
    const candidates = [];
    for (let dx = -radius; dx <= radius; dx++) {
        for (let dz = -radius; dz <= radius; dz++) {
            if (Math.hypot(dx, dz) > radius) continue;
            for (let dy = 3; dy >= -2; dy--) {
                const feet = base.offset(dx, dy, dz);
                if (dryStandingCell(bot, feet)) {
                    candidates.push(feet);
                    break;
                }
            }
        }
    }
    candidates.sort((a, b) => a.distanceTo(position) - b.distanceTo(position));
    return candidates[0] ?? null;
}

export function classifyShoreSafeCod(bot, entity, {
    oxygen = getSelfOxygen(bot)
} = {}) {
    if (entity?.name !== 'cod' || entity?.type !== 'water_creature' || !entity.position) {
        return { safe: false, reason: 'not_cod' };
    }
    const exit = dryExitNearPrey(bot, entity.position);
    if (!exit) return { safe: false, reason: 'no_verified_dry_exit' };
    const horizontalDistance = Math.hypot(
        entity.position.x - exit.x,
        entity.position.z - exit.z
    );
    if (horizontalDistance > SHORE_COD_MAX_HORIZONTAL_DISTANCE) {
        return { safe: false, reason: 'too_far_from_shore', exit, horizontalDistance };
    }
    let surfaceY = Math.floor(entity.position.y);
    while (/water/.test(bot.blockAt(new Vec3(
        Math.floor(entity.position.x), surfaceY + 1, Math.floor(entity.position.z)
    ))?.name ?? '') && surfaceY < entity.position.y + 8) surfaceY++;
    const depth = waterDepthAt(bot,
        Math.floor(entity.position.x), surfaceY, Math.floor(entity.position.z));
    if (depth > SHORE_COD_MAX_WATER_DEPTH) {
        return { safe: false, reason: 'water_too_deep', exit, depth, horizontalDistance };
    }
    if (oxygen < SHORE_COD_MIN_OXYGEN_RESERVE) {
        return { safe: false, reason: 'oxygen_reserve_low', exit, depth, horizontalDistance };
    }
    if (nearestHostile(bot, 10)) {
        return { safe: false, reason: 'hostile_nearby', exit, depth, horizontalDistance };
    }
    if (bot.entity?.position && bot.entity.position.distanceTo(exit) > 16) {
        return { safe: false, reason: 'dry_exit_not_local', exit, depth, horizontalDistance };
    }
    return { safe: true, reason: 'shore_safe', exit, depth, horizontalDistance };
}

export function isEligibleFoodPreyNow(bot, entity) {
    const vitals = {
        health: bot.health ?? 20,
        oxygen: getSelfOxygen(bot),
        food: bot.food ?? 20
    };
    if (isSafeFoodPreyNow(entity, vitals)) return true;
    return vitals.food < 18 && classifyShoreSafeCod(bot, entity).safe;
}

export const PREY_RETRY_COOLDOWN_MS = 2 * 60 * 1000;

function preyIdentity(entity) {
    if (entity?.id != null) return `id:${entity.id}`;
    const p = entity?.position;
    return `${entity?.name ?? 'unknown'}:${Math.round(p?.x ?? 0)},${Math.round(p?.y ?? 0)},${Math.round(p?.z ?? 0)}`;
}

// An unreachable target must not be selected again on the next body cycle. Clock
// injection keeps the cooldown deterministic in tests.
export function createPreyCooldown({ now = () => Date.now(), cooldownMs = PREY_RETRY_COOLDOWN_MS } = {}) {
    const blockedUntil = new Map();
    return {
        isBlocked(entity) {
            const key = preyIdentity(entity);
            const until = blockedUntil.get(key) ?? 0;
            if (until <= now()) {
                blockedUntil.delete(key);
                return false;
            }
            return true;
        },
        block(entity) { blockedUntil.set(preyIdentity(entity), now() + cooldownMs); },
        clear(entity) { blockedUntil.delete(preyIdentity(entity)); }
    };
}

const preyCooldowns = new WeakMap();
function preyCooldownFor(bot) {
    let cooldown = preyCooldowns.get(bot);
    if (!cooldown) {
        cooldown = createPreyCooldown();
        preyCooldowns.set(bot, cooldown);
    }
    return cooldown;
}

// One sighting memory for the whole body. Resource targeting writes to it on every
// scan, so losing sight of a forest no longer erases the knowledge that it exists.
export const resourceMemory = createResourceMemory();

// Which step of a staged goal the body keeps owing. The planner re-derives its whole
// dependency chain every tick and would otherwise never notice that the answer has
// not changed in an hour.
export const progression = createProgressionMemory();

// A remembered spot closer than this is somewhere we already are — travelling to it
// would be a no-op that spins the body forever.
export const RESOURCE_TRAVEL_MIN_DISTANCE = 6;

// What to do about a resource, given what is physically in reach and what we recall
// having seen. Pure so the policy is testable without a live world.
export function resourceSearchPlan({ reachable = [], remembered = [] } = {}) {
    if (reachable.length) return { mode: 'harvest' };
    const worthTravelling = remembered
        .filter(entry => entry.distance >= RESOURCE_TRAVEL_MIN_DISTANCE)
        .sort((a, b) => a.distance - b.distance)[0];
    if (!worthTravelling) return { mode: 'wander' };
    return {
        mode: 'travel',
        target: { x: worthTravelling.position.x, z: worthTravelling.position.z },
        ageMs: worthTravelling.ageMs
    };
}

// Reachable targets for a harvestable resource, recorded as they are found. The
// recording is the point: it is what lets resourceSearchPlan answer "I know where
// some is" after the resource leaves view.
export function findResourceTargets(bot, kind, { matching, maxDistance = 48, count = 48 } = {}) {
    const candidates = reachableBlockCandidates(bot, { matching, maxDistance, count });
    resourceMemory.remember(kind, candidates.map(block => block.position));
    return candidates;
}

const MILESTONE_ITEMS = ['crafting_table', 'wooden_pickaxe', 'stone_pickaxe', 'stone_sword', 'furnace',
    'iron_ingot', 'iron_pickaxe', 'iron_sword'];

export function isPlaceable(name) {
    return ['cobblestone', 'dirt', 'stone', 'andesite', 'granite', 'diorite', 'netherrack',
        'sandstone', 'cut_sandstone', 'smooth_sandstone', 'chiseled_sandstone',
        'red_sandstone', 'cut_red_sandstone', 'smooth_red_sandstone', 'chiseled_red_sandstone',
        'packed_mud', 'mud_bricks'].includes(name)
        || name.endsWith('_planks') || name.endsWith('_log');
}

// Dirt is invaluable for a disposable night bunker, but it is not counted as
// permanent-home stock. Treating the dirt dug out beneath the cabin as building
// supply is what produced the patchwork shell seen in the live trial.
export function isConstructionMaterial(name) {
    return isPlaceable(name) && name !== 'dirt';
}

export function invItem(bot, pred) {
    return bot.inventory.items().find(pred);
}

// Total edible portions carried. Lives here beside EDIBLE so drives.js and the
// body loop's success test share one definition.
export function edibleCount(bot) {
    return bot.inventory.items().filter(i => EDIBLE.includes(i.name)).reduce((n, i) => n + i.count, 0);
}

// Break long surface travel into observation-sized legs. The final point is
// always exact, and short trips remain a single leg.
export function exploreRouteWaypoints(start, target, legLength = 10) {
    if (!start || !target || !Number.isFinite(start.x) || !Number.isFinite(start.z)
        || !Number.isFinite(target.x) || !Number.isFinite(target.z)
        || !Number.isFinite(legLength) || legLength <= 0) return [];
    const dx = target.x - start.x;
    const dz = target.z - start.z;
    const distance = Math.hypot(dx, dz);
    if (distance === 0) return [{ x: target.x, z: target.z }];
    const legs = Math.max(1, Math.ceil(distance / legLength));
    return Array.from({ length: legs }, (_, index) => {
        const ratio = (index + 1) / legs;
        return {
            x: start.x + dx * ratio,
            z: start.z + dz * ratio
        };
    });
}

const ACTIVATE_FORAGE = new Set(['sweet_berry_bush', 'cave_vines', 'cave_vines_plant']);

export function forageHarvestMethod(block) {
    return ACTIVATE_FORAGE.has(block?.name) ? 'activate' : 'dig';
}

async function harvestForageBlock(bot, target) {
    if (!target?.position) return false;
    if (forageHarvestMethod(target) === 'dig') {
        return digBlockAndCollect(bot, target.position);
    }

    // Walking into a mature sweet-berry bush deals damage. The first live recovery
    // trial reached it at four health and was literally "poked to death" by the food
    // source. Stop two blocks away and right-click: this safely drops the berries and
    // leaves the renewable plant alive.
    try {
        await bodyNavigate(bot,
            new goals.GoalNear(target.position.x, target.position.y, target.position.z, 2),
            15000, 'harvest berries safely');
    } catch (err) {
        if (err instanceof NavigationImpossibleError || err instanceof NavigationIncompleteError
            || err.message.includes('timed out')) {
            blacklistPos(target.position);
            return false;
        }
        throw err;
    }
    const current = bot.blockAt(target.position);
    if (!forageYield(current)) return false;
    await bot.activateBlock(current);
    await sleep(350);
    return !forageYield(bot.blockAt(target.position));
}

export function invCount(bot, name) {
    return bot.inventory.items().filter(i => i.name === name).reduce((n, i) => n + i.count, 0);
}

const WOOL_COLORS = [
    'white', 'orange', 'magenta', 'light_blue', 'yellow', 'lime', 'pink', 'gray',
    'light_gray', 'cyan', 'purple', 'blue', 'brown', 'green', 'red', 'black'
];

export function bedRecipeFor(items = []) {
    const wool = items.find(item => item?.count >= 3
        && WOOL_COLORS.some(color => item.name === `${color}_wool`));
    return wool ? wool.name.replace(/_wool$/, '_bed') : null;
}

function plankCount(bot) {
    return bot.inventory.items().filter(i => i.name.endsWith('_planks')).reduce((n, i) => n + i.count, 0);
}

// Minecraft's log recipe yields four planks per craft. Furnishing readiness has
// always counted that potential; this helper makes the executor realize the same
// potential instead of repeatedly trying a chest recipe against uncrafted logs.
export function plankCraftsNeeded(planks = 0, required = 0) {
    return Math.max(0, Math.ceil((Math.max(0, required) - Math.max(0, planks)) / 4));
}

async function ensurePlanks(bot, required) {
    while (plankCount(bot) < required) {
        const logItem = invItem(bot, item => item.name.endsWith('_log'));
        if (!logItem) return false;
        const crafts = Math.min(logItem.count, plankCraftsNeeded(plankCount(bot), required));
        const plankName = logItem.name.replace(/_log$/, '_planks');
        if (crafts <= 0 || !await craftItem(bot, plankName, crafts, false).catch(() => false)) return false;
    }
    return true;
}

// Can the wood chain still reach a wooden pickaxe? One log crafts into 4 planks and
// 2 planks into 4 sticks, so a pickaxe from scratch costs 5 planks of supply — 3 for
// the head plus 2 spent on the handle. Sticks already in hand cover the handle.
// Cobblestone cannot substitute: every stone recipe needs sticks, so a bot sitting on
// 142 cobblestone with no wood can craft precisely nothing.
export function woodStarved({ logs = 0, planks = 0, sticks = 0 } = {}) {
    return (logs * 4 + planks) < (sticks >= 2 ? 3 : 5);
}

const ARMOR_SUFFIXES = ['_helmet', '_chestplate', '_leggings', '_boots'];

// Distinct armor piece types owned anywhere in the inventory window (worn or carried).
// Distinct-by-name is deliberate: two helmets do not make the bot better protected.
export function armorOwnedCount(bot) {
    const names = new Set();
    for (const s of bot.inventory.slots) {
        if (s && ARMOR_SUFFIXES.some(x => s.name.endsWith(x))) names.add(s.name);
    }
    for (const i of bot.inventory.items()) {
        if (ARMOR_SUFFIXES.some(x => i.name.endsWith(x))) names.add(i.name);
    }
    return names.size;
}

function ownsArmorSlot(bot, suffix) {
    return bot.inventory.slots.some(s => s && s.name.endsWith(suffix))
        || !!invItem(bot, i => i.name.endsWith(suffix));
}

// Pure gate for targeted exploration. Returns null (wander freely) when args are
// absent/invalid or the bot has effectively arrived; clamps absurd coordinates to
// a 256-block leg along the bearing — a 3B can emit garbage numbers, and explore
// is REPEATABLE so long journeys proceed leg by leg anyway.
export const EXPLORE_ARRIVE_DIST = 8;
export const EXPLORE_MAX_LEG = 256;

export function exploreTarget(args, pos, { maxDistance = null } = {}) {
    if (!args) return null;
    const x = Number(args.x), z = Number(args.z);
    if (!Number.isFinite(x) || !Number.isFinite(z)) return null;
    const dx = x - pos.x, dz = z - pos.z;
    const dist = Math.sqrt(dx * dx + dz * dz);
    if (dist <= EXPLORE_ARRIVE_DIST) return null;
    // The remaining daylight is a real limit on how far it is safe to go, and under
    // a canopy the day is shorter than the clock says. Shorten the leg, keep the
    // bearing: explore is repeatable, so a clamped journey simply resumes tomorrow.
    const limit = Number.isFinite(maxDistance)
        ? Math.min(EXPLORE_MAX_LEG, Math.max(EXPLORE_ARRIVE_DIST, maxDistance))
        : EXPLORE_MAX_LEG;
    if (dist > limit) {
        const s = limit / dist;
        return { x: pos.x + dx * s, z: pos.z + dz * s };
    }
    return { x, z };
}

// How many bearings to weigh. Four compass directions cannot find the diagonal gap
// between two mobs, which in a forest is usually the only gap there is.
export const FLEE_BEARINGS = 16;
export const FLEE_THREAT_AWARENESS_RADIUS = 24;

// Where to run, given everything currently hunting the body.
//
// This used to be one subtraction: position minus the threat's position, scaled.
// Perfect for a duel and lethal in a pack — it aims the body directly away from ONE
// mob with no idea what is in that direction. Both recent deaths were four or five
// consecutive flees, each "successful" and each a full sixteen blocks, ending blown
// up with five creepers inside thirteen blocks. The agent was not failing to run
// away; it was running from one creeper into the next.
//
// So: sample bearings around the body and keep the one whose destination is furthest
// from the NEAREST threat. Maximising the minimum is what finds gaps.
export function fleeVector({ origin, threats = [], distance = 12 } = {}) {
    const from = { x: origin?.x ?? 0, z: origin?.z ?? 0 };
    const points = threats
        .map(threat => threat?.position)
        .filter(position => Number.isFinite(position?.x) && Number.isFinite(position?.z));

    let best = null;
    for (let index = 0; index < FLEE_BEARINGS; index++) {
        const angle = (2 * Math.PI * index) / FLEE_BEARINGS;
        const candidate = {
            x: from.x + Math.cos(angle) * distance,
            z: from.z + Math.sin(angle) * distance
        };
        // With nobody around every bearing is equally good; keep the first.
        const clearance = points.length
            ? Math.min(...points.map(point =>
                Math.hypot(candidate.x - point.x, candidate.z - point.z)))
            : Infinity;
        if (!best || clearance > best.clearance) best = { ...candidate, clearance };
    }
    return best ?? { x: from.x + distance, z: from.z };
}

export function fleePoint(bot, threat, distance) {
    const origin = bot.entity.position;
    const threats = [];
    try {
        for (const entity of Object.values(bot.entities ?? {})) {
            if (!entity?.position || !entity.name) continue;
            if (entity.type !== 'hostile' && entity.type !== 'mob') continue;
            if (origin.distanceTo(entity.position) > FLEE_THREAT_AWARENESS_RADIUS) continue;
            threats.push(entity);
        }
    } catch { /* entity list can churn mid-read */ }
    if (threat?.position && !threats.includes(threat)) threats.push(threat);

    const escape = fleeVector({ origin, threats, distance });
    return origin.offset(escape.x - origin.x, 0, escape.z - origin.z);
}

// --- NAVIGATION BLACKLIST (O(1) lookup, 2-min TTL) ---
// Positions where goto timed out — prevents the "find same nearest log" loop.
const _navBlacklist = new Map(); // key: "x,y,z" → expiry timestamp

function blacklistPos(pos) {
    _navBlacklist.set(`${pos.x},${pos.y},${pos.z}`, Date.now() + 120000);
}
// Cells the body has been shown to bounce between. findReachableDryFrontier picks
// the furthest dry cell in range, which on a small patch is the far end — so from
// each end it selects the other, forever. Excluding them breaks the symmetry.
const _frontierExclusions = new Map();
export const FRONTIER_EXCLUSION_MS = 3 * 60 * 1000;

export function excludeFrontierCells(cells = [], ttlMs = FRONTIER_EXCLUSION_MS) {
    const until = Date.now() + ttlMs;
    for (const cell of cells) {
        if (!Number.isFinite(cell?.x) || !Number.isFinite(cell?.z)) continue;
        _frontierExclusions.set(`${Math.round(cell.x)},${Math.round(cell.z)}`, until);
    }
}

export function frontierCellExcluded(x, z, now = Date.now()) {
    const key = `${Math.round(x)},${Math.round(z)}`;
    const until = _frontierExclusions.get(key);
    if (!until) return false;
    if (until <= now) { _frontierExclusions.delete(key); return false; }
    return true;
}

// A navigation blacklist records "I could not WALK to this block". For a resource
// target that is a routing hint, never proof the resource is gone: preferring unmarked
// candidates is right, but letting a marked one hide the seam entirely is how
// mine_iron reported "no reachable iron/coal within 40 blocks" while the prospector
// was announcing coal five blocks away.
export function preferUnmarkedTarget(candidates = [], isMarked = () => false) {
    const usable = candidates.filter(Boolean);
    return usable.find(block => !isMarked(block.position)) ?? usable[0] ?? null;
}

export function isBlacklisted(pos) {
    const key = `${pos.x},${pos.y},${pos.z}`;
    const exp = _navBlacklist.get(key);
    if (!exp) return false;
    if (Date.now() > exp) { _navBlacklist.delete(key); return false; }
    return true;
}
export function pruneBlacklist() {
    const now = Date.now();
    for (const [k, exp] of _navBlacklist) { if (now > exp) _navBlacklist.delete(k); }
}

// Physically unstick: jump to dislodge from ledges, break obstructions at
// feet/head directly ahead, then walk to a random nearby point.
async function stuckRecovery(bot) {
    if (isSealedIn(bot) && isHostileTime(bot)) {
        console.log('🧱 Stuck while sealed in at night — staying put instead of breaching the shelter.');
        return;
    }
    console.log('🔓 Stuck recovery: attempting to break free.');
    interruptNavigation(bot, { requester: 'action:unstick', priority: NAV_PRIORITY.UNSTICK, reason: 'physical recovery' });
    // Jump to dislodge from fences / ledge edges / slab traps
    bot.setControlState('jump', true);
    await sleep(350);
    bot.setControlState('jump', false);
    // Break any solid block at feet or head height directly ahead
    const yaw = bot.entity.yaw;
    const dx = -Math.sin(yaw), dz = -Math.cos(yaw);
    for (const dy of [0, 1]) {
        const ahead = bot.entity.position.offset(dx, dy, dz).floored();
        const blk = bot.blockAt(ahead);
        if (blk && blk.boundingBox === 'block' && bot.canDigBlock(blk)
            && canHarvestBlock(bot, blk) && !isGravityBlockName(blk.name)) {
            // Breaking free must not mean breaking into water.
            if (fluidNeighbour(bot, ahead)) {
                console.log('🔓 Fluid behind the obstruction — not breaching it.');
                continue;
            }
            await bot.dig(blk);
            break;
        }
    }
    // Walk to a random nearby point to break the position lock
    const angle = Math.random() * 2 * Math.PI;
    const dist = 3 + Math.random() * 4;
    const escape = bot.entity.position.offset(
        Math.cos(angle) * dist, 0, Math.sin(angle) * dist
    );
    try {
        await bodyNavigate(bot, new goals.GoalXZ(escape.x, escape.z), 8000, 'unstick walk', {
            owner: 'action:unstick', priority: NAV_PRIORITY.UNSTICK
        });
    } catch { /* best effort — even partial movement helps */ }
}

// Six-face fluid check before breaking a block.
//
// Four of six deaths were drownings at Y:55 and Y:34 — far below sea level, with a
// mining loadout. The agent was not drowning in lakes; it was breaking into
// aquifers and flooding its own tunnels. Once a 1x2 tunnel floods there is no
// surface to reach, so the Gasp reflex (which holds jump to ascend) cannot help:
// the only real defence is not making the hole.
//
// mine_tunnel already performed this check — it simply never reached the other
// three mining paths that go through digBlockAndCollect.
//
// Substring matching is deliberately broad: over-caution near anything water- or
// lava-named costs one skipped block, and the alternative has cost four deaths.
const FLUID_RE = /water|lava/;
const SIX_FACES = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]];

export function fluidNeighbour(bot, pos) {
    for (const [dx, dy, dz] of SIX_FACES) {
        const b = bot.blockAt(pos.offset(dx, dy, dz));
        if (b && FLUID_RE.test(b.name)) return b.name;
    }
    return null;
}

// Is a world cell open to place a block INTO? True for air and any non-solid plant
// (grass, ferns, flowers, vines — bounding box 'empty'), false for solid blocks and
// fluids. Requiring bare 'air' meant the agent could not place a crafting table, a
// furnace, or a single house wall anywhere in a jungle or plains, where the ground is
// carpeted in grass — which deadlocked the whole survival spine at "6/30 blocks".
// Fluids are excluded so we never place into (and get flooded by) water or lava.
export function isReplaceable(block) {
    return !!block && block.boundingBox === 'empty' && !FLUID_RE.test(block.name);
}

// Clear whatever currently occupies a construction cell before placing its
// blueprint block. Mineflayer does not consistently replace empty-collision
// plants (notably mushrooms) via placeBlock: they are "replaceable" for site
// selection, but still need to be broken on the server first.
//
// Air is already clear. Fluids are never disturbed, and full blocks retain the
// aquifer guard used by the rest of construction.
const AIR_RE = /^(?:air|cave_air|void_air)$/;
export async function clearConstructionCell(bot, target) {
    const existing = bot.blockAt(target);
    if (!existing) return false;
    if (AIR_RE.test(existing.name)) return true;
    if (FLUID_RE.test(existing.name)) return false;
    if (!bot.canDigBlock(existing)) return false;
    if (existing.boundingBox === 'block' && fluidNeighbour(bot, target)) return false;

    try {
        await bot.dig(existing);
    } catch {
        return false;
    }
    const after = bot.blockAt(target);
    return !!after && isReplaceable(after);
}

// Exported for lib/prospecting.js, which needs the same fluid-safe dig-and-collect
// path that every other resource action uses rather than a parallel implementation.
export async function digBlockAndCollect(bot, blockPos, gotoTimeout = 30000) {
    try {
        await bodyNavigate(bot, new goals.GoalGetToBlock(blockPos.x, blockPos.y, blockPos.z),
            gotoTimeout, 'goto block');
    } catch (err) {
        // Three ways ONE target can be a dead end, all recoverable:
        //   no legal route  — A* could not reach this particular block
        //   stopped short   — a route existed but the body did not arrive
        //   timed out       — the route existed but took too long
        // None of them says anything about the other 47 candidates the caller just
        // enumerated, so none is a reason to abandon the whole action. Treating them
        // as fatal is what left every action in the live log dying on its FIRST bad
        // candidate ("goto block: no legal route exists", and before that
        // "goto block: pathfinder stopped before reaching the goal" — the reason
        // mine_stone failed 9 times in the very first ledger).
        //
        // NavigationInterruptedError is deliberately NOT here: that means a
        // higher-priority reflex seized the body, and the action must genuinely yield.
        if (err instanceof NavigationImpossibleError || err instanceof NavigationIncompleteError) {
            blacklistPos(blockPos);
            return false; // abandon THIS target — caller's loop will try another
        }
        if (err.message.includes('timed out')) {
            // Pressure relief: blacklist this target and physically unstick
            blacklistPos(blockPos);
            await stuckRecovery(bot);
            return false; // abandon THIS target — caller's loop will try another
        }
        throw err; // non-timeout errors propagate normally
    }
    const block = bot.blockAt(blockPos);
    // Never break a block that is holding back water or lava — the next line walks
    // the bot straight into the hole it just made.
    const fluid = fluidNeighbour(bot, blockPos);
    if (fluid) {
        blacklistPos(blockPos); // don't re-pick this target for 2 minutes
        console.log(`⛏️ ${fluid} behind that block — leaving it sealed rather than flooding the tunnel.`);
        return false;
    }
    if (!block || !bot.canDigBlock(block) || !canHarvestBlock(bot, block)) return false;
    // canHarvestBlock above only asks whether a suitable tool is somewhere in the BAG.
    // Without this line the body confirmed "I own a pickaxe" and then swung whatever
    // happened to be in hand after the last craft, meal or block placement. Stone and
    // ore broken without a pickaxe held drop NOTHING, so those swings destroyed the
    // block for zero yield — coal that vanished, cobblestone that never accumulated,
    // and every dig taking six times longer than it should.
    await equipForExcavation(bot, block);
    const originalName = block.name;
    await bot.dig(block);
    const after = bot.blockAt(blockPos);
    const broken = !after || after.name !== originalName || isReplaceable(after);
    if (!broken) return false;
    await bodyNavigate(bot, new goals.GoalBlock(blockPos.x, blockPos.y, blockPos.z),
        10000, 'collect block').catch(() => {});
    return true;
}

// --- CRAFTING ---

export async function craftItem(bot, name, count, useTable) {
    const itemInfo = bot.registry.itemsByName[name];
    if (!itemInfo) throw new Error(`unknown item ${name}`);
    let table = null;
    if (useTable) {
        table = await ensureCraftingTable(bot);
        if (!table) return false;
    }
    const recipes = bot.recipesFor(itemInfo.id, null, 1, table);
    if (!recipes.length) return false;
    await bot.craft(recipes[0], count, table);
    console.log(`🔨 Crafted ${name} x${count}`);
    if (MILESTONE_ITEMS.includes(name)) {
        const p = bot.entity.position;
        await logBreakthrough(`crafted-${name}`,
            `## 🏆 Breakthrough: first ${name}\nCrafted my first ${name} at X:${Math.round(p.x)} Y:${Math.round(p.y)} Z:${Math.round(p.z)}. This unlocks the next tier of my technology progression.`);
    }
    return true;
}

// A workstation this close is simply the one you already have. findReusableInfra-
// structure walks to known assets using navigate() at NAV_PRIORITY.BODY — the lowest
// priority there is — so any other navigation owner makes it throw NavigationBusy,
// the candidate loop treats that as unusable, and it falls through to placing
// another table. Live result: 12 registered crafting tables, two of them four
// blocks apart, one stuck in a tree. This guard does not depend on winning that
// race; it just refuses to place a second table on top of the first.
export const WORKSTATION_REUSE_RADIUS = 6;

export async function ensureCraftingTable(bot) {
    const alreadyHere = bot.findBlock?.({
        matching: block => block?.name === 'crafting_table',
        maxDistance: WORKSTATION_REUSE_RADIUS
    });
    if (alreadyHere) {
        console.log('♻️ A crafting table is already within reach — using it.');
        return alreadyHere;
    }
    const existing = await findReusableInfrastructure(bot, 'crafting_table', {
        safe: !nearestHostile(bot, 12),
        daylight: !isHostileTime(bot),
        // A crafting table is durable infrastructure, not a disposable recipe
        // ingredient. Even one or two carried logs are still precious on Day 0;
        // abundance alone is not permission to duplicate a known workstation.
        // A genuinely distant/unsafe table is filtered by the travel policy.
        scarce: true,
        maxDistance: 96,
        timeoutMs: 45000
    });
    if (existing) {
        return existing;
    }
    if (!invItem(bot, i => i.name === 'crafting_table')) {
        if (!await craftItem(bot, 'crafting_table', 1, false)) return null;
    }
    const feet = bot.entity.position.floored();
    const NEIGHBOUR_OFFSETS = [[1, 0], [-1, 0], [0, 1], [0, -1], [2, 0], [-2, 0], [0, 2], [0, -2]];
    for (const [dx, dz] of NEIGHBOUR_OFFSETS) {
        const ground = bot.blockAt(feet.offset(dx, -1, dz));
        const space = bot.blockAt(feet.offset(dx, 0, dz));
        if (ground && ground.boundingBox === 'block' && isReplaceable(space)) {
            try {
                await handLock(async () => {
                    await bot.equip(invItem(bot, i => i.name === 'crafting_table'), 'hand');
                    await bot.placeBlock(ground, new Vec3(0, 1, 0));
                });
                console.log('🔨 Placed crafting table');
                const placed = bot.blockAt(ground.position.offset(0, 1, 0));
                if (placed) registerInfrastructure('crafting_table', placed.position,
                    Math.floor((bot.time?.age ?? 0) / 24000));
                return placed;
            } catch { /* try next spot */ }
        }
    }
    // A mined-out pocket (exactly what mine_tunnel produces) has solid rock on every
    // side by definition — there is no pre-open neighbour cell for the loop above to
    // find. The agent is already standing there with a pickaxe; carving one niche
    // into a wall it can already break is the honest fallback, not a failure report.
    for (const [dx, dz] of NEIGHBOUR_OFFSETS) {
        const groundPos = feet.offset(dx, -1, dz);
        const spacePos = feet.offset(dx, 0, dz);
        const ground = bot.blockAt(groundPos);
        if (!ground || ground.boundingBox !== 'block' || fluidNeighbour(bot, groundPos)) continue;
        const space = bot.blockAt(spacePos);
        if (isReplaceable(space) || !canClearForEscape(bot, space)) continue;
        if (!await clearEscapeCell(bot, spacePos)) continue;
        try {
            await handLock(async () => {
                await bot.equip(invItem(bot, i => i.name === 'crafting_table'), 'hand');
                await bot.placeBlock(ground, new Vec3(0, 1, 0));
            });
            console.log('🔨 Carved a niche and placed a crafting table');
            const placed = bot.blockAt(ground.position.offset(0, 1, 0));
            if (placed) registerInfrastructure('crafting_table', placed.position,
                Math.floor((bot.time?.age ?? 0) / 24000));
            return placed;
        } catch { /* try next spot */ }
    }
    // Diagnostic: if we still can't seat a table, the mind needs to know WHY — a silent
    // null here is what let the jungle-grass deadlock hide for a whole session.
    console.log('🔨 Could not place a crafting table — no open ground within reach.');
    return null;
}

// Place an inventory item as a block on nearby ground; returns the placed block or null.
async function placeBlockNearby(bot, itemName) {
    const feet = bot.entity.position.floored();
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1], [2, 0], [-2, 0], [0, 2], [0, -2]]) {
        const ground = bot.blockAt(feet.offset(dx, -1, dz));
        const space = bot.blockAt(feet.offset(dx, 0, dz));
        if (ground && ground.boundingBox === 'block' && isReplaceable(space)) {
            try {
                await handLock(async () => {
                    await bot.equip(invItem(bot, i => i.name === itemName), 'hand');
                    await bot.placeBlock(ground, new Vec3(0, 1, 0));
                });
                console.log(`🧱 Placed ${itemName}`);
                const placed = bot.blockAt(ground.position.offset(0, 1, 0));
                if (placed) registerInfrastructure(itemName, placed.position,
                    Math.floor((bot.time?.age ?? 0) / 24000));
                return placed;
            } catch { /* try next spot */ }
        }
    }
    return null;
}

async function ensureFurnace(bot) {
    const existing = await findReusableInfrastructure(bot, 'furnace', {
        safe: !nearestHostile(bot, 12),
        daylight: !isHostileTime(bot),
        scarce: invCount(bot, 'cobblestone') < 24,
        maxDistance: 96,
        timeoutMs: 45000
    });
    if (existing) {
        return existing;
    }
    if (!invItem(bot, i => i.name === 'furnace')) {
        if (!await craftItem(bot, 'furnace', 1, true)) return null;
    }
    return placeBlockNearby(bot, 'furnace');
}

async function smeltIron(bot) {
    const raw = invItem(bot, i => i.name === 'raw_iron');
    if (!raw) { console.log('🔥 No raw iron to smelt — mine iron first.'); return false; }
    if (!hasFurnaceFuel(bot.inventory.items())) {
        console.log('🔥 No fuel — need planks or coal.');
        return false;
    }
    const furnaceBlock = await ensureFurnace(bot);
    if (!furnaceBlock) { console.log('🔥 Could not craft/place a furnace (need 8 cobblestone).'); return false; }

    const furnace = await bot.openFurnace(furnaceBlock);
    try {
        const fuel = invItem(bot, i => i.name === 'coal')
            || invItem(bot, i => i.name === 'charcoal')
            || invItem(bot, i => i.name.endsWith('_planks'))
            || invItem(bot, i => i.name.endsWith('_log'));
        const count = Math.min(raw.count, 3);
        await furnace.putFuel(fuel.type, null, Math.min(fuel.count, 3));
        await furnace.putInput(raw.type, null, count);
        console.log(`🔥 Smelting ${count}x raw_iron...`);
        const deadline = Date.now() + count * 11000 + 15000;
        let got = 0;
        while (Date.now() < deadline && got < count) {
            await sleep(2000);
            if (furnace.outputItem()) {
                const out = await furnace.takeOutput();
                if (out) { got += out.count; console.log(`🔥 Took ${out.count}x ${out.name}`); }
            }
        }
        return got > 0;
    } finally {
        furnace.close();
    }
}

// Order is priority: the first match is what goes in the furnace.
//
// Logs sit right after food because charcoal is the ONLY renewable light this agent
// can make, and they were previously listed as fuel but never as an input — so a body
// holding 175 logs could not produce a single torch and hunted coal ore forever.
//
// Cobblestone is deliberately ABSENT. It was a valid input, so the agent smelted 33
// of them into smooth stone, which builds nothing here and cannot make a furnace,
// while its own cabin palette and the furnace recipe both call for cobblestone — and
// it stalled three short of the eight it needed.
const PROCESSABLE_INPUTS = [
    'chicken', 'beef', 'porkchop', 'mutton', 'rabbit', 'salmon', 'cod',
    'potato', 'kelp',
    'oak_log', 'birch_log', 'spruce_log', 'jungle_log', 'acacia_log',
    'dark_oak_log', 'mangrove_log', 'cherry_log',
    'sand', 'red_sand'
];

export const FURNACE_COBBLESTONE = 8;

// Which dependency does the furnishing phase owe next, if any? Pure, so the ORDER can
// be tested — every stall this project has had was a guard returning early in the
// wrong order, and inline guards cannot be tested at all.
export function furnishingDependency({
    missingFixtures = [],
    cobblestone = 0,
    hasFurnaceItem = false,
    hasTorchMaterial = false,
    hasLogs = false,
    woodSupply = 0,
    woodNeeded = 0
} = {}) {
    if (woodSupply < woodNeeded) return 'gather_wood';
    const furnaceMissing = missingFixtures.includes('furnace') && !hasFurnaceItem;
    if (furnaceMissing && cobblestone < FURNACE_COBBLESTONE) return 'mine_stone';
    // The torch is chased LAST, and only once a furnace exists. Charcoal is made in a
    // furnace, so demanding torch material first is a circular dependency that can
    // never close — and because this guard RETURNS, everything downstream of it (the
    // furnace, the chest, the door, setHome) starved behind it. A cabin stood
    // finished for hours and was never entered for exactly this reason.
    if (furnaceMissing) return null;
    if (missingFixtures.includes('torch') && !hasTorchMaterial) {
        // A furnace exists by now, so logs in hand ARE the torch. Ore is the fallback,
        // and here it was an impossible one: the coal sat five blocks down inside solid
        // rock, so the prospector saw it ("Passing coal_ore 5 blocks away") while
        // mine_iron — which only accepts ore it can WALK to — reported none within 40.
        if (hasLogs) return 'process_materials';
        return 'mine_iron';
    }
    return null;
}

export function selectProcessableMaterial(items = []) {
    for (const name of PROCESSABLE_INPUTS) {
        const item = items.find(candidate => candidate?.name === name && candidate.count > 0);
        if (item) return item;
    }
    return null;
}

export function hasFurnaceFuel(items = []) {
    return items.some(item => item?.count > 0 && (
        item.name === 'coal' || item.name === 'charcoal'
        || item.name.endsWith('_planks') || item.name.endsWith('_log')
    ));
}

async function processMaterials(bot) {
    const input = selectProcessableMaterial(bot.inventory.items());
    if (!input) return false;
    if (!hasFurnaceFuel(bot.inventory.items())) return false;
    const furnaceBlock = await ensureFurnace(bot);
    if (!furnaceBlock) return false;

    const furnace = await bot.openFurnace(furnaceBlock);
    try {
        const fuel = invItem(bot, item => item.name === 'coal')
            || invItem(bot, item => item.name === 'charcoal')
            || invItem(bot, item => item.name.endsWith('_planks'))
            || invItem(bot, item => item.name.endsWith('_log'));
        const count = Math.min(input.count, 3);
        await furnace.putFuel(fuel.type, null, Math.min(fuel.count, 3));
        await furnace.putInput(input.type, null, count);
        console.log(`🔥 Processing ${count}x ${input.name} during protected time...`);
        const deadline = Date.now() + count * 11000 + 15000;
        let got = 0;
        while (Date.now() < deadline && got < count) {
            await sleep(2000);
            if (furnace.outputItem()) {
                const out = await furnace.takeOutput();
                if (out) {
                    got += out.count;
                    console.log(`🔥 Took ${out.count}x ${out.name}`);
                }
            }
        }
        return got > 0;
    } finally {
        furnace.close();
    }
}

// How hunt_food should EXECUTE once the mind has already chosen it.
//
// This is a competence fix, not a decision one: the mind still decides whether to
// hunt. Underground there are no animals, ever, and the old fallback was `explore`
// — a horizontal GoalXZ that tunnels sideways through rock. The agent would decide
// "I must eat", then execute something incapable of finding food, and starve at
// Y:48 with the surface a short climb away.
//
// 'refuse' exists to preserve agency: a sealed shelter is a state the agent chose,
// and breaching it to chase food is how it dies. Report the precondition and let
// the mind pick something else rather than overriding it.
//
// Starvation amendment: the refusal assumed the agent could afford to wait. At
// food 0 it cannot heal, sits pinned at 1 HP, and dies to the first hit anyway —
// starving to death inside a box is not agency, it is a livelock. Critically low
// food overrides the courtesy and digs out toward the surface.
export function huntFoodPlan({
    hasPrey, underground, night, sealed, starving = false, recoveryUrgent = false
}) {
    // A low-health reflex used to force this action through the night spine. The
    // execution boundary is the final safety net: do not chase even visible prey
    // while hostile mobs own the surface. Hold cover and reassess after dawn.
    if (night) return 'refuse';
    if (hasPrey) return 'hunt';
    if (sealed) return (starving || recoveryUrgent) ? 'surface' : 'refuse';
    if (underground) return 'surface';
    return 'explore';
}

// How sleep_in_bed should EXECUTE once the mind has chosen it.
//
// Measured: 2 attempts ever, both no-ops (4ms, 25ms) — "no bed within 24 blocks".
// The only code that PLACES a bed lives inside buildHouse, and build_house has been
// attempted once in the agent's life. Sleeping was therefore unreachable by
// construction: no house -> no placed bed -> sleep always bails instantly.
//
// Competence, not compulsion: the mind still decides to sleep. This just lets it
// use a bed it is already carrying, and refuse with a usable reason otherwise.
export function sleepPlan({ bedNearby, bedCarried, night }) {
    if (!night) return 'refuse';        // bot.sleep() throws in daylight
    if (bedNearby) return 'sleep';
    if (bedCarried) return 'place';
    return 'refuse';
}

// Gravity blocks are unsafe excavation walls/ceilings. Sand caused the live
// suffocation death when an unsupported column fell into the bot's body space.
export function isGravityBlockName(name) {
    return /^(sand|red_sand|gravel|.+_concrete_powder)$/.test(name ?? '');
}

// Mineflayer's canDigBlock means only "the block can eventually be broken". It
// does not mean the held/inventory tool can harvest the drop. Minecraft exposes
// the acceptable item IDs on harvestTools; blocks without that requirement are
// hand-harvestable (dirt, sand, logs, and similar blocks).
export function canHarvestBlock(bot, block) {
    if (!block || block.boundingBox !== 'block') return false;
    const required = Object.keys(block.harvestTools
        ?? bot.registry?.blocksByName?.[block.name]?.harvestTools
        ?? {});
    if (required.length === 0) return true;
    const carried = bot.inventory?.items?.() ?? [];
    return carried.some(item => required.includes(String(item.type)));
}

// Standing in a sealed 1x1 pocket: solid on all four sides at feet and head height.
export function isSealedIn(bot) {
    const feet = bot.entity.position.floored();
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        for (let dy = 0; dy <= 1; dy++) {
            const b = bot.blockAt(feet.offset(dx, dy, dz));
            if (!isFullShelterBlock(b)) return false;
        }
    }
    const above = bot.blockAt(feet.offset(0, 2, 0));
    return isFullShelterBlock(above);
}

function isFullShelterBlock(block) {
    if (!block || block.boundingBox !== 'block') return false;
    // Test doubles and some protocol versions expose only boundingBox. Where
    // precise shapes exist, reject snow layers, slabs, carpets, and similar
    // partial collision as mob-proof walls.
    if (!Array.isArray(block.shapes) || block.shapes.length === 0) return true;
    return block.shapes.some(shape => shape.length >= 6
        && shape[0] <= 0.001 && shape[1] <= 0.001 && shape[2] <= 0.001
        && shape[3] >= 0.999 && shape[4] >= 0.999 && shape[5] >= 0.999);
}

export const SHELTER_CREEPER_SAFETY_RADIUS = 8;
export const SHELTER_HOSTILE_LOS_RADIUS = 10;
export const SHELTER_MAX_BOUNDARY_SPAN = 4;

function shelterBoundary(bot, feet, dx, dz, maxSpan) {
    for (let distance = 1; distance <= maxSpan; distance++) {
        const lower = bot.blockAt(feet.offset(dx * distance, 0, dz * distance));
        const upper = bot.blockAt(feet.offset(dx * distance, 1, dz * distance));
        if (isFullShelterBlock(lower) && isFullShelterBlock(upper)) {
            return { distance, lower, upper };
        }
        // Any cell before the boundary must be a breathable interior cell.
        if (!isReplaceable(lower) || !isReplaceable(upper)
            || /water|lava/.test(`${lower?.name ?? ''} ${upper?.name ?? ''}`)) return null;
    }
    return null;
}

// Material that can be dug back out with bare hands. Sealing a cocoon with
// cobblestone while carrying no pickaxe produces a cell, not a shelter:
// inspectEmergencyShelter correctly reports no defensible exit, the build counts as
// failed, and three such failures drop the agent into a bare hole for the night.
// Live: 21 consecutive defensible_exit failures with walls and roof both verified.
const HAND_DIGGABLE_WALL = /^(?:dirt|coarse_dirt|rooted_dirt|grass_block|mud|clay|moss_block|snow_block)$/;

// Wall material in preference order: something the body can reopen comes first,
// then everything else. Being sealed behind stone still beats standing outside at
// night, so nothing is excluded — only reordered.
export function shelterWallCandidates(items = [], { hasPickaxe = false } = {}) {
    const placeable = items
        .filter(item => isPlaceable(item.name) && (item.count ?? 0) > 0)
        .map(item => item.name);
    const unique = [...new Set(placeable)];
    if (hasPickaxe) return unique;
    return unique.sort((a, b) =>
        Number(HAND_DIGGABLE_WALL.test(b)) - Number(HAND_DIGGABLE_WALL.test(a)));
}

function shelterMaterialSelector(bot) {
    const order = shelterWallCandidates(bot.inventory.items(), {
        hasPickaxe: !!invItem(bot, item => item.name.endsWith('_pickaxe'))
    });
    if (!order.length) return item => isPlaceable(item.name);
    return item => item.name === order[0]
        || (order.indexOf(item.name) > 0 && !invItem(bot, other => other.name === order[0]));
}

// Why an earthworks pass moved nothing. Returning the zero without the reason is
// what let build_house repeat the same futile pass ten times in a row.
export function terraformShortfall({
    moved = 0, fillPlanned = 0, hasFill = true, cutPlanned = 0, canDig = true
} = {}) {
    if (moved > 0) return null;
    if (fillPlanned > 0 && !hasFill) return 'no_fill_material';
    if (cutPlanned > 0 && !canDig) return 'no_tool_for_earthworks';
    return null;
}

// Threat proximity is a fact about the WORLD, not about the walls. Folding it into
// the construction verdict meant a physically complete cocoon was reported as a
// failed build because a creeper stood nearby — 27 times in one night. Three such
// "failures" tripped the spine's exhaustion limit, which fell back to holding a bare
// hole; nothing then counted the agent as sheltered, and a zombie killed it there.
//
// These are the gaps that mean the structure is genuinely unfinished. Everything
// else inspectEmergencyShelter reports is about the situation, and the agent cannot
// build its way out of it.
export const SHELTER_STRUCTURAL_GAPS = Object.freeze([
    'interior_position', 'breathable_interior', 'solid_floor', 'stable_floor',
    'dry_floor', 'solid_roof', 'defensible_exit', 'water_intrusion'
]);

export function shelterEnclosureComplete(report = {}) {
    const missing = report.missing ?? [];
    return !missing.some(gap =>
        SHELTER_STRUCTURAL_GAPS.includes(gap) || gap.startsWith('enclosure_'));
}

// The sole emergency-shelter truth predicate. A lease, elapsed timer, previous
// success, or underground classification can never substitute for this report.
export function inspectEmergencyShelter(bot, {
    maxSpan = SHELTER_MAX_BOUNDARY_SPAN,
    creeperRadius = SHELTER_CREEPER_SAFETY_RADIUS,
    hostileRadius = SHELTER_HOSTILE_LOS_RADIUS
} = {}) {
    const feet = bot?.entity?.position?.floored?.();
    const missing = [];
    if (!feet || typeof bot.blockAt !== 'function') {
        return { valid: false, missing: ['interior_position'] };
    }
    const body = bot.blockAt(feet);
    const head = bot.blockAt(feet.offset(0, 1, 0));
    const floor = bot.blockAt(feet.offset(0, -1, 0));
    let roof = null;
    for (let dy = 2; dy <= maxSpan; dy++) {
        const candidate = bot.blockAt(feet.offset(0, dy, 0));
        if (isFullShelterBlock(candidate)) {
            roof = candidate;
            break;
        }
        if (!isReplaceable(candidate) || /water|lava/.test(candidate?.name ?? '')) break;
    }
    if (!isReplaceable(body) || !isReplaceable(head)
        || /water|lava/.test(`${body?.name ?? ''} ${head?.name ?? ''}`)) {
        missing.push('breathable_interior');
    }
    if (!isFullShelterBlock(floor)) missing.push('solid_floor');
    if (isGravityBlockName(floor?.name)) missing.push('stable_floor');
    if (floor?.position && fluidNeighbour(bot, floor.position)) missing.push('dry_floor');
    if (!roof) missing.push('solid_roof');

    const boundaries = [];
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const boundary = shelterBoundary(bot, feet, dx, dz, maxSpan);
        boundaries.push(boundary);
        if (!boundary) missing.push(`enclosure_${dx}_${dz}`);
        else if (fluidNeighbour(bot, boundary.lower.position)
            || fluidNeighbour(bot, boundary.upper.position)) {
            missing.push('water_intrusion');
        }
    }

    // A sealed dirt/stone wall is a defensible entrance only when one boundary can
    // be deliberately reopened without releasing fluid or gravity into the body.
    const exit = boundaries.find(boundary => boundary
        && bot.canDigBlock?.(boundary.lower)
        && canHarvestBlock(bot, boundary.lower)
        && !isGravityBlockName(boundary.lower.name)
        && !fluidNeighbour(bot, boundary.lower.position));
    if (!exit) missing.push('defensible_exit');

    const hostile = nearestHostile(bot, hostileRadius);
    const hostileVisible = !!(hostile && canSeeEntity(bot, hostile));
    if (hostileVisible) missing.push('hostile_line_of_sight');
    const creeper = nearestEntity(bot,
        entity => entity?.name === 'creeper', creeperRadius);
    if (creeper) missing.push('creeper_blast_threat');

    return {
        valid: missing.length === 0,
        feet: { x: feet.x, y: feet.y, z: feet.z },
        missing: [...new Set(missing)],
        floorVerified: isFullShelterBlock(floor) && !isGravityBlockName(floor?.name),
        roofVerified: !!roof,
        wallsVerified: boundaries.every(Boolean),
        entranceSecured: !!exit,
        waterIntrusion: missing.includes('water_intrusion')
            || missing.includes('dry_floor')
            || missing.includes('breathable_interior'),
        hostileLineOfSight: hostileVisible,
        creeperThreat: !!creeper,
        canExit: !!exit
    };
}

// A roof needs an actual support block before the centre cap can be placed.
// The former shelter code targeted an air block as the reference, so its cap
// was geometrically impossible on ordinary flat ground.
export function emergencyRoofPlan(feet, dx = 1, dz = 0) {
    return {
        supportTarget: feet.offset(dx, 2, dz),
        supportReference: feet.offset(dx, 1, dz),
        capTarget: feet.offset(0, 2, 0),
        capReference: feet.offset(dx, 2, dz),
        inwardFace: new Vec3(-dx, 0, -dz)
    };
}

async function placeEmergencyRoof(bot, feet) {
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const plan = emergencyRoofPlan(feet, dx, dz);
        const support = await tryPlaceShelterBlock(bot, plan.supportTarget,
            plan.supportReference, new Vec3(0, 1, 0));
        if (!support) continue;
        const cap = await tryPlaceShelterBlock(bot, plan.capTarget,
            plan.capReference, plan.inwardFace);
        if (cap) return plan.capTarget;
    }
    return null;
}

// Which cells this bot may place AGAINST. tryPlace demands a full-collision, non-fluid
// reference, so the probe must agree with it or the geometry would offer faces the
// executor then refuses.
function shelterSolidProbe(bot) {
    return pos => {
        const block = bot.blockAt(new Vec3(pos.x, pos.y, pos.z));
        return !!block && block.boundingBox === 'block' && !FLUID_RE.test(block.name);
    };
}

// One refused face is not a verdict on the cell. The caller's reference is tried
// first (it encodes the intent of the plan), then every other solid neighbour in
// order. This is the fix for 56 live shelter failures in which 50 attempts placed
// nothing at all: each cell had exactly one chance, against one hard-coded block.
// A threat has cornered the body and there is no legal route away from it.
//
// flee already knew to wall in when it could not run, but the branch was gated on
// isHostileTime(bot). Live, the agent was mining in daylight when a mob came near:
// the gate was false, the NavigationImpossibleError was rethrown, and flee failed
// 27 times in a row having moved zero blocks and taken zero damage.
//
// The clock is the wrong question. A mob that has cornered the body is exactly as
// close at noon as at midnight, and underground the light does not care either way.
// What matters is whether there is anything to seal the gap with.
export function confinedFleeResponse({ hasPlaceable = false } = {}) {
    return hasPlaceable
        ? { action: 'emergency_cover', reason: 'no_route_away_sealing_in' }
        : { action: 'hold', reason: 'confined_without_sealing_material' };
}

// Marooned: standing on dry blocks with water on every side and no dry route out.
//
// Land navigation treats water as a hard boundary, so a one-block island can never
// produce a dry frontier — and because the FEET cell is air, classifyPosition calls
// it SURFACE rather than WATER, so goToSurface (which owns swimToVerifiedDryGround)
// is never reached. Live: an agent sat on a sand block in the ocean at night with
// two kelp, failing explore 86 times while blaming the terrain.
//
// A body already submerged is deliberately excluded: that case classifies as WATER
// and the ordinary recovery path handles it.
export function shouldSwimForShore({
    dryFrontier = false, waterAdjacent = false, inWater = false, stableSurface = false
} = {}) {
    // Being NEXT TO water is not being SURROUNDED by it. Without this the agent
    // treated a forested continent with a lake on it as marooning and dead-ended
    // explore 95 times in half an hour. Connected open surface underfoot means a
    // landmass, and whatever went wrong with that bearing, swimming is not the fix.
    if (stableSurface === true) return false;
    return !dryFrontier && waterAdjacent === true && inWater !== true;
}

// One escape for every way explore can dead-end against water. Returns true when the
// body actually reached a verified shore, false when it is not marooned or no shore
// was reachable — the caller reports the outcome.
//
// Live, the two dead ends were reported 21 and 16 times respectively and only the
// first had this escape, so nearly half the attempts still gave up on dry land with
// water on every side.
async function escapeMaroonedBody(bot) {
    const feet = bot.entity.position.floored();
    const marooned = shouldSwimForShore({
        dryFrontier: false,
        waterAdjacent: !!fluidNeighbour(bot, feet)
            || !!fluidNeighbour(bot, feet.offset(0, -1, 0)),
        inWater: classifyPosition(bot) === POSITION_KIND.WATER,
        stableSurface: isStableSurfacePosition(bot)
    });
    if (!marooned) return { marooned: false, reached: false };
    console.log('🏊 Marooned on dry blocks with no dry route out — swimming for a verified shore.');
    // Aim for genuine connected land first: without this the body crawled the
    // shallows two blocks at a time, each hop onto the next sand mound reported as
    // reaching shore.
    if (await swimToVerifiedDryGround(bot, 64, { minDistance: 8, requireStable: true })) {
        return { marooned: true, reached: true };
    }
    // ...but never refuse to move. That crawl is slow and it is genuinely how the
    // body reached the shore live, so it stays as the fallback for open water where
    // no connected surface is within range.
    return { marooned: true, reached: !!await swimToVerifiedDryGround(bot) };
}

// Actions that cannot achieve anything without the body leaving where it stands.
// Crafting, smelting, holding and shelter work are all legitimate things to do while
// sealed in, so they are deliberately absent.
export const TRAVEL_ACTIONS = Object.freeze([
    'explore', 'hunt_food', 'gather_wood', 'mine_stone', 'mine_iron',
    'forage', 'recover_items', 'collect_items', 'return_home', 'build_house'
]);

// Can this body travel, and if not, whose fault is it?
//
// Opening an enclosure used to happen ONLY inside goToSurface, which runs only when
// needsSurfaceRecovery(bot) is true. A bunker dug at surface level is not "surface
// recovery", so the body sealed itself in on open ground and no routine was allowed
// to open the door again. Live: 231 actions, one productive, position unchanged for
// twenty-five minutes, while explore blamed the terrain ("no verified dry terrain
// continues in that direction") for walls the agent had built itself.
//
// Pure: the caller supplies what it observed and performs the opening.
export function travelEnclosureBlock({ sealed = false, exit = {} } = {}) {
    if (!sealed) return { blocked: false, open: false, reason: null };
    return exit.safe === true
        ? { blocked: false, open: true, reason: null }
        : { blocked: true, open: false, reason: `sealed_in:${exit.reason ?? 'unsafe_exit'}` };
}

async function tryPlaceShelterBlock(bot, target, ref, face,
    materialSelector = shelterMaterialSelector(bot)) {
    const existing = bot.blockAt(target);
    if (existing?.boundingBox === 'block' && !isFullShelterBlock(existing)) {
        if (!bot.canDigBlock(existing) || fluidNeighbour(bot, target)) return 0;
        await bot.dig(existing).catch(() => {});
    }
    const first = await tryPlace(bot, target, ref, face, materialSelector);
    if (first) return first;

    for (const choice of placementReferences(target, {
        solidAt: shelterSolidProbe(bot), preferred: ref
    })) {
        const alternative = new Vec3(choice.reference.x, choice.reference.y, choice.reference.z);
        if (ref && alternative.equals(ref)) continue;   // already refused above
        const placed = await tryPlace(bot, target, alternative,
            new Vec3(choice.face.x, choice.face.y, choice.face.z), materialSelector);
        if (placed) return placed;
    }
    return 0;
}

export const EMERGENCY_MAX_NEARBY_ANCHORS = 2;

export function emergencyCocoonPlan(feet) {
    const directions = [[1, 0], [0, 1], [-1, 0], [0, -1]];
    const wallCells = directions.flatMap(([dx, dz]) => [
        feet.offset(dx, 0, dz), feet.offset(dx, 1, dz)
    ]);
    return {
        anchor: feet,
        interior: feet,
        wallCells,
        roofCell: feet.offset(0, 2, 0),
        requiredCells: [...wallCells, feet.offset(0, 2, 0)]
    };
}

// The terminal reason for one cell. `no_support_face` now means what it says — no
// neighbour anywhere around the cell can be built from — instead of "the single
// reference the plan named happened to be air", which is a fact about the plan
// rather than about the world.
function shelterCellFailure(bot, target, ref) {
    const observed = bot.blockAt(target);
    if (/water|lava/.test(observed?.name ?? '')) return 'water_intrusion';
    if (observed?.boundingBox === 'block') return 'placement_obstructed';
    if (!invItem(bot, item => isPlaceable(item.name))) return 'insufficient_materials';
    if (!placementReferences(target, {
        solidAt: shelterSolidProbe(bot), preferred: ref
    }).length) return 'no_support_face';
    return 'placement_unreachable';
}

// Exported for lib/prospecting.js so a detour cannot mine out the agent's own build.
export async function activeConstructionArea() {
    const active = siteState();
    if (!active.blueprint || !active.anchor) return null;
    const layout = await loadBlueprint(active.blueprint);
    if (!layout) return null;
    const { cells } = compileLayout(layout);
    const anchor = new Vec3(active.anchor.x, active.anchor.y, active.anchor.z);
    const cellKeys = new Set(cells.map(cell =>
        `${anchor.x + cell.dx},${anchor.y + cell.dy},${anchor.z + cell.dz}`));
    return { anchor, cells, bounds: constructionBounds(cells, anchor), cellKeys };
}

export function isProtectedConstructionCell(pos, activeArea, home = null) {
    const key = `${Math.floor(pos.x)},${Math.floor(pos.y)},${Math.floor(pos.z)}`;
    if (activeArea?.cellKeys?.has(key)) return true;
    if (!home) return false;
    // Once the build site completes, its cell map is cleared. Preserve the
    // compact starter home around its registered centre from resource scans.
    return Math.abs(pos.x - home.x) <= 3
        && Math.abs(pos.z - home.z) <= 3
        && pos.y >= home.y - 2 && pos.y <= home.y + 3;
}

const failedShelterSites = new Map();
const SHELTER_SITE_RETRY_MS = 5 * 60 * 1000;
const STAIR_DIRECTIONS = [[1, 0], [0, 1], [-1, 0], [0, -1]];

export function shelterSiteKey(pos) {
    return `${Math.floor(pos.x)},${Math.floor(pos.y)},${Math.floor(pos.z)}`;
}

// Human-style first shelter entry: advance one block while descending one block
// per step. There is never a vertical 1x1 shaft and therefore no repeated fall
// from one failed candidate into the next attempt.
export function emergencyBunkerEntryPlan(start, direction = [1, 0], steps = 2) {
    const [dx, dz] = direction;
    const columns = [];
    for (let n = 1; n <= steps; n++) {
        const feet = start.offset(dx * n, -n, dz * n);
        columns.push({
            feet,
            head: feet.offset(0, 1, 0),
            floor: feet.offset(0, -1, 0)
        });
    }
    return columns;
}

function bunkerEntryDirection(bot, start) {
    for (const direction of STAIR_DIRECTIONS) {
        const plan = emergencyBunkerEntryPlan(start, direction);
        let safe = true;
        for (const column of plan) {
            const feet = bot.blockAt(column.feet);
            const head = bot.blockAt(column.head);
            const floor = bot.blockAt(column.floor);
            // Each tread must be carved from a collectable solid block. Air/cave
            // drops are not accepted as a bunker foundation.
            if (!isFullShelterBlock(feet) || isGravityBlockName(feet.name)
                || !bot.canDigBlock(feet) || !canHarvestBlock(bot, feet)
                || fluidNeighbour(bot, column.feet)) {
                safe = false;
                break;
            }
            if (!isReplaceable(head)
                && (!isFullShelterBlock(head) || isGravityBlockName(head.name)
                    || !bot.canDigBlock(head) || !canHarvestBlock(bot, head)
                    || fluidNeighbour(bot, column.head))) {
                safe = false;
                break;
            }
            if (!isFullShelterBlock(floor) || isGravityBlockName(floor.name)
                || fluidNeighbour(bot, column.floor)) {
                safe = false;
                break;
            }
            const ceiling = bot.blockAt(column.head.offset(0, 1, 0));
            if (ceiling && isGravityBlockName(ceiling.name)) {
                safe = false;
                break;
            }
        }
        if (safe) return direction;
    }
    return null;
}

export function rejectShelterSite(pos) {
    failedShelterSites.set(shelterSiteKey(pos), Date.now() + SHELTER_SITE_RETRY_MS);
    recordFailedShelterSite(pos, {
        until: Date.now() + SHELTER_SITE_RETRY_MS,
        reason: 'local shelter construction failed'
    });
}

export function shelterSiteRejected(pos) {
    if (failedShelterSite(pos)) return true;
    const key = shelterSiteKey(pos);
    const until = failedShelterSites.get(key) ?? 0;
    if (until <= Date.now()) {
        failedShelterSites.delete(key);
        return false;
    }
    return true;
}

export const EMERGENCY_SITE_DEEP_WATER_RADIUS = 3;
export const EMERGENCY_SITE_MAX_WATER_DEPTH = 2;

function waterDepthAt(bot, x, y, z, maxDepth = 8) {
    let depth = 0;
    for (let dy = 0; dy > -maxDepth; dy--) {
        if (!/water/.test(bot.blockAt(new Vec3(x, y + dy, z))?.name ?? '')) break;
        depth++;
    }
    return depth;
}

function deepWaterNear(bot, feet, radius = EMERGENCY_SITE_DEEP_WATER_RADIUS) {
    for (let dx = -radius; dx <= radius; dx++) {
        for (let dz = -radius; dz <= radius; dz++) {
            if (Math.hypot(dx, dz) > radius) continue;
            for (let dy = 2; dy >= -2; dy--) {
                const p = feet.offset(dx, dy, dz);
                if (/water/.test(bot.blockAt(p)?.name ?? '')
                    && waterDepthAt(bot, p.x, p.y, p.z) > EMERGENCY_SITE_MAX_WATER_DEPTH) {
                    return true;
                }
            }
        }
    }
    return false;
}

export function findEmergencyShelterSite(bot, avoidBounds, radius = 6) {
    const origin = bot.entity.position.floored();
    const offsets = [];
    for (let dx = -radius; dx <= radius; dx++) {
        for (let dz = -radius; dz <= radius; dz++) {
            if (Math.abs(dx) + Math.abs(dz) > radius) continue;
            offsets.push([dx, dz]);
        }
    }
    offsets.sort((a, b) => Math.abs(a[0]) + Math.abs(a[1]) - Math.abs(b[0]) - Math.abs(b[1]));
    for (const [dx, dz] of offsets) {
        for (const dy of [0, 1, -1, 2, -2, 3, -3]) {
            const approach = origin.offset(dx, dy, dz);
            if (shelterSiteRejected(approach)) continue;
            if (avoidBounds && insideConstructionFootprint(approach, avoidBounds, 1)) continue;
            const approachFeet = bot.blockAt(approach);
            const approachHead = bot.blockAt(approach.offset(0, 1, 0));
            if (!isReplaceable(approachFeet) || !isReplaceable(approachHead)) continue;
            let unstableOverhead = false;
            for (let oy = 2; oy <= 5; oy++) {
                const overhead = bot.blockAt(approach.offset(0, oy, 0));
                if (overhead && isGravityBlockName(overhead.name)) unstableOverhead = true;
            }
            if (unstableOverhead) continue;
            let feet = approach;
            let clearSurface = null;
            let ground = bot.blockAt(feet.offset(0, -1, 0));
            if (ground?.boundingBox === 'block' && !isFullShelterBlock(ground)
                && bot.canDigBlock(ground) && !fluidNeighbour(bot, ground.position)) {
                // Snow layers occupy the nominal ground cell. Clear the layer
                // first, then use the actual dirt/stone surface one block lower.
                clearSurface = ground.position;
                feet = feet.offset(0, -1, 0);
                ground = bot.blockAt(feet.offset(0, -1, 0));
            }
            if (!isFullShelterBlock(ground) || isGravityBlockName(ground.name)) continue;
            if (classifyPosition(bot, feet) !== POSITION_KIND.SURFACE) continue;
            if (deepWaterNear(bot, feet)) continue;
            if (nearestEntity(bot, entity => entity?.name === 'creeper',
                SHELTER_CREEPER_SAFETY_RADIUS)) continue;
            const entryDirection = bunkerEntryDirection(bot, feet);
            if (entryDirection) return { feet, approach, clearSurface, entryDirection };
        }
    }
    return null;
}

function dryStandingCell(bot, feet) {
    const floor = bot.blockAt(feet.offset(0, -1, 0));
    const body = bot.blockAt(feet);
    const head = bot.blockAt(feet.offset(0, 1, 0));
    if (!floor || floor.boundingBox !== 'block'
        || /water|lava/.test(floor.name ?? '')
        || /_(?:leaves|log|wood)$/.test(floor.name ?? '')
        || !isReplaceable(body) || !isReplaceable(head)) return false;
    for (let dy = 2; dy <= 5; dy++) {
        if (isGravityBlockName(bot.blockAt(feet.offset(0, dy, 0))?.name)) return false;
    }
    return classifyPosition(bot, feet) === POSITION_KIND.SURFACE;
}

function stableDryPatch(bot, feet) {
    let stable = 0;
    for (const [dx, dz] of [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1]]) {
        let found = false;
        for (const dy of [0, 1, -1]) {
            if (dryStandingCell(bot, feet.offset(dx, dy, dz))) {
                found = true;
                break;
            }
        }
        if (found) stable++;
    }
    return stable >= 3;
}

function directRouteCrossesWater(bot, start, target) {
    if (!start || !target || typeof bot?.blockAt !== 'function') return false;
    const dx = Number(target.x) - start.x;
    const dz = Number(target.z) - start.z;
    const distance = Math.hypot(dx, dz);
    if (!Number.isFinite(distance) || distance < 1) return false;
    // This is deliberately only evidence for classifying a failed land route,
    // not a replacement pathfinder. Sample the requested bearing densely enough
    // to distinguish an ocean/bay boundary from a body genuinely sealed in
    // blocks. A dry wall still earns the confinement-carving fallback.
    const samples = Math.min(64, Math.ceil(distance));
    for (let step = 1; step <= samples; step++) {
        const ratio = step / Math.ceil(distance);
        const x = Math.floor(start.x + dx * ratio);
        const z = Math.floor(start.z + dz * ratio);
        for (let y = Math.floor(start.y) + 3; y >= Math.floor(start.y) - 5; y--) {
            if (/water/.test(bot.blockAt(new Vec3(x, y, z))?.name ?? '')) return true;
        }
    }
    return false;
}

function ringOffsets(radius) {
    const offsets = [];
    for (let d = -radius; d <= radius; d++) {
        offsets.push([d, -radius], [d, radius]);
    }
    for (let d = -radius + 1; d < radius; d++) {
        offsets.push([-radius, d], [radius, d]);
    }
    return offsets;
}

// Safety terrain survey, not x-ray resource perception. It asks only for a place
// the body could stand in open air on a stable dry patch. A human can see the shore
// across a bay; the old code instead generated a blind coordinate and searched only
// sixteen blocks after already swimming there.
export function findNearestDrySurfaceSite(bot, {
    maxDistance = 64,
    minDistance = 2,
    preferred = null,
    // stableDryPatch accepts 3 of 5 dry neighbours, which a sandbar in shallow ocean
    // satisfies. For escaping water that is not good enough: the body needs somewhere
    // it can stand and work, so callers may demand verified connected surface.
    requireStable = false
} = {}) {
    if (!bot?.entity?.position || typeof bot.blockAt !== 'function') return null;
    const origin = bot.entity.position.floored();
    const preferredDx = Number(preferred?.x) - origin.x;
    const preferredDz = Number(preferred?.z) - origin.z;
    const preferredLength = Math.hypot(preferredDx, preferredDz);
    const firstRing = Math.max(1, Math.ceil(minDistance));
    const top = origin.y + 24;
    const bottom = origin.y - 8;

    for (let radius = firstRing; radius <= maxDistance; radius++) {
        const candidates = [];
        for (const [dx, dz] of ringOffsets(radius)) {
            if (preferredLength > 0) {
                const alignment = (dx * preferredDx + dz * preferredDz)
                    / (Math.hypot(dx, dz) * preferredLength);
                if (alignment < 0.25) continue;
            }
            for (let y = top; y >= bottom; y--) {
                const feet = new Vec3(origin.x + dx, y, origin.z + dz);
                if (!dryStandingCell(bot, feet) || !stableDryPatch(bot, feet)) continue;
                if (requireStable && !isStableSurfacePosition(bot, feet)) continue;
                candidates.push(feet);
                break;
            }
        }
        if (candidates.length) {
            candidates.sort((a, b) => preferredLength > 0
                ? Math.hypot(a.x - preferred.x, a.z - preferred.z)
                    - Math.hypot(b.x - preferred.x, b.z - preferred.z)
                : origin.distanceTo(a) - origin.distanceTo(b));
            return candidates[0];
        }
    }
    return null;
}

function dryCellAtXZ(bot, x, z, nearY) {
    for (const dy of [0, 1, -1, 2, -2]) {
        const feet = new Vec3(x, nearY + dy, z);
        if (dryStandingCell(bot, feet)) return feet;
    }
    return null;
}

// Connected-land frontier survey. Unlike a radial coordinate, every returned
// cell has an observed chain of adjacent dry standing cells back to the body.
export function findReachableDryFrontier(bot, {
    maxDistance = 32,
    minDistance = 8,
    preferred = null,
    maxNodes = 3000
} = {}) {
    if (!isDrySurfacePosition(bot)) return null;
    const origin = bot.entity.position.floored();
    const start = dryCellAtXZ(bot, origin.x, origin.z, origin.y);
    if (!start) return null;
    const preferredDx = Number(preferred?.x) - origin.x;
    const preferredDz = Number(preferred?.z) - origin.z;
    const preferredLength = Math.hypot(preferredDx, preferredDz);
    const queue = [start];
    const seen = new Set([`${start.x},${start.z}`]);
    const candidates = [];
    for (let cursor = 0; cursor < queue.length && cursor < maxNodes; cursor++) {
        const cell = queue[cursor];
        const distance = Math.hypot(cell.x - origin.x, cell.z - origin.z);
        if (distance >= minDistance && !frontierCellExcluded(cell.x, cell.z)) {
            candidates.push(cell);
        }
        if (distance >= maxDistance) continue;
        for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
            const key = `${cell.x + dx},${cell.z + dz}`;
            if (seen.has(key)) continue;
            seen.add(key);
            const next = dryCellAtXZ(bot, cell.x + dx, cell.z + dz, cell.y);
            if (next && Math.abs(next.y - cell.y) <= 1.25) queue.push(next);
        }
    }
    candidates.sort((a, b) => {
        const score = cell => {
            const dx = cell.x - origin.x;
            const dz = cell.z - origin.z;
            const distance = Math.hypot(dx, dz);
            const alignment = preferredLength > 0 && distance > 0
                ? (dx * preferredDx + dz * preferredDz) / (distance * preferredLength)
                : 0;
            return alignment * 100 + distance;
        };
        return score(b) - score(a);
    });
    return candidates[0] ?? null;
}

async function swimToVerifiedDryGround(bot, radius = 64, {
    minDistance = 2, requireStable = false
} = {}) {
    let target = findNearestDrySurfaceSite(bot, {
        maxDistance: radius, minDistance, requireStable
    });
    if (!target) {
        const remembered = nearestSurfaceCrumb(bot.entity?.position);
        if (remembered) target = new Vec3(remembered.x, remembered.y, remembered.z);
    }
    if (!target) return false;

    console.log(`ðŸŠ Verified shoreline at X:${target.x} Y:${target.y} Z:${target.z} â€” swimming there now.`);
    bot.setControlState('jump', true);
    try {
        await bodyNavigate(bot, new goals.GoalBlock(target.x, target.y, target.z),
            60000, 'swim to verified shoreline', { mode: 'swim' });
    } catch {
        return false;
    } finally {
        bot.setControlState('jump', false);
    }
    return isDrySurfacePosition(bot);
}

function canClearForEscape(bot, block) {
    if (!block) return false;
    if (isReplaceable(block)) return true;
    return block.boundingBox === 'block'
        && bot.canDigBlock(block)
        && !fluidNeighbour(bot, block.position);
}

// Navigation such as surface exploration must not silently become mining. The
// shared Movements object is restored even on timeout/interruption so this local
// motor policy cannot leak into later deliberate mining actions.
export async function withPathfinderDigging(bot, allowed, operation) {
    const movements = bot.pathfinder?.movements;
    if (!movements) return operation();
    const previous = movements.canDig;
    movements.canDig = allowed;
    try {
        return await operation();
    } finally {
        movements.canDig = previous;
    }
}

// One deliberate staircase step: clear two cells one block forward and one block
// higher, while leaving the forward block at the old Y as the stair tread. This is
// exported as a pure choice boundary so the no-tower behaviour can be regression
// tested without running a Minecraft server.
export function findSurfaceStairStep(bot, origin = bot.entity.position.floored(), preferred = null) {
    const ordered = preferred
        ? [preferred, ...STAIR_DIRECTIONS.filter(d => d[0] !== preferred[0] || d[1] !== preferred[1])]
        : STAIR_DIRECTIONS;
    for (const [dx, dz] of ordered) {
        const support = bot.blockAt(origin.offset(dx, 0, dz));
        const feet = bot.blockAt(origin.offset(dx, 1, dz));
        const head = bot.blockAt(origin.offset(dx, 2, dz));
        if (!isFullShelterBlock(support) || fluidNeighbour(bot, support.position)) continue;
        if (!canClearForEscape(bot, feet) || !canClearForEscape(bot, head)) continue;
        return {
            direction: [dx, dz],
            feet: origin.offset(dx, 1, dz),
            head: origin.offset(dx, 2, dz)
        };
    }
    return null;
}

async function clearEscapeCell(bot, pos) {
    const block = bot.blockAt(pos);
    if (isReplaceable(block)) return true;
    if (!canClearForEscape(bot, block)) return false;
    // Emergency UPWARD escape is the sole intentional exception to the harvest
    // rule. Empty-handed stone can be broken to save the body, but it is never
    // credited as gathered material and never authorizes downward mining.
    await bot.dig(block);
    return isReplaceable(bot.blockAt(pos));
}

export async function openShelterDoorway(bot) {
    if (!isSealedIn(bot)) {
        shelterState.doorwayOpenedForTravel = true;
        return true;
    }
    const origin = bot.entity.position.floored();
    for (const [dx, dz] of STAIR_DIRECTIONS) {
        // A bunker may sit several blocks into a bank. Requiring the cell exactly
        // outside its wall to already be open made the verifier say "canExit" while
        // every daylight action remained trapped inside. Open a short two-block-high
        // egress deliberately, stopping before fluid or an unbreakable block.
        for (let distance = 1; distance <= SHELTER_MAX_BOUNDARY_SPAN; distance++) {
            const lower = origin.offset(dx * distance, 0, dz * distance);
            const upper = origin.offset(dx * distance, 1, dz * distance);
            if (!canClearForEscape(bot, bot.blockAt(lower))
                || !canClearForEscape(bot, bot.blockAt(upper))) break;
            if (!await clearEscapeCell(bot, upper) || !await clearEscapeCell(bot, lower)) break;
            await bodyNavigate(bot, new goals.GoalBlock(lower.x, lower.y, lower.z),
                10000, 'shelter exit').catch(() => {});
            if (!isSealedIn(bot)) {
                shelterState.doorwayOpenedForTravel = true;
                return true;
            }
        }
    }
    return false;
}

export const SHELTER_EXIT_DAYLIGHT_START = 1000;
export const SHELTER_EXIT_DAYLIGHT_END = 11500;
export const SHELTER_EXIT_HOSTILE_RADIUS = 12;
export const SHELTER_EXIT_RECHECK_MS = 5000;

// Deterministic permission to breach a verified shelter. The later surface
// routine still proves that a stable surface was reached; this gate answers the
// earlier question: is it safe to open the enclosure at all?
export function assessShelterExit(bot, {
    timeOfDay = bot?.time?.timeOfDay ?? 0
} = {}) {
    if (timeOfDay < SHELTER_EXIT_DAYLIGHT_START
        || timeOfDay >= SHELTER_EXIT_DAYLIGHT_END) {
        return { safe: false, reason: 'unsafe_daylight_window' };
    }
    const hostile = nearestHostile(bot, SHELTER_EXIT_HOSTILE_RADIUS);
    if (hostile) return {
        safe: false,
        reason: 'hostile_near_entrance',
        hostileId: hostile.id ?? null,
        hostile: hostile.name ?? 'hostile'
    };
    const creeper = nearestEntity(bot,
        entity => entity?.name === 'creeper',
        SHELTER_CREEPER_SAFETY_RADIUS);
    if (creeper) return { safe: false, reason: 'creeper_blast_radius' };
    // The clock says day; the ground may disagree. A pack gathered just outside the
    // entrance radius, or a pocket with nowhere to retreat to, is not a safe window
    // however bright the sky is — and under a canopy the sky is not bright either.
    const danger = assessLocalDanger(bot, { night: isNight(bot) });
    if (danger.level === DANGER.DANGEROUS) {
        return {
            safe: false,
            reason: 'local_conditions_dangerous',
            danger: danger.reasons
        };
    }
    if ((bot.health ?? 20) < 6 && (bot.food ?? 20) > 4) {
        return { safe: false, reason: 'health_too_low_for_departure' };
    }
    const origin = bot?.entity?.position?.floored?.();
    if (!origin) return { safe: false, reason: 'missing_position' };
    const retreatFloor = bot.blockAt(origin.offset(0, -1, 0));
    if (!isFullShelterBlock(retreatFloor)
        || /water|lava/.test(retreatFloor?.name ?? '')) {
        return { safe: false, reason: 'retreat_path_invalid' };
    }
    let exitDirection = null;
    for (const [dx, dz] of STAIR_DIRECTIONS) {
        let clearable = true;
        for (let distance = 1; distance <= 2; distance++) {
            for (const dy of [0, 1]) {
                const block = bot.blockAt(origin.offset(dx * distance, dy, dz * distance));
                if (!canClearForEscape(bot, block)
                    || /water|lava/.test(block?.name ?? '')
                    || (block?.position && fluidNeighbour(bot, block.position))) {
                    clearable = false;
                }
            }
        }
        if (clearable) {
            exitDirection = { dx, dz };
            break;
        }
    }
    if (!exitDirection) return { safe: false, reason: 'first_exit_steps_blocked' };
    return { safe: true, reason: 'safe_exit_window', exitDirection };
}

// Climb back to open ground through a deterministic walkable staircase. The old
// GoalY loop repeatedly jumped against the wall and occasionally attempted a 1x1
// tower before placing a single block. This routine never jump-stacks: one carved
// tread must produce one verified rise, otherwise it stops and reports no progress.
// Walk a recorded trail back to open sky. Returns true only if the body ends up
// genuinely on dry surface ground; any failed hop abandons the attempt so a stale
// trail can never become a second way to be trapped.
async function retraceToSurface(bot) {
    const route = routeToSurface(bot.entity?.position);
    if (!route?.length) return false;
    const target = route[route.length - 1];
    // An anchorless route ends at remembered high ground rather than proven open sky;
    // the walk still pays for itself, and the dig rungs take over from up there.
    console.log(target.surface
        ? `⬆️ Retracing my own trail out — ${route.length} hops back to open sky.`
        : `⬆️ Retracing my own trail up to Y:${target.y} (${route.length} hops), then digging from there.`);
    for (const hop of route) {
        try {
            await bodyNavigate(bot, new goals.GoalNear(hop.x, hop.y, hop.z, 1),
                10000, 'retrace hop');
            updateSurfaceRecovery(bot.entity.position);
        } catch (err) {
            // A higher-priority reflex seizing the body says NOTHING about the trail.
            // In the second live run a skeleton flee-storm preempted every retrace hop
            // within a second, and this catch declared "the old route is blocked" each
            // time — a phantom cave-in that sent the body digging a fresh shaft the
            // same reflex then preempted too. Propagate the seizure as what it is;
            // the trail stays trusted for the next attempt.
            if (err instanceof NavigationInterruptedError || err instanceof NavigationBusyError) throw err;
            // A cave-in, a lava flow, or a block placed since. The trail is a fast
            // path, never a required one — fall through to the digging rungs.
            console.log('⬆️ The old route is blocked — falling back to digging.');
            return false;
        }
    }
    const out = !needsSurfaceRecovery(bot) && isDrySurfacePosition(bot);
    if (out) console.log('⬆️ Walked out on my own trail — no digging needed.');
    return out;
}

async function goToSurface(bot) {
    beginSurfaceRecovery(bot.entity?.position, 'surface_required_by_body_action');
    motorState.climbing = true;
    try {
        // Daylight work must first reopen the deliberately sealed emergency
        // entrance. Previously this happened only after surface recovery, an
        // impossible ordering for a body whose shelter itself was underground.
        // The opening is requested only by an outdoor action; night shelter logic
        // continues to leave the entrance sealed.
        restoreTemporaryShelter();
        const knownShelter = shelterState.site
            && bot.entity.position.distanceTo(new Vec3(
                shelterState.site.x, shelterState.site.y, shelterState.site.z
            )) <= 3;
        if (knownShelter) {
            // The body can idle one cell away from the recorded cocoon centre.
            // Shelter inspection still sees the larger enclosure, but `isSealedIn`
            // is intentionally an exact 1x1 test. Return to the known centre before
            // reopening so that this harmless drift cannot strand it after dawn.
            const centre = new Vec3(
                shelterState.site.x, shelterState.site.y, shelterState.site.z
            );
            if (bot.entity.position.distanceTo(centre) > 0.75) {
                await bodyNavigate(bot,
                    new goals.GoalBlock(centre.x, centre.y, centre.z),
                    10000, 'shelter centre').catch(() => {});
            }
            if (isSealedIn(bot)) {
                const exitGate = assessShelterExit(bot);
                if (!exitGate.safe) {
                    incrementControlMetric('shelterExitBlocked');
                    console.log(`🧱 Shelter exit held: ${exitGate.reason}; rechecking after conditions change.`);
                    await sleep(SHELTER_EXIT_RECHECK_MS);
                    return false;
                }
                await openShelterDoorway(bot);
            }
        }
        // Water is not an underground excavation problem. Digging upward or choosing
        // a random X/Z merely keeps the swimmer in the ocean; name a physically
        // verified shore, hold the body at the surface, and finish on dry blocks.
        if (classifyPosition(bot) === POSITION_KIND.WATER) {
            const dry = await swimToVerifiedDryGround(bot);
            if (dry) endSurfaceRecovery('verified_dry_shore');
            return dry;
        }
        // Rung 0: walk back the way we came. Every crumb is a place the body actually
        // stood, so the route is walkable by construction and costs no blocks at all.
        // Digging a fresh hole to the surface is what got the agent buried in the
        // first place; it belongs below this, not above it.
        if (await retraceToSurface(bot)) {
            const stable = inspectStableSurface(bot);
            if (stable.stable) {
                setLastStableSurface(bot.entity.position, stable);
                endSurfaceRecovery('verified_trail_exit');
                return true;
            }
            // A small patch is not a settlement site, but the body IS out of the
            // hole — which is the whole job of surface recovery. Treating the
            // site-quality standard as the surfacing test kept a surfaced agent in
            // recovery forever: it climbed out, was rejected for having fewer than
            // six connected cells, and the spine demanded the climb again. Live, it
            // did that indefinitely on permanent day with nothing else wrong.
            if (isDrySurfacePosition(bot)) {
                console.log(`⬆️ Out on dry open ground (${stable.reason}) — surfaced, though this patch is too small to work from.`);
                endSurfaceRecovery('reached_dry_open_ground');
                return true;
            }
            console.log(`⬆️ Open sky reached, but this is not a stable surface (${stable.reason}); continuing recovery.`);
        }
        let preferred = null;
        let climbed = 0;
        while ((needsSurfaceRecovery(bot) || !isDrySurfacePosition(bot)) && climbed < 48) {
        const before = bot.entity.position.floored();
        const step = findSurfaceStairStep(bot, before, preferred);
            if (!step) break;
        // Head first keeps falling blocks from pinning the body while the lower
        // half of the step is opened.
            if (!await clearEscapeCell(bot, step.head) || !await clearEscapeCell(bot, step.feet)) break;
            await bodyNavigate(bot, new goals.GoalBlock(step.feet.x, step.feet.y, step.feet.z),
                10000, 'stair step').catch(() => {});
            if (bot.entity.position.y < before.y + 0.6) break;
            updateSurfaceRecovery(bot.entity.position);
            preferred = step.direction;
            climbed++;
        }
        if (climbed > 0) console.log(`⬆️ Surface staircase: climbed ${climbed} deliberate steps.`);
        if (!needsSurfaceRecovery(bot) && !isDrySurfacePosition(bot)) {
            const dry = findEmergencyShelterSite(bot, null, 16);
            if (dry) {
                await bodyNavigate(bot,
                    new goals.GoalBlock(dry.approach.x, dry.approach.y, dry.approach.z),
                    15000, 'dry surface exit').catch(() => {});
            }
        }
        if (needsSurfaceRecovery(bot) || !isDrySurfacePosition(bot)) {
            // Last rung, and the reason this function exists. A walkable staircase is
            // the PREFERRED way out, not the only one — when none exists the body is
            // buried, and digging is the correct answer rather than a failure report.
            //
            // Returning false here without trying closed every other door at once:
            // no route was ever attempted, so no navigation ticket existed, so the
            // UNSTICK reflex (which requires the body to be travelling) never fired;
            // and both gather_wood and explore return at this gate, before the
            // confinement escalation further down. The live ledger recorded 190+
            // consecutive "still underground after a deliberate upward escape
            // attempt" entries at distance 0.00 — an escape attempt that never
            // attempted anything.
            console.log('⬆️ No walkable staircase step here — carving out instead.');
            // UPWARD, explicitly. escapeConfinement's default goal is a GoalXZ — right
            // for its other caller (the UNSTICK reflex, where a body wedged on the
            // surface wants to step sideways), catastrophic here: it dug the live agent
            // sideways at Y=37 for hours while daylight sat 27 blocks overhead. Being
            // buried is a vertical problem, so hand it a vertical goal.
            const surfaceY = estimateLocalSurfaceY(bot) ?? (bot.entity.position.y + 8);
            const recoveryFloorY = getSurfaceRecovery()?.floorY
                ?? bot.entity.position.floored().y;
            const escape = await escapeConfinement(bot, {
                owner: 'action:surface',
                minimumY: recoveryFloorY,
                goalFor: () => new goals.GoalY(Math.ceil(surfaceY))
            });
            updateSurfaceRecovery(bot.entity.position);
            if (escape.descended) {
                console.warn(`⬆️ Surface recovery rejected a downward route (${escape.verticalGain} Y); upward recovery may never mine deeper.`);
                return false;
            }
            if (escape.freed) {
                console.log(`⬆️ Carved ${escape.distance.toFixed(1)} blocks toward the surface.`);
            }
            if (needsSurfaceRecovery(bot) || !isDrySurfacePosition(bot)) {
                console.log('⬆️ Still enclosed after carving — this position has no route out.');
                return false;
            }
            const opened = await openShelterDoorway(bot);
            const stable = opened ? inspectStableSurface(bot) : { stable: false };
            if (stable.stable) {
                setLastStableSurface(bot.entity.position, stable);
                endSurfaceRecovery('verified_carved_exit');
            }
            return opened && stable.stable;
        }
        const opened = await openShelterDoorway(bot);
        const stable = opened ? inspectStableSurface(bot) : { stable: false };
        if (stable.stable) {
            setLastStableSurface(bot.entity.position, stable);
            endSurfaceRecovery('verified_surface_exit');
        }
        return opened && stable.stable;
    } finally {
        motorState.climbing = false;
    }
}

// Place a block at target using ref as the support face.
// Returns 2 if the cell was already solid, 1 if placed, 0 on failure.
async function tryPlace(bot, target, ref, face, materialSelector = null) {
    const existing = bot.blockAt(target);
    if (!existing) return 0;
    if (!isReplaceable(existing)) {
        return existing.boundingBox === 'block' && !FLUID_RE.test(existing.name) ? 2 : 0;
    }
    const refBlock = bot.blockAt(ref);
    if (!refBlock || refBlock.boundingBox !== 'block') return 0;
    const material = invItem(bot, materialSelector ?? (it => isPlaceable(it.name)));
    if (!material) return 0;
    motorState.placing = true;
    try {
        await handLock(async () => {
            await bot.equip(material, 'hand');
            await bot.placeBlock(refBlock, face);
        });
        return 1;
    } catch { return 0; }
    finally { motorState.placing = false; }
}

// One pass of earthworks. Bounded so a night, a creeper, or a restart interrupts it
// harmlessly — the site persists and the next pass continues.
export const TERRAFORM_BATCH = 16;

// Earthworks should consume expendable fill before cabin-quality material. Inventory
// order is not a material policy: the live builder sometimes spent cobblestone filling
// holes, then declared the walls under-supplied and left to mine again.
const SITE_FILL_ORDER = [
    'dirt', 'coarse_dirt', 'rooted_dirt', 'grass_block',
    'cobblestone', 'andesite', 'granite', 'diorite'
];

function siteFillItem(bot) {
    for (const name of SITE_FILL_ORDER) {
        const item = invItem(bot, candidate => candidate.name === name);
        if (item) return item;
    }
    return invItem(bot, candidate => materialTier(candidate.name));
}

// Make the ground fit to build on BEFORE a single wall block is placed.
//
// The agent used to build on whatever it was standing on, which produced cobblestone
// flooring poured around a live tree: a trunk is only ~4% of a 5x5x3 volume, so the
// old 90%-clear tolerance waved it through. A person picks decent ground and flattens
// it, so that is what this does — fell what is standing on the pad, cut the humps
// down, fill the hollows up, then hand a clean pad to the builder.
//
// Returns { work, done } — `done` means the pad is ready, so the caller can proceed.
// Whether it is safe to be standing still moving earth.
//
// This used to be nearestHostile(bot, 10), which halted every terraform pass while
// a mob merely EXISTED within ten blocks. The creeper reflex fires at seven, so a
// creeper parked between the two stopped construction indefinitely and nothing
// engaged it: 28 build_house attempts, zero blocks moved, cabin at 0/80, for an
// hour. The danger model already answers the real question and is what the dusk
// window and the shelter-exit gate use.
export function terraformBlockedReason(danger = {}) {
    return danger.level === DANGER.DANGEROUS ? 'local_conditions_dangerous' : null;
}

export async function prepareBuildSite(bot, anchor, cells) {
    const w = Math.max(...cells.map(c => c.dx)) + 1;
    const d = Math.max(...cells.map(c => c.dz)) + 1;
    const h = Math.max(...cells.map(c => c.dy)) + 1;
    const survey = surveyBuildSite(bot, anchor, w, d, h);
    const plan = terraformPlan({ targetY: anchor.y - 1, columns: survey.columns });
    if (plan.work === 0) return { work: 0, done: true, blockedBy: null };

    const blockedBy = terraformBlockedReason(assessLocalDanger(bot, { night: isNight(bot) }));
    if (blockedBy) return { work: 0, done: false, blockedBy };

    let acted = 0;
    // Obstructions first, reachable base upward. The old top-down order asked
    // pathfinder to reach the canopy before chopping the trunk and repeatedly
    // triggered the unstick reflex without clearing the pad.
    for (const pos of [...plan.clear, ...plan.cut]) {
        if (acted >= TERRAFORM_BATCH) break;
        const block = bot.blockAt(new Vec3(pos.x, pos.y, pos.z));
        if (!block || block.boundingBox !== 'block') continue;
        if (await digBlockAndCollect(bot, new Vec3(pos.x, pos.y, pos.z))) acted++;
    }
    // Then raise the hollows, cheapest material first — a floor is a floor.
    for (const pos of plan.fill) {
        if (acted >= TERRAFORM_BATCH) break;
        const target = new Vec3(pos.x, pos.y, pos.z);
        if (!isReplaceable(bot.blockAt(target))) continue;
        const fill = siteFillItem(bot);
        if (!fill) break;
        if (await tryPlace(bot, target, target.offset(0, -1, 0), new Vec3(0, 1, 0),
            candidate => candidate.name === fill.name) === 1) acted++;
    }
    const after = surveyBuildSite(bot, anchor, w, d, h);
    const remaining = terraformPlan({ targetY: anchor.y - 1, columns: after.columns }).work;
    if (acted) console.log(`🚜 Levelling the site — ${acted} blocks moved, ${remaining} left.`);
    const shortfall = terraformShortfall({
        moved: acted,
        fillPlanned: plan.fill.length,
        hasFill: !!siteFillItem(bot),
        cutPlanned: plan.cut.length + plan.clear.length,
        canDig: plan.cut.concat(plan.clear).some(pos => {
            const block = bot.blockAt(new Vec3(pos.x, pos.y, pos.z));
            return !block || block.boundingBox !== 'block' || canHarvestBlock(bot, block);
        })
    });
    return { work: acted, done: remaining === 0, blockedBy: shortfall };
}

// A finished house establishes a local grade. Creeper blasts inside this small
// apron are damage, not a reason to accept a permanent crater beside the door.
// Survey only two blocks beyond the footprint and only three blocks down: that
// repairs ordinary blast holes without trying to landscape a whole hillside.
export function homeApronRepairPlan(bot, layout, anchor, {
    margin = 2,
    maxDepth = 3
} = {}) {
    const { cells } = compileLayout(layout);
    const width = Math.max(...cells.map(cell => cell.dx)) + 1;
    const depth = Math.max(...cells.map(cell => cell.dz)) + 1;
    const targetY = anchor.y - 1;
    const fill = [];

    for (let dx = -margin; dx < width + margin; dx++) {
        for (let dz = -margin; dz < depth + margin; dz++) {
            if (dx >= 0 && dx < width && dz >= 0 && dz < depth) continue;
            const top = anchor.offset(dx, -1, dz);
            const topBlock = bot.blockAt(top);
            if (topBlock?.boundingBox === 'block') continue;
            if (!isReplaceable(topBlock)) continue;

            let supportY = null;
            let safe = true;
            for (let y = targetY - 1; y >= targetY - maxDepth; y--) {
                const block = bot.blockAt(new Vec3(anchor.x + dx, y, anchor.z + dz));
                if (!block || FLUID_RE.test(block.name ?? '')) { safe = false; break; }
                if (block.boundingBox === 'block') { supportY = y; break; }
                if (!isReplaceable(block)) { safe = false; break; }
            }
            if (!safe || supportY === null) continue;
            for (let y = supportY + 1; y <= targetY; y++) {
                fill.push({ x: anchor.x + dx, y, z: anchor.z + dz });
            }
        }
    }
    return fill;
}

function homeDirtItem(bot) {
    for (const name of ['dirt', 'coarse_dirt', 'rooted_dirt', 'grass_block']) {
        const item = invItem(bot, candidate => candidate.name === name);
        if (item) return item;
    }
    return null;
}

async function clearHomeVegetation(bot, anchor, cells = []) {
    let cleared = 0;
    for (const cell of cells) {
        if (nearestHostile(bot, 10)) break;
        const pos = anchor.offset(cell.dx, cell.dy, cell.dz);
        let block = bot.blockAt(pos);
        if (!isVegetationObstruction(block)) continue;
        if (bot.entity.position.distanceTo(pos) > 4.5) {
            await bodyNavigate(bot, new goals.GoalNear(pos.x, pos.y, pos.z, 2),
                12000, 'weed cabin interior').catch(() => {});
            block = bot.blockAt(pos);
        }
        if (bot.entity.position.distanceTo(pos) <= 5 && isVegetationObstruction(block)
            && await clearConstructionCell(bot, pos)) cleared++;
    }
    return cleared;
}

async function repairHomeApron(bot, layout, anchor) {
    let filled = 0;
    for (const planned of homeApronRepairPlan(bot, layout, anchor).slice(0, TERRAFORM_BATCH)) {
        if (nearestHostile(bot, 10)) break;
        const target = new Vec3(planned.x, planned.y, planned.z);
        if (placementThreatensBuilder(target, bot.entity.position)) continue;
        if (bot.entity.position.distanceTo(target) > 4.5) {
            await bodyNavigate(bot, new goals.GoalNear(target.x, target.y, target.z, 2),
                12000, 'repair home grounds').catch(() => {});
        }
        if (bot.entity.position.distanceTo(target) > 5
            || placementThreatensBuilder(target, bot.entity.position)
            || !await clearConstructionCell(bot, target)) continue;
        const dirt = homeDirtItem(bot);
        if (!dirt) break;
        if (await tryPlace(bot, target, target.offset(0, -1, 0), new Vec3(0, 1, 0),
            candidate => candidate.name === dirt.name) === 1) filled++;
    }
    return filled;
}

async function establishedHomeContext(bot, maxDistance = 20) {
    const home = getHome();
    if (!home || !bot?.entity?.position || bot.entity.position.distanceTo(home) > maxDistance) return null;
    const completion = completionNear(home);
    if (!completion?.anchor || !completion?.name) return null;
    const layout = await loadBlueprint(completion.name);
    if (!layout) return null;
    const anchor = new Vec3(completion.anchor.x, completion.anchor.y, completion.anchor.z);
    // Verified WITH the fixture list: without it a missing torch was invisible here,
    // so maintenance reported nothing to do and the gap could never be noticed.
    const report = verifyStructure(bot, layout, anchor, {
        requiredFixtures: REQUIRED_HOME_FIXTURES
    });
    const apronFill = homeApronRepairPlan(bot, layout, anchor);
    return { home, completion, layout, anchor, report, apronFill };
}

// Is an established home actually finished? Pure, so "finished" is testable rather
// than implied by whichever routine happens to run.
export function homeMaintenanceWork({
    vegetation = 0, groundHoles = 0, missingFixtures = [], missingStructure = 0
} = {}) {
    const fixtures = REQUIRED_HOME_FIXTURES.filter(name => missingFixtures.includes(name));
    return {
        landscaping: vegetation > 0 || groundHoles > 0,
        structural: missingStructure > 0,
        fixtures,
        needed: vegetation > 0 || groundHoles > 0 || missingStructure > 0 || fixtures.length > 0
    };
}

export async function inspectHomeMaintenance(bot, maxDistance = 20) {
    const context = await establishedHomeContext(bot, maxDistance);
    if (!context) {
        return { observable: false, needed: false, vegetation: 0, groundHoles: 0, missingStructure: 0, fixtures: [] };
    }
    // The shell can be inspected from outside, but fixtures, floor damage and
    // interior vegetation are not verified until the body is physically inside the
    // room. In particular, never turn an unentered home into persisted [] merely
    // because its centre is within twenty blocks; that erased the only return trigger
    // while the live bot was still standing at the wall.
    if (!isPhysicallyInsideHome(bot)) {
        return {
            observable: false,
            needed: false,
            vegetation: 0,
            groundHoles: 0,
            missingStructure: 0,
            fixtures: [],
            reason: 'home shell is nearby but the interior has not been physically entered'
        };
    }
    const vegetation = context.report.interiorVegetation.length;
    const groundHoles = context.apronFill.length;
    const work = homeMaintenanceWork({
        vegetation, groundHoles,
        missingStructure: context.report.pendingCells?.length ?? 0,
        missingFixtures: context.report.missingFixtures ?? []
    });
    // Remember it while the house is actually observable, so the same fact survives
    // the walk away. This is the only moment the fixtures can be seen at all.
    await setHomeOutstanding(work.fixtures);
    return {
        observable: true, needed: work.needed, vegetation, groundHoles,
        missingStructure: context.report.pendingCells?.length ?? 0,
        fixtures: work.fixtures
    };
}

// Repair only cells the saved permanent-home blueprint says should exist. This
// is intentionally separate from generic escape digging: a missing shell block
// is a maintenance defect, never permission to carve another exit.
async function repairHomeStructure(bot, context) {
    const pending = (context?.report?.pendingCells ?? []).slice(0, 8);
    if (!pending.length || !bot?.entity?.position) return 0;
    let repaired = 0;
    for (const cell of pending) {
        const target = context.anchor.offset(cell.dx, cell.dy, cell.dz);
        const expected = preferredMaterialForRole(context.layout, cell.role);
        if (!expected || bot.entity.position.distanceTo(target) > 6) {
            await bodyNavigate(bot, new goals.GoalNear(target.x, target.y, target.z, 3),
                12000, 'repair permanent home shell').catch(() => {});
        }
        if (bot.entity.position.distanceTo(target) > 6) continue;
        const existing = bot.blockAt(target);
        if (!existing || !isReplaceable(existing)) continue;
        const item = invItem(bot, candidate => candidate.name === expected);
        if (!item) continue;
        const refs = [target.offset(0, -1, 0), target.offset(1, 0, 0),
            target.offset(-1, 0, 0), target.offset(0, 0, 1), target.offset(0, 0, -1)];
        for (const ref of refs) {
            const support = bot.blockAt(ref);
            if (!support || support.boundingBox !== 'block') continue;
            if (await tryPlace(bot, target, ref, target.minus(ref), candidate => candidate.name === expected) === 1) {
                repaired++;
                break;
            }
        }
    }
    if (repaired) console.log(`🏠 Repaired ${repaired} missing permanent-home shell block(s).`);
    return repaired;
}

// A failed emergency-cover fallback can leave a solid block in the cabin's clear
// interior (for example, while the doorway is open and the body is not yet marked
// secure). Once the body is physically inside, remove only the blueprint-reported
// non-fixture obstructions. This is bounded, local, and never touches shell cells.
async function repairHomeInteriorObstructions(bot, maxDistance = 8) {
    const context = await establishedHomeContext(bot, maxDistance);
    if (!context || !isPhysicallyInsideHome(bot)) return 0;
    let cleared = 0;
    for (const cell of context.report.blockedInterior ?? []) {
        const position = context.anchor.offset(cell.dx, cell.dy, cell.dz);
        const block = bot.blockAt(position);
        if (!block || block.boundingBox !== 'block' || block.name?.endsWith('_door')) continue;
        if (bot.entity.position.distanceTo(position) > 4.5) continue;
        if (typeof bot.canDigBlock === 'function' && !bot.canDigBlock(block)) continue;
        try {
            await equipForExcavation(bot, block);
            await bot.dig(block);
            const after = bot.blockAt(position);
            if (!after || isReplaceable(after)) cleared++;
        } catch { /* a repair cell is best effort; never block the return */ }
    }
    if (cleared) console.log(`🏠 Cleared ${cleared} accidental solid block(s) from the home interior.`);
    return cleared;
}

// Emergency-cover retries can also leave a few blocks immediately outside the
// doorway. Compare those cells with the saved blueprint and remove only solids
// that are not part of the permanent shell; the deliberate one-block exterior
// step is below this candidate set and is preserved.
async function repairHomeDoorwayEnvelope(bot, maxDistance = 6) {
    const home = getHome();
    const completion = home && completionNear(home);
    if (!home || !completion?.anchor || !completion.name || !bot?.entity?.position) return 0;
    const layout = BUILTIN_BLUEPRINTS[completion.name] ?? await loadBlueprint(completion.name);
    if (!layout) return 0;
    const anchor = new Vec3(completion.anchor.x, completion.anchor.y, completion.anchor.z);
    const plan = doorwayCrossingPlan(layout, anchor);
    if (!plan) return 0;
    const expected = new Set(compileLayout(layout).cells.map(cell =>
        `${anchor.x + cell.dx},${anchor.y + cell.dy},${anchor.z + cell.dz}`));
    const candidates = [
        plan.exterior,
        plan.exterior.offset(0, 1, 0),
        plan.exterior.offset(0, 2, 0),
        plan.door,
        plan.door.offset(0, 1, 0),
        plan.interior,
        plan.interior.offset(0, 1, 0),
        plan.door.offset(0, 2, 0)
    ];
    let cleared = 0;
    for (const position of candidates) {
        if (bot.entity.position.distanceTo(position) > maxDistance) continue;
        const key = `${position.x},${position.y},${position.z}`;
        if (expected.has(key)) continue;
        const block = bot.blockAt(position);
        if (!block || block.boundingBox !== 'block' || block.name?.endsWith('_door')) continue;
        if (typeof bot.canDigBlock === 'function' && !bot.canDigBlock(block)) continue;
        try {
            await equipForExcavation(bot, block);
            await bot.dig(block);
            const after = bot.blockAt(position);
            if (!after || isReplaceable(after)) cleared++;
        } catch { /* a repair cell is best effort; never block the return */ }
    }
    if (cleared) console.log(`🏠 Cleared ${cleared} accidental block(s) around the home doorway.`);
    return cleared;
}

async function maintainEstablishedHome(bot) {
    const context = await establishedHomeContext(bot);
    if (!context) return { observable: false, needed: false, vegetationCleared: 0, groundFilled: 0 };
    const structureRepaired = await repairHomeStructure(bot, context);
    const vegetationCleared = await clearHomeVegetation(
        bot, context.anchor, context.report.interiorVegetation
    );
    const groundFilled = await repairHomeApron(bot, context.layout, context.anchor);
    // A home established with fixtures still owed used to keep them forever: once a
    // home exists build_house refuses outright, and maintenance only ever landscaped.
    // Nothing installed the torch or the chest, so "finished" meant unlit and
    // chestless with no routine responsible for it.
    const owed = homeMaintenanceWork({
        missingStructure: context.report.pendingCells?.length ?? 0,
        missingFixtures: context.report.missingFixtures ?? []
    }).fixtures;
    if (owed.length) {
        await furnishAndVerifyHome(bot, context.layout, context.anchor).catch(() => null);
    }
    const after = await inspectHomeMaintenance(bot);
    return {
        observable: true,
        needed: after.needed,
        structureRepaired,
        vegetationCleared,
        groundFilled,
        fixturesOwed: owed,
        fixturesRemaining: after.fixtures,
        vegetationRemaining: after.vegetation,
        groundHolesRemaining: after.groundHoles
    };
}

// Measure the exact palette still missing from the world. A mixed-material home
// cannot be supplied by looking only at its wall material: a ready stone floor or
// wooden roof must remain buildable even when the brick wall stack is currently low.
export function constructionSupply(items, layout, pendingCells = []) {
    const inventory = {};
    for (const item of items ?? []) {
        inventory[item.name] = (inventory[item.name] ?? 0) + (item.count ?? 0);
    }
    const needed = {};
    for (const cell of pendingCells) {
        const material = preferredMaterialForRole(layout, cell.role);
        if (material) needed[material] = (needed[material] ?? 0) + 1;
    }
    let available = 0;
    const shortfall = {};
    for (const [material, count] of Object.entries(needed)) {
        const usable = Math.min(count, inventory[material] ?? 0);
        available += usable;
        if (usable < count) shortfall[material] = count - usable;
    }
    return { needed, available, shortfall };
}

export function zeroProgressSiteInvalidReason(bot, active = siteState()) {
    if (!active?.blueprint || !active.anchor || (active.placed ?? 0) > 0) return null;
    // Distance is NOT a verdict on a site. It is a fact about where the body
    // currently stands, and a night hold, a flee, a death or a surface recovery puts
    // it there routinely. Live: three cabins abandoned at 0/80 for being 69, 85 and
    // 160 blocks away — none of them was a bad site, and the replacement site met
    // exactly the same end. Only bounded, repeated failure to physically get back
    // condemns a plan.
    if (siteEstablishmentExhausted()) {
        const episode = getSiteEstablishment();
        return `site could not be reached in ${SITE_RETURN_ATTEMPT_LIMIT} attempts `
            + `(${episode?.lastAttemptReason ?? 'unreachable'})`;
    }
    const palette = active.palette
        ? [...new Set(Object.values(active.palette).filter(Boolean))]
        : [];
    const exactSupply = bot.inventory.items()
        .filter(item => palette.includes(item.name))
        .reduce((sum, item) => sum + item.count, 0);
    const adaptableSupply = buildableStock(bot.inventory.items());
    if (palette.length && exactSupply === 0
        && adaptableSupply >= CONSTRUCTION_BATCH_BLOCKS) {
        return `saved palette (${palette.join(', ')}) is unavailable while a viable uncommitted material is held`;
    }
    return null;
}

async function recordCabinPhysicalProgress(active, physical) {
    if (active?.blueprint !== 'starter_cabin' || !physical) return;
    if (physical.verifiedCells > 0) {
        // The first physically verified cell is what commits the site. From here the
        // structure itself is the evidence, so the protected establishment phase has
        // done its job and gets out of the way.
        endSiteEstablishment('first_verified_placement');
        await recordPhysicalMilestone('cabin_committed', {
            verified: true,
            anchor: active.anchor,
            material: active.material,
            palette: active.palette,
            verifiedCells: physical.verifiedCells,
            lifecycle: 'in_progress'
        });
    }
    await recordCabinProgress(physical.verifiedCells, physical.totalCells, {
        anchor: active.anchor,
        material: active.material
    });
}

// Compatibility action for the survival layer. It now drives the same persistent,
// physically verified blueprint pipeline as autonomous architecture; there is no
// second disposable house builder and no placement-count shortcut to HOME.
async function buildHouse(bot, deps, actionRun, parentStep) {
    let active = siteState();
    if (active.blueprint && (active.placed ?? 0) === 0 && active.anchor) {
        const staleReason = zeroProgressSiteInvalidReason(bot, active);
        if (staleReason) {
            console.log(`🏠 Abandoning uncommitted zero-progress cabin proposal: ${staleReason}.`);
            abandonSite(staleReason);
            active = siteState();
        }
    }
    if (!active.blueprint && getHome()) {
        return failPrecondition(actionRun, parentStep,
            'build_house: a verified home already exists. Use upgrade_home for that home, '
            + 'or design_blueprint with a distinct name and purpose for an intentional additional building.');
    }
    let rescuingActiveSite = false;
    if (active.blueprint && active.anchor) {
        const rescueLayout = await loadBlueprint(active.blueprint);
        if (rescueLayout) {
            const { cells } = compileLayout(rescueLayout);
            const rescueAnchor = new Vec3(active.anchor.x, active.anchor.y, active.anchor.z);
            const bounds = constructionBounds(cells, rescueAnchor);
            rescuingActiveSite = insideConstructionFootprint(bot.entity.position, bounds);
            if (rescuingActiveSite) await carveOutOfBuriedBuildSite(bot, rescueAnchor, cells);
        }
    }
    if (!rescuingActiveSite && needsSurfaceRecovery(bot) && !await goToSurface(bot)) {
        console.log('🏠 Still underground — cannot build here; exploring for open ground.');
        return executeAction(bot, 'explore', {}, deps, actionRun);
    }
    if (!active.blueprint) {
        // Anything it could build a wall from, dirt included. This gate used to count
        // PROPER material only, so an agent carrying a full stack of hand-dug dirt
        // measured a stock of zero, was sent mining, and never sited a house at all —
        // the single reason build_house had one attempt against 138 build_shelter.
        const stock = buildableStock(bot.inventory.items());
        if (stock < CONSTRUCTION_BATCH_BLOCKS) {
            console.log(`🏠 Need a useful building batch to start a permanent cabin (have ${stock}/${CONSTRUCTION_BATCH_BLOCKS}) — gathering first.`);
            return executeAction(bot, 'mine_stone', {}, deps, actionRun);
        }
        try {
            await designBlueprint(bot, { name: 'starter_cabin', starterMode: true });
        } catch (err) {
            if (!/flat-enough ground/i.test(err?.message ?? '')) throw err;
            console.log('🏠 No stable cabin footprint nearby — exploring for open ground.');
            return executeAction(bot, 'explore', {}, deps, actionRun);
        }
        active = siteState();
        await recordPhysicalMilestone('cabin_site_surveyed', {
            verified: !!active.anchor,
            anchor: active.anchor,
            total: active.total,
            lifecycle: active.lifecycle
        });
    }
    // From here until the first block is physically in the ground, the site is a
    // protected commitment rather than a note in a file. Survival still interrupts
    // freely; ordinary long-range deliberation does not.
    if (active.blueprint && active.anchor && (active.placed ?? 0) === 0) {
        beginSiteEstablishment(active.anchor, active.blueprint);
    }
    // Walk back to a site the body has drifted away from, and record whether it
    // could. This is the step that never existed: build_house simply read the
    // distance and abandoned the plan.
    if (active.blueprint && active.anchor && (active.placed ?? 0) === 0) {
        const anchorPoint = new Vec3(active.anchor.x, active.anchor.y, active.anchor.z);
        const distance = bot.entity.position.distanceTo(anchorPoint);
        if (distance > SITE_WORKING_RADIUS) {
            console.log(`🏠 Returning to the cabin site ${Math.round(distance)} blocks away to begin work.`);
            const returned = await bodyNavigate(bot,
                new goals.GoalNear(anchorPoint.x, anchorPoint.y, anchorPoint.z, 3),
                60000, 'return to cabin site')
                .then(() => true)
                .catch(() => false);
            const reached = returned
                && bot.entity.position.distanceTo(anchorPoint) <= SITE_WORKING_RADIUS;
            recordSiteReturnAttempt({
                reached, reason: reached ? null : 'no_route_to_site'
            });
            if (!reached) {
                const exhausted = siteEstablishmentExhausted();
                if (exhausted) {
                    const reason = zeroProgressSiteInvalidReason(bot, active);
                    console.log(`🏠 Abandoning the cabin proposal: ${reason}.`);
                    abandonSite(reason ?? 'site unreachable');
                    endSiteEstablishment('unreachable');
                }
                return noProgressActionStep(actionRun, parentStep,
                    `build_house: could not reach the cabin site this pass `
                    + `(${Math.round(distance)} blocks away)${exhausted ? ' — proposal abandoned after '
                        + `${SITE_RETURN_ATTEMPT_LIMIT} attempts` : ''}.`,
                    {
                        siteReturnFailed: true,
                        anchor: active.anchor,
                        distance: Math.round(distance),
                        attempts: getSiteEstablishment()?.returnAttempts ?? 0,
                        abandoned: exhausted
                    });
            }
        }
    }

    const layout = await loadBlueprint(active.blueprint);
    if (!layout) return executeAction(bot, 'design_blueprint', { name: 'starter_cabin' }, deps, actionRun);
    const anchor = new Vec3(active.anchor.x, active.anchor.y, active.anchor.z);

    // Level the ground BEFORE any wall goes up. Building on whatever happened to be
    // underfoot is what produced a cabin floor poured around a standing tree.
    if ((active.placed ?? 0) === 0 && bot.entity.position.distanceTo(anchor) <= 24) {
        const { cells: padCells } = compileLayout(layout);
        const prepared = await prepareBuildSite(bot, anchor, padCells);
        // Truthy-but-not-an-ActionResult: the caller reads that as real work done, so
        // levelling counts as progress and the next pass continues the earthworks.
        if (!prepared.done) {
            if (prepared.blockedBy === 'no_tool_for_earthworks') {
                console.log('🏠 The site needs cutting and nothing here can harvest it — crafting a tool first.');
                return executeAction(bot, 'craft_tools', {}, deps, actionRun);
            }
            if (prepared.blockedBy === 'no_fill_material') {
                console.log('🏠 The pad needs filling and nothing is left to fill it with — gathering first.');
                return executeAction(bot, 'mine_stone', {}, deps, actionRun);
            }
            if (prepared.blockedBy) {
                return noProgressActionStep(actionRun, parentStep,
                    `build_house: site preparation is held while ${prepared.blockedBy}.`,
                    { terraforming: true, earthworkBlocks: 0, blockedBy: prepared.blockedBy });
            }
            return {
                sitePrepared: prepared.work > 0,
                terraforming: true,
                earthworkBlocks: prepared.work,
                preparationComplete: false
            };
        }
    }
    // A recorded material is a commitment to build in it, so verify against it. This
    // is also what makes an upgrade physical: with the blueprint rewritten to stone,
    // every dirt cell reads as WRONG material and gets replaced one cell at a time.
    const strictPalette = active.blueprint === 'starter_cabin' || !!active.material;
    // Migrate stale/corrupt counters from old runs to physical world truth. The
    // live trace reached 73/71 while five cells were still absent because every
    // successful place call was counted forever, even after later destruction.
    if (bot.entity.position.distanceTo(anchor) <= 20) {
        const physical = verifyStructure(bot, layout, anchor, {
            requirePalette: strictPalette
        });
        updateSite({
            total: physical.totalCells,
            placed: physical.verifiedCells,
            cursor: physical.pendingCells[0]?.index ?? physical.totalCells,
            phase: physical.structureComplete ? 'furnishing' : 'building'
        });
        active = siteState();
    }
    if (active.phase === 'furnishing') {
        const report = verifyStructure(bot, layout, anchor, {
            requirePalette: strictPalette,
            requiredFixtures: REQUIRED_HOME_FIXTURES
        });
        const woodFixtures = report.missingFixtures.filter(name =>
            (name === 'crafting_table' || name === 'chest')
            && !invItem(bot, item => item.name === name));
        const woodNeeded = woodFixtures.reduce((sum, name) => sum + (name === 'chest' ? 8 : 4), 0);
        const woodSupply = plankCount(bot)
            + bot.inventory.items().filter(i => i.name.endsWith('_log')).reduce((n, i) => n + i.count * 4, 0);
        const owed = furnishingDependency({
            missingFixtures: report.missingFixtures,
            cobblestone: invCount(bot, 'cobblestone'),
            hasFurnaceItem: !!invItem(bot, i => i.name === 'furnace'),
            hasTorchMaterial: !!invItem(bot, item => item.name === 'torch'
                || item.name === 'coal' || item.name === 'charcoal'),
            hasLogs: !!invItem(bot, item => item.name.endsWith('_log')),
            woodSupply,
            woodNeeded
        });
        // Remember which dependency we keep owing. Re-deriving this chain every tick
        // is what let one unsatisfiable guard hold the door, the chest and the bed
        // hostage for hours in total silence — a returning guard is not an error, so
        // nothing ever announced it. Past the limit, say so and carry on without it.
        const pursue = progression.demand('furnishing', owed);
        if (owed && !pursue) {
            console.log(`⚠️ PROGRESSION: furnishing has owed "${owed}" for `
                + `${Math.round(progression.heldMs() / 1000)}s without advancing — `
                + 'continuing without it rather than blocking the rest of the home.');
        }
        if (pursue) return executeAction(bot, pursue, {}, deps, actionRun);
    } else {
        // Count the material this house is actually MADE of. Hard-coding cobblestone
        // meant a sited dirt cabin measured zero supply forever and looped through
        // supply runs it had no way to satisfy.
        let physical = verifyStructure(bot, layout, anchor, { requirePalette: strictPalette });
        let supply = constructionSupply(bot.inventory.items(), layout, physical.pendingCells);
        const remaining = physical.pendingCells.length;
        const batch = Math.min(CONSTRUCTION_BATCH_BLOCKS, remaining);
        if (batch > 0 && supply.available < batch) {
            const plankShortfall = Object.keys(supply.shortfall)
                .filter(name => name.endsWith('_planks'))
                .reduce((sum, name) => sum + supply.shortfall[name], 0);
            if (plankShortfall > 0) {
                await ensurePlanks(bot, Math.min(batch, plankShortfall)).catch(() => false);
                physical = verifyStructure(bot, layout, anchor, { requirePalette: strictPalette });
                supply = constructionSupply(bot.inventory.items(), layout, physical.pendingCells);
            }
        }
        if (batch > 0 && supply.available < batch) {
            const missing = Object.keys(supply.shortfall);
            console.log(`🏠 Construction supply: ${supply.available}/${batch} exact palette blocks ready, ${remaining} cabin cells remain (${missing.join(', ')}).`);
            if (missing.some(name => name.endsWith('_log') || name.endsWith('_wood') || name.endsWith('_planks'))) {
                return executeAction(bot, 'gather_wood', {}, deps, actionRun);
            }
            if (missing.some(name => [
                'cobblestone', 'cobbled_deepslate', 'andesite', 'granite', 'diorite'
            ].includes(name))) {
                return executeAction(bot, 'mine_stone', {}, deps, actionRun);
            }
            return noProgressActionStep(actionRun, parentStep,
                `build_house: the saved design needs ${missing.join(', ')}, but the current gathering actions do not produce that exact chosen material.`,
                { supplyBlocked: true, missingMaterials: supply.shortfall });
        }
    }
    return executeAction(bot, 'build_blueprint', {}, deps, actionRun);
}

async function furnishAndVerifyHome(bot, layout, anchor, requirePalette = false) {
    const targets = homeFixtureTargets(layout, anchor);
    const verifyOptions = { requirePalette, requiredFixtures: REQUIRED_HOME_FIXTURES };
    let report = verifyStructure(bot, layout, anchor, verifyOptions);
    for (const fixture of REQUIRED_HOME_FIXTURES) {
        if (!report.missingFixtures.includes(fixture)) continue;
        if (!invItem(bot, item => item.name === fixture)) {
            const requiredPlanks = fixture === 'chest' ? 8 : fixture === 'crafting_table' ? 4 : 0;
            if (requiredPlanks && !await ensurePlanks(bot, requiredPlanks)) continue;
            const crafted = await craftItem(bot, fixture, 1, fixture !== 'crafting_table').catch(() => false);
            if (!crafted) continue;
        }
        for (const target of targets) {
            const space = bot.blockAt(target);
            const head = bot.blockAt(target.offset(0, 1, 0));
            const ground = bot.blockAt(target.offset(0, -1, 0));
            if (!isReplaceable(space) || (head && head.boundingBox === 'block')
                || !ground || ground.boundingBox !== 'block') continue;
            if (bot.entity.position.distanceTo(target) > 4.5) {
                try {
                    await bodyNavigate(bot, new goals.GoalNear(target.x, target.y, target.z, 2),
                        15000, 'furnish home');
                } catch { /* try from current reach */ }
            }
            try {
                await handLock(async () => {
                    await bot.equip(invItem(bot, item => item.name === fixture), 'hand');
                    await bot.placeBlock(ground, new Vec3(0, 1, 0));
                });
                console.log(`🏠 Installed ${fixture} inside the cabin.`);
                break;
            } catch { /* try another interior cell */ }
        }
        report = verifyStructure(bot, layout, anchor, verifyOptions);
    }
    return verifyStructure(bot, layout, anchor, verifyOptions);
}

export function homeEntranceSecure(bot, radius = 10) {
    const home = getHome();
    if (!home) return false;
    const persisted = getHomeSecured();
    const pos = bot?.entity?.position;
    const distance = pos
        ? Math.hypot(pos.x - home.x, pos.y - home.y, pos.z - home.z)
        : Infinity;
    // Outside observation range, trust the last physical observation. findBlock
    // returning null here means "chunk not visible", not "door removed".
    const observable = !!bot?.findBlock && distance <= radius + 6;
    if (!observable) return homeSecurityDecision({ persisted, observable, doorObserved: false });
    try {
        const observed = !!observedHomeDoor(bot, radius);
        const secured = homeSecurityDecision({ persisted, observable, doorObserved: observed });
        if (secured !== persisted) setHomeSecured(secured).catch(() => {});
        return secured;
    } catch { return persisted; }
}

// Generic confinement recovery must not treat the permanent home's shell as
// disposable terrain. Near the cabin, route through the saved doorway instead of
// carving a new exit through a wall.
export function isNearPermanentHome(bot, radius = 8) {
    const home = getHome();
    const position = bot?.entity?.position;
    return !!(home && position
        && Math.hypot(position.x - home.x, position.y - home.y, position.z - home.z) <= radius);
}

export function homeSecurityDecision({ persisted, observable, doorObserved }) {
    return observable ? !!doorObserved : !!persisted;
}

async function installHomeDoor(bot, layout, anchor) {
    const doorway = doorwayCells(layout).sort((a, b) => a.dy - b.dy);
    if (!doorway.length) return false;
    const lower = anchor.offset(doorway[0].dx, doorway[0].dy, doorway[0].dz);
    const upper = doorway[1]
        ? anchor.offset(doorway[1].dx, doorway[1].dy, doorway[1].dz)
        : lower.offset(0, 1, 0);
    const doorAt = pos => bot.blockAt(pos)?.name?.endsWith('_door');
    if (doorAt(lower) || doorAt(upper)) {
        await setHomeSecured(true);
        return true;
    }
    if (!isReplaceable(bot.blockAt(lower)) || !isReplaceable(bot.blockAt(upper))) return false;

    let door = invItem(bot, item => item.name.endsWith('_door') && item.name !== 'iron_door');
    if (!door) {
        if (!await ensurePlanks(bot, 6)) return false;
        const planks = invItem(bot, item => item.name.endsWith('_planks'));
        if (!planks) return false;
        const doorName = planks.name.replace(/_planks$/, '_door');
        if (!await craftItem(bot, doorName, 1, true).catch(() => false)) return false;
        door = invItem(bot, item => item.name === doorName);
    }
    if (!door) return false;
    if (bot.entity.position.distanceTo(lower) > 4.5) {
        await bodyNavigate(bot, new goals.GoalNear(lower.x, lower.y, lower.z, 2),
            15000, 'secure home entrance').catch(() => {});
    }
    const ground = bot.blockAt(lower.offset(0, -1, 0));
    if (!ground || ground.boundingBox !== 'block') return false;
    try {
        await handLock(async () => {
            await bot.equip(door, 'hand');
            await bot.placeBlock(ground, new Vec3(0, 1, 0));
        });
        await sleep(250);
    } catch { return false; }
    const secured = !!(doorAt(lower) || doorAt(upper));
    if (secured) {
        await setHomeSecured(true);
        console.log('🚪 Installed a wooden door — the cabin is now real night cover.');
    }
    return secured;
}

async function secureEstablishedHome(bot) {
    if (homeEntranceSecure(bot)) return true;
    const home = getHome();
    if (!home) return false;
    const completions = siteState().completions ?? [];
    const completed = completions
        .filter(entry => entry?.anchor && entry?.name)
        .sort((a, b) => {
            const da = Math.hypot(a.anchor.x - home.x, a.anchor.z - home.z);
            const db = Math.hypot(b.anchor.x - home.x, b.anchor.z - home.z);
            return da - db;
        })[0];
    if (!completed) return false;
    const layout = await loadBlueprint(completed.name);
    if (!layout) return false;
    const anchor = new Vec3(completed.anchor.x, completed.anchor.y, completed.anchor.z);
    return installHomeDoor(bot, layout, anchor);
}

export function homeFurnishingProgress(beforeMissing = [], afterMissing = []) {
    const stillMissing = new Set(afterMissing);
    const installedFixtures = beforeMissing.filter(name => !stillMissing.has(name));
    return { installedFixtures, fixtureProgress: installedFixtures.length > 0 };
}

function incompleteHomeStep(actionRun, step, beforeMissing, report, message) {
    const progress = homeFurnishingProgress(beforeMissing, report.missingFixtures);
    const details = {
        structureVerified: true,
        homeRequired: true,
        homeVerified: false,
        missingFixtures: report.missingFixtures,
        floorStable: report.floorStable,
        interiorNavigable: report.interiorNavigable,
        ...progress
    };
    if (progress.fixtureProgress) return completeActionStep(actionRun, step, details);
    return noProgressActionStep(actionRun, step, message, details);
}

async function clearBlockedDoorway(bot, anchor, report) {
    for (const blocked of report.blockedDoorway) {
        const pos = anchor.offset(blocked.dx, blocked.dy, blocked.dz);
        const block = bot.blockAt(pos);
        if (!block || !bot.canDigBlock(block)) continue;
        if (bot.entity.position.distanceTo(pos) > 4.5) {
            await bodyNavigate(bot, new goals.GoalNear(pos.x, pos.y, pos.z, 3),
                12000, 'clear cabin doorway').catch(() => {});
        }
        if (bot.entity.position.distanceTo(pos) <= 5 && !fluidNeighbour(bot, pos)) {
            await bot.dig(block).catch(() => {});
        }
    }
}

export function constructionBounds(cells, anchor) {
    return {
        minX: anchor.x + Math.min(...cells.map(cell => cell.dx)),
        maxX: anchor.x + Math.max(...cells.map(cell => cell.dx)),
        minZ: anchor.z + Math.min(...cells.map(cell => cell.dz)),
        maxZ: anchor.z + Math.max(...cells.map(cell => cell.dz))
    };
}

export function insideConstructionFootprint(pos, bounds, margin = 0) {
    const x = Math.floor(pos.x), z = Math.floor(pos.z);
    return x >= bounds.minX - margin && x <= bounds.maxX + margin
        && z >= bounds.minZ - margin && z <= bounds.maxZ + margin;
}

// A placement is unsafe when it would occupy the builder's feet, head, or the
// first clearance cell overhead. This is a final guard even after staging.
export function placementThreatensBuilder(target, position) {
    const feet = position.floored ? position.floored() : {
        x: Math.floor(position.x), y: Math.floor(position.y), z: Math.floor(position.z)
    };
    return target.x === feet.x && target.z === feet.z
        && target.y >= feet.y && target.y <= feet.y + 2;
}

function viableStandingCell(bot, pos) {
    const ground = bot.blockAt(pos.offset(0, -1, 0));
    const feet = bot.blockAt(pos);
    const head = bot.blockAt(pos.offset(0, 1, 0));
    return !!ground && ground.boundingBox === 'block'
        && isReplaceable(feet) && isReplaceable(head);
}

function stagingCells(bot, anchor, cells, target) {
    const bounds = constructionBounds(cells, anchor);
    const candidates = [];
    const add = (x, z) => {
        for (const y of [anchor.y, anchor.y + 1, anchor.y - 1, anchor.y + 2, anchor.y - 2]) {
            const pos = new Vec3(x, y, z);
            if (viableStandingCell(bot, pos)) {
                candidates.push(pos);
                break;
            }
        }
    };
    for (let x = bounds.minX; x <= bounds.maxX; x++) {
        add(x, bounds.minZ - 1);
        add(x, bounds.maxZ + 1);
    }
    for (let z = bounds.minZ; z <= bounds.maxZ; z++) {
        add(bounds.minX - 1, z);
        add(bounds.maxX + 1, z);
    }
    return candidates.sort((a, b) => a.distanceTo(target) - b.distanceTo(target));
}

async function carveOutOfBuriedBuildSite(bot, anchor, cells) {
    const bounds = constructionBounds(cells, anchor);
    const feet = bot.entity.position.floored();
    if (!insideConstructionFootprint(feet, bounds) || feet.y > anchor.y) return;
    const exits = [
        { steps: feet.x - bounds.minX + 1, dx: -1, dz: 0 },
        { steps: bounds.maxX - feet.x + 1, dx: 1, dz: 0 },
        { steps: feet.z - bounds.minZ + 1, dx: 0, dz: -1 },
        { steps: bounds.maxZ - feet.z + 1, dx: 0, dz: 1 }
    ].sort((a, b) => a.steps - b.steps);
    const exit = exits[0];
    for (let n = 1; n <= exit.steps; n++) {
        for (const dy of [0, 1]) {
            const pos = feet.offset(exit.dx * n, dy, exit.dz * n);
            const block = bot.blockAt(pos);
            if (!block || block.boundingBox !== 'block' || !bot.canDigBlock(block)) continue;
            if (fluidNeighbour(bot, pos)) return;
            await bot.dig(block).catch(() => {});
        }
    }
}

async function stageOutsideConstruction(bot, anchor, cells, target) {
    const bounds = constructionBounds(cells, anchor);
    const current = bot.entity.position.floored();
    if (!insideConstructionFootprint(current, bounds)
        && bot.entity.position.distanceTo(target) <= 4.5) return true;
    await carveOutOfBuriedBuildSite(bot, anchor, cells);
    for (const candidate of stagingCells(bot, anchor, cells, target)) {
        if (candidate.distanceTo(target) > 4.5) continue;
        try {
            await bodyNavigate(bot, new goals.GoalBlock(candidate.x, candidate.y, candidate.z),
                15000, 'construction staging');
        } catch { continue; }
        if (!insideConstructionFootprint(bot.entity.position, bounds)
            && bot.entity.position.distanceTo(target) <= 4.75) return true;
    }
    return false;
}

async function clearInteriorObstructions(bot, anchor, report) {
    const blocked = [
        ...(report.blockedInterior ?? []),
        ...(report.interiorVegetation ?? [])
    ].sort((a, b) => {
        const pa = anchor.offset(a.dx, a.dy, a.dz);
        const pb = anchor.offset(b.dx, b.dy, b.dz);
        return bot.entity.position.distanceTo(pa) - bot.entity.position.distanceTo(pb);
    });
    for (const cell of blocked) {
        const pos = anchor.offset(cell.dx, cell.dy, cell.dz);
        const block = bot.blockAt(pos);
        if (!block || (!isVegetationObstruction(block)
            && (block.boundingBox !== 'block' || !bot.canDigBlock(block)))) continue;
        if (bot.entity.position.distanceTo(pos) > 4.5) {
            await bodyNavigate(bot, new goals.GoalNear(pos.x, pos.y, pos.z, 3),
                12000, 'clear cabin interior').catch(() => {});
        }
        if (bot.entity.position.distanceTo(pos) <= 5 && !fluidNeighbour(bot, pos)) {
            await clearConstructionCell(bot, pos);
        }
    }
}

// Re-open a finished provisional house as a build site in proper material.
//
// It writes no blocks itself. The construction engine already replaces any cell whose
// material disagrees with the blueprint — digging that one cell and refilling it in
// the same pass — so rewriting the blueprint and re-locking the site IS the upgrade,
// and it inherits staging, threat checks, attempt limits and resumability for free.
// A second placement primitive here would be a worse copy of a tested one.
const UPGRADE_ARG_TO_ROLE = {
    foundation_material: 'foundation',
    floor_material: 'foundation',
    wall_material: 'walls',
    accent_material: 'accents',
    roof_material: 'roof'
};

const ROLE_TO_LAYOUT_KEY = {
    foundation: 'foundation_material',
    walls: 'wall_material',
    accents: 'accent_material',
    roof: 'roof_material'
};

function uniformPalette(material) {
    return material
        ? { foundation: material, walls: material, accents: material, roof: material }
        : null;
}

function requestedUpgradePalette(args = {}) {
    const requested = {};
    if (args.material) {
        for (const role of Object.values(UPGRADE_ARG_TO_ROLE)) requested[role] = args.material;
    }
    for (const [key, role] of Object.entries(UPGRADE_ARG_TO_ROLE)) {
        if (args[key]) requested[role] = args[key];
    }
    return requested;
}

export async function openHomeUpgrade(bot, args = {}) {
    const home = getHome();
    if (!home) return { ok: false, reason: 'upgrade_home: there is no home to upgrade yet.' };
    const built = completionNear(home);
    if (!built?.name || !built.anchor) {
        return { ok: false, reason: 'upgrade_home: I have no record of building this home, so there is no plan to upgrade it against.' };
    }
    const layout = await loadBlueprint(built.name);
    if (!layout) return { ok: false, reason: 'upgrade_home: the blueprint for this home is missing.' };

    const currentPalette = built.palette ?? uniformPalette(built.material) ?? layoutPalette(layout);
    const requested = requestedUpgradePalette(args);
    const counts = {};
    for (const item of bot.inventory.items()) {
        if (isProperMaterial(item.name)) counts[item.name] = (counts[item.name] ?? 0) + item.count;
    }

    // Explicit role choices are LORE's aesthetic decision. With no args, retain the
    // simple first upgrade from a provisional shell. Proper homes are never silently
    // restyled by deterministic code.
    const explicit = Object.keys(requested).length > 0;
    if (!explicit) {
        const provisional = Object.values(currentPalette).some(isProvisionalMaterial);
        if (!provisional) {
            return {
                ok: false,
                reason: 'upgrade_home: this home is already proper; choose a floor, wall, roof, or accent material to restyle it.'
            };
        }
        const total = compileLayout(layout).cells.length;
        const material = bestAvailableMaterial(counts, total)
            ?? bestAvailableMaterial(counts, CONSTRUCTION_BATCH_BLOCKS);
        if (!material) {
            return {
                ok: false,
                reason: `upgrade_home: no proper building material yet — gather at least ${CONSTRUCTION_BATCH_BLOCKS} cobblestone, planks or logs first. Never open a wall you cannot close again.`
            };
        }
        for (const role of Object.keys(currentPalette)) {
            if (isProvisionalMaterial(currentPalette[role])) requested[role] = material;
        }
    }

    const { cells, needs } = compileLayout(layout);
    const changed = {};
    for (const [role, material] of Object.entries(requested)) {
        if (!ROLE_TO_LAYOUT_KEY[role]) continue;
        if (!isProperMaterial(material)) {
            return { ok: false, reason: `upgrade_home: ${material} is not a stable building material.` };
        }
        if (currentPalette[role] === material) continue;
        const roleNeed = needs[role] ?? 0;
        const minimum = Math.min(CONSTRUCTION_BATCH_BLOCKS, Math.max(1, roleNeed));
        if ((counts[material] ?? 0) < minimum) {
            return {
                ok: false,
                reason: `upgrade_home: the ${role} choice needs a useful batch of ${material} (have ${counts[material] ?? 0}/${minimum}).`
            };
        }
        changed[role] = material;
    }
    if (!Object.keys(changed).length) {
        return { ok: false, reason: 'upgrade_home: the requested materials already match this home.' };
    }

    const upgraded = { ...layout };
    for (const [role, material] of Object.entries(changed)) {
        upgraded[ROLE_TO_LAYOUT_KEY[role]] = material;
    }
    await saveBlueprint(upgraded);
    const palette = layoutPalette(upgraded);
    lockSite({
        blueprint: built.name,
        anchor: built.anchor,
        total: cells.length,
        // Retained for legacy readers; the complete palette is authoritative.
        material: palette.walls ?? null,
        palette,
        day: Math.floor((bot.time?.age ?? 0) / 24000)
    });
    return {
        ok: true,
        material: Object.values(changed)[0],
        materials: changed,
        palette,
        total: cells.length,
        anchor: built.anchor
    };
}

// Two different claims, kept apart.
//
// isHome: the shell encloses — walls, roof, floor, a clear doorway. This is somewhere
// to sleep, and it is true the moment the last cell lands, whatever it is made of.
//
// finished: additionally built of PROPER material and furnished. A dirt box is a
// legitimate first night and is not a finished house; upgrading it is completing the
// job, not decorating.
//
// These were previously one flag (`homeReady`), which required a chest to be inside
// before the building counted as a home at all — so a finished shell never became one.
export function homeCompletionState({ usable, missingFixtures = [], provisional = false } = {}) {
    const outstanding = [];
    // Walls before furniture: a fixture placed in a dirt house gets rebuilt around.
    if (provisional) outstanding.push('the walls are still dirt — upgrade_home replaces them with proper material');
    for (const fixture of missingFixtures) outstanding.push(`it still needs a ${fixture}`);
    return {
        isHome: !!usable,
        finished: !!usable && !provisional && missingFixtures.length === 0,
        outstanding
    };
}

async function finalizeVerifiedBuilding(bot, site, layout, anchor, report) {
    const day = Math.floor((bot.time?.age ?? 0) / 24000);
    const { cells } = compileLayout(layout);
    const w = Math.max(...cells.map(cell => cell.dx)) + 1;
    const d = Math.max(...cells.map(cell => cell.dz)) + 1;
    const center = anchor.offset(Math.floor(w / 2), 1, Math.floor(d / 2));
    // A shell that encloses IS a home. Requiring homeReady here meant a chest had to
    // be inside before the building counted, so a completed shell was never adopted
    // and the agent kept sleeping in holes beside its own house.
    const establishingHome = !getHome() && report.usable;
    // Read before completeSite clears the record that holds it.
    const completion = homeCompletionState({
        usable: report.usable,
        missingFixtures: report.missingFixtures,
        provisional: siteState().provisional
    });
    updateSite({ placed: report.verifiedCells });
    completeSite({ day });
    console.log(`🏗️ CONSTRUCTION VERIFIED: ${layout.name} (${report.verifiedCells}/${report.totalCells} required blocks).`);
    recordPlace('building', { x: center.x, y: center.y, z: center.z }, day, layout.name);
    await logBreakthrough(`built-${layout.name}`,
        `## 🏆 Breakthrough: built "${layout.name}"\nI completed and physically verified ${layout.purpose || 'my own architecture'} `
        + `at X:${center.x} Y:${center.y} Z:${center.z}. Its required blocks, floor, entrance, and usable interior exist in the world.`);
    if (site.blueprint === 'starter_cabin') {
        await recordCabinProgress(report.verifiedCells, report.totalCells, {
            anchor: site.anchor,
            material: site.material
        });
        await recordPhysicalMilestone('cabin_functional', {
            verified: report.homeReady === true,
            anchor: site.anchor,
            verifiedCells: report.verifiedCells,
            fixtures: REQUIRED_HOME_FIXTURES.filter(name =>
                !report.missingFixtures.includes(name))
        });
    }
    if (establishingHome) {
        const entranceSecured = await installHomeDoor(bot, layout, anchor).catch(() => false);
        await setHome(center);
        // The journal is read back to the agent later. Claiming a furnace it never
        // placed is how a memory becomes a confabulation, so state only what the
        // world actually verified and what is honestly still owed.
        const homeBreakthrough = `## 🏆 Breakthrough: HOME physically verified\nMy home at X:${center.x} Y:${center.y} Z:${center.z} has complete walls and roof, `
            + 'a clear entrance, stable floor, and a navigable interior. I can sleep here.'
            + (completion.outstanding.length ? ` Still to do: ${completion.outstanding.join('; ')}.` : ' It is finished.');
        await logBreakthrough('first-verified-shelter-lifetime', homeBreakthrough, {
            key: breakthroughKey('first_verified_shelter', 'lifetime')
        });
        await logBreakthrough('first-verified-shelter-world', homeBreakthrough, {
            key: breakthroughKey('first_verified_shelter', 'world')
        });
        console.log(completion.finished
            ? '🏠 HOME established and FINISHED — proper walls, and every fixture in place.'
            : `🏠 HOME established — I can live here tonight. Still to do: ${completion.outstanding.join('; ')}.`);
        if (!entranceSecured) console.log('🏠 Its entrance still needs a wooden door before night.');
    }
    return { completed: true, homeEstablished: establishingHome, center };
}

// Store surplus in the home chest — banked items survive death.
async function depositItems(bot) {
    const chest = await findReusableInfrastructure(bot, 'chest', {
        safe: !nearestHostile(bot, 12), daylight: !isHostileTime(bot),
        scarce: true, maxDistance: 64, timeoutMs: 30000
    });
    if (!chest) {
        console.log('📦 No chest within 16 blocks — build a house or craft a chest first.');
        return false;
    }
    await bodyNavigate(bot,
        new goals.GoalGetToBlock(chest.position.x, chest.position.y, chest.position.z),
        20000, 'goto chest');
    const container = await bot.openContainer(bot.blockAt(chest.position));
    try {
        let kept = 0;
        let deposited = 0;
        for (const item of bot.inventory.items()) {
            const isTool = /_pickaxe|_sword|_axe|_shovel$/.test(item.name);
            const isFood = EDIBLE.includes(item.name);
            if (isTool || isFood || item.name === 'torch') continue;
            if (isPlaceable(item.name) && kept < 16) {
                kept += item.count;
                continue; // keep a building reserve on hand
            }
            try {
                await container.deposit(item.type, null, item.count);
                deposited += item.count;
            } catch { /* chest full or race — skip */ }
        }
        console.log(`📦 Deposited ${deposited} items into the home chest.`);
        return deposited > 0;
    } finally {
        container.close();
    }
}

// Corpse run: return to the death point and chase down every dropped-item
// entity (explosions scatter drops many blocks — a blind sweep misses them).
// These flags let the brainstem distinguish intentional stillness during combat,
// drop pickup, and staircase carving from a genuine navigation deadlock.
export const motorState = {
    combat: false, collecting: false, climbing: false,
    placing: false, crafting: false, eating: false, knockback: false
};

export function isDroppedItemEntity(entity) {
    if (!entity) return false;
    if (entity.name === 'item' || entity.name === 'Item' || entity.name === 'item_stack') return true;
    // objectType is a deprecated prototype getter in current prismarine-entity;
    // merely reading it prints a full stack trace. Only consult it when an old
    // entity implementation supplied it as its own plain data field.
    if (Object.prototype.hasOwnProperty.call(entity, 'objectType')
        && entity.objectType === 'Item') return true;
    try { return !!entity.getDroppedItem?.(); } catch { return false; }
}

export function droppedItemName(entity) {
    if (!isDroppedItemEntity(entity)) return null;
    try { return entity.getDroppedItem?.()?.name ?? null; } catch { return null; }
}

export function isEdibleDropEntity(entity) {
    const name = droppedItemName(entity);
    return !!name && EDIBLE.includes(name);
}

// Once the mind chooses to collect, the body must walk over every scattered
// stack. Unreachable entities are ignored for the rest of this sweep so one item
// cannot trap the agent in a pickup loop.
// Walk onto a kill site so its drops come into pickup range. Exported so opportunistic
// hunting reuses this exact step instead of re-deriving a goal shape; failure is not
// fatal, because the sweep that follows may still reach the items.
export async function approachDropSite(bot, position) {
    if (!position) return;
    await bodyNavigate(bot, new goals.GoalNear(position.x, position.y, position.z, 1),
        15000, 'collect prey drops').catch(() => {});
}

export async function collectNearbyItems(bot, radius = 12, limit = 12) {
    const before = bot.inventory.items().reduce((n, i) => n + i.count, 0);
    const ignored = new Set();
    let seen = 0;
    let unreachable = false;

    motorState.collecting = true;
    try {
        for (let n = 0; n < limit; n++) {
            const drop = nearestVisibleEntity(bot,
                e => isDroppedItemEntity(e) && !ignored.has(e.id), radius);
            if (!drop) break;
            seen++;
            const pos = drop.position?.floored?.() ?? drop.position;
            if (!pos) { ignored.add(drop.id); continue; }
            try {
                await bodyNavigate(bot, new goals.GoalNear(pos.x, pos.y, pos.z, 0),
                    12000, 'collect dropped item');
                // Item entities can take several server ticks to reach/pick up after
                // a kill. Wait long enough to observe the inventory packet before
                // declaring the prey a failure and walking away.
                await sleep(900);
            } catch {
                unreachable = true;
                ignored.add(drop.id);
                continue;
            }
            if (drop.isValid !== false && bot.entity.position.distanceTo(drop.position) > 1.5) {
                unreachable = true;
            }
            ignored.add(drop.id);
        }
    } finally {
        motorState.collecting = false;
    }

    const after = bot.inventory.items().reduce((n, i) => n + i.count, 0);
    const remaining = Object.values(bot.entities).filter(e => e?.position
        && isDroppedItemEntity(e) && bot.entity.position.distanceTo(e.position) < radius).length;
    return { seen, gained: Math.max(0, after - before), remaining, unreachable };
}

async function recoverItems(bot) {
    const death = getLastDeath();
    if (!death) {
        console.log('💀 No recorded death location to recover from.');
        return false;
    }
    // Hard guard: unarmed night corpse runs are the proven death loop — the drops
    // are never worth the third death. Not left to the LLM's judgment.
    if (isHostileTime(bot) && !invItem(bot, i => i.name.endsWith('_sword'))) {
        console.log('💀 NIGHT GUARD: refusing the corpse run — night with no sword is exactly how the last deaths happened. Waiting for daylight or a weapon.');
        return false;
    }
    console.log(`💀 Corpse run to X:${death.x} Y:${death.y} Z:${death.z} (${death.cause || 'unknown cause'})`);
    try {
        await bodyNavigate(bot, new goals.GoalNear(death.x, death.y, death.z, 2),
            60000, 'corpse run');
    } catch (err) {
        death.attempts = (death.attempts || 0) + 1;
        if (death.attempts >= 3) {
            await clearLastDeath();
            console.log(`💀 Could not reach death site (${err.message}) — abandoning it after 3 physical attempts.`);
        } else {
            await noteLastDeath(death);
            console.log(`💀 Could not reach death site (${err.message}) — attempt ${death.attempts}/3 recorded.`);
        }
        return false;
    }
    if (nearestHostile(bot, 10)) {
        console.log('💀 Death site is still contested — withdrawing and retaining the location for another attempt.');
        death.attempts = (death.attempts || 0) + 1;
        if (death.attempts >= 3) await clearLastDeath();
        else await noteLastDeath(death);
        return false;
    }
    const sweep = await collectNearbyItems(bot, 20, 15);
    const gained = sweep.gained;
    console.log(`💀 Recovered ${gained} items from the death site.`);
    death.attempts = (death.attempts || 0) + 1;
    const nothingLeft = sweep.remaining === 0;
    if (gained > 0 || (nothingLeft && !sweep.unreachable) || death.attempts >= 3) {
        await clearLastDeath();
    } else {
        await noteLastDeath(death); // keep the memory (with attempt count) for another try
    }
    return gained > 0;
}

// Light the ground the agent is standing on and working in. Placement only — the
// decision to spend coal on darkness belongs to LORE, and nothing in the survival
// spine issues this action.
export const TORCH_PLACEMENT_RADIUS = 8;

async function placeTorches(bot, { radius = TORCH_PLACEMENT_RADIUS } = {}) {
    const held = invItem(bot, item => item.name === 'torch');
    if (!held) return { placed: 0, reason: 'no torches in the pack' };

    const existing = (bot.findBlocks?.({
        matching: block => /^(?:wall_)?torch$/.test(block?.name ?? ''),
        maxDistance: radius + TORCH_REACH,
        count: 64
    }) ?? []).map(point => ({ x: point.x, y: point.y, z: point.z }));

    // Candidate cells: standable floor around the body, sampled on a coarse grid so
    // a single pass spreads light rather than clustering it underfoot.
    const feet = bot.entity.position.floored();
    const candidates = [];
    for (let dx = -radius; dx <= radius; dx += 3) {
        for (let dz = -radius; dz <= radius; dz += 3) {
            const cell = feet.offset(dx, 0, dz);
            const floor = bot.blockAt(cell.offset(0, -1, 0));
            if (!floor || floor.boundingBox !== 'block' || FLUID_RE.test(floor.name ?? '')) continue;
            if (!isReplaceable(bot.blockAt(cell))) continue;
            candidates.push({ x: cell.x, y: cell.y, z: cell.z });
        }
    }
    if (!candidates.length) return { placed: 0, reason: 'no standable cell nearby will take a torch' };

    const wanted = cellsNeedingTorch(candidates, existing);
    if (!wanted.length) return { placed: 0, reason: 'this area is already lit' };

    let placed = 0;
    for (const cell of wanted) {
        if (invCount(bot, 'torch') < 1) break;
        const target = new Vec3(cell.x, cell.y, cell.z);
        const support = bot.blockAt(target.offset(0, -1, 0));
        if (!support) continue;
        const done = await tryPlace(bot, target, target.offset(0, -1, 0),
            new Vec3(0, 1, 0), item => item.name === 'torch');
        if (done === 1) placed++;
    }
    return placed > 0
        ? { placed, lit: wanted.length, reason: 'area lit' }
        : { placed: 0, reason: 'no torch could be seated on the cells that needed one' };
}

async function fortifyCamp(bot) {
    const blocks = bot.inventory.items().filter(i => isPlaceable(i.name));
    const total = blocks.reduce((n, i) => n + i.count, 0);
    if (total < 8) {
        console.log('🏰 Not enough blocks to fortify (need 8+) — gathering instead.');
        return false;
    }
    if (needsSurfaceRecovery(bot) && !await goToSurface(bot)) {
        console.log('🏰 Still underground — cannot build walls inside rock.');
        return false;
    }
    interruptNavigation(bot, { requester: 'body:fortify', priority: NAV_PRIORITY.BODY, onlyOwner: 'body:fortify' });
    const center = bot.entity.position.floored();
    let placed = 0;
    // Ring of walls at radius 2, two high, one gap left as a doorway
    const columns = [];
    for (let dx = -2; dx <= 2; dx++) {
        for (let dz = -2; dz <= 2; dz++) {
            if (Math.max(Math.abs(dx), Math.abs(dz)) === 2) columns.push([dx, dz]);
        }
    }
    for (let i = 0; i < columns.length; i++) {
        if (i === 0) continue; // doorway
        if (nearestHostile(bot, 10)) { console.log('🏰 Hostile approaching — pausing fortification.'); break; }
        const [dx, dz] = columns[i];
        for (let dy = 0; dy <= 1; dy++) {
            const target = center.offset(dx, dy, dz);
            const existing = bot.blockAt(target);
            if (!existing || !isReplaceable(existing)) continue; // solid already
            const below = bot.blockAt(target.offset(0, -1, 0));
            if (!below || below.boundingBox !== 'block') break; // no support column
            const material = invItem(bot, it => isPlaceable(it.name));
            if (!material) break;
            try {
                await handLock(async () => {
                    await bot.equip(material, 'hand');
                    await bot.placeBlock(below, new Vec3(0, 1, 0));
                });
                placed++;
            } catch { /* unreachable spot — skip */ }
        }
    }
    console.log(`🏰 Fortification: placed ${placed} wall blocks around camp.`);
    if (placed >= 8) {
        await logBreakthrough('first-fort',
            `## 🏆 Breakthrough: fortified camp\nBuilt a walled camp at X:${center.x} Y:${center.y} Z:${center.z}. Walled positions with a single doorway are defensible overnight.`);
    }
    return placed > 0;
}

async function craftTools(bot, deps, actionRun) {
    let progressed = false;
    const logItem = invItem(bot, i => i.name.endsWith('_log'));
    if (logItem && plankCount(bot) < 8) {
        const plankName = logItem.name.replace('_log', '_planks');
        if (await craftItem(bot, plankName, Math.min(logItem.count, 2), false)) progressed = true;
    }
    if (plankCount(bot) >= 2 && invCount(bot, 'stick') < 4) {
        if (await craftItem(bot, 'stick', 1, false)) progressed = true;
    }
    // Torches. Without these the agent digs its own unlit tunnels, and darkness is
    // the one condition hostile mobs need — see lib/lighting.js. Deliberately capped:
    // a handful is enough to light a working area, and coal has other uses.
    const torchFuel = TORCH_RECIPE.fuel.find(name => invCount(bot, name) > 0);
    if (torchFuel && invCount(bot, 'stick') >= TORCH_RECIPE.stick
        && invCount(bot, 'torch') < 16) {
        if (await craftItem(bot, 'torch', 1, false)) progressed = true;
    }
    if (!invItem(bot, i => i.name.endsWith('_pickaxe')) && plankCount(bot) >= 3 && invCount(bot, 'stick') >= 2) {
        if (await craftItem(bot, 'wooden_pickaxe', 1, true)) progressed = true;
    }
    if (!invItem(bot, i => i.name.endsWith('_sword')) && plankCount(bot) >= 2 && invCount(bot, 'stick') >= 1) {
        if (await craftItem(bot, 'wooden_sword', 1, true)) progressed = true;
    }
    if (invCount(bot, 'cobblestone') >= 2 && invCount(bot, 'stick') >= 1 && !invItem(bot, i => i.name === 'stone_sword')) {
        if (await craftItem(bot, 'stone_sword', 1, true)) progressed = true;
    }
    if (invCount(bot, 'cobblestone') >= 3 && invCount(bot, 'stick') >= 2 && !invItem(bot, i => i.name === 'stone_pickaxe')) {
        if (await craftItem(bot, 'stone_pickaxe', 1, true)) progressed = true;
    }
    if (invCount(bot, 'cobblestone') >= 8 && !invItem(bot, i => i.name === 'furnace')
        && visibleBlockCandidates(bot, {
            matching: block => block?.name === 'furnace', maxDistance: 16, count: 1
        }).length === 0) {
        if (await craftItem(bot, 'furnace', 1, true)) progressed = true;
    }
    if (invCount(bot, 'iron_ingot') >= 2 && invCount(bot, 'stick') >= 1 && !invItem(bot, i => i.name === 'iron_sword')) {
        if (await craftItem(bot, 'iron_sword', 1, true)) progressed = true;
    }
    if (invCount(bot, 'iron_ingot') >= 3 && invCount(bot, 'stick') >= 2 && !invItem(bot, i => i.name === 'iron_pickaxe')) {
        if (await craftItem(bot, 'iron_pickaxe', 1, true)) progressed = true;
    }
    const bedRecipe = bedRecipeFor(bot.inventory.items());
    if (bedRecipe && plankCount(bot) >= 3 && !invItem(bot, i => i.name.endsWith('_bed'))) {
        if (await craftItem(bot, bedRecipe, 1, true)) progressed = true;
    }
    // Defense gear: shield first (cheapest), then armor piece-by-piece as materials allow.
    if (!invItem(bot, i => i.name === 'shield') && invCount(bot, 'iron_ingot') >= 1 && plankCount(bot) >= 6) {
        if (await craftItem(bot, 'shield', 1, true)) progressed = true;
    }
    for (const [piece, ingots] of [['iron_helmet', 5], ['iron_chestplate', 8], ['iron_leggings', 7], ['iron_boots', 4]]) {
        const suffix = piece.slice(piece.indexOf('_'));
        if (!ownsArmorSlot(bot, suffix) && invCount(bot, 'iron_ingot') >= ingots) {
            if (await craftItem(bot, piece, 1, true)) progressed = true;
        }
    }
    for (const [piece, hides] of [['leather_helmet', 5], ['leather_chestplate', 8], ['leather_leggings', 7], ['leather_boots', 4]]) {
        const suffix = piece.slice(piece.indexOf('_'));
        if (!ownsArmorSlot(bot, suffix) && invCount(bot, 'leather') >= hides) {
            if (await craftItem(bot, piece, 1, true)) progressed = true;
        }
    }
    // Returning early on success keeps the wood exit below strictly unreachable for a
    // round that DID craft something — a furnace or armor made from cobblestone and iron
    // alone is a win, and must never be redirected into the forest.
    if (progressed) {
        await equipArmor(bot).catch(() => {});
        return true;
    }
    // The dead end that produced the overnight livelock: mine_stone delegates here when
    // it has no pickaxe, but crafting had no way to acquire the wood a pickaxe needs, so
    // both actions returned in ~0ms and the planner reselected them all night. gather_wood
    // falls back to explore when no tree is in range, so this chain always terminates.
    if (woodStarved({
        logs: bot.inventory.items().filter(i => i.name.endsWith('_log')).reduce((n, i) => n + i.count, 0),
        planks: plankCount(bot),
        sticks: invCount(bot, 'stick')
    })) {
        console.log('🔨 Nothing craftable and out of wood — gathering wood instead.');
        return executeAction(bot, 'gather_wood', {}, deps, actionRun);
    }
    console.log('🔨 Nothing craftable — need more logs, cobblestone, or iron.');
    return false;
}

// --- EATING ---

// The held-item slot is one physical resource written by three independent
// timers: this reflex-driven tryEat (10s), the body loop's block placement, and
// equipBestWeapon from the brainstem's flee tick (750ms). Every equip-then-use
// pair must run as one critical section or the "use" half lands on whichever
// item another subsystem equipped in the gap.
export const handLock = createMutex();

let eating = false;
export async function tryEat(bot) {
    if (eating) return false;
    // Tiered, not a single threshold. Eating down to satiation every time is what
    // kept the reserve at zero and the cabin at 0/80 — see lib/food-policy.js.
    const decision = foodPolicy({
        food: bot.food,
        health: bot.health,
        edibles: edibleCount(bot)
    });
    if (!decision.eat) return false;
    const food = invItem(bot, i => EDIBLE.includes(i.name));
    if (!food) return false;
    eating = true;
    motorState.eating = true;
    const hungerBefore = bot.food ?? 20;
    try {
        await handLock(async () => {
            await bot.equip(food, 'hand');
            await bot.consume();
        });
        console.log(`🍽️ Ate ${food.name} (food: ${bot.food}/20)`);
        await recordPhysicalMilestone('food_consumed', {
            verified: (bot.food ?? 0) > hungerBefore,
            item: food.name,
            hungerGained: Math.max(0, (bot.food ?? 0) - hungerBefore)
        });
        return true;
    } catch (err) {
        console.log(`🍽️ Eating failed: ${err.message}`);
        return false;
    } finally {
        eating = false;
        motorState.eating = false;
    }
}

// Eat until the policy says stop. The old signature took a target hunger and drove
// straight at it, which is why one cooked beef was routinely spent lifting 17 to 20.
// tryEat now owns the decision; this only bounds how many portions one call may
// spend so a single recovery cannot empty the bag in one go.
export async function eatForRecovery(bot, maxPortions = 6) {
    let eaten = 0;
    while (eaten < maxPortions) {
        if (!await tryEat(bot)) break;
        eaten++;
        await sleep(250);
    }
    return eaten;
}

// Wear the best of what we own: armor to its slots, shield to the off-hand.
// Quality-ranked so a picked-up inferior duplicate never replaces worn gear.
const ARMOR_RANK = ['leather', 'golden', 'chainmail', 'iron', 'diamond', 'netherite'];
function armorRank(name) {
    return ARMOR_RANK.findIndex(m => name.startsWith(m)); // -1 (unknown) ranks worst
}

export async function equipArmor(bot) {
    for (const [suffix, dest, slotIdx] of [['_helmet', 'head', 5], ['_chestplate', 'torso', 6], ['_leggings', 'legs', 7], ['_boots', 'feet', 8]]) {
        const candidates = bot.inventory.items().filter(i => i.name.endsWith(suffix));
        if (!candidates.length) continue;
        const best = candidates.reduce((a, b) => armorRank(b.name) > armorRank(a.name) ? b : a);
        const worn = bot.inventory.slots[slotIdx];
        if (worn && armorRank(worn.name) >= armorRank(best.name)) continue;
        try { await bot.equip(best, dest); } catch { /* slot occupied or item gone */ }
    }
    const shield = invItem(bot, i => i.name === 'shield');
    if (shield) { try { await bot.equip(shield, 'off-hand'); } catch { /* ignore */ } }
}

// --- COMBAT ---

export function waitForFightEnd(bot, ms) {
    return new Promise(resolve => {
        const timer = setTimeout(finish, ms);
        function finish() {
            clearTimeout(timer);
            bot.removeListener('stoppedAttacking', finish);
            resolve();
        }
        bot.on('stoppedAttacking', finish);
    });
}

export async function equipBestWeapon(bot) {
    const sword = invItem(bot, i => i.name === 'iron_sword')
        || invItem(bot, i => i.name === 'stone_sword')
        || invItem(bot, i => i.name.endsWith('_sword'));
    if (sword) await handLock(() => bot.equip(sword, 'hand')).catch(() => {});
}

// The PvP plugin is designed for land combat. Live evidence showed it swimming
// after salmon for 10-20 seconds without landing a hit or collecting a drop. Fish
// get a bounded close-range routine instead: approach, strike directly, then sweep
// the drop location while the drowning reflex remains free to surface us.
async function captureWaterPrey(bot, prey, shoreSafety = null) {
    const startedAt = Date.now();
    const startingHealth = bot.health ?? 20;
    let abortedSafety = false;
    let abortReason = null;
    for (let strike = 0; strike < 8; strike++) {
        const current = bot.entities?.[prey.id] ?? prey;
        const liveSafety = shoreSafety ? classifyShoreSafeCod(bot, current) : null;
        abortReason = shoreCodAbortReason({
            elapsedMs: Date.now() - startedAt,
            oxygen: getSelfOxygen(bot),
            damageTaken: startingHealth - (bot.health ?? startingHealth),
            hostileNearby: !!nearestHostile(bot, 10),
            shoreSafety: shoreSafety ? liveSafety : { safe: true },
            healthy: !!shoreSafety || (bot.health ?? 20) >= 10
        });
        if (abortReason) {
            abortedSafety = true;
            console.log(`🍖 Water hunt aborted — ${abortReason}; returning to the verified dry exit.`);
            break;
        }
        if (!current || current.isValid === false || !current.position) break;
        if (bot.entity.position.distanceTo(current.position) > 3.5) {
            try {
                await bodyNavigate(bot,
                    new goals.GoalNear(current.position.x, current.position.y, current.position.z, 2),
                    Math.min(3000, SHORE_COD_MAX_PURSUIT_MS),
                    'approach fish', { mode: 'swim' });
            } catch { break; }
        }
        const live = bot.entities?.[prey.id] ?? current;
        if (!live?.position || live.isValid === false) break;
        if (bot.entity.position.distanceTo(live.position) > 4) continue;
        try { bot.attack(live); } catch { break; }
        await sleep(650);
    }
    const exit = shoreSafety?.exit;
    if (exit && !isDrySurfacePosition(bot)) {
        await bodyNavigate(bot, new goals.GoalBlock(exit.x, exit.y, exit.z),
            5000, 'return from shore fish', { mode: 'swim' }).catch(() => {});
    }
    await sleep(500); // allow the server's item-spawn packet to arrive
    const sweep = await collectNearbyItems(bot, 8, 6);
    return {
        ...sweep,
        abortedSafety,
        abortReason,
        dryExit: exit ? { x: exit.x, y: exit.y, z: exit.z } : null,
        returnedDry: isDrySurfacePosition(bot),
        pursuitMs: Date.now() - startedAt,
        damageTaken: Math.max(0, startingHealth - (bot.health ?? startingHealth))
    };
}

// --- SHELTER STATE (shared with reflexes) ---

// What the agent knows about the emergency cover it has made. Deliberately NOT a
// lease: `until` was a twelve-minute timer that stood in for "I am sheltered", and
// inspectEmergencyShelter is the only thing entitled to answer that. `invalidatedAt`
// was stamped on every failed verification and read by nothing.
export const shelterState = {
    site: null, kind: null, failures: 0, lastVerification: null,
    // Set when a travel action deliberately breaches the shelter to get out, so
    // build_shelter can tell "the wall is broken" from "I opened that door myself".
    //
    // Without it the two fought over the same two cells: gather_wood opened the exit,
    // walked out to x=44, and the build_shelter habit walked the body ten blocks BACK
    // to re-place them, scored a 100%-success "win", and fired harder. Live cost: 13
    // runs per 100 actions, 25 blocks, cobblestone 12 -> 0, and a cabin stuck at 0/80
    // because the stock never reached its 24-block palette. assessShelterExit is the
    // natural expiry — when the safe window closes at dusk, the door shuts again.
    doorwayOpenedForTravel: false
};

export function shelterFailureDelay(failures) {
    const n = Math.max(1, Number(failures) || 1);
    return Math.min(30000, 5000 * (2 ** (n - 1)));
}

function restoreTemporaryShelter() {
    if (shelterState.site) return;
    const saved = getTemporaryShelter();
    if (!saved) return;
    shelterState.site = { x: saved.x, y: saved.y, z: saved.z };
    shelterState.kind = saved.kind ?? 'underground_bunker';
}

// Is the body inside verified cover RIGHT NOW? Physical every time — no timer, no
// lease, no memory of having built something once.
export function isProtectedShelter(bot) {
    const report = inspectEmergencyShelter(bot);
    shelterState.lastVerification = report;
    if (!report.valid) {
        // Standing in the remembered bunker and finding it open is the one moment
        // the record can be disproved. A creeper opens a roof; the memory of having
        // sealed it must not outlive the seal.
        const known = getKnownShelter();
        const feet = bot?.entity?.position;
        if (known?.site && feet && Math.hypot(
            feet.x - known.site.x, feet.y - known.site.y, feet.z - known.site.z) <= 3) {
            clearKnownShelter('failed_verification_on_site');
        }
    }
    return report.valid;
}

// A home is shelter only when the body is physically inside it. Distance to the
// saved centre is not proof: the live agent stopped behind an exterior wall because
// "within five blocks" was treated as indoors and return_home was cancelled.
//
// This local physical test works for designed and adopted rooms alike: solid floor,
// a roof within four blocks, and enclosing wall/door pairs in all four directions.
export function isInsideShelterRoom(bot, maxSpan = 4) {
    if (!bot?.entity?.position || typeof bot.blockAt !== 'function') return false;
    const feet = bot.entity.position.floored();
    if (!isFullShelterBlock(bot.blockAt(feet.offset(0, -1, 0)))) return false;

    let roof = false;
    for (let dy = 2; dy <= maxSpan; dy++) {
        if (isFullShelterBlock(bot.blockAt(feet.offset(0, dy, 0)))) {
            roof = true;
            break;
        }
    }
    if (!roof) return false;

    const boundaryPair = (lower, upper) => (
        isFullShelterBlock(lower) && isFullShelterBlock(upper)
    ) || (
        lower?.name?.endsWith('_door') && upper?.name?.endsWith('_door')
    );
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        let bounded = false;
        for (let distance = 1; distance <= maxSpan; distance++) {
            const lower = bot.blockAt(feet.offset(dx * distance, 0, dz * distance));
            const upper = bot.blockAt(feet.offset(dx * distance, 1, dz * distance));
            if (boundaryPair(lower, upper)) {
                bounded = true;
                break;
            }
        }
        if (!bounded) return false;
    }
    return true;
}

export function isPhysicallyInsideHome(bot) {
    const home = getHome();
    if (!home || !bot?.entity?.position || bot.entity.position.distanceTo(home) > 8) return false;
    const completion = completionNear(home);
    if (!completion?.anchor) return false;

    // `isInsideShelterRoom` intentionally proves any sealed room.  That is the
    // right generic safety predicate, but it is too broad for permanent-home
    // verification: the temporary bunker is close enough to the cabin that its
    // walls used to satisfy this check and erase the cabin's outstanding fixtures
    // while the body had never entered the cabin.  For known layouts, require the
    // feet to be in the blueprint's actual interior footprint as well.
    const layout = BUILTIN_BLUEPRINTS[completion.name];
    const feet = bot.entity.position.floored();
    if (layout?.shape === 'hollow_box') {
        const width = Math.trunc(Number(layout.width));
        const depth = Math.trunc(Number(layout.depth));
        const anchor = completion.anchor;
        const inInterior = feet.x >= anchor.x + 1 && feet.x <= anchor.x + width - 2
            && feet.z >= anchor.z + 1 && feet.z <= anchor.z + depth - 2
            && feet.y === anchor.y + 1;
        if (!inInterior) return false;
    } else if (layout?.shape === 'hollow_cylinder') {
        const anchor = completion.anchor;
        const radius = Number(layout.radius);
        const cx = anchor.x + radius;
        const cz = anchor.z + radius;
        if (feet.y !== anchor.y + 1 || Math.hypot(feet.x - cx, feet.z - cz) >= radius - 0.25) {
            return false;
        }
    }
    return isInsideShelterRoom(bot);
}

function homeEntryEvidence(bot) {
    const feet = bot?.entity?.position?.floored?.();
    if (!feet) return { position: null };
    const cabinProbe = (() => {
        const home = getHome();
        const completion = home && completionNear(home);
        const anchor = completion?.anchor;
        if (!anchor) return null;
        const at = (dx, dy, dz) => {
            const block = bot.blockAt(new Vec3(anchor.x + dx, anchor.y + dy, anchor.z + dz));
            return block ? { name: block.name, boundingBox: block.boundingBox } : null;
        };
        // The door's first clear interior cell and the cabin centre distinguish a
        // blocked threshold from a movement/physics refusal. Keep this compact so a
        // repeated live failure remains readable in the operator log.
        return {
            threshold: { floor: at(2, 0, 1), body: at(2, 1, 1), head: at(2, 2, 1) },
            centre: { floor: at(2, 0, 2), body: at(2, 1, 2), head: at(2, 2, 2), roof: at(2, 3, 2) }
        };
    })();
    const savedDoor = (() => {
        const home = getHome();
        const completion = home && completionNear(home);
        const layout = completion?.name ? BUILTIN_BLUEPRINTS[completion.name] : null;
        const lower = completion?.anchor && layout
            ? doorwayCells(layout).sort((a, b) => a.dy - b.dy)[0]
            : null;
        if (!completion?.anchor || !lower) return null;
        const position = new Vec3(
            completion.anchor.x + lower.dx,
            completion.anchor.y + lower.dy,
            completion.anchor.z + lower.dz
        );
        const block = bot.blockAt(position);
        return { position: { x: position.x, y: position.y, z: position.z }, name: block?.name ?? null };
    })();
    const boundary = [[1, 0], [-1, 0], [0, 1], [0, -1]].map(([dx, dz]) => {
        for (let distance = 1; distance <= 4; distance++) {
            const lower = bot.blockAt(feet.offset(dx * distance, 0, dz * distance));
            const upper = bot.blockAt(feet.offset(dx * distance, 1, dz * distance));
            if ((isFullShelterBlock(lower) && isFullShelterBlock(upper))
                || (lower?.name?.endsWith('_door') && upper?.name?.endsWith('_door'))) {
                return { dx, dz, distance, lower: lower?.name ?? null, upper: upper?.name ?? null };
            }
        }
        return { dx, dz, distance: null };
    });
    let roof = null;
    for (let dy = 2; dy <= 4; dy++) {
        const block = bot.blockAt(feet.offset(0, dy, 0));
        if (isFullShelterBlock(block)) { roof = { dy, name: block.name }; break; }
    }
    return {
        position: { x: feet.x, y: feet.y, z: feet.z },
        yaw: bot.entity.yaw,
        pitch: bot.entity.pitch,
        homeDistance: getHome() ? bot.entity.position.distanceTo(getHome()) : null,
        savedDoor,
        door: (() => {
            const observed = observedHomeDoor(bot);
            let properties = null;
            try { properties = observed?.getProperties?.() ?? null; } catch { /* unloaded */ }
            return observed ? { name: observed.name, boundingBox: observed.boundingBox, properties } : null;
        })(),
        floor: bot.blockAt(feet.offset(0, -1, 0))?.name ?? null,
        roof,
        boundary,
        cabinProbe,
        inside: isInsideShelterRoom(bot)
    };
}

export function doorIsOpen(block) {
    if (!block?.name?.endsWith('_door')) return false;
    try { return block.getProperties?.().open === true; } catch { return false; }
}

// The pathfinder deliberately treats doors as obstacles on this server. Once the
// body is standing on the exterior apron and the wooden door has been opened, a
// short, facing-controlled walk is more reliable than asking A* to plan through the
// exact door block. Keep it bounded and require the same physical room proof used by
// every other home decision; this can never turn a timeout into a false success.
async function walkThroughOpenHomeDoor(bot, plan, timeoutMs = 8000) {
    if (!bot?.entity?.position || !plan?.interior) return false;
    const target = new Vec3(plan.interior.x + 0.5, plan.interior.y + 1, plan.interior.z + 0.5);
    // Claim this tiny movement window before interrupting any existing recovery
    // ticket.  brainstem's unstick interval observes the flag and yields, so the
    // bounded crossing owns forward/jump until it has either entered or timed out.
    bot.__loreHomeCrossing = true;
    // A timed-out pathfinder goal can leave its raw movement loop alive for a few
    // ticks. Release it before taking the bounded manual crossing, otherwise the
    // pathfinder and the forward step fight over the same controls and the body stays
    // planted on the doorway block.
    const active = navigationSnapshot(bot);
    if (active?.owner?.startsWith?.('brainstem:unstick')) {
        interruptNavigation(bot, {
            requester: 'action:return_home:door',
            priority: NAV_PRIORITY.UNSTICK,
            reason: 'release unstick reverse for bounded home entry'
        });
        await sleep(450);
    }
    try { bot.pathfinder?.stop?.(); } catch { /* already stopped */ }
    try { bot.clearControlStates?.(); } catch { /* body may be reconnecting */ }
    try { await bot.lookAt?.(target, true); } catch { /* orientation is best effort */ }
    try {
        try { bot.setControlState?.('forward', true); } catch { return false; }
        const needsStepUp = bot.entity.position.y < plan.door.y - 0.25;
        if (needsStepUp) {
            try {
                bot.setControlState?.('jump', true);
                const stepDeadline = Date.now() + 1200;
                while (Date.now() < stepDeadline
                    && bot.entity?.position?.y < plan.door.y - 0.25) {
                    await sleep(100);
                }
            } finally {
                try { bot.setControlState?.('jump', false); } catch { /* body may be gone */ }
            }
        }
        const deadline = Date.now() + timeoutMs;
        let doorwayKicks = 0;
        while (Date.now() < deadline) {
            if (isPhysicallyInsideHome(bot)) return true;
            const feet = bot.entity?.position?.floored?.();
            if (feet && feet.x === plan.door.x && feet.z === plan.door.z && doorwayKicks < 3) {
                // Open doors can leave the body pressed against the hinge-side
                // half-shape even while forward is pointed correctly. Use three
                // bounded attempts: straight, right+forward, then left+forward.
                // Each pulse is short enough that it cannot climb onto the roof or
                // escape the cabin, and room occupancy remains the only success.
                const strafe = doorwayKicks === 1 ? 'right'
                    : doorwayKicks === 2 ? 'left' : null;
                doorwayKicks++;
                try {
                    if (strafe) bot.setControlState?.(strafe, true);
                    if (doorwayKicks === 1) bot.setControlState?.('jump', true);
                    bot.setControlState?.('sprint', true);
                    await sleep(strafe ? 450 : 350);
                } finally {
                    if (strafe) bot.setControlState?.(strafe, false);
                    if (doorwayKicks === 1) bot.setControlState?.('jump', false);
                    bot.setControlState?.('sprint', false);
                }
                if (isPhysicallyInsideHome(bot)) return true;
            }
            await sleep(100);
        }
    } finally {
        try { bot.setControlState?.('forward', false); } catch { /* body may be gone */ }
        bot.__loreHomeCrossing = false;
    }
    return isPhysicallyInsideHome(bot);
}

// Some server versions report an open wooden door but retain its collision shape
// for the client physics tick. If the normal bounded crossing cannot move at all,
// use a recoverable doorway-only fallback: dig the two-block door, walk through the
// now-unambiguous opening, then reinstall and close the same door from inside. This
// never edits a wall or floor and still refuses to report success without the room
// predicate proving physical occupancy.
async function forceHomeDoorCrossing(bot, plan) {
    const door = bot.blockAt(plan?.door);
    if (!door?.name?.endsWith('_door') || door.name === 'iron_door') return false;
    if (bot.entity.position.distanceTo(door.position) > 4.5) return false;
    if (typeof bot.canDigBlock === 'function' && !bot.canDigBlock(door)) return false;

    try {
        await equipForExcavation(bot, door);
        await bot.dig(door);
        await sleep(350);
    } catch {
        return false;
    }

    // Digging a door normally drops it at the body's feet, but allow the pickup
    // packet a moment to arrive before deciding whether reinstallation is possible.
    if (!invItem(bot, item => item.name.endsWith('_door') && item.name !== 'iron_door')) {
        await collectNearbyItems(bot, 4, 3).catch(() => {});
        await sleep(250);
    }

    const target = new Vec3(plan.interior.x + 0.5, plan.interior.y + 1, plan.interior.z + 0.5);
    bot.__loreHomeCrossing = true;
    try {
        try { bot.pathfinder?.stop?.(); } catch { /* already stopped */ }
        try { bot.clearControlStates?.(); } catch { /* body may be reconnecting */ }
        try { await bot.lookAt?.(target, true); } catch { /* best effort */ }
        bot.setControlState?.('forward', true);
        bot.setControlState?.('jump', true);
        const deadline = Date.now() + 2500;
        while (Date.now() < deadline && !isPhysicallyInsideHome(bot)) await sleep(100);
    } finally {
        try { bot.setControlState?.('forward', false); } catch { /* body may be gone */ }
        try { bot.setControlState?.('jump', false); } catch { /* body may be gone */ }
        bot.__loreHomeCrossing = false;
    }

    if (!isPhysicallyInsideHome(bot)) return false;

    const home = getHome();
    const completion = home && completionNear(home);
    const layout = completion?.name ? await loadBlueprint(completion.name) : null;
    const anchor = completion?.anchor
        ? new Vec3(completion.anchor.x, completion.anchor.y, completion.anchor.z)
        : null;
    if (!layout || !anchor || !await installHomeDoor(bot, layout, anchor)) return false;
    return await closeHomeDoor(bot);
}

// Turn a blueprint doorway into the three foot-level cells a player uses:
// stand outside, interact with the door, then step into the room. Keeping this
// geometric means return_home does not guess which face of a wall is the entrance.
export function doorwayCrossingPlan(layout, anchor) {
    const lower = doorwayCells(layout)
        .filter(cell => cell.dy != null)
        .sort((a, b) => a.dy - b.dy)[0];
    if (!lower || !anchor) return null;

    const door = typeof anchor.offset === 'function'
        ? anchor.offset(lower.dx, lower.dy, lower.dz)
        : new Vec3(anchor.x + lower.dx, anchor.y + lower.dy, anchor.z + lower.dz);
    let inward;
    if (layout.shape === 'hollow_box') {
        inward = new Vec3(0, 0, 1);
    } else if (layout.shape === 'hollow_cylinder') {
        inward = new Vec3(-1, 0, 0);
    } else {
        return null;
    }
    return {
        door,
        exterior: door.minus(inward),
        interior: door.plus(inward)
    };
}

function crossingPlanFromObservedDoor(home, door) {
    if (!home || !door?.position) return null;
    const dx = home.x - door.position.x;
    const dz = home.z - door.position.z;
    let inward;
    if (Math.abs(dx) >= Math.abs(dz) && Math.abs(dx) >= 1) {
        inward = new Vec3(Math.sign(dx), 0, 0);
    } else if (Math.abs(dz) >= 1) {
        inward = new Vec3(0, 0, Math.sign(dz));
    } else {
        return null;
    }
    const atFeet = new Vec3(door.position.x, Math.floor(home.y), door.position.z);
    return {
        door: atFeet,
        exterior: atFeet.minus(inward),
        interior: atFeet.plus(inward)
    };
}

function observedHomeDoor(bot, radius = 10) {
    const home = getHome();
    if (!home || typeof bot?.findBlock !== 'function') return null;
    try {
        const found = bot.findBlock({
            point: home,
            matching: block => !!block?.name?.endsWith('_door')
                && block.name !== 'iron_door',
            maxDistance: radius
        });
        if (found) return found;
    } catch { /* fall through to the saved blueprint coordinate */ }
    // Mineflayer's radial search can miss a loaded door when the body is standing
    // on its threshold. The saved blueprint coordinate is authoritative for this
    // permanent home; inspect it directly before declaring the entrance absent.
    const completion = completionNear(home);
    const layout = completion?.name ? BUILTIN_BLUEPRINTS[completion.name] : null;
    const lower = layout && doorwayCells(layout).sort((a, b) => a.dy - b.dy)[0];
    if (completion?.anchor && lower) {
        const position = new Vec3(
            completion.anchor.x + lower.dx,
            completion.anchor.y + lower.dy,
            completion.anchor.z + lower.dz
        );
        const block = bot.blockAt(position);
        if (block?.name?.endsWith('_door') && block.name !== 'iron_door') return block;
    }
    return null;
}

export function isSecureInsideHome(bot) {
    const door = observedHomeDoor(bot);
    return isPhysicallyInsideHome(bot) && !!door && !doorIsOpen(door);
}

async function closeHomeDoor(bot) {
    const door = observedHomeDoor(bot);
    if (!door) return false;
    if (!doorIsOpen(door)) return true;
    if (bot.entity.position.distanceTo(door.position) > 4.5) return false;
    await bot.activateBlock(door).catch(() => {});
    await sleep(250);
    const after = bot.blockAt(door.position);
    return !!after && !doorIsOpen(after);
}

async function plannedHomeEntry(bot, home) {
    let plan = null;
    const completion = completionNear(home);
    if (completion?.anchor && completion?.name) {
        const layout = await loadBlueprint(completion.name);
        if (layout) {
            plan = doorwayCrossingPlan(
                layout,
                new Vec3(completion.anchor.x, completion.anchor.y, completion.anchor.z)
            );
        }
    }

    // Adopted homes need not have one of LORE's blueprints. Infer which side is
    // indoors from the saved room centre and the observed wooden door. For a LORE
    // blueprint, keep the geometric plan even when the home chunk is unloaded: the
    // old code demanded a loaded door before navigating, so a return from 300 blocks
    // away failed immediately with "no usable doorway" and never approached home.
    let door = plan ? bot.blockAt(plan.door) : null;
    if (!plan) {
        door = observedHomeDoor(bot);
        plan = crossingPlanFromObservedDoor(home, door);
    }
    if (!plan) {
        return { entered: false, reason: 'no home doorway plan is available' };
    }

    // The first interior cell is still the door block on this server: pathfinder can
    // legally stop there after opening the door, but the room predicate cannot prove
    // the exterior boundary from that cell. Aim one more block into the room so the
    // body must visibly clear the entrance before entry is accepted.
    const inward = plan.interior.minus(plan.door);
    const crossingPlan = {
        ...plan,
        interior: plan.interior.plus(inward)
    };

    // Remove only accidental non-blueprint blocks left at the doorway by a prior
    // emergency-cover attempt before asking navigation to align with the apron.
    await repairHomeDoorwayEnvelope(bot).catch(() => 0);

    const releaseHomeRoute = (reason) => {
        try {
            interruptNavigation(bot, {
                requester: 'action:return_home:door',
                priority: NAV_PRIORITY.BODY,
                reason
            });
        } catch { /* route may already be complete */ }
        try { bot.pathfinder?.stop?.(); } catch { /* already stopped */ }
        try { bot.clearControlStates?.(); } catch { /* body may be reconnecting */ }
    };
    // The cabin's floor is one block below its saved interior centre. Keep the
    // approach on that level or above; otherwise A* can take a cheaper route into
    // the nearby emergency bunker/crawlspace and never reach the cabin doorway.
    const homeFloorY = Number.isFinite(home.y) ? Math.floor(home.y) - 1 : null;

    // First reach the entrance apron. GoalNear tolerates a repaired crater or a
    // half-block offset while still putting the door comfortably in interaction
    // range; unlike GoalNear(home), it cannot terminate behind another wall.
    try {
        await bodyNavigate(bot,
            new goals.GoalNear(plan.exterior.x, plan.exterior.y, plan.exterior.z, 2),
            45000, 'approach home doorway', { minimumY: homeFloorY });
    } catch (err) {
        // The unstick reflex may interrupt the final apron step even though the body
        // is already close enough to interact with the door. Preserve that progress:
        // let the physical doorway checks decide whether entry can continue, and only
        // fail here when the body is genuinely too far away to use the entrance.
        const nearDoor = bot.entity?.position
            && bot.entity.position.distanceTo(plan.door) <= 4.5;
        if (!nearDoor) throw err;
        console.log(`🏠 Home approach was interrupted near the entrance (${err?.message ?? 'unknown'}); continuing with physical door verification.`);
        releaseHomeRoute('approach ended near home entrance');
    }

    // A cabin foundation can sit one block above the surrounding terrain. Give
    // the raised doorway a real exterior step before asking the body to cross it;
    // without this, standing at y=78 below the lower door block is physically
    // unable to reach the y=79 interior floor. Prefer expendable dirt/cobble and
    // treat an existing solid step as already complete.
    const exteriorStep = plan.exterior.offset(0, -1, 0);
    if (bot.entity.position.distanceTo(exteriorStep) <= 5) {
        const stepResult = await tryPlace(
            bot,
            exteriorStep,
            exteriorStep.offset(0, -1, 0),
            new Vec3(0, 1, 0),
            item => item.name === 'dirt' || item.name === 'cobblestone'
                || item.name.endsWith('_planks')
        );
        if (stepResult === 1) console.log('🏠 Added a solid exterior step at the raised home doorway.');
    }

    const feetBeforeApron = bot.entity.position.floored();
    const atApron = feetBeforeApron.x === plan.exterior.x
        && feetBeforeApron.y === plan.exterior.y
        && feetBeforeApron.z === plan.exterior.z;
    if (!atApron) {
        try {
            await bodyNavigate(bot,
                new goals.GoalBlock(plan.exterior.x, plan.exterior.y, plan.exterior.z),
                15000, 'align home doorway apron', { minimumY: homeFloorY });
        } catch { /* the physical range check below decides whether to continue */ }
        releaseHomeRoute('aligned home doorway apron');

        const afterBlock = bot.entity.position.floored();
        if (afterBlock.x !== plan.exterior.x || afterBlock.z !== plan.exterior.z) {
            // The raised threshold can make an exact Y goal impossible from a
            // neighbouring crawlspace. A horizontal GoalXZ still routes around the
            // outside wall to the correct doorway column; the bounded crossing then
            // handles the final one-block rise.
            try {
                await bodyNavigate(bot,
                    new goals.GoalXZ(plan.exterior.x, plan.exterior.z),
                    12000, 'align home doorway column', { minimumY: homeFloorY });
            } catch { /* interaction range below remains authoritative */ }
            releaseHomeRoute('aligned home doorway column');
        }
    }

    // The first envelope pass above is intentionally best-effort while the body
    // is travelling and therefore skips cells outside its local dig range. Run
    // the same blueprint-diff pass once more at the doorway: an old emergency
    // shelter block can occupy the first interior cell and physically stop an
    // otherwise valid open-door crossing.
    await repairHomeDoorwayEnvelope(bot).catch(() => 0);

    door = bot.blockAt(plan.door) ?? observedHomeDoor(bot) ?? door;
    if (!door?.name?.endsWith('_door') || door.name === 'iron_door') {
        // A previous emergency-cover attempt may have destroyed/covered the
        // doorway itself. Clear cells are now available after the envelope repair;
        // reinstall the carried wooden door before giving up on the return.
        if (await secureEstablishedHome(bot).catch(() => false)) {
            door = bot.blockAt(plan.door) ?? observedHomeDoor(bot);
        }
    }
    if (!door?.name?.endsWith('_door') || door.name === 'iron_door') {
        return { entered: false, reason: 'the saved home doorway was not present after approach' };
    }
    if (bot.entity.position.distanceTo(door.position) > 4.5) {
        return { entered: false, reason: 'the home door remained out of interaction range' };
    }
    if (!doorIsOpen(door)) {
        await bot.activateBlock(door);
        await sleep(300);
        door = bot.blockAt(plan.door);
    }
    if (!doorIsOpen(door)) {
        return { entered: false, reason: 'the wooden home door did not open' };
    }

    // Pathfinding treats doors as obstacles even after the server reports them
    // open. Do not ask A* to solve the one-block transition: it routes around the
    // cabin and strands the body outside. From this point exactly one owner moves
    // the body, and the bounded crossing below proves physical room occupancy.
    releaseHomeRoute('door opened; handing movement to bounded home crossing');

    if (!isPhysicallyInsideHome(bot)) {
        let walked = await walkThroughOpenHomeDoor(bot, crossingPlan);
        if (!walked) {
            console.warn('🏠 Open-door crossing stalled; trying the bounded doorway replacement fallback.');
            walked = await forceHomeDoorCrossing(bot, crossingPlan);
        }
        if (!walked) {
            console.warn(`🏠 HOME_ENTRY_FAIL ${JSON.stringify(homeEntryEvidence(bot))}`);
            return {
                entered: false,
                inside: false,
                doorClosed: false,
                reason: 'the open home doorway could not be crossed physically'
            };
        }
    }

    const inside = isPhysicallyInsideHome(bot);
    const doorClosed = inside && await closeHomeDoor(bot);
    return {
        entered: inside && doorClosed,
        inside,
        doorClosed,
        reason: inside
            ? 'entered the room but could not close its wooden door'
            : 'crossed the doorway target but physical room occupancy was not verified'
    };
}

const WOOD_BY_HAND = new Set([
    'crafting_table', 'chest', 'barrel', 'bookshelf', 'ladder', 'bamboo',
    'melon', 'pumpkin', 'carved_pumpkin', 'jack_o_lantern'
]);
const SHOVEL_GROUND = new Set([
    'dirt', 'coarse_dirt', 'rooted_dirt', 'dirt_path', 'farmland', 'grass_block',
    'podzol', 'mycelium', 'mud', 'muddy_mangrove_roots', 'clay',
    'sand', 'red_sand', 'gravel', 'suspicious_sand', 'suspicious_gravel',
    'snow', 'snow_block', 'powder_snow', 'soul_sand', 'soul_soil'
]);

// Which tool FAMILY is fastest for a block. Minecraft only declares a required tool
// where one is mandatory for the drop — stone and ore. Wood, dirt and sand declare
// nothing at all, because bare hands work; they are merely several times slower. With
// no declaration the old chooser fell through to its final else and reached for a
// PICKAXE, so the agent chopped every tree and shovelled every pad with the wrong
// tool at roughly a third of the speed.
export function toolClassFor(blockName = '') {
    const name = String(blockName);
    if (/_leaves$/.test(name)) return 'shears';
    if (/(_log|_wood|_planks|_stem|_hyphae|_door|_fence|_slab|_stairs|_sign)$/.test(name)
        || WOOD_BY_HAND.has(name)) return 'axe';
    if (SHOVEL_GROUND.has(name)) return 'shovel';
    return 'pickaxe';
}

async function equipForExcavation(bot, block) {
    const required = Object.keys(block?.harvestTools
        ?? bot.registry?.blocksByName?.[block?.name]?.harvestTools
        ?? {});
    // If Minecraft names qualifying tools, equip one of those exact item IDs. This
    // prevents carrying a stone pick plus a wooden pick from accidentally selecting
    // the wooden one for an ore that only the stone pick can harvest.
    const family = toolClassFor(block?.name);
    const tool = required.length > 0
        ? invItem(bot, i => required.includes(String(i.type)))
        : invItem(bot, i => i.name.endsWith(`_${family}`) || i.name === family);
    // Nothing better carried (leaves with no shears) — leave the hand as it is rather
    // than churning the held slot for no gain.
    if (tool) await handLock(() => bot.equip(tool, 'hand')).catch(() => {});
}

async function clearSafeBunkerCell(bot, pos) {
    const block = bot.blockAt(pos);
    if (isReplaceable(block)) return 0;
    if (!block || block.boundingBox !== 'block' || !bot.canDigBlock(block)
        || !canHarvestBlock(bot, block) || isGravityBlockName(block.name)
        || fluidNeighbour(bot, pos)) return -1;
    await equipForExcavation(bot, block);
    await bot.dig(block);
    return isReplaceable(bot.blockAt(pos)) ? 1 : -1;
}

export async function sealCurrentPocket(bot) {
    const feet = bot.entity.position.floored();
    const plan = emergencyCocoonPlan(feet);
    const materialsBefore = bot.inventory.items()
        .filter(item => isPlaceable(item.name)).reduce((n, item) => n + item.count, 0);
    const placedCells = [];
    const failedCells = [];
    const ensureWallSupport = async (dx, dz) => {
        const support = feet.offset(dx, -1, dz);
        if (isFullShelterBlock(bot.blockAt(support))) return true;
        plan.requiredCells.push(support);
        const centerFloor = feet.offset(0, -1, 0);
        const placed = await tryPlaceShelterBlock(
            bot, support, centerFloor, new Vec3(dx, 0, dz)
        );
        if (placed) {
            placedCells.push(support);
            return true;
        }
        failedCells.push({
            position: support,
            reason: shelterCellFailure(bot, support, centerFloor),
            observedBlock: bot.blockAt(support)?.name ?? 'unknown'
        });
        return false;
    };
    // Fixed anchor and order for the whole transaction: rear, sides, roof, final
    // exposure. A failed cell is recorded; the attempt never drifts to a neighbour.
    //
    // The support cell is prepared but NOT required. It used to gate the wall — a
    // failed support `continue`d past both wall cells, so one air block under one
    // side cost that whole side, and the roof that depends on a side went with it.
    // A wall block with no floor beneath it is still a wall: it has five other faces
    // to be placed from, and mobs cannot walk through it.
    for (const [dx, dz] of [[1, 0], [0, 1], [0, -1]]) {
        await ensureWallSupport(dx, dz);
        for (let dy = 0; dy <= 1; dy++) {
            const target = feet.offset(dx, dy, dz);
            if (isFullShelterBlock(bot.blockAt(target))) continue;
            const ref = feet.offset(dx, dy - 1, dz);
            const placed = await tryPlaceShelterBlock(bot, target, ref, new Vec3(0, 1, 0));
            if (placed) placedCells.push(target);
            else failedCells.push({ position: target, reason: shelterCellFailure(bot, target, ref), observedBlock: bot.blockAt(target)?.name ?? 'unknown' });
        }
    }
    const cap = await placeEmergencyRoof(bot, feet);
    if (cap) placedCells.push(cap);
    else failedCells.push({ position: plan.roofCell, reason: shelterCellFailure(bot, plan.roofCell, feet.offset(1, 2, 0)), observedBlock: bot.blockAt(plan.roofCell)?.name ?? 'unknown' });
    await ensureWallSupport(-1, 0);
    for (let dy = 0; dy <= 1; dy++) {
        const target = feet.offset(-1, dy, 0);
        if (isFullShelterBlock(bot.blockAt(target))) continue;
        const ref = feet.offset(-1, dy - 1, 0);
        const placed = await tryPlaceShelterBlock(bot, target, ref, new Vec3(0, 1, 0));
        if (placed) placedCells.push(target);
        else failedCells.push({ position: target, reason: shelterCellFailure(bot, target, ref), observedBlock: bot.blockAt(target)?.name ?? 'unknown' });
    }
    const verification = inspectEmergencyShelter(bot);
    const materialsAfter = bot.inventory.items()
        .filter(item => isPlaceable(item.name)).reduce((n, item) => n + item.count, 0);
    const attemptLog = {
        event: 'SHELTER_ATTEMPT',
        anchor: { x: feet.x, y: feet.y, z: feet.z },
        interior: { x: feet.x, y: feet.y, z: feet.z },
        materialsBefore, materialsAfter,
        requiredCells: plan.requiredCells.map(p => ({ x: p.x, y: p.y, z: p.z })),
        placedCells: placedCells.map(p => ({ x: p.x, y: p.y, z: p.z })),
        failedCells: failedCells.map(f => ({
            position: { x: f.position.x, y: f.position.y, z: f.position.z },
            reason: f.reason, observedBlock: f.observedBlock
        })),
        invariants: {
            floor: verification.floorVerified,
            roof: verification.roofVerified,
            sides: verification.wallsVerified ? 4
                : 4 - verification.missing.filter(m => m.startsWith('enclosure_')).length,
            exit: verification.entranceSecured,
            dry: !verification.waterIntrusion,
            safe: verification.valid
        },
        result: verification.valid ? 'completed'
            : failedCells[0]?.reason ?? 'verification_failed'
    };
    console.log(JSON.stringify(attemptLog));
    // Kept on shelterState so the executor can report the physical detail of the LAST
    // attempt even though establishEmergencyBunker only answers yes/no.
    shelterState.lastAttempt = attemptLog;
    // The per-cell record travels with the result, not only to the console. Every
    // live shelter failure so far reported one generic "could not be sealed" line
    // while this exact diagnosis existed and was thrown away, which is why 56
    // failures produced no evidence anybody could act on.
    return {
        // Built, as opposed to safe. isProtectedShelter still answers the second.
        sealed: shelterEnclosureComplete(verification), cap, feet, verification,
        placedCells: attemptLog.placedCells,
        failedCells: attemptLog.failedCells,
        materialsSpent: Math.max(0, materialsBefore - materialsAfter)
    };
}

// Wait out a shelter retry without going deaf to the world.
//
// The failure path used to `await sleep(retryDelayMs)` — up to 30 seconds — inside
// the action. The brainstem delegates every threat response through setIntent and the
// body executor owns all flee navigation (brainstem.js: legacyDirectThreatNavigation
// is never enabled), so for the whole backoff the agent stood motionless in the open
// while a flee intent it could not execute expired after six seconds. Both of the
// most recent deaths were creepers, at night, against a stationary body.
// One reason per attempt, so the ledger records WHY cover was not made rather than
// "could not be sealed". "Never got to place a block" and "placed everything and it
// still failed verification" demand completely different responses.
export function shelterTerminalReason({
    attempted = false, failedCells = [], sitesTried = 0
} = {}) {
    if (!attempted) {
        return sitesTried > 0 ? 'no_viable_site_within_range' : 'no_shelter_attempt_possible';
    }
    if (!failedCells.length) return 'verification_failed';
    const tally = new Map();
    for (const cell of failedCells) {
        const reason = cell?.reason ?? 'unknown';
        tally.set(reason, (tally.get(reason) ?? 0) + 1);
    }
    return [...tally.entries()].sort((a, b) => b[1] - a[1])[0][0];
}

export const SHELTER_BACKOFF_POLL_MS = 250;
export const SHELTER_BACKOFF_THREAT_RADIUS = 12;

export async function backoffUnlessThreatened(bot, ms, {
    pollMs = SHELTER_BACKOFF_POLL_MS,
    radius = SHELTER_BACKOFF_THREAT_RADIUS,
    sleepFn = sleep,
    hostileFn = nearestHostile
} = {}) {
    const deadline = Date.now() + Math.max(0, ms);
    let waited = 0;
    while (waited < ms) {
        if (hostileFn(bot, radius)) {
            return { interrupted: true, reason: 'hostile_approached', waitedMs: waited };
        }
        const remaining = Math.max(0, Math.min(pollMs, ms - waited));
        if (remaining === 0) break;
        await sleepFn(remaining);
        waited += remaining;
        if (Date.now() > deadline + pollMs) break;   // clock jumped or the host stalled
    }
    return { interrupted: false, reason: 'backoff_elapsed', waitedMs: waited };
}

async function excavateEmergencyBunker(bot) {
    const start = bot.entity.position.floored();
    if (!isDrySurfacePosition(bot)) return false;
    // Validate every tread, ceiling, tool requirement, gravity block, and fluid
    // boundary before making the first irreversible cut.
    const direction = bunkerEntryDirection(bot, start);
    if (!direction) return false;
    const plan = emergencyBunkerEntryPlan(start, direction);

    motorState.climbing = true;
    try {
        for (const column of plan) {
            // Head first prevents a newly unsupported ceiling from entering the
            // body. clearSafeBunkerCell refuses unharvestable stone/sandstone.
            const head = await clearSafeBunkerCell(bot, column.head);
            const feet = await clearSafeBunkerCell(bot, column.feet);
            if (head < 0 || feet < 0) return false;
            await bodyNavigate(bot,
                new goals.GoalBlock(column.feet.x, column.feet.y, column.feet.z),
                10000, 'emergency bunker stair').catch(() => {});
            if (bot.entity.position.distanceTo(column.feet) > 1.75) return false;
        }
    } finally {
        motorState.climbing = false;
    }

    await sleep(500);
    await collectNearbyItems(bot, 6, 8);
    const result = await sealCurrentPocket(bot);
    if (!result.sealed) return false;
    shelterState.site = { x: result.feet.x, y: result.feet.y, z: result.feet.z };
    shelterState.kind = 'underground_bunker';
    await setTemporaryShelter(shelterState.site, shelterState.kind);
    return true;
}

async function enterKnownBunker(bot) {
    restoreTemporaryShelter();
    const site = shelterState.site;
    if (!site || !bot.entity || bot.entity.position.distanceTo(new Vec3(site.x, site.y, site.z)) > 64) return false;
    await bodyNavigate(bot, new goals.GoalBlock(site.x, site.y, site.z),
        30000, 'return to temporary bunker').catch(() => {});
    if (bot.entity.position.distanceTo(new Vec3(site.x, site.y, site.z)) > 2.5) return false;
    const result = await sealCurrentPocket(bot);
    if (!result.sealed) return false;
    return true;
}

async function establishEmergencyBunker(bot, avoidBounds, { reuse = false } = {}) {
    restoreTemporaryShelter();
    if (isProtectedShelter(bot)) return true;
    if ((reuse || shelterState.site) && await enterKnownBunker(bot)) return true;

    // If already underground, never turn a failed shelter request into deeper
    // excavation. Use the existing cavity if it can be sealed; otherwise hold and
    // let a surface-recovery action deliberately climb out at a safe time.
    if (needsSurfaceRecovery(bot)) {
        const result = await sealCurrentPocket(bot);
        if (!result.sealed) return false;
        shelterState.site = { x: result.feet.x, y: result.feet.y, z: result.feet.z };
        shelterState.kind = 'existing_underground_cover';
        await setTemporaryShelter(shelterState.site, shelterState.kind);
        return true;
    }

    for (let attempt = 0; attempt < EMERGENCY_MAX_NEARBY_ANCHORS; attempt++) {
        const radius = attempt === 0 ? 8 : 32;
        const choice = findEmergencyShelterSite(bot, avoidBounds, radius);
        if (!choice) break;
        await recordPhysicalMilestone('shelter_site_selected', {
            verified: true,
            site: { x: choice.feet.x, y: choice.feet.y, z: choice.feet.z },
            dry: true,
            deepWaterRejected: true
        });
        if (bot.entity.position.distanceTo(choice.approach) > 1.25) {
            await bodyNavigate(bot,
                new goals.GoalBlock(choice.approach.x, choice.approach.y, choice.approach.z),
                30000, 'emergency bunker site').catch(() => {});
        }
        if (bot.entity.position.distanceTo(choice.approach) > 1.75) {
            rejectShelterSite(choice.approach);
            continue;
        }
        if (choice.clearSurface) {
            const surface = bot.blockAt(choice.clearSurface);
            if (surface && bot.canDigBlock(surface)) await bot.dig(surface).catch(() => {});
            await sleep(300);
        }
        if (await excavateEmergencyBunker(bot)) return true;
        rejectShelterSite(choice.approach);
        // A partial diagonal entry may have moved the body below ground. Never
        // reinterpret that new Y as another surface candidate and descend again.
        if (needsSurfaceRecovery(bot)) break;
    }

    // If digging is impossible but enough stable blocks are held, a cocoon is the
    // bounded fallback. It stays local; no blind night expedition is launched.
    const blockCount = bot.inventory.items().filter(i => isPlaceable(i.name)).reduce((n, i) => n + i.count, 0);
    if (blockCount >= 9) {
        const result = await sealCurrentPocket(bot);
        if (result.sealed) {
            shelterState.site = { x: result.feet.x, y: result.feet.y, z: result.feet.z };
            shelterState.kind = 'surface_cocoon';
            await setTemporaryShelter(shelterState.site, shelterState.kind);
            return true;
        }
        if (result.cap) {
            const cap = bot.blockAt(result.cap);
            if (cap && bot.canDigBlock(cap)) await bot.dig(cap).catch(() => {});
        }
    }
    return false;
}

// A compact human-style first-night workspace: widen the original hide into a
// cross-shaped room, descend by a three-step staircase, then open two side pockets
// at the landing. It produces useful material without the one-direction tunnel
// that previously ended at water and left no workspace behind.
// How far below its own entrance a bunker may ever reach.
//
// Each mine_tunnel call planned three fresh stairs from wherever the body stood — and
// after the previous call that is the bottom of the last staircase. So it descended
// every single time it was asked: 31 calls, Y77 -> Y38 in one day. Forty blocks under
// its own goals, it could not reach animals (it starved) and build_house refused
// because it could not surface. A bunker is night cover and a workshop; going deeper
// than this serves neither, and ore has its own actions.
export const MAX_BUNKER_DESCENT = 12;

// The depth floor for THIS bunker, measured from the bunker's own entrance.
//
// Measuring from the caller's current position instead is the whole bug: each pass
// begins at the bottom of the last staircase, so a "12 blocks down" budget re-baselines
// every call and never binds. That is how 31 calls reached Y38 from Y77.
export function bunkerDepthFloor(shelterSite, start) {
    const originY = Number.isFinite(shelterSite?.y) ? shelterSite.y : start?.y;
    return Number.isFinite(originY) ? originY - MAX_BUNKER_DESCENT : null;
}

export function bunkerExcavationPlan(start, direction = [1, 0], { floorY = null } = {}) {
    const [dx, dz] = direction;
    const [px, pz] = [-dz, dx];
    const room = [[1, 0], [-1, 0], [0, 1], [0, -1]].map(([rx, rz]) => ({
        feet: start.offset(rx, 0, rz),
        head: start.offset(rx, 1, rz)
    }));
    const stairs = [];
    for (let n = 1; n <= 3; n++) {
        const feet = start.offset(dx * n, -n, dz * n);
        if (Number.isFinite(floorY) && feet.y < floorY) break;
        stairs.push({ feet, head: feet.offset(0, 1, 0), floor: feet.offset(0, -1, 0) });
    }
    // With the staircase closed off there is no last step to stand on; the body's own
    // position is the landing, so the workshop pockets still have somewhere to go.
    const landing = stairs.at(-1)?.feet ?? start;
    const pockets = [-1, 1].map(side => ({
        feet: landing.offset(px * side, 0, pz * side),
        head: landing.offset(px * side, 1, pz * side)
    }));
    return { room, stairs, pockets, landing };
}

function safeBunkerPair(bot, feet, head) {
    for (const pos of [feet, head]) {
        const block = bot.blockAt(pos);
        if (!block) return false;
        if (isReplaceable(block)) continue;
        if (block.boundingBox !== 'block' || !bot.canDigBlock(block)
            || !canHarvestBlock(bot, block) || isGravityBlockName(block.name)
            || fluidNeighbour(bot, pos)) return false;
    }
    return true;
}

// `deps` carries the injected prospect hook. It is injected rather than imported
// because prospecting.js imports this file — importing it back would close a cycle.
async function excavateBunkerWorkspace(bot, deps = null) {
    const start = bot.entity.position.floored();
    // Opening the first side cell intentionally makes the old 1x1 seal test
    // false. Claim the still-underground workspace before digging so the next
    // mind cycle does not cancel useful work and try to rebuild the shelter.
    if (!shelterState.site) {
        shelterState.site = { x: start.x, y: start.y, z: start.z };
        shelterState.kind = 'underground_bunker';
        await setTemporaryShelter(shelterState.site, shelterState.kind);
    }
    let direction = null;
    for (const dir of STAIR_DIRECTIONS) {
        const firstFeet = start.offset(dir[0], -1, dir[1]);
        const firstHead = start.offset(dir[0], 0, dir[1]);
        const floor = bot.blockAt(firstFeet.offset(0, -1, 0));
        if (safeBunkerPair(bot, firstFeet, firstHead)
            && isFullShelterBlock(floor) && !fluidNeighbour(bot, floor.position)) {
            direction = dir;
            break;
        }
    }
    if (!direction) return { mined: 0, roomCells: 0, stairSteps: 0, pocketCells: 0 };

    // Measured from the bunker's OWN entrance, not from wherever this call happens to
    // begin — otherwise each pass re-baselines at the bottom of the last one and the
    // budget never binds, which is exactly how the 39-block staircase happened.
    const plan = bunkerExcavationPlan(start, direction,
        { floorY: bunkerDepthFloor(shelterState.site, start) });
    let mined = 0, roomCells = 0, stairSteps = 0, pocketCells = 0;
    motorState.climbing = true;
    try {
        for (const column of plan.room) {
            if (!safeBunkerPair(bot, column.feet, column.head)) continue;
            const h = await clearSafeBunkerCell(bot, column.head);
            const f = await clearSafeBunkerCell(bot, column.feet);
            if (h >= 0 && f >= 0) {
                mined += Math.max(0, h) + Math.max(0, f);
                roomCells++;
            }
        }
        for (const stair of plan.stairs) {
            const floor = bot.blockAt(stair.floor);
            if (!isFullShelterBlock(floor) || fluidNeighbour(bot, stair.floor)
                || !safeBunkerPair(bot, stair.feet, stair.head)) break;
            const h = await clearSafeBunkerCell(bot, stair.head);
            const f = await clearSafeBunkerCell(bot, stair.feet);
            if (h < 0 || f < 0) break;
            mined += h + f;
            await bodyNavigate(bot, new goals.GoalBlock(stair.feet.x, stair.feet.y, stair.feet.z),
                10000, 'bunker stair').catch(() => {});
            if (bot.entity.position.distanceTo(stair.feet) > 1.75) break;
            stairSteps++;
            // A tunnel runs for tens of seconds. Without a checkpoint here the agent
            // would not look at what it just exposed until the whole thing finished.
            await deps?.prospect?.(bot);
        }
        if (stairSteps === plan.stairs.length) {
            for (const column of plan.pockets) {
                if (!safeBunkerPair(bot, column.feet, column.head)) continue;
                const h = await clearSafeBunkerCell(bot, column.head);
                const f = await clearSafeBunkerCell(bot, column.feet);
                if (h >= 0 && f >= 0) {
                    mined += Math.max(0, h) + Math.max(0, f);
                    pocketCells++;
                }
            }
        }
    } finally {
        motorState.climbing = false;
    }
    await collectNearbyItems(bot, 14, 20);
    return { mined, roomCells, stairSteps, pocketCells };
}

// Quarrying: expose the stone that lies beneath every grassy surface.
//
// mine_stone (rightly) harvests only EXPOSED faces — the no-x-ray rule. But on open
// plains nothing is exposed, and the live agent burned 30 consecutive mine_stone
// attempts ("no safe visible collectable stone") while standing on top of infinite
// stone covered by three blocks of dirt. Every subsystem wanted cobble; none had the
// one move a human makes without thinking: dig a divot. Knowing stone lies beneath
// topsoil is inherited game knowledge, not perception — the prompt still reports
// only what is visible.
const QUARRY_RADIUS = 8;
// Ordinary overworld soil runs four to six blocks deep. The live cabin site measured
// five (dirt y=77..73, stone at y=72 — depth 6), and the old cap of 5 rejected it
// outright, so the agent had NO route to cobblestone and the cabin sat at 0/80. The
// two constants also disagreed: the covering column is always depth-1, so a topsoil
// cap of 3 silently held the real ceiling at 4 and made MAX_DEPTH=5 unreachable.
const QUARRY_MAX_DEPTH = 7;
const QUARRY_MAX_TOPSOIL = QUARRY_MAX_DEPTH - 1;
// Raising the depth is only safe because the opening is stepped. digBlockAndCollect
// navigates to its target, so the body physically enters what it digs — a 1x1 hole
// six deep is a trap, and starving at the bottom of its own shaft is a failure this
// agent has had before. Two blocks can be jumped out of; deeper is walked out of.
const QUARRY_JUMPABLE_DEPTH = 2;
const QUARRY_STEP_DIRECTIONS = [[1, 0], [-1, 0], [0, 1], [0, -1]];
// Hand-diggable, non-gravity cover only. Sand and gravel are deliberately absent:
// they fall into the divot — onto the digger.
const QUARRY_TOPSOIL = new Set(['grass_block', 'dirt', 'coarse_dirt', 'podzol',
    'rooted_dirt', 'mycelium', 'moss_block', 'snow']);
const QUARRY_STONE = [
    'stone', 'deepslate', 'cobblestone', 'cobbled_deepslate',
    'andesite', 'granite', 'diorite'
];

// Why a quarry declined, written where it can be read back: the agent's stdout goes
// to the supervisor console, and three separate stalls here were only ever settled by
// this file. Cheap, append-only, and it names the gate rather than the symptom.
function quarryDebug(line) {
    try {
        fs.appendFileSync('memory/.quarry-debug.log',
            `${new Date().toISOString()} ${line}\n`);
    } catch { /* diagnostics must never break the body */ }
}

// One cell of a planned quarry: either already open, or plain topsoil we may take.
// Any fluid, gravity block, or foreign solid vetoes it — the same rule the vertical
// divot always applied, now applied along a staircase instead of a single column.
// The navigation blacklist is deliberately absent here for the same reason it is
// absent from the candidate filter: it records "I could not WALK to this cell", and
// the quarry digs these cells rather than walking to them. Live, it vetoed stairs
// one step in ("stops at step 1: blacklisted 25,75,3").
function quarryCellUsable(bot, pos, protectedArea, home, why = null) {
    const veto = reason => { if (why) why.reason = reason; return false; };
    if (isProtectedConstructionCell(pos, protectedArea, home)) {
        return veto(`protected ${pos.x},${pos.y},${pos.z}`);
    }
    if (fluidNeighbour(bot, pos)) return veto(`fluid ${pos.x},${pos.y},${pos.z}`);
    const block = bot.blockAt(pos);
    if (!block || FLUID_RE.test(block.name)) return veto(`nullOrFluid ${pos.x},${pos.y},${pos.z}`);
    if (isReplaceable(block)) return true;
    if (QUARRY_TOPSOIL.has(block.name)) return true;
    return veto(`notTopsoil ${block.name} @${pos.x},${pos.y},${pos.z}`);
}

// Walk down to the stone layer on stairs. Returns true once a stone face is open.
//
// The stair DESCENDS UNTIL IT FINDS ROCK rather than betting on where rock will be.
// The previous version stepped depth-1 times on a blind bearing and demanded stone
// exactly under the landing cell; a real stone layer is not level, so with 23 valid
// candidates in range all four directions still landed on dirt and gravel and the
// agent reported "no reachable stone" beside its own unfinished house.
async function descendToBuriedStone(bot, feet, depth, protectedArea, home) {
    for (const dir of QUARRY_STEP_DIRECTIONS) {
        // Plan the whole cut before breaking anything: water floods a stair and sand
        // or gravel falls down it onto the digger, so either one vetoes this bearing
        // outright rather than leaving a half-dug trap behind.
        const plan = [];
        let hazard = null;
        let reached = null;
        for (let step = 1; step <= QUARRY_MAX_TOPSOIL && !reached && !hazard; step++) {
            const stand = new Vec3(feet.x + dir[0] * step, feet.y - step, feet.z + dir[1] * step);
            const head = stand.offset(0, 1, 0);
            for (const pos of [stand, head]) {
                const block = bot.blockAt(pos);
                if (fluidNeighbour(bot, pos) || FLUID_RE.test(block?.name ?? '')) hazard = 'fluid';
                else if (isGravityBlockName(block?.name ?? '')) hazard = 'gravity';
            }
            if (hazard) break;
            // The layer rising into the stair is the rock we came for, not a wall.
            // Treating it as a foreign solid made the descent report "found no rock"
            // at the exact moment it walked into rock.
            const standBlock = bot.blockAt(stand);
            if (standBlock && QUARRY_STONE.includes(standBlock.name)) {
                // Open the cell directly above it so a face is left exposed to mine.
                if (quarryCellUsable(bot, head, protectedArea, home)) plan.push(head);
                reached = standBlock;
                break;
            }
            const why = { reason: null };
            if (!quarryCellUsable(bot, stand, protectedArea, home, why)
                || !quarryCellUsable(bot, head, protectedArea, home, why)) {
                quarryDebug(`  dir ${dir} stops at step ${step}: ${why.reason}`);
                break;
            }
            plan.push(stand, head);
            const floor = bot.blockAt(stand.offset(0, -1, 0));
            if (floor && QUARRY_STONE.includes(floor.name)) reached = floor;
        }
        if (hazard) {
            quarryDebug(`  dir ${dir} vetoed: ${hazard} in the stair`);
            continue;
        }
        if (!reached) {
            quarryDebug(`  dir ${dir} found no rock within ${QUARRY_MAX_TOPSOIL} steps (depth hint ${depth})`);
            continue;   // digging without reaching rock is just a hole
        }
        // Top-down, so nothing is ever left hanging over the digger's head.
        let opened = true;
        for (const pos of [...plan].sort((a, b) => b.y - a.y)) {
            if (isReplaceable(bot.blockAt(pos))) continue;
            if (!await digBlockAndCollect(bot, pos)) { opened = false; break; }
        }
        if (opened && isExposedBlock(bot, bot.blockAt(reached.position))) {
            console.log(`⛏️ Stepped down ${plan.length / 2} stair(s) — stone exposed at y=${reached.position.y}.`);
            return true;
        }
    }
    return false;
}

export async function uncoverBuriedStone(bot, protectedArea, home) {
    // Only quarry from open ground: underground, exposed faces are everywhere and
    // this move is never needed.
    if (!isDrySurfacePosition(bot)) {
        quarryDebug(`SKIP not dry surface (${classifyPosition(bot)})`);
        return false;
    }
    const feet = bot.entity.position.floored();
    const raw = bot.findBlocks?.({
        matching: b => b && QUARRY_STONE.includes(b.name),
        maxDistance: QUARRY_RADIUS,
        count: 32
    }) ?? [];
    quarryDebug(`feet ${feet.x},${feet.y},${feet.z} | findBlocks returned ${raw.length}`);
    const buried = raw
        // Deliberately NOT filtered by the navigation blacklist. That blacklist records
        // "I could not WALK to this block"; the quarry never walks to it — it digs down
        // from the surface and makes the route. Consulting it starved this function
        // completely: stone exposed to sealed pockets timed out the pathfinder, each
        // timeout blacklisted a position, and within three attempts the agent reported
        // "no reachable stone" while standing on three blocks of dirt over solid rock,
        // three cobblestone short of the furnace its own finished cabin was waiting on.
        .filter(pos => {
            const depth = feet.y - pos.y;
            return depth >= 1 && depth <= QUARRY_MAX_DEPTH
                && !isProtectedConstructionCell(pos, protectedArea, home);
        })
        .sort((a, b) => feet.distanceTo(a) - feet.distanceTo(b));
    quarryDebug(`  after depth<=${QUARRY_MAX_DEPTH} + protection filter: ${buried.length}`
        + (raw.length && !buried.length
            ? ` | sample raw: ${raw.slice(0, 4).map(p => `${p.x},${p.y},${p.z}(d${feet.y - p.y})`).join(' ')}`
            : ''));
    if (!buried.length) return false;

    // The shallowest candidate says how far down the layer really is; tunnelling to a
    // deeper one when a nearer face sits a block under foot only makes a bigger hole.
    const depth = Math.min(...buried.map(pos => feet.y - pos.y));
    if (depth > QUARRY_JUMPABLE_DEPTH) {
        return descendToBuriedStone(bot, feet, depth, protectedArea, home);
    }

    // Shallow enough to step back out of unaided: take the divot straight down.
    for (const pos of buried) {
        const stone = bot.blockAt(pos);
        if (!stone || fluidNeighbour(bot, pos)) continue;
        // The covering column must be plain topsoil the whole way down: any fluid,
        // gravity block, or foreign solid vetoes the column outright.
        const covering = [];
        let clean = true;
        for (let y = pos.y + 1; y < feet.y; y++) {
            const cover = bot.blockAt(new Vec3(pos.x, y, pos.z));
            if (!cover) { clean = false; break; }
            if (FLUID_RE.test(cover.name)) { clean = false; break; }
            if (cover.boundingBox === 'empty') continue;
            if (!QUARRY_TOPSOIL.has(cover.name) || fluidNeighbour(bot, cover.position)) {
                clean = false;
                break;
            }
            covering.push(cover);
        }
        if (!clean || covering.length > QUARRY_MAX_TOPSOIL) continue;
        // Top-down, so nothing is ever left hanging over the digger's head.
        covering.sort((a, b) => b.position.y - a.position.y);
        let opened = true;
        for (const cover of covering) {
            if (!await digBlockAndCollect(bot, cover.position)) { opened = false; break; }
        }
        if (opened && isExposedBlock(bot, bot.blockAt(pos))) {
            console.log(`⛏️ Quarried through ${covering.length} topsoil block(s) — stone exposed.`);
            return true;
        }
    }
    return false;
}

// Free exactly enough room to keep working, and no more. Drops whole piles of listed
// oddments only — the policy protects tools, weapons, armour, food, fuel, fixtures and
// building stock, so this cannot cost the body anything it needs.
export const SHED_TARGET_SLOTS = 4;

async function shedWorthlessItems(bot, targetSlots = SHED_TARGET_SLOTS) {
    const dropped = [];
    for (const item of shedOrder(bot.inventory.items())) {
        if (dropped.length >= targetSlots) break;
        try {
            await bot.toss(item.type, null, item.count);
            dropped.push(item.name);
            console.log(`🎒 Inventory full — dropped ${item.count}x ${item.name} to keep working.`);
        } catch { /* one stubborn stack must not stop the rest */ }
    }
    return dropped;
}

// --- THE EXECUTOR ---

export async function executeAction(bot, action, args, deps, existingRun = null) {
    const previousBodyAction = activeBodyAction;
    const actionRun = existingRun ?? beginActionRun(action);
    const step = beginActionStep(actionRun, action);
    if (!bot.entity) {
        return failPrecondition(actionRun, step, `${action}: the bot is not spawned in the world.`);
    }
    // Executor mirror for creative/skill actions. Exploration is gated at model
    // selection instead: deterministic surface/food recovery also uses explore.
    if (typeof bot.inventory?.items === 'function' && action !== 'explore') {
        const control = getSurvivalControlState();
        const survivalPhase = survivalPhaseState({
            insideShelter: isProtectedShelter(bot),
            foodReserve: edibleCount(bot),
            health: bot.health,
            hunger: bot.food,
            activeRecovery: !!control.recoveryMode,
            unsafeNight: isHostileTime(bot) && !isProtectedShelter(bot)
        });
        const survivalPermission = survivalActionAllowed(action, survivalPhase, args,
            siteEstablishmentPhase());
        if (!survivalPermission.allowed) {
            return failPrecondition(actionRun, step,
                `${action}: unavailable while ${survivalPermission.reason}`);
        }
        // A sealed body cannot travel. Opening its own enclosure used to be possible
        // only during surface recovery, so a bunker on level ground was a trap: every
        // travel action failed in milliseconds and blamed the terrain.
        //
        // Scoped to a body that does NOT need surface recovery. A buried or
        // underground body is goToSurface's business — it retraces, carves and climbs
        // out — and intercepting it here would replace digging with a refusal.
        if (TRAVEL_ACTIONS.includes(action) && !needsSurfaceRecovery(bot) && isSealedIn(bot)) {
            const enclosure = travelEnclosureBlock({
                sealed: true, exit: assessShelterExit(bot)
            });
            if (enclosure.blocked) {
                return failPrecondition(actionRun, step,
                    `${action}: sealed inside cover and opening it is unsafe (${enclosure.reason}).`,
                    { sealedIn: true, exitBlocked: enclosure.reason });
            }
            if (enclosure.open) {
                console.log(`🧱 Opening the enclosure so ${action} can leave.`);
                await openShelterDoorway(bot);
            }
        }
        if (action === 'build_house') {
            const required = Math.min(CONSTRUCTION_BATCH_BLOCKS,
                siteState().blueprint
                    ? Math.max(0, siteState().total - siteState().placed)
                    : CONSTRUCTION_BATCH_BLOCKS);
            const readiness = survivalReadiness({
                foodReserve: edibleCount(bot), hunger: bot.food, health: bot.health,
                insideShelter: isProtectedShelter(bot),
                safeDaylight: !isHostileTime(bot) && !nearestHostile(bot, 10),
                constructionBlocks: buildableStock(bot.inventory.items()),
                requiredConstructionBlocks: required
            });
            if (!readiness.canBuildHouse) {
                return failPrecondition(actionRun, step,
                    `build_house: survival readiness blocked (${readiness.buildHouseBlockedBy.join(', ')}).`,
                    { readiness });
            }
        }
    }
    activeBodyAction = action;
    try {
        switch (action) {
            case 'gather_wood': {
                pruneBlacklist();
                if (needsSurfaceRecovery(bot)) {
                    console.log('🌲 Wood is a surface resource — climbing to dry ground before searching.');
                    if (!await goToSurface(bot)) {
                        return noProgressActionStep(actionRun, step,
                            'gather_wood: still underground after a deliberate upward escape attempt; do not mine deeper or search horizontally for trees.',
                            { surfaceRecoveryAttempted: true, surfaceReached: false });
                    }
                }
                const protectedArea = await activeConstructionArea();
                const home = getHome();
                const axe = invItem(bot, i => i.name.endsWith('_axe'));
                if (axe) await bot.equip(axe, 'hand').catch(() => {});
                for (let n = 0; n < 3; n++) {
                    // Reachability, not line of sight: a trunk inside its own canopy
                    // is approachable wood, and treating it as invisible is what
                    // produced "No reachable trees within 48 blocks" beside a forest.
                    const candidates = findResourceTargets(bot, 'log', {
                        matching: b => b && b.name.endsWith('_log'),
                        maxDistance: 48, count: 48
                    });
                    const usable = candidates.filter(b => b
                        && !isBlacklisted(b.position)
                        && !isProtectedConstructionCell(b.position, protectedArea, home));
                    const log = usable[0];
                    if (!log) {
                        if (n === 0) {
                            const plan = resourceSearchPlan({
                                reachable: usable,
                                remembered: resourceMemory.recall('log', bot.entity.position)
                            });
                            if (plan.mode === 'travel') {
                                console.log(`🌲 No trees in reach — heading back to the stand I saw ${Math.round(plan.ageMs / 1000)}s ago at X:${plan.target.x} Z:${plan.target.z}.`);
                                return executeAction(bot, 'explore', plan.target, deps, actionRun);
                            }
                            console.log('🌲 No trees in reach and none remembered — exploring for new ground.');
                            return executeAction(bot, 'explore', {}, deps, actionRun);
                        }
                        break;
                    }
                    // Walked to it and it was not really harvestable — the sighting was
                    // wrong, so drop it rather than recalling it again next cycle.
                    if (!await digBlockAndCollect(bot, log.position)) {
                        resourceMemory.forget('log', log.position);
                    }
                }
                break;
            }
            case 'mine_stone': {
                pruneBlacklist();
                const protectedArea = await activeConstructionArea();
                const home = getHome();
                const pick = invItem(bot, i => i.name.endsWith('_pickaxe'));
                if (!pick) {
                    console.log('⛏️ No pickaxe yet — crafting tools instead.');
                    return executeAction(bot, 'craft_tools', {}, deps, actionRun);
                }
                await bot.equip(pick, 'hand').catch(() => {});
                let mined = 0;
                for (let n = 0; n < 4; n++) {
                    const candidates = findResourceTargets(bot, 'stone', {
                        matching: b => b && QUARRY_STONE.includes(b.name),
                        maxDistance: 32, count: 48
                    });
                    const stone = candidates.find(b => b
                        && !isBlacklisted(b.position)
                        && !isProtectedConstructionCell(b.position, protectedArea, home));
                    if (!stone) {
                        // On open ground, stone that is not visible is usually just
                        // covered. Quarry a divot through the topsoil and rescan —
                        // the newly exposed face becomes an ordinary candidate.
                        if (await uncoverBuriedStone(bot, protectedArea, home)) continue;
                        console.log('⛏️ No reachable stone within 32 blocks.');
                        break;
                    }
                    if (await digBlockAndCollect(bot, stone.position)) mined++;
                    else resourceMemory.forget('stone', stone.position);
                }
                if (mined === 0) {
                    return noProgressActionStep(actionRun, step,
                        'mine_stone: no safe visible collectable stone is available from the current position; this is local evidence, not proof the whole region is poor.',
                        { blocksBroken: 0 });
                }
                return completeActionStep(actionRun, step, { blocksBroken: mined });
            }
            case 'mine_iron': {
                pruneBlacklist();
                const pick = invItem(bot, i => i.name === 'stone_pickaxe' || i.name === 'iron_pickaxe');
                if (!pick) {
                    console.log('⛏️ Iron needs a stone pickaxe — crafting tools instead.');
                    return executeAction(bot, 'craft_tools', {}, deps, actionRun);
                }
                await bot.equip(pick, 'hand').catch(() => {});
                let found = 0;
                for (let n = 0; n < 3; n++) {
                    // isExposedBlock keeps this honest: ore sealed inside untouched
                    // rock has six solid faces and is never offered as a target, so
                    // dropping the raycast grants no x-ray vision.
                    const candidates = findResourceTargets(bot, 'ore', {
                        matching: b => b && (b.name === 'iron_ore' || b.name === 'deepslate_iron_ore' || b.name === 'coal_ore'),
                        maxDistance: 40, count: 10
                    });
                    const ore = preferUnmarkedTarget(candidates, isBlacklisted);
                    if (!ore) break;
                    found++;
                    if (!await digBlockAndCollect(bot, ore.position)) {
                        resourceMemory.forget('ore', ore.position);
                    }
                }
                if (!found) {
                    console.log('⛏️ No reachable iron/coal within 40 blocks — mining stone instead.');
                    return executeAction(bot, 'mine_stone', {}, deps, actionRun);
                }
                break;
            }
            case 'mine_tunnel': {
                const pick = invItem(bot, i => i.name.endsWith('_pickaxe'));
                if (!pick) {
                    console.log('⛏️ The bunker workshop needs a pickaxe — preparing tools before excavation.');
                    return executeAction(bot, 'craft_tools', {}, deps, actionRun);
                }
                await bot.equip(pick, 'hand').catch(() => {});
                const work = await excavateBunkerWorkspace(bot, deps);
                console.log(`⛏️ Bunker excavation: broke ${work.mined} blocks, opened ${work.roomCells} room columns, descended ${work.stairSteps} steps, and opened ${work.pocketCells} mining pockets.`);
                if (work.mined === 0) {
                    return noProgressActionStep(actionRun, step,
                        'mine_tunnel: no fluid-safe room or descending stair cells can be excavated from this bunker position.',
                        work);
                }
                // A first-night bunker is useful infrastructure, not a waiting box.
                // Seat carried workstations in the newly hollowed room when space
                // exists; they remain recoverable parts of this outpost.
                if (invItem(bot, i => i.name === 'crafting_table')) await placeBlockNearby(bot, 'crafting_table');
                if (invItem(bot, i => i.name === 'furnace')) await placeBlockNearby(bot, 'furnace');
                return completeActionStep(actionRun, step, work);
            }
            case 'craft_tools': {
                const result = await craftTools(bot, deps, actionRun);
                if (isActionResult(result)) return result;
                if (!result) {
                    return failPrecondition(actionRun, step,
                        'craft_tools: nothing is currently craftable; more wood, cobblestone, or iron is needed.');
                }
                break;
            }
            case 'smelt_iron': {
                const smelted = await smeltIron(bot);
                if (!smelted) {
                    return failPrecondition(actionRun, step,
                        'smelt_iron: raw iron, fuel, and a usable furnace are required.');
                }
                break;
            }
            case 'process_materials': {
                const processed = await processMaterials(bot);
                if (!processed) {
                    return failPrecondition(actionRun, step,
                        'process_materials: needs a furnace, fuel, and cookable food, sand, cobblestone, or cobbled deepslate.');
                }
                return completeActionStep(actionRun, step, { materialProcessed: true });
            }
            case 'place_torches': {
                const lit = await placeTorches(bot);
                if (!lit.placed) {
                    return noProgressActionStep(actionRun, step,
                        `place_torches: ${lit.reason}.`, lit);
                }
                return completeActionStep(actionRun, step, lit);
            }
            case 'fortify_camp': {
                const fortified = await fortifyCamp(bot);
                if (!fortified) {
                    return failPrecondition(actionRun, step,
                        'fortify_camp: no wall blocks were placed; gather at least 8 blocks and use open ground.');
                }
                break;
            }
            case 'build_house': {
                const result = await buildHouse(bot, deps, actionRun, step);
                if (isActionResult(result)) return result;
                if (!result) {
                    return failPrecondition(actionRun, step,
                        'build_house: construction placed no blocks at the selected site.');
                }
                return completeActionStep(actionRun, step, result);
            }
            case 'deposit_items': {
                const deposited = await depositItems(bot);
                if (deposited) break;
                // No chest here. A full bag stops mining, foraging, hunting and
                // prospecting all at once while every one of them still reports
                // success, so "there is nowhere to put things" cannot be the end of
                // the matter. Shed only listed oddments — a sapling, some seeds, a
                // little gravel — never a tool, weapon, food, fuel or building stock.
                if (inventoryFull(bot.inventory.items())) {
                    const dropped = await shedWorthlessItems(bot);
                    if (dropped.length) {
                        return completeActionStep(actionRun, step, {
                            inventoryDropped: dropped.length, shed: dropped, bankedToChest: false
                        });
                    }
                    return noProgressActionStep(actionRun, step,
                        'deposit_items: the inventory is full and nothing carried is safe to drop; '
                        + 'a chest is needed to go any further.',
                        { inventoryFull: true });
                }
                return failPrecondition(actionRun, step,
                    'deposit_items: no nearby chest accepted any surplus items.');
            }
            case 'return_home': {
                const home = getHome();
                if (!home) {
                    console.log('🏠 No home established yet.');
                    return failPrecondition(actionRun, step,
                        'return_home: no verified home has been established.');
                }
                if (isPhysicallyInsideHome(bot) && await closeHomeDoor(bot)) {
                    await repairHomeInteriorObstructions(bot).catch(() => 0);
                    const homeVerification = await inspectHomeMaintenance(bot).catch(() => ({
                        observable: false,
                        needed: false,
                        fixtures: []
                    }));
                    if (!homeVerification.observable) {
                        return noProgressActionStep(actionRun, step,
                            'return_home: inside the room, but physical fixture verification did not complete.',
                            { atHome: true, insideHome: true, doorClosed: true, homeVerification });
                    }
                    console.log('🏠 Inside home with the door closed.');
                    await recordPhysicalMilestone('cabin_entered_at_night', {
                        // Physical cabin entry is valid evidence in the peaceful/day
                        // trial too; retain hostileTime as context rather than making
                        // persistence depend on a night that this test intentionally
                        // never enters.
                        verified: true,
                        hostileTime: isHostileTime(bot),
                        home,
                        doorClosed: true
                    });
                    return completeActionStep(actionRun, step, {
                        atHome: true, insideHome: true, doorClosed: true, homeVerification
                    });
                }
                const entry = await plannedHomeEntry(bot, home);
                if (!entry.entered) {
                    return noProgressActionStep(actionRun, step,
                        `return_home: ${entry.reason}.`,
                        {
                            atHome: false,
                            insideHome: !!entry.inside,
                            doorClosed: !!entry.doorClosed
                        });
                }
                await repairHomeInteriorObstructions(bot).catch(() => 0);
                console.log('🏠 Entered the protected home interior and closed the door.');
                await recordPhysicalMilestone('cabin_entered_at_night', {
                    verified: true,
                    hostileTime: isHostileTime(bot),
                    home,
                    doorClosed: true
                });
                const homeVerification = await inspectHomeMaintenance(bot).catch(() => ({
                    observable: false,
                    needed: false,
                    fixtures: []
                }));
                if (!homeVerification.observable) {
                    return noProgressActionStep(actionRun, step,
                        'return_home: entered the room but physical fixture verification did not complete.',
                        { atHome: true, insideHome: true, doorClosed: true, homeVerification });
                }
                return completeActionStep(actionRun, step, {
                    atHome: true, insideHome: true, doorClosed: true,
                    homeVerification
                });
            }
            case 'upgrade_home': {
                // Finishing the job. A dirt house was a legitimate first night; this is
                // what turns it into a house. The agent CHOOSES this — the spine may
                // report the gap, it never forces the work.
                const opened = await openHomeUpgrade(bot, args);
                if (!opened.ok) return failPrecondition(actionRun, step, opened.reason);
                const choices = Object.entries(opened.materials ?? {})
                    .map(([role, material]) => `${role}=${material}`).join(', ');
                console.log(`🏠 Upgrading my home (${choices || opened.material}) — same structure, each cell replaced safely.`);
                return executeAction(bot, 'build_house', {}, deps, actionRun);
            }
            case 'adopt_home': {
                // FREE WILL, MADE CONCRETE. This is the only code path in the entire
                // agent that turns a player's offer into a home, and it runs solely
                // because the agent chose the action. Verification — having stood
                // there and seen the place is real — is a PRECONDITION, never a
                // trigger. An offer stays evidence until LORE decides otherwise, and
                // it remains free to keep its own base, treat the house as a
                // waypoint, or walk away entirely.
                const offer = verifiedHomeOffer();
                if (!offer) {
                    return failPrecondition(actionRun, step,
                        'adopt_home: no verified offered home exists — an offer must be accepted and then visited before it can be adopted.');
                }
                await bodyNavigate(bot, new goals.GoalNear(offer.x, offer.y, offer.z, 2),
                    30000, 'adopt home').catch(() => {});
                if (bot.entity.position.distanceTo(new Vec3(offer.x, offer.y, offer.z)) > 4) {
                    return noProgressActionStep(actionRun, step,
                        'adopt_home: could not reach the offered home on this attempt.',
                        { adopted: false });
                }
                await setHome({ x: offer.x, y: offer.y, z: offer.z });
                setCommitmentStatus(offer.username, offer.index, 'adopted');
                console.log(`🏡 Adopted ${offer.username}'s offered home at (${offer.x}, ${offer.y}, ${offer.z}) — my choice, their kindness.`);
                return completeActionStep(actionRun, step, { adopted: offer });
            }
            case 'secure_home': {
                if (!getHome()) {
                    return failPrecondition(actionRun, step,
                        'secure_home: no verified home exists yet.');
                }
                if (homeEntranceSecure(bot)) {
                    return failPrecondition(actionRun, step,
                        'secure_home: the verified cabin entrance is already secured.',
                        { homeSecured: true, alreadySecure: true });
                }
                const secured = await secureEstablishedHome(bot);
                if (!secured) {
                    return noProgressActionStep(actionRun, step,
                        'secure_home: the entrance still lacks a wooden door; gather six planks or two logs.',
                        { homeSecured: false });
                }
                return completeActionStep(actionRun, step, { homeSecured: true });
            }
            case 'maintain_home': {
                if (!getHome()) {
                    return failPrecondition(actionRun, step,
                        'maintain_home: no verified home exists yet.');
                }
                if (nearestHostile(bot, 10)) {
                    return failPrecondition(actionRun, step,
                        'maintain_home: nearby hostiles make landscaping unsafe right now.');
                }
                // Maintenance inspects and edits the apron/interior. Running it from
                // the exterior made a failed return look like a completed home pass,
                // then sent the body into a crater beside the cabin. Establish physical
                // room occupancy before touching the grounds.
                if (!isPhysicallyInsideHome(bot)) {
                    const entry = await plannedHomeEntry(bot, getHome()).catch(err => ({
                        entered: false,
                        reason: err?.message ?? 'home entry failed'
                    }));
                    if (!entry.entered) {
                        return noProgressActionStep(actionRun, step,
                            `maintain_home: cannot inspect or repair the home from outside (${entry.reason}).`,
                            { insideHome: false, entry });
                    }
                }
                const maintained = await maintainEstablishedHome(bot);
                const progress = maintained.structureRepaired > 0
                    || maintained.vegetationCleared > 0 || maintained.groundFilled > 0;
                if (!maintained.observable) {
                    return noProgressActionStep(actionRun, step,
                        'maintain_home: the completed home blueprint is not observable from here.',
                        maintained);
                }
                if (!progress && maintained.needed) {
                    return noProgressActionStep(actionRun, step,
                        maintained.groundHolesRemaining > 0 && !homeDirtItem(bot)
                            ? 'maintain_home: blast holes remain around the house, but no dirt is available to refill them.'
                            : 'maintain_home: visible home cleanup could not be reached safely this pass.',
                        maintained);
                }
                console.log(`ðŸ§¹ Home maintenance: cleared ${maintained.vegetationCleared} plants and filled ${maintained.groundFilled} blast-hole blocks.`);
                return completeActionStep(actionRun, step, {
                    homeMaintained: !maintained.needed,
                    ...maintained
                });
            }
            case 'recover_items': {
                if (!getLastDeath()) {
                    return failPrecondition(actionRun, step,
                        'recover_items: there is no recorded death location to visit.');
                }
                if (isHostileTime(bot) && !invItem(bot, i => i.name.endsWith('_sword'))) {
                    return failPrecondition(actionRun, step,
                        'recover_items: an unarmed corpse run at night is unsafe; wait for daylight or obtain a sword.');
                }
                await recoverItems(bot);
                break;
            }
            case 'collect_items': {
                if (nearestHostile(bot, 10)) {
                    return failPrecondition(actionRun, step,
                        'collect_items: nearby hostiles make a loot sweep unsafe right now.');
                }
                const sweep = await collectNearbyItems(bot, 20, 16);
                if (sweep.seen === 0) {
                    return failPrecondition(actionRun, step,
                        'collect_items: no dropped item entities are currently within 20 blocks.');
                }
                console.log(`🎒 Loot sweep: collected ${sweep.gained} items; ${sweep.remaining} visible stacks remain.`);
                await eatForRecovery(bot);
                return completeActionStep(actionRun, step, sweep);
            }
            case 'sleep_in_bed': {
                let bed = null;
                if (isNight(bot)) {
                    const home = getHome();
                    if (home) {
                        try {
                            bed = bot.findBlock({
                                point: home,
                                matching: block => block?.name?.endsWith('_bed'),
                                maxDistance: 8
                            });
                        } catch { /* an unloaded home bed is not usable now */ }
                    } else {
                        bed = await findReusableInfrastructure(bot, 'bed', {
                            safe: !nearestHostile(bot, 12), daylight: true,
                            scarce: true, maxDistance: 64, timeoutMs: 30000
                        });
                    }
                }
                const carried = invItem(bot, i => i.name.endsWith('_bed'));
                const plan = sleepPlan({ bedNearby: !!bed, bedCarried: !!carried, night: isNight(bot) });

                if (plan === 'refuse') {
                    const reason = !isNight(bot)
                        ? 'sleep_in_bed: it is daytime — you can only sleep at night. Do day work now.'
                        : 'sleep_in_bed: no bed placed nearby and none carried. Craft one first '
                          + '(3 white wool from sheep + 3 planks, via craft_tools).';
                    return failPrecondition(actionRun, step, reason);
                }
                if (getHome()) {
                    const home = getHome();
                    if (!isPhysicallyInsideHome(bot)) {
                        await bodyNavigate(bot, new goals.GoalNear(home.x, home.y, home.z, 1),
                            60000, 'enter home before sleeping');
                    }
                    if (!isPhysicallyInsideHome(bot) || !await closeHomeDoor(bot)) {
                        return noProgressActionStep(actionRun, step,
                            'sleep_in_bed: could not enter and secure the home before sleeping.',
                            { slept: false, doorClosed: false });
                    }
                }
                if (plan === 'place') {
                    // The bed was in the backpack the whole time.
                    if (getHome()) {
                        const home = getHome();
                        if (!isPhysicallyInsideHome(bot)) {
                            await bodyNavigate(bot, new goals.GoalNear(home.x, home.y, home.z, 1),
                                60000, 'bring bed inside home');
                        }
                        if (!isPhysicallyInsideHome(bot) || !await closeHomeDoor(bot)) {
                            return noProgressActionStep(actionRun, step,
                                'sleep_in_bed: carrying a bed, but could not enter and secure the home before placing it.',
                                { slept: false, bedPlaced: false, doorClosed: false });
                        }
                    }
                    console.log('🛏️ Carrying a bed but none placed — putting it down here.');
                    const placed = await placeBlockNearby(bot, carried.name);
                    if (!placed) throw new Error('sleep_in_bed: could not find flat ground to place the bed — move somewhere open.');
                    bed = visibleBlockCandidates(bot, {
                        matching: block => block?.name?.endsWith('_bed'), maxDistance: 8, count: 1
                    })[0] ?? null;
                    if (!bed) throw new Error('sleep_in_bed: placed a bed but cannot find it again.');
                }
                await bodyNavigate(bot,
                    new goals.GoalGetToBlock(bed.position.x, bed.position.y, bed.position.z),
                    30000, 'goto bed');
                try {
                    await bot.sleep(bot.blockAt(bed.position));
                    console.log('🛏️ Asleep — night will pass and this bed is now my respawn point.');
                    await logBreakthrough('first-sleep',
                        `## 🏆 Breakthrough: slept in a bed\nSlept safely through the night at X:${bed.position.x} Y:${bed.position.y} Z:${bed.position.z}. My respawn point is now here — death no longer sends me back to world spawn.`);
                } catch (err) {
                    console.log(`🛏️ Could not sleep: ${err.message}`);
                }
                break;
            }
            case 'build_shelter': {
                // Already in finished cover: there is nothing to build. This used to
                // fall through and report ordinary COMPLETED success in ~1ms, and since
                // build_shelter is REPEATABLE and its success rule ("sealed") was true,
                // the body re-ran it about three times a second indefinitely — 41 of 43
                // runs in one live ledger. Worse, each one was recorded as a habit
                // SUCCESS, inflating the very action that already outnumbered
                // build_house 138 to 1.
                // Guard and success rule must ask the same question: while they
                // disagreed, a nearby mob made this "succeed" 32x placing nothing.
                const standingSafe = isProtectedShelter(bot);
                const enclosureDone = shelterEnclosureComplete(shelterState.lastVerification ?? {});
                // A door held open on purpose is not a gap to repair (see shelterState).
                const travelDoorOpen = shelterState.doorwayOpenedForTravel === true
                    && assessShelterExit(bot).safe === true;
                if (standingSafe || travelDoorOpen || enclosureDone) {
                    return failPrecondition(actionRun, step,
                        travelDoorOpen && !standingSafe
                            ? 'build_shelter: I opened this doorway to leave; it closes when the light goes.'
                            : 'build_shelter: the enclosure here is already complete; remain sheltered instead of rebuilding it.', {
                        sealed: true,
                        alreadySatisfied: true,
                        travelDoorOpen,
                        threatClear: standingSafe,
                        verification: shelterState.lastVerification,
                        shelterKind: shelterState.kind,
                        site: shelterState.site
                    });
                }
                // The permanent cabin owns its whole shell and interior envelope.
                // When its doorway is open, generic emergency cover must not write
                // blocks through the cabin; return home and repair it instead.
                const permanentHome = getHome();
                const nearPermanentHome = permanentHome && bot.entity?.position
                    && bot.entity.position.distanceTo(new Vec3(
                        permanentHome.x, permanentHome.y, permanentHome.z
                    )) <= 8
                    && completionNear(permanentHome);
                if (nearPermanentHome) {
                    return failPrecondition(actionRun, step,
                        'build_shelter: permanent home is nearby; refusing to build emergency cover inside its protected envelope. Return home and verify the doorway.',
                        { protectedHome: true, home: permanentHome });
                }
                const shelterBlocksBefore = bot.inventory.items()
                    .filter(item => isPlaceable(item.name))
                    .reduce((sum, item) => sum + item.count, 0);
                shelterState.lastAttempt = null;
                const activeArea = await activeConstructionArea();
                if (activeArea && insideConstructionFootprint(bot.entity.position, activeArea.bounds, 1)) {
                    await carveOutOfBuriedBuildSite(bot, activeArea.anchor, activeArea.cells);
                }
                interruptNavigation(bot, {
                    requester: 'body:build_shelter', priority: NAV_PRIORITY.BODY,
                    onlyOwner: 'body:build_shelter', reason: 'begin excavation'
                });
                const secured = await establishEmergencyBunker(
                    bot,
                    activeArea?.bounds ?? null,
                    { reuse: args?.reuse === true }
                );
                if (secured) {
                    const verification = inspectEmergencyShelter(bot);
                    if (!shelterEnclosureComplete(verification)) {
                        const shelterBlocksAfter = bot.inventory.items()
                            .filter(item => isPlaceable(item.name))
                            .reduce((sum, item) => sum + item.count, 0);
                        return noProgressActionStep(actionRun, step,
                            `build_shelter: construction ended without a verified enclosure (${verification.missing.join(', ')}).`,
                            {
                                sealed: false,
                                failedVerification: true,
                                blocksConsumed: Math.max(0, shelterBlocksBefore - shelterBlocksAfter),
                                shelterVerification: verification
                            });
                    }
                    shelterState.failures = 0;
                    // Freshly sealed: whatever door was held open for travel is shut.
                    shelterState.doorwayOpenedForTravel = false;
                    const p = bot.entity.position;
                    // build_shelter is REPEATABLE, so re-entering cover it already
                    // holds re-announces it — 70 identical lines in one live night,
                    // which buries everything else in the log. Say it once per site.
                    const siteKey = shelterState.site
                        ? `${shelterState.site.x},${shelterState.site.y},${shelterState.site.z}`
                        : `${Math.round(p.x)},${Math.round(p.y)},${Math.round(p.z)}`;
                    if (shelterState.announced !== siteKey) {
                        shelterState.announced = siteKey;
                        console.log(`🧱 Emergency ${shelterState.kind ?? 'bunker'} secured — this is now a reusable night workspace.`);
                    }
                    await logBreakthrough('first-surface-cocoon-world',
                        `## 🏆 Breakthrough: first shelter\nSealed myself into a shelter at X:${Math.round(p.x)} Y:${Math.round(p.y)} Z:${Math.round(p.z)}. Sealed shelters make me untouchable by mobs overnight.`, {
                            key: breakthroughKey('first_surface_cocoon', 'world')
                        });
                    await recordPhysicalMilestone('shelter_floor_verified', {
                        verified: verification.floorVerified, site: verification.feet
                    });
                    await recordPhysicalMilestone('shelter_walls_verified', {
                        verified: verification.wallsVerified, site: verification.feet
                    });
                    await recordPhysicalMilestone('shelter_roof_verified', {
                        verified: verification.roofVerified, site: verification.feet
                    });
                    await recordPhysicalMilestone('shelter_entrance_secured', {
                        verified: verification.entranceSecured, site: verification.feet
                    });
                    await recordPhysicalMilestone('shelter_fully_enclosed', {
                        verified: verification.valid, site: verification.feet,
                        invariants: verification
                    });
                    recordKnownShelter(verification.feet, verification);
                    return completeActionStep(actionRun, step, {
                        sealed: true,
                        shelterVerification: verification,
                        shelterKind: shelterState.kind,
                        site: shelterState.site
                    });
                }
                // Exponential bounded backoff prevents the 128-attempt/264-second
                // retry storm while the brainstem remains free to evade a threat.
                shelterState.failures = (shelterState.failures ?? 0) + 1;
                const retryDelayMs = shelterFailureDelay(shelterState.failures);
                const failedAt = bot.entity.position.floored();
                rejectShelterSite(failedAt);
                const verification = inspectEmergencyShelter(bot);
                const shelterBlocksAfter = bot.inventory.items()
                    .filter(item => isPlaceable(item.name))
                    .reduce((sum, item) => sum + item.count, 0);
                const attempt = shelterState.lastAttempt;
                const terminalReason = shelterTerminalReason({
                    attempted: !!attempt,
                    failedCells: attempt?.failedCells ?? [],
                    sitesTried: EMERGENCY_MAX_NEARBY_ANCHORS
                });
                // Serve the retry-storm backoff without going deaf. Standing still for
                // up to 30s at night was itself killing the agent: the brainstem can
                // only ASK the body to flee, and the body was inside this sleep.
                const backoff = await backoffUnlessThreatened(bot, retryDelayMs);
                return noProgressActionStep(actionRun, step,
                    `build_shelter: ${terminalReason} after ${EMERGENCY_MAX_NEARBY_ANCHORS} sites`
                    + `${attempt ? ` and ${attempt.placedCells.length} of ${attempt.requiredCells.length} cells placed` : ''}`
                    + `; failed sites are blacklisted and the next retry is delayed ${retryDelayMs / 1000}s`
                    + `${backoff.interrupted ? ', cut short by an approaching hostile' : ''}.`,
                    {
                        sealed: false,
                        failedVerification: true,
                        terminalReason,
                        blocksConsumed: Math.max(0, shelterBlocksBefore - shelterBlocksAfter),
                        missingInvariants: verification.missing,
                        shelterVerification: verification,
                        // The physical detail the ledger never carried: which cells
                        // could not be built and the reason for each.
                        placedCells: attempt?.placedCells ?? [],
                        failedCells: attempt?.failedCells ?? [],
                        failedSite: shelterSiteKey(failedAt),
                        sitesTried: EMERGENCY_MAX_NEARBY_ANCHORS,
                        retryDelayMs,
                        backoff
                    });
            }
            case 'fight': {
                const target = nearestEntity(bot, e =>
                    (e.type === 'hostile' || e.type === 'mob') && e.name !== 'creeper' && e.name !== 'phantom', 16);
                if (!target) {
                    console.log('⚔️ No fightable hostile within 16 blocks.');
                    return failPrecondition(actionRun, step,
                        'fight: no fightable hostile is currently within 16 blocks.');
                }
                await equipBestWeapon(bot);
                console.log(`⚔️ Engaging ${target.name}`);
                bot.pvp.attack(target);
                await waitForFightEnd(bot, 20000);
                break;
            }
            case 'forage': {
                // Food that grows. hunt_food needs an animal inside 48 blocks; when
                // none exists — 59 consecutive failures in the live run — this is the
                // whole difference between eating and starving. No combat, no
                // crafting chain, no furnace.
                //
                // reachableBlockCandidates, NOT the line-of-sight variant: crops and
                // bushes sit behind foliage constantly, and occlusion is not absence.
                const growing = reachableBlockCandidates(bot, {
                    matching: candidate => !!FORAGE_SOURCES[candidate?.name],
                    maxDistance: FORAGE_RADIUS,
                    count: 64
                });
                // Skip anything a previous pass proved unroutable, or the same
                // unreachable vines are chosen every cycle forever.
                const ripe = ripeForageBlocks(growing, bot.entity.position, { exclude: isBlacklisted });
                if (!ripe.length) {
                    return failPrecondition(actionRun, step,
                        `forage: no reachable ripe food within ${FORAGE_RADIUS} blocks — `
                        + 'unripe crops are left to grow, and targets with no walkable route are skipped.');
                }
                const portionsBefore = edibleCount(bot);
                const hungerBefore = bot.food ?? 20;
                let picked = 0;
                for (const target of ripe.slice(0, FORAGE_BATCH)) {
                    // Breaking off mid-harvest beats being killed over a carrot.
                    if (nearestHostile(bot, 10)) break;
                    if (await harvestForageBlock(bot, target.block)) picked++;
                }
                // Harvested food pops as a drop at the block, not into the pack.
                const sweep = await collectNearbyItems(bot, 10, 12);
                if ((bot.food ?? 20) < 18) await eatForRecovery(bot);
                const gained = edibleCount(bot) - portionsBefore;
                const fed = gained > 0 || (bot.food ?? 0) > hungerBefore;
                if (!fed) {
                    // Distinguish "could not get to any of them" from "harvested and
                    // got nothing" — the first was reported as the second, which hid
                    // the fact that every target was unroutable.
                    return noProgressActionStep(actionRun, step,
                        picked === 0
                            ? `forage: none of the ${ripe.length} ripe plants in range could be reached; they are now skipped.`
                            : `forage: harvested ${picked} ripe plants but no food ended up in hand.`,
                        { picked, gained: 0, ...sweep });
                }
                console.log(`🌿 Foraged ${picked} ${picked === 1 ? 'plant' : 'plants'} — ${gained} food in hand.`);
                return completeActionStep(actionRun, step, { foodSecured: true, picked, gained, ...sweep });
            }
            case 'hunt_food': {
                const preferredPrey = typeof args?.prey === 'string' ? args.prey : null;
                const foodSources = enumerateFoodSources(bot, { preferredPrey });
                const heldFood = foodSources.find(source => source.type === 'inventory');
                if (heldFood) {
                    const hungerBefore = bot.food ?? 20;
                    await eatForRecovery(bot);
                    const hungerGained = Math.max(0, (bot.food ?? 0) - hungerBefore);
                    if (hungerGained > 0) {
                        await recordPhysicalMilestone('food_consumed', {
                            verified: true,
                            target: heldFood.item.name,
                            hungerGained
                        });
                        return completeActionStep(actionRun, step, {
                            foodSource: heldFood,
                            foodSecured: true,
                            foodGained: 0,
                            hungerGained,
                            reserveAfterEating: edibleCount(bot)
                        });
                    }
                    // Could not eat it — the reserve is being protected, or hunger is
                    // already high. That is a reason to go and GET more, not to refuse
                    // the errand: the readiness gate sent us here precisely because the
                    // reserve is short. Refusing here simply moved the old idle
                    // deadlock into hunt_food (live: three refusals, then the spine
                    // gave up and relocated instead).
                    console.log('🍖 Held food cannot be eaten right now — hunting for more rather than standing on it.');
                }
                // Food already on the ground is safer and faster than attacking
                // another animal. This closes the live failure where raw rabbit
                // sat twelve blocks away until it despawned while new hunts began.
                const looseFood = foodSources.find(source => source.type === 'drop' && source.reachable);
                if (looseFood) {
                    const portionsBefore = edibleCount(bot);
                    const hungerBefore = bot.food ?? 20;
                    const sweep = await collectNearbyItems(bot, 20, 12);
                    await eatForRecovery(bot);
                    const foodSecured = edibleCount(bot) > portionsBefore || (bot.food ?? 0) > hungerBefore;
                    return foodSecured
                        ? completeActionStep(actionRun, step, {
                            foodSource: looseFood,
                            foodSecured: true,
                            recoveredDrop: true,
                            foodGained: Math.max(0, edibleCount(bot) - portionsBefore),
                            hungerGained: Math.max(0, (bot.food ?? 0) - hungerBefore),
                            ...sweep
                        })
                        : noProgressActionStep(actionRun, step,
                            'hunt_food: an edible drop was visible but could not be recovered safely.',
                            { foodSource: looseFood, foodSecured: false, recoveredDrop: false, ...sweep });
                }
                const forageSource = foodSources.find(source => source.type === 'forage' && source.reachable);
                if (forageSource) {
                    return executeAction(bot, 'forage', {}, deps, actionRun);
                }
                // 48 (was 32): the agent starved within sight of pigs it never
                // "saw" — surface herds are sparse enough that 32 blocks misses them.
                const preyCooldown = preyCooldownFor(bot);
                const undergroundNow = needsSurfaceRecovery(bot);
                // Entities loaded through rock are not reachable prey. Surface
                // first, then select a target the body can actually pursue.
                const selectedSource = undergroundNow ? null : foodSources.find(source =>
                    ['land_animal', 'shore_fish'].includes(source.type)
                    && source.reachable
                    && !preyCooldown.isBlocked(source.entity));
                const prey = selectedSource?.entity ?? null;
                const plan = huntFoodPlan({
                    hasPrey: !!prey,
                    underground: undergroundNow,
                    night: isHostileTime(bot),
                    sealed: isSealedIn(bot),
                    starving: (bot.food ?? 20) <= EMERGENCY_PLAN_STARVING_FOOD,
                    recoveryUrgent: (bot.health ?? 20) < 10 && (bot.food ?? 20) < 18
                });
                if (plan === 'refuse') {
                    // The agent sealed itself in on purpose — surface the reason so the
                    // mind can choose, instead of silently breaching its own shelter.
                    return failPrecondition(actionRun, step,
                        isHostileTime(bot)
                            ? 'hunt_food: hostile-time safety is active — hold cover until the dawn clearance period ends.'
                            : 'hunt_food: you are sealed inside a shelter and there are no animals in here. '
                              + 'Animals are on the SURFACE — break out deliberately, or do enclosed work '
                              + '(mine_tunnel, craft_tools, smelt_iron) until you choose to leave.');
                }
                if (plan === 'surface') {
                    console.log('🍖 No animals underground — climbing to the surface, where animals actually are.');
                    if (await goToSurface(bot)) {
                        const surfaced = nearestVisibleEntity(bot,
                            e => isEligibleFoodPreyNow(bot, e)
                                && (!preferredPrey || e.name === preferredPrey)
                                && !preyCooldown.isBlocked(e), 48);
                        if (surfaced) return executeAction(
                            bot, 'hunt_food', preferredPrey ? { prey: preferredPrey } : {}, deps, actionRun
                        );
                        const reason = 'hunt_food: reached dry surface ground but found no safe food prey within 48 blocks.';
                        console.log(`🍖 ${reason}`);
                        return noProgressActionStep(actionRun, step, reason, { foodSecured: false, surfaced: true });
                    }
                    const reason = 'hunt_food: could not reach verified dry surface ground from this enclosed site.';
                    console.log(`🍖 ${reason}`);
                    return noProgressActionStep(actionRun, step, reason, { foodSecured: false, surfaced: false });
                }
                if (plan === 'explore') {
                    const reason = 'hunt_food: no safe food prey exists within 48 blocks of this search sector.';
                    console.log(`🍖 ${reason}`);
                    return noProgressActionStep(actionRun, step, reason, { foodSecured: false });
                }
                const portionsBefore = edibleCount(bot);
                const hungerBefore = bot.food ?? 20;
                const oxygenBefore = getSelfOxygen(bot);
                const healthBefore = bot.health ?? 20;
                const shoreSafety = prey.name === 'cod'
                    ? classifyShoreSafeCod(bot, prey)
                    : null;
                await recordPhysicalMilestone('food_detected', {
                    verified: true,
                    target: prey.name,
                    position: prey.position
                        ? { x: prey.position.x, y: prey.position.y, z: prey.position.z }
                        : null
                });
                await recordPhysicalMilestone('food_target_reachable', {
                    verified: prey.type !== 'water_creature' || shoreSafety?.safe === true,
                    target: prey.name,
                    shoreSafety
                });
                await equipBestWeapon(bot);
                console.log(`🍖 Hunting ${prey.name}`);
                motorState.combat = true;
                let capture = null;
                try {
                    if (huntMethodForPrey(prey) === 'direct_capture') {
                        capture = await captureWaterPrey(bot, prey,
                            shoreSafety?.safe ? shoreSafety : null);
                    } else {
                        bot.pvp.attack(prey);
                        await waitForFightEnd(bot, 25000);
                        if (prey.position) {
                            await bodyNavigate(bot,
                                new goals.GoalNear(prey.position.x, prey.position.y, prey.position.z, 1),
                                15000, 'collect prey drops').catch(() => {});
                        }
                    }
                } finally {
                    motorState.combat = false;
                }
                // The drop entity is created after the death packet. A bounded wait
                // plus an explicit sweep is part of hunting competence, not a new
                // decision for the planner to remember two seconds later.
                await sleep(750);
                const sweep = await collectNearbyItems(bot, 20, 12);
                const portionsCollected = edibleCount(bot);
                await eatForRecovery(bot);
                const portionsAfter = edibleCount(bot);
                const hungerAfter = bot.food ?? 0;
                const foodGained = Math.max(0, portionsCollected - portionsBefore);
                const hungerGained = Math.max(0, hungerAfter - hungerBefore);
                const foodSecured = foodGained > 0 || hungerGained > 0;
                if (!foodSecured) {
                    preyCooldown.block(prey);
                    const reason = capture?.abortedSafety
                        ? `hunt_food: ${prey.name} pursuit aborted for safety (${capture.abortReason}); returned to the verified dry exit.`
                        : `hunt_food: ${prey.name} yielded no usable food; avoiding this target for two minutes.`;
                    console.warn(`🍖 ${reason}`);
                    return noProgressActionStep(actionRun, step, reason, {
                        requestedTarget: preferredPrey,
                        foodSource: selectedSource,
                        target: prey.name,
                        targetId: prey.id ?? null,
                        foodSecured: false,
                        foodGained,
                        hungerGained,
                        damageTaken: Math.max(0, healthBefore - (bot.health ?? healthBefore)),
                        oxygenConsumed: Math.max(0, oxygenBefore - getSelfOxygen(bot)),
                        shoreSafety,
                        capture,
                        ...sweep
                    });
                }
                preyCooldown.clear(prey);
                await recordPhysicalMilestone('food_acquired', {
                    verified: foodGained > 0,
                    target: prey.name, foodGained,
                    reserveAfterEating: portionsAfter
                });
                await recordPhysicalMilestone('food_consumed', {
                    verified: hungerGained > 0,
                    target: prey.name, hungerGained
                });
                await recordPhysicalMilestone('food_reserve_1', {
                    verified: portionsAfter >= 1, reserve: portionsAfter
                });
                await recordPhysicalMilestone('food_reserve_3', {
                    verified: portionsAfter >= 3, reserve: portionsAfter
                });
                return completeActionStep(actionRun, step, {
                    requestedTarget: preferredPrey,
                    foodSource: selectedSource,
                    target: prey.name,
                    targetId: prey.id ?? null,
                    foodSecured: true,
                    foodGained,
                    hungerGained,
                    damageTaken: Math.max(0, healthBefore - (bot.health ?? healthBefore)),
                    oxygenConsumed: Math.max(0, oxygenBefore - getSelfOxygen(bot)),
                    shoreSafety,
                    capture,
                    ...sweep
                });
            }
            case 'flee': {
                const requestedThreat = args?.threatId != null
                    ? bot.entities?.[args.threatId]
                    : null;
                const threat = requestedThreat?.position
                    && bot.entity.position.distanceTo(requestedThreat.position) <= 24
                    ? requestedThreat
                    : nearestHostile(bot, 24);
                if (!threat) {
                    incrementControlMetric('staleIntentsDiscarded');
                    return failPrecondition(actionRun, step,
                        'flee: the queued threat no longer exists within the danger radius.',
                        { staleIntent: true, requestedThreatId: args?.threatId ?? null });
                }
                const away = fleePoint(bot, threat, 16);
                try {
                    await bodyNavigate(bot, new goals.GoalXZ(away.x, away.z),
                        15000, 'flee');
                } catch (err) {
                    if (err instanceof NavigationImpossibleError) {
                        const cornered = confinedFleeResponse({
                            hasPlaceable: !!invItem(bot, item => isPlaceable(item.name))
                        });
                        if (cornered.action === 'emergency_cover') {
                            console.warn(`TACTICAL_TRANSITION ${JSON.stringify({
                                from: 'FLEE_MOVEMENT', to: 'EMERGENCY_COVER',
                                priority: 70, predicate: cornered.reason,
                                transactionRetained: true
                            })}`);
                            const coverResult = await executeAction(bot, 'build_shelter', {
                                emergencyCover: true, threatId: threat.id ?? null
                            }, deps, actionRun);
                            console.log(`EMERGENCY_COVER_TERMINAL ${JSON.stringify({
                                status: coverResult?.status ?? 'unknown',
                                reason: coverResult?.reason ?? coverResult?.note ?? 'shelter_executor_terminal'
                            })}`);
                            return coverResult;
                        }
                        return noProgressActionStep(actionRun, step,
                            'flee: no legal route away from the threat and nothing to seal with — holding position.',
                            { confined: true, threatId: threat.id ?? null, terminalReason: cornered.reason });
                    }
                    throw err;
                }
                break;
            }
            case 'explore': {
                // A safe-ground request is complete the moment a swimmer or buried
                // body reaches verified dry terrain. Continuing toward the old blind
                // sector coordinate would immediately walk back into the ocean.
                if (args?.safeGround && !isDrySurfacePosition(bot)) {
                    if (!await goToSurface(bot)) {
                        return noProgressActionStep(actionRun, step,
                            'explore: no verified shoreline or safe dry route is available from this position yet.',
                            { surfaceRecoveryAttempted: true, safeGroundReached: false });
                    }
                    return completeActionStep(actionRun, step, {
                        surfaceRecoveryAttempted: true,
                        safeGroundReached: true,
                        target: {
                            x: Math.floor(bot.entity.position.x),
                            z: Math.floor(bot.entity.position.z)
                        }
                    });
                }
                // Ordinary exploration is a surface navigation action. Underground
                // expansion belongs to mine_tunnel and requires a harvest-capable
                // pickaxe; GoalXZ must never improvise a purposeless mine shaft.
                if (needsSurfaceRecovery(bot) && !await goToSurface(bot)) {
                    return noProgressActionStep(actionRun, step,
                        'explore: still underground after a deliberate upward escape attempt; horizontal exploration is forbidden here.',
                        { surfaceRecoveryAttempted: true, safeGroundReached: false });
                }
                // A remembered place can be the destination: {"place":"p7"} resolves
                // via the Atlas (tags, not digits — a 3B transposes numbers); raw
                // {x,z} is the fallback; no/invalid target means free wandering.
                let dest = args;
                if (args?.place != null) {
                    const known = resolvePlace(args.place);
                    if (known) console.log(`🧭 Exploring toward [${known.id}] ${known.type} at X:${known.x} Z:${known.z}`);
                    dest = known ? { x: known.x, z: known.z } : null;
                }
                // Survival recovery travel is exempt: climbing out of a cave or
                // reaching dry ground is not optional because the light is going.
                const recoveryTravel = args?.safeGround === true
                    || args?.survivalRecovery === true;
                let target = exploreTarget(dest, bot.entity.position, {
                    maxDistance: recoveryTravel ? null : maxSafeDisplacement({
                        timeOfDay: bot.time?.timeOfDay ?? 0,
                        danger: assessLocalDanger(bot, { night: isNight(bot) })
                    })
                });
                if (!target) {
                    const a = Math.random() * 2 * Math.PI;
                    const p = bot.entity.position.offset(Math.cos(a) * 32, 0, Math.sin(a) * 32);
                    target = { x: p.x, z: p.z };
                }
                // A coordinate is not terrain evidence. Recovery exploration advances
                // only to a dry patch observed in the requested direction, one local
                // leg at a time. Repeating the action can continue across connected
                // land; an ocean boundary produces an honest no-progress result.
                if (args?.safeGround) {
                    const verified = findReachableDryFrontier(bot, {
                        maxDistance: 32,
                        minDistance: 8,
                        preferred: target
                    });
                    if (!verified) {
                        const escape = await escapeMaroonedBody(bot);
                        if (escape.reached) {
                            return completeActionStep(actionRun, step, {
                                safeGroundReached: true, swamToShore: true
                            });
                        }
                        // A route finder, not the goal: safe dry ground is already
                        // reached by standing on it. Live, this blamed an ocean 287
                        // times on an open, waterless mountaintop.
                        if (!escape.marooned && isDrySurfacePosition(bot)) {
                            return completeActionStep(actionRun, step, {
                                safeGroundReached: true,
                                frontierFound: false,
                                target: {
                                    x: Math.floor(bot.entity.position.x),
                                    z: Math.floor(bot.entity.position.z)
                                }
                            });
                        }
                        return noProgressActionStep(actionRun, step,
                            escape.marooned
                                ? 'explore: marooned — no dry route out of here and no reachable shore within range.'
                                : 'explore: no verified dry terrain continues in that direction; staying on known ground instead of entering open water.',
                            {
                                safeGroundReached: !escape.marooned,
                                marooned: escape.marooned,
                                waterRouteRefused: true,
                                target
                            });
                    }
                    target = { x: verified.x, z: verified.z };
                }
                const navigationStart = bot.entity.position.clone();
                try {
                    // A single 30-second path made "opportunistic" hunting happen
                    // only after the animal passed out of view. Observe every short
                    // leg, taking safe nearby prey without replacing the trip.
                    const deadline = Date.now() + 30000;
                    const waypoints = exploreRouteWaypoints(navigationStart, target);
                    for (const waypoint of waypoints) {
                        const remainingMs = deadline - Date.now();
                        if (remainingMs <= 0) break;
                        await bodyNavigate(bot, new goals.GoalXZ(waypoint.x, waypoint.z),
                            remainingMs, 'explore', { verifyGoal: false });
                        if (deps?.huntPassing) await deps.huntPassing();
                    }
                } catch (err) {
                    // The one signal that genuinely means "this BODY is boxed in"
                    // rather than "that TARGET is unreachable". explore only asks to
                    // reach open ground in roughly a direction; if A* cannot route
                    // even that, the agent is confined and has earned the escape
                    // budget. A specific block being unreachable never qualifies —
                    // that is handled by blacklisting the target in
                    // digBlockAndCollect.
                    if (!(err instanceof NavigationImpossibleError)) throw err;
                    // Water is a hard boundary for land-mode navigation. From open
                    // surface, no-route can therefore mean "the target is across the
                    // ocean", not "I am sealed inside blocks". Stay on land; the
                    // wall/underground case below retains its carving escape.
                    if (isDrySurfacePosition(bot)
                        && directRouteCrossesWater(bot, navigationStart, target)) {
                        // Every land route out crosses water. If the body is ringed by
                        // it, that is not a bad target — it is a marooned body, and the
                        // shore is the only way off.
                        if ((await escapeMaroonedBody(bot)).reached) {
                            return completeActionStep(actionRun, step, {
                                safeGroundReached: true, swamToShore: true
                            });
                        }
                        return noProgressActionStep(actionRun, step,
                            'explore: the selected route cannot be completed without leaving dry terrain.',
                            {
                                destinationReached: false,
                                safeGroundReached: true,
                                waterRouteRefused: true
                            });
                    }
                    if (isNearPermanentHome(bot)) {
                        console.warn('🏠 Explore is confined beside the permanent home; returning through the saved doorway instead of digging the shell.');
                        return executeAction(bot, 'return_home', {}, deps, actionRun);
                    }
                    console.warn('🧭 No route out of this position — attempting to carve free.');
                    const escape = await escapeConfinement(bot, { owner: 'action:explore' });
                    if (!escape.freed) {
                        return noProgressActionStep(actionRun, step,
                            'explore: no legal route exists from this position and the body could not carve itself free; it is physically confined.',
                            { confined: true, destinationReached: false, distanceMoved: 0 });
                    }
                    console.log(`🧭 Carved free, moved ${escape.distance.toFixed(1)} blocks — resuming.`);
                }
                const distanceToTarget = Math.hypot(
                    bot.entity.position.x - target.x,
                    bot.entity.position.z - target.z
                );
                const distanceMoved = Math.hypot(
                    bot.entity.position.x - navigationStart.x,
                    bot.entity.position.z - navigationStart.z
                );
                // mineflayer-pathfinder can resolve a zero-length/noPath result as
                // success. A resolved promise is not physical arrival.
                if (distanceToTarget > 3) {
                    return noProgressActionStep(actionRun, step,
                        `explore: pathfinder stopped ${Math.round(distanceToTarget)} blocks short of the destination; no route was completed.`,
                        { target, distanceMoved, distanceToTarget, destinationReached: false });
                }
                if (args?.safeGround) {
                    if (!isDrySurfacePosition(bot)) {
                        return noProgressActionStep(actionRun, step,
                            'explore: the verified dry destination was not physically reached.',
                            { safeGroundReached: false, target });
                    }
                    return completeActionStep(actionRun, step, {
                        safeGroundReached: true,
                        target
                    });
                }
                break;
            }
            case 'use_skill': {
                if (!args?.name) {
                    console.log('🧠 use_skill needs a skill name.');
                    return failPrecondition(actionRun, step, 'use_skill: a skill name is required.');
                }
                // Everything besides the name is the skill's own parameter object.
                const { name, ...rest } = args;
                await deps.skills.runSkill(name, buildSkillContext(bot), { args: rest });
                break;
            }
            case 'write_skill': {
                if (!args?.name || !args?.goal) {
                    console.log('🧠 write_skill needs {name, goal}.');
                    return failPrecondition(actionRun, step, 'write_skill: both a name and goal are required.');
                }
                const emergencySurvival = (bot.health ?? 20) < 12
                    || (bot.food ?? 20) < 18
                    || edibleCount(bot) < 1
                    || !isProtectedShelter(bot)
                    || isHostileTime(bot);
                if (emergencySurvival) {
                    return failPrecondition(actionRun, step,
                        'write_skill: survival is not stabilized; secure regenerative hunger, a food reserve, and verified cover before entering a long stationary code-authoring interval.');
                }
                await deps.skills.writeSkill(
                    args.name,
                    args.goal,
                    buildSkillContext(bot),
                    { bodyAlreadyOwns: true }
                );
                break;
            }
            case 'design_blueprint': {
                const emergencySurvival = (bot.health ?? 20) < 12
                    || (bot.food ?? 20) < 18
                    || edibleCount(bot) < 1
                    || !isProtectedShelter(bot)
                    || isHostileTime(bot);
                if (emergencySurvival) {
                    return failPrecondition(actionRun, step,
                        'design_blueprint: creative architecture is unavailable during emergency survival; stabilize food and shelter or continue the deterministic starter cabin.');
                }
                // A known name re-sites an existing design; otherwise the agent
                // architects a new one (schema-constrained, compiler-validated).
                const res = await designBlueprint(bot, {
                    name: args?.name,
                    purpose: args?.purpose,
                    starterMode: !getHome()
                });
                if (!getHome() && res.name === 'starter_cabin') {
                    await recordPhysicalMilestone('cabin_site_surveyed', {
                        verified: true,
                        anchor: { x: res.anchor.x, y: res.anchor.y, z: res.anchor.z },
                        total: res.total,
                        lifecycle: siteState().lifecycle
                    });
                }
                console.log(`🏗️ Ready to build "${res.name}" (${res.total} blocks) — build_blueprint lays the blocks.`);
                return completeActionStep(actionRun, step, { blueprint: res.name, total: res.total });
            }
            case 'build_blueprint': {
                const site = siteState();
                if (!site.blueprint) {
                    return failPrecondition(actionRun, step,
                        'build_blueprint: no active construction site; design_blueprint must establish one first.');
                }
                const layout = await loadBlueprint(site.blueprint);
                if (!layout) {
                    clearSite();
                    throw new Error(`build_blueprint: blueprint "${site.blueprint}" is missing — site cleared; design a new one.`);
                }
                const staleReason = zeroProgressSiteInvalidReason(bot, site);
                if (staleReason) {
                    abandonSite(staleReason);
                    return noProgressActionStep(actionRun, step,
                        `build_blueprint: abandoned uncommitted zero-progress proposal because ${staleReason}.`,
                        {
                            abandoned: true,
                            lifecycle: 'abandoned',
                            abandonmentReason: staleReason,
                            verifiedCells: 0
                        });
                }
                const { cells } = compileLayout(layout);
                if (nearestHostile(bot, 10)) {
                    console.log('🏗️ Hostile nearby — pausing construction.');
                    return failPrecondition(actionRun, step,
                        'build_blueprint: a nearby hostile makes construction unsafe right now.');
                }
                const anchor = new Vec3(site.anchor.x, site.anchor.y, site.anchor.z);
                const bounds = constructionBounds(cells, anchor);
                if (!insideConstructionFootprint(bot.entity.position, bounds)
                    && needsSurfaceRecovery(bot)
                    && !await goToSurface(bot)) {
                    return noProgressActionStep(actionRun, step,
                        'build_blueprint: the saved site is on the surface, but no safe route back to open ground was completed.',
                        { siteReachable: false });
                }
                if (bot.entity.position.distanceTo(anchor) > 20) {
                    try {
                        await bodyNavigate(bot, new goals.GoalNear(anchor.x, anchor.y, anchor.z, 8),
                            45000, 'goto build site');
                    } catch (err) {
                        // A proposal with zero verified blocks has cost nothing and
                        // earned no attachment. If A* proves it unreachable, retire
                        // it immediately instead of retrying the same coordinate
                        // until the planner's generic three-failure relocation fires.
                        if (err instanceof NavigationImpossibleError
                            && (site.placed ?? 0) === 0) {
                            const reason = 'no legal land route reaches the uncommitted zero-progress site';
                            abandonSite(reason);
                            return noProgressActionStep(actionRun, step,
                                `build_blueprint: abandoned uncommitted zero-progress proposal because ${reason}.`,
                                {
                                    abandoned: true,
                                    lifecycle: 'abandoned',
                                    abandonmentReason: reason,
                                    verifiedCells: 0,
                                    siteReachable: false
                                });
                        }
                        throw err;
                    }
                }
                const homeCandidate = !getHome()
                    && layout.shape !== 'solid_platform'
                    && layout.roof !== false
                    && layout.doorway !== false;
                const strictPalette = site.blueprint === 'starter_cabin' || !!site.material;
                const verificationOptions = {
                    requiredFixtures: homeCandidate ? REQUIRED_HOME_FIXTURES : [],
                    requirePalette: strictPalette
                };
                // Recover legacy sites from the world itself. This also rescues
                // an agent that an emergency dig left below the cabin floor.
                await carveOutOfBuriedBuildSite(bot, anchor, cells);
                // Site preparation belongs in the primitive so direct build_blueprint
                // choices cannot bypass it. Once verified structure exists, however,
                // its blocks must never be mistaken for terrain and torn back down.
                const beforePreparation = verifyStructure(bot, layout, anchor, verificationOptions);
                if (beforePreparation.verifiedCells === 0) {
                    const prepared = await prepareBuildSite(bot, anchor, cells);
                    if (!prepared.done) {
                        if (prepared.work > 0) {
                            return completeActionStep(actionRun, step, {
                                sitePrepared: true,
                                terraforming: true,
                                earthworkBlocks: prepared.work,
                                preparationComplete: false
                            });
                        }
                        return noProgressActionStep(actionRun, step,
                            'build_blueprint: the selected pad still needs levelling, but no obstruction could be cleared or hollow filled this pass.',
                            {
                                sitePrepared: false,
                                terraforming: true,
                                preparationComplete: false
                            });
                    }
                }
                let physical = verifyStructure(bot, layout, anchor, verificationOptions);
                if (physical.blockedDoorway.length) await clearBlockedDoorway(bot, anchor, physical);
                if (physical.blockedInterior.length || physical.interiorVegetation.length) {
                    await clearInteriorObstructions(bot, anchor, physical);
                }
                physical = verifyStructure(bot, layout, anchor, verificationOptions);
                updateSite({
                    total: physical.totalCells,
                    placed: physical.verifiedCells,
                    cursor: physical.pendingCells[0]?.index ?? physical.totalCells,
                    phase: physical.structureComplete ? 'furnishing' : 'building'
                });
                await recordCabinPhysicalProgress(site, physical);
                // Re-read: siteState() hands back a snapshot, so the phase just written
                // above is not visible on the copy captured at the top of this case.
                if (siteState().phase === 'furnishing') {
                    let report = verifyStructure(bot, layout, anchor, verificationOptions);
                    if (report.blockedDoorway.length) {
                        await clearBlockedDoorway(bot, anchor, report);
                        report = verifyStructure(bot, layout, anchor, verificationOptions);
                    }
                    if (!report.structureComplete) {
                        const retry = report.pendingCells[0]?.index ?? 0;
                        updateSite({ phase: 'building', cursor: retry, placed: report.verifiedCells, attempts: {} });
                    } else if (homeCandidate) {
                        const missingBefore = [...report.missingFixtures];
                        report = await furnishAndVerifyHome(bot, layout, anchor, strictPalette);
                        if (report.homeReady) {
                            const finished = await finalizeVerifiedBuilding(bot, site, layout, anchor, report);
                            return completeActionStep(actionRun, step, {
                                structureVerified: true, homeRequired: true, homeVerified: true, ...finished
                            });
                        }
                        updateSite({ phase: 'furnishing', cursor: cells.length, placed: report.verifiedCells });
                        console.log(`🏠 Cabin structure is complete; still needs: ${report.missingFixtures.join(', ') || 'interior clearance'}.`);
                        return incompleteHomeStep(actionRun, step, missingBefore, report,
                            `build_blueprint: cabin furnishing made no progress; still needs ${report.missingFixtures.join(', ') || 'interior clearance'}.`);
                    } else if (report.usable || layout.shape === 'solid_platform') {
                        const finished = await finalizeVerifiedBuilding(bot, site, layout, anchor, report);
                        return completeActionStep(actionRun, step, { structureVerified: true, ...finished });
                    }
                }
                const invCounts = {};
                for (const i of bot.inventory.items()) {
                    // Dirt belongs here now. Excluding it meant paletteFor could never
                    // assign the very material a provisional house is designed in.
                    if (materialTier(i.name)) invCounts[i.name] = (invCounts[i.name] ?? 0) + i.count;
                }
                // Palette against what REMAINS, so material picks match this pass.
                const remNeeds = {};
                physical = verifyStructure(bot, layout, anchor, verificationOptions);
                for (const c of physical.pendingCells) remNeeds[c.role] = (remNeeds[c.role] ?? 0) + 1;
                const { assignment } = paletteFor(remNeeds, layout, invCounts);

                let idx = physical.pendingCells[0]?.index ?? cells.length;
                let placedThisPass = 0;
                const attempts = { ...(siteState().attempts ?? {}) };
                while (idx < cells.length && placedThisPass < CONSTRUCTION_BATCH_BLOCKS) {
                    const c = cells[idx];
                    const target = anchor.offset(c.dx, c.dy, c.dz);
                    const existing = bot.blockAt(target);
                    const expected = preferredMaterialForRole(layout, c.role);
                    if (existing && existing.boundingBox === 'block'
                        && (!strictPalette || existing.name === expected)) { idx++; continue; }
                    const matName = strictPalette ? expected : assignment[c.role];
                    const item = invItem(bot, i => i.name === matName)
                        || (!strictPalette && invItem(bot, i => isConstructionMaterial(i.name)));
                    if (!item) {
                        physical = verifyStructure(bot, layout, anchor, verificationOptions);
                        updateSite({
                            total: physical.totalCells,
                            cursor: physical.pendingCells[0]?.index ?? physical.totalCells,
                            placed: physical.verifiedCells,
                            attempts
                        });
                        throw new Error(`build_blueprint: out of building blocks with ~${cells.length - idx} cells left — `
                            + `gather more (prefer ${matName ?? 'cobblestone'}); the site is saved and resumes where it stopped.`);
                    }
                    const staged = await stageOutsideConstruction(bot, anchor, cells, target);
                    if (!staged || placementThreatensBuilder(target, bot.entity.position)) {
                        attempts[idx] = (attempts[idx] ?? 0) + 1;
                        if (attempts[idx] >= 3) idx++;
                        else break;
                        continue;
                    }
                    // Re-read after staging: movement or another world update may
                    // have changed the target. This clears both mismatched solid
                    // blocks and empty-collision vegetation such as mushrooms.
                    if (!await clearConstructionCell(bot, target)) {
                        attempts[idx] = (attempts[idx] ?? 0) + 1;
                        if (attempts[idx] >= 3) idx++;
                        else break;
                        continue;
                    }
                    let placed = false;
                    for (const [rx, ry, rz] of [[0, -1, 0], [1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1], [0, 1, 0]]) {
                        const ref = bot.blockAt(target.offset(rx, ry, rz));
                        if (!ref || ref.boundingBox !== 'block') continue;
                        try {
                            await handLock(async () => {
                                await bot.equip(item, 'hand');
                                await bot.placeBlock(ref, new Vec3(-rx, -ry, -rz));
                            });
                            placed = true;
                            break;
                        } catch { /* next support face */ }
                    }
                    if (placed) { placedThisPass++; idx++; }
                    else {
                        attempts[idx] = (attempts[idx] ?? 0) + 1;
                        if (attempts[idx] >= 3) idx++;   // stubborn cell — skip it for good
                        else break;                       // end the pass; next round repositions
                    }
                }
                physical = verifyStructure(bot, layout, anchor, verificationOptions);
                updateSite({
                    total: physical.totalCells,
                    cursor: physical.pendingCells[0]?.index ?? physical.totalCells,
                    placed: physical.verifiedCells,
                    attempts
                });
                await recordCabinPhysicalProgress(site, physical);
                console.log(`🏗️ ${site.blueprint}: ${physical.verifiedCells}/${physical.totalCells} physically verified (${placedThisPass} placed this pass).`);
                if (placedThisPass === 0 && physical.pendingCells.length) {
                    return noProgressActionStep(actionRun, step,
                        `build_blueprint: ${physical.pendingCells.length} structural cells remain, but staging or placement could not reach any of them this pass.`,
                        {
                            structureProgress: false,
                            verifiedCells: physical.verifiedCells,
                            missingCells: physical.pendingCells.length,
                            firstBlockedCell: physical.pendingCells[0]?.index ?? null
                        });
                }
                if (idx >= cells.length) {
                    // A cursor reaching the end is only a request for inspection.
                    // Requeue every missing cell; never convert repeated placement
                    // failures into a false completion.
                    let report = verifyStructure(bot, layout, anchor, verificationOptions);
                    await clearBlockedDoorway(bot, anchor, report);
                    if (report.blockedInterior.length || report.interiorVegetation.length) {
                        await clearInteriorObstructions(bot, anchor, report);
                    }
                    report = verifyStructure(bot, layout, anchor, verificationOptions);
                    if (report.pendingCells.length) {
                        const retry = report.pendingCells[0].index;
                        const retryAttempts = { ...attempts };
                        for (const missing of report.pendingCells) delete retryAttempts[missing.index];
                        updateSite({ phase: 'building', cursor: retry, placed: report.verifiedCells, attempts: retryAttempts });
                        console.log(`🏗️ Verification found ${report.pendingCells.length} missing or mismatched cells — repair resumes at ${retry}.`);
                        return completeActionStep(actionRun, step, {
                            structureVerified: false,
                            missingCells: report.pendingCells.length,
                            verifiedCells: report.verifiedCells
                        });
                    }
                    if (homeCandidate) {
                        updateSite({ phase: 'furnishing', cursor: cells.length, placed: report.verifiedCells, attempts: {} });
                        const missingBefore = [...report.missingFixtures];
                        report = await furnishAndVerifyHome(bot, layout, anchor, strictPalette);
                        if (!report.homeReady) {
                            console.log(`🏠 Structure verified; HOME withheld until fixtures exist: ${report.missingFixtures.join(', ') || 'interior/floor checks'}.`);
                            return incompleteHomeStep(actionRun, step, missingBefore, report,
                                `build_blueprint: verified cabin furnishing made no progress; still needs ${report.missingFixtures.join(', ') || 'interior clearance'}.`);
                        }
                    } else if (!(report.usable || layout.shape === 'solid_platform')) {
                        updateSite({ phase: 'repairing', cursor: cells.length, placed: report.verifiedCells });
                        return completeActionStep(actionRun, step, {
                            structureVerified: false,
                            doorwayClear: report.blockedDoorway.length === 0,
                            floorStable: report.floorStable,
                            interiorNavigable: report.interiorNavigable
                        });
                    }
                    const finished = await finalizeVerifiedBuilding(bot, site, layout, anchor, report);
                    return completeActionStep(actionRun, step, {
                        structureVerified: true,
                        homeRequired: homeCandidate,
                        homeVerified: !!finished.homeEstablished,
                        ...finished
                    });
                }
                return completeActionStep(actionRun, step, {
                    structureProgress: placedThisPass > 0,
                    blocksPlaced: placedThisPass,
                    verifiedCells: physical.verifiedCells,
                    missingCells: physical.pendingCells.length
                });
            }
            case 'idle':
            default:
                break;
        }
        return completeActionStep(actionRun, step);
    } catch (err) {
        // Unexpected executor failures must reach the planner. Swallowing them made
        // thrown errors indistinguishable from successful completion and poisoned
        // both habits and training records.
        const failure = err instanceof Error ? err : new Error(String(err));
        if (!failure.actionResult) failure.actionResult = failActionStep(actionRun, step, failure);
        console.log(`🚧 Action '${action}' interrupted: ${failure.message}`);
        throw failure;
    } finally {
        activeBodyAction = previousBodyAction;
    }
}

// The curated API surface handed to LORE-generated skills.
export function buildSkillContext(bot) {
    return {
        bot,
        goals,
        Vec3,
        helpers: {
            sleep,
            log: (...a) => console.log('  [skill]', ...a),
            chat: (msg) => bot.chat(String(msg).replace(/\n/g, ' ').slice(0, 250)),
            gotoXZ: (x, z, timeout = 30000) => bodyNavigate(bot, new goals.GoalXZ(x, z), timeout, 'skill gotoXZ'),
            gotoBlock: (pos, timeout = 30000) => bodyNavigate(bot,
                new goals.GoalGetToBlock(pos.x, pos.y, pos.z), timeout, 'skill gotoBlock'),
            digAndCollect: (pos) => digBlockAndCollect(bot, pos),
            findBlockByName: (name, maxDistance = 32) => visibleBlockCandidates(bot, {
                matching: block => block?.name === name, maxDistance, count: 1
            })[0] ?? null,
            craftItem: (name, count = 1, useTable = false) => craftItem(bot, name, count, useTable),
            invCount: (name) => invCount(bot, name),
            invItem: (pred) => invItem(bot, pred),
            equipByName: async (name) => {
                const item = invItem(bot, i => i.name === name);
                if (item) await handLock(() => bot.equip(item, 'hand'));
                return !!item;
            },
            tryEat: () => tryEat(bot)
        }
    };
}
