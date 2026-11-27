// What the body must never be without, what it may bank, and what it may throw away.
//
// Nothing in this agent had any notion of a full inventory. It accumulated from world
// start until all 36 slots were occupied — 165 birch logs, 61 cobblestone, and about
// seven slots of single items like one dripleaf, one sapling, three rabbit hide — and
// then every form of acquisition silently stopped. Mining, foraging, hunting and the
// opportunistic prospector all kept "succeeding" while nothing could enter the bag.
//
// This module is the FLOOR, not the decision. It answers only "is the body about to be
// paralysed, and what is safe to let go of" — never "what should I collect". Which
// items go in which chest, and when to make the trip, stay the agent's to choose.
export const INVENTORY_SLOTS = 36;
const UNSTACKABLE = /(_pickaxe|_axe|_shovel|_sword|_hoe|_helmet|_chestplate|_leggings|_boots|_bed|_door|_boat|_bucket|shield|bow|totem)$/;

// Losing any of these can end a run, so they are never shed under any pressure —
// the tool tier gates all mining, and food is the difference between a bad hour and
// a death. The agent may still CHOOSE to bank spares in a chest; it may not be made
// to drop them by a full bag.
const NEVER_SHED = [
    /(_pickaxe|_axe|_shovel|_sword|_hoe)$/,
    /(_helmet|_chestplate|_leggings|_boots)$/,
    /^(shield|bow|crossbow|arrow|totem_of_undying)$/,
    /(_bed|_door)$/,
    /^(crafting_table|furnace|chest|barrel|torch|coal|charcoal)$/,
    /(_log|_planks|cobblestone|_ingot|raw_|_ore|diamond|emerald|lapis|redstone|obsidian)/,
    // Food in every form. A body that throws away dinner to carry gravel has not
    // solved its problem, it has traded it for a worse one.
    /^(cooked_|raw_)/,
    /^(beef|porkchop|mutton|chicken|rabbit|cod|salmon|bread|apple|carrot|potato|beetroot|melon_slice|sweet_berries|glow_berries|dried_kelp)$/
];

// Explicitly low-value: decorative, duplicated, or freely re-gathered. Only these are
// ever dropped, so the policy cannot discard something that mattered — an unlisted
// item is kept by default.
const SHEDDABLE = [
    /(_sapling|_leaves|_flower|_roots|dripleaf|fern|grass|seagrass|kelp|vine|moss)/,
    /^(oak_sapling|birch_sapling|spruce_sapling|dandelion|poppy|azure_bluet|cornflower)$/,
    /_seeds$/,
    /^(dirt|coarse_dirt|rooted_dirt|gravel|sand|red_sand|granite|diorite|andesite|tuff|clay|flint)$/,
    /^(rabbit_hide|leather|feather|string|bone|egg|ink_sac|rotten_flesh|stick)$/,
    /_wool$/
];

const matches = (name, patterns) => patterns.some(re => re.test(String(name)));

export function isProtectedItem(name) {
    return matches(name, NEVER_SHED);
}

export function slotsUsed(items = []) {
    let slots = 0;
    for (const item of items) {
        if (!item?.name) continue;
        const stack = UNSTACKABLE.test(item.name) ? 1 : (item.stackSize ?? 64);
        slots += Math.max(1, Math.ceil((item.count ?? 0) / stack));
    }
    return slots;
}

export function inventoryFull(items = [], slots = INVENTORY_SLOTS) {
    return slotsUsed(items) >= slots;
}

// What may be dropped, worst first: never protected, and the smallest piles go first
// because a single dripleaf frees exactly as much room as a stack of gravel.
export function shedOrder(items = []) {
    return items
        .filter(item => item?.name
            && !isProtectedItem(item.name)
            && matches(item.name, SHEDDABLE))
        .sort((a, b) => (a.count ?? 0) - (b.count ?? 0));
}

// What is worth banking in a chest. Tools, weapons, armour and a working larder stay
// on the body; bulk and surplus go in the box. This is a SUGGESTION the agent may
// override — it exists so "put things away" is never blocked for want of a list.
export const FOOD_TO_CARRY = 8;
export const BULK_KEEP = 64;

export function depositOrder(items = [], { foodToCarry = FOOD_TO_CARRY, bulkKeep = BULK_KEEP } = {}) {
    const banked = [];
    for (const item of items) {
        if (!item?.name) continue;
        const name = item.name;
        // Tools, weapons and armour are what the body works with — never banked
        // automatically, however many spares are carried.
        if (/(_pickaxe|_axe|_shovel|_sword|_hoe|_helmet|_chestplate|_leggings|_boots|shield|bow)$/.test(name)) continue;
        const isFood = /^(cooked_|raw_)/.test(name)
            || /^(beef|porkchop|mutton|chicken|rabbit|cod|salmon|bread|apple|carrot|potato|beetroot|melon_slice|sweet_berries|glow_berries|dried_kelp)$/.test(name);
        const keep = isFood ? foodToCarry : bulkKeep;
        const surplus = (item.count ?? 0) - keep;
        if (surplus > 0) banked.push({ name, count: surplus });
    }
    return banked.sort((a, b) => b.count - a.count);
}
