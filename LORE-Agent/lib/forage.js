// Food that grows. The agent's only way to eat was to kill something: three in-game
// days produced ZERO food items and a death at food 0 / hp 1, because no animal ever
// came within 48 blocks. Meanwhile it carried a prompt telling it that "berries,
// melons, carrots, potatoes... can support permanent food systems" — knowledge with no
// matching hand. Foraging is that hand: food taken from the world without combat, a
// crafting chain, or a furnace.
//
// Scope is deliberately DIRECTLY EDIBLE only. Wheat is excluded because it feeds a
// crafting step, and mushrooms because raw mushrooms are not food without a bowl —
// offering either would send a starving agent on an errand it cannot finish.
//
// Import-free on purpose: block names and arithmetic, so drives, planner and actions
// can all ask the same question and get the same answer.

// Ripeness is a block STATE, not a guess:
//   sweet_berry_bush  age 0-3, berries from age 2
//   carrots/potatoes  age 0-7, mature at 7
//   beetroots         age 0-3, mature at 3
//   melon             no state — always harvestable
//   cave_vines        a `berries` flag rather than an age
export const FORAGE_SOURCES = Object.freeze({
    sweet_berry_bush: { item: 'sweet_berries', ripeAge: 2 },
    carrots: { item: 'carrot', ripeAge: 7 },
    potatoes: { item: 'potato', ripeAge: 7 },
    beetroots: { item: 'beetroot', ripeAge: 3 },
    melon: { item: 'melon_slice' },
    cave_vines: { item: 'glow_berries', needsBerries: true },
    cave_vines_plant: { item: 'glow_berries', needsBerries: true }
});

// How far a hungry body will walk for a meal. Matches hunt_food's 48-block prey sweep
// so neither option looks artificially closer than the other.
export const FORAGE_RADIUS = 48;

function properties(block) {
    try { return block?.getProperties?.() ?? null; } catch { return null; }
}

// Named state first; some versions/servers hand back only the raw state index.
function ageOf(block) {
    const props = properties(block);
    const named = props?.age ?? props?.Age;
    if (named !== undefined && named !== null && named !== '') return Number(named);
    if (Number.isFinite(block?.metadata)) return Number(block.metadata);
    return null;
}

function carryingBerries(block) {
    const value = properties(block)?.berries;
    return value === true || value === 'true';
}

// The item this block would actually drop right now, or null. Unripe is null on
// purpose: pulling a seedling wastes the crop AND the walk, and breaking a berry bush
// that carries nothing destroys a renewable source for no food at all.
export function forageYield(block) {
    const spec = FORAGE_SOURCES[block?.name];
    if (!spec) return null;
    if (spec.needsBerries) return carryingBerries(block) ? spec.item : null;
    if (spec.ripeAge === undefined) return spec.item;
    const age = ageOf(block);
    return age !== null && age >= spec.ripeAge ? spec.item : null;
}

export function isForageableName(name) {
    return Object.prototype.hasOwnProperty.call(FORAGE_SOURCES, name);
}

export function isForageable(block) {
    return forageYield(block) !== null;
}

// Ripe food only, nearest first — a starving body should not walk past a bush to
// reach a farm.
//
// `exclude` removes targets already proven unroutable. Exposed is NOT reachable:
// glow-berry vines across a cave void are plainly visible and completely unwalkable.
// Without this the same unreachable vines were re-picked every cycle, and the planner
// kept telling the spine "food is within reach" — so the agent climbed to the surface
// to hunt, walked back down toward vines it could never touch, and repeated.
export function ripeForageBlocks(blocks, position, { exclude = null } = {}) {
    if (!Array.isArray(blocks) || !position) return [];
    return blocks
        .filter(block => !(exclude && block?.position && exclude(block.position)))
        .map(block => ({ block, item: forageYield(block) }))
        .filter(found => found.item)
        .map(found => ({
            ...found,
            distance: Math.hypot(
                (found.block.position?.x ?? 0) - position.x,
                (found.block.position?.y ?? 0) - position.y,
                (found.block.position?.z ?? 0) - position.z
            )
        }))
        .sort((a, b) => a.distance - b.distance);
}
