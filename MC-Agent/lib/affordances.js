// Affordances: which actions can actually run right now, and what is blocking the
// rest.
//
// The planner's "--- AVAILABLE ACTIONS ---" block used to be a static string. It was
// byte-identical whether the agent carried 64 iron or nothing, so "available" was a
// lie — those were merely CONCEIVABLE actions, and the model was left to infer every
// precondition from parenthetical prose. A 3B does not do that reliably: in the live
// run it chose smelt_iron ten times in a row holding zero raw iron, zero fuel and no
// furnace, and each attempt died instantly at the precondition check.
//
// Naming the unmet dependency does more for apparent intelligence than more training
// rows can, because it converts a reasoning problem into a reading problem.
//
// Pure: takes a plain snapshot, returns plain data. The planner builds the snapshot.

import { survivalActionAllowed, survivalReadiness } from './survival-control.js';

// Actions the world physically refuses to run below ground: trees, open sky, and
// animals are all up there. Naming this once keeps the three entries honest together.
//
// Only hunt_food used to carry this gate. The live consequence: an agent buried at
// Y=37 with 375 placeable blocks was shown "READY NOW: build_house, gather_wood" in
// the same prompt whose readiness line said "a house needs open sky, so surface first
// if you are underground". It kept choosing them, they kept dying at the
// surface-recovery gate, and nothing ever told it the blocker was the ceiling.
const NEEDS_SURFACE = 'the surface — you are underground, so go up first';

const DEPENDENCIES = {
    // craft_tools is syntactically available at every stage, but an empty bag
    // cannot make a recipe. Treating it as ready caused repeated zero-work
    // selections when the body held no logs, planks, cobblestone, or iron.
    craft_tools: state => missing([[state.craftable, 'logs, planks, cobblestone, or iron for a recipe']]),
    smelt_iron: state => missing([
        [(state.rawIron ?? 0) > 0, `raw iron (have ${state.rawIron ?? 0})`],
        [(state.fuel ?? 0) > 0, `fuel (have ${state.fuel ?? 0})`],
        [state.furnaceAvailable, 'a placed or carried furnace (none)']
    ]),
    mine_stone: state => missing([[state.hasPickaxe, 'any pickaxe']]),
    mine_tunnel: state => missing([[state.hasPickaxe, 'any pickaxe']]),
    mine_iron: state => missing([[state.hasStonePickaxe, 'a stone pickaxe or better']]),
    build_house: state => missing([
        [!state.hasHome || state.hasConstructionSite,
            'an unfinished home site (use upgrade_home or name a different blueprint)'],
        [!state.underground, NEEDS_SURFACE],
        [(state.placeableBlocks ?? 0) >= (state.houseBlocks ?? 24),
            `${state.houseBlocks ?? 24} placeable blocks (have ${state.placeableBlocks ?? 0})`],
        [state.readiness?.canBuildHouse !== false,
            `survival readiness (${(state.readiness?.buildHouseBlockedBy ?? []).join(', ')})`]
    ]),
    build_blueprint: state => missing([[state.hasConstructionSite, 'a sited blueprint (design_blueprint first)']]),
    fortify_camp: state => missing([
        [!state.underground, NEEDS_SURFACE],
        [(state.placeableBlocks ?? 0) >= 8,
            `8 placeable blocks (have ${state.placeableBlocks ?? 0})`]
    ]),
    secure_home: state => missing([
        [state.hasHome, 'a built home'],
        [state.canSecureHome, 'a door or 6 planks to make one']
    ]),
    maintain_home: state => missing([[state.hasHome, 'home']]),
    process_materials: state => missing([
        [state.processableMaterial, 'material to process'],
        [(state.fuel ?? 0) > 0, 'fuel'],
        [state.furnaceAvailable, 'furnace']
    ]),
    // Offered by a player, accepted in conversation, AND seen with its own eyes.
    // Anything less is a rumour, and the agent is never told a rumour is ready.
    adopt_home: state => missing([[state.hasVerifiedHomeOffer, 'a verified home offer']]),
    // Finishing a provisional house. Needs both the job and the means — a wall is
    // never opened without the block that closes it again.
    upgrade_home: state => missing([
        [state.hasHome, 'a built home'],
        [state.hasProperMaterial, 'proper material: stone, planks or logs']
    ]),
    return_home: state => missing([[state.hasHome, 'a home to return to']]),
    deposit_items: state => missing([[state.chestNearby, 'a chest within reach']]),
    sleep_in_bed: state => missing([[
        state.bedNearby || state.bedCarried,
        'a nearby or carried bed'
    ]]),
    recover_items: state => missing([[state.hasRecoverableDeath, 'a recent death with dropped items']]),
    collect_items: state => missing([[state.dropNearby, 'a dropped item within reach']]),
    fight: state => missing([[state.hostileInReach, 'a hostile in reach']]),
    hunt_food: state => missing([[!state.underground, NEEDS_SURFACE]]),
    // Deliberately NOT surface-gated: glow berries grow underground, and the whole
    // point of foraging is that it works where hunting cannot. The blocker text is
    // terse by necessity — this list rides a 4096-token context.
    forage: state => missing([[state.forageNearby, 'ripe food growing within reach']]),
    gather_wood: state => missing([[!state.underground, NEEDS_SURFACE]]),
    use_skill: state => missing([[state.hasSkills, 'at least one learned skill']]),
    // Offered whenever torches are held. Whether darkness is worth spending them on
    // is LORE's judgement, not a survival requirement.
    place_torches: state => missing([[(state.torchesHeld ?? 0) > 0, 'torches']])
};

// Actions with no preconditions the world can withhold.
const ALWAYS_AVAILABLE = [
    'craft_tools', 'build_shelter', 'explore',
    'flee', 'idle', 'design_blueprint', 'write_skill'
];

export const KNOWN_ACTIONS = [...new Set([...ALWAYS_AVAILABLE, ...Object.keys(DEPENDENCIES)])].sort();

function missing(checks) {
    const unmet = checks.filter(([satisfied]) => !satisfied).map(([, label]) => label);
    return unmet.length ? unmet.join(', ') : null;
}

export function actionAffordance(state = {}, action) {
    if (!KNOWN_ACTIONS.includes(action)) {
        return { action, ready: false, blockedBy: `${action} is not an action LORE has` };
    }
    const survivalGate = survivalActionAllowed(action, state.survivalPhase ?? {
        active: state.emergencySurvival === true,
        reasons: state.emergencySurvival ? ['legacy_emergency_survival'] : []
    }, {}, state.siteEstablishment ?? null);
    const blockedBy = !survivalGate.allowed
        ? survivalGate.reason
        : DEPENDENCIES[action]?.(state) ?? null;
    return { action, ready: !blockedBy, blockedBy };
}

export function describeAffordances(state = {}) {
    return KNOWN_ACTIONS.map(action => actionAffordance(state, action));
}

const FUEL = ['coal', 'charcoal'];
const PROCESSABLE = new Set([
    'chicken', 'beef', 'porkchop', 'mutton', 'rabbit', 'salmon', 'cod',
    'potato', 'kelp', 'sand', 'red_sand', 'cobblestone', 'cobbled_deepslate'
]);
const STONE_TIER_PICKAXES = ['stone_pickaxe', 'iron_pickaxe', 'diamond_pickaxe', 'netherite_pickaxe'];

// Read the live preconditions off the real bot. `context` supplies the facts the
// planner already computed this cycle (home, construction site, threats) so they are
// not recomputed here and cannot drift from what the rest of the prompt says.
export function affordanceStateFromBot(bot, context = {}) {
    const items = bot?.inventory?.items?.() ?? [];
    const count = name => items.filter(i => i.name === name).reduce((n, i) => n + i.count, 0);
    const has = pred => items.some(pred);
    const logs = items.filter(i => i.name.endsWith('_log')).reduce((n, i) => n + i.count, 0);
    const planks = items.filter(i => i.name.endsWith('_planks')).reduce((n, i) => n + i.count, 0);
    const sticks = count('stick');
    const cobblestone = count('cobblestone') + count('cobbled_deepslate');
    const ironIngots = count('iron_ingot');
    const craftable = logs > 0 || planks >= 2 || cobblestone >= 2 || ironIngots >= 1;
    const blockNearby = matching => !!bot?.findBlock?.({ matching, maxDistance: 6 });
    const state = {
        craftable,
        logs,
        planks,
        sticks,
        cobblestone,
        ironIngots,
        rawIron: count('raw_iron'),
        torchesHeld: count('torch'),
        fuel: items.reduce((n, i) => n + (
            FUEL.includes(i.name) || i.name.endsWith('_planks') || i.name.endsWith('_log')
                ? i.count
                : 0
        ), 0),
        furnaceAvailable: has(i => i.name === 'furnace') || blockNearby(b => b?.name === 'furnace'),
        processableMaterial: has(i => PROCESSABLE.has(i.name)),
        hasPickaxe: has(i => i.name.endsWith('_pickaxe')),
        hasStonePickaxe: has(i => STONE_TIER_PICKAXES.includes(i.name)),
        chestNearby: blockNearby(b => b?.name === 'chest'),
        bedNearby: blockNearby(b => b?.name?.endsWith('_bed')),
        bedCarried: has(i => i.name.endsWith('_bed')),
        canSecureHome: has(i => i.name.endsWith('_door') && i.name !== 'iron_door')
            || items.reduce((n, i) => n
                + (i.name.endsWith('_planks') ? i.count : i.name.endsWith('_log') ? i.count * 4 : 0), 0) >= 6,
        ...context
    };
    state.readiness = context.readiness ?? survivalReadiness({
        foodReserve: context.foodReserve ?? 0,
        hunger: bot?.food ?? 20,
        health: bot?.health ?? 20,
        insideShelter: context.insideShelter === true,
        safeDaylight: context.safeDaylight !== false,
        constructionBlocks: context.placeableBlocks ?? 0,
        requiredConstructionBlocks: context.houseBlocks ?? 24
    });
    return state;
}

// Two lists, because the distinction is the entire point: what will physically run
// if chosen, and what will burn a whole planning cycle on a precondition failure.
export function formatAffordances(affordances = []) {
    const ready = affordances.filter(a => a.ready).map(a => a.action);
    const blocked = affordances.filter(a => !a.ready);
    const lines = [`READY NOW: ${ready.join(', ') || 'nothing'}`];
    if (blocked.length) {
        lines.push('BLOCKED — unmet dependencies:');
        for (const a of blocked) lines.push(`  ${a.action} — needs ${a.blockedBy}`);
    }
    return lines.join('\n');
}
