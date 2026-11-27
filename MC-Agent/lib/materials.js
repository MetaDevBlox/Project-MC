// What a house may be made of, and what "finished" means.
//
// The agent had built exactly ONE house in its entire recorded history (138
// build_shelter attempts against 1 build_house), and the reason was the material:
// starter_cabin demanded 80 COBBLESTONE, which needs a pickaxe, exposed stone, and
// eighty surviving trips. Dirt is hand-diggable and directly underfoot.
//
// So dirt is allowed — and a dirt house is explicitly NOT FINISHED. That is the whole
// design: a roof tonight, a proper house later, and the agent knows the difference.
//
// Import-free on purpose: pure names and arithmetic.

// A finished house may be made of these.
export const PROPER_MATERIALS = new Set([
    'cobblestone', 'mossy_cobblestone', 'stone', 'smooth_stone',
    'stone_bricks', 'mossy_stone_bricks', 'cracked_stone_bricks',
    'deepslate', 'cobbled_deepslate', 'polished_deepslate',
    'deepslate_bricks', 'cracked_deepslate_bricks',
    'deepslate_tiles', 'cracked_deepslate_tiles',
    'bricks', 'nether_bricks', 'red_nether_bricks',
    'blackstone', 'polished_blackstone', 'polished_blackstone_bricks',
    'andesite', 'polished_andesite', 'granite', 'polished_granite',
    'diorite', 'polished_diorite',
    'sandstone', 'cut_sandstone', 'smooth_sandstone', 'red_sandstone',
    'cut_red_sandstone', 'smooth_red_sandstone',
    'packed_mud', 'mud_bricks', 'prismarine', 'prismarine_bricks',
    'dark_prismarine', 'quartz_block', 'smooth_quartz'
]);

// Good enough to enclose a shell tonight; never good enough to call it done.
export const PROVISIONAL_MATERIALS = new Set([
    'dirt', 'coarse_dirt', 'grass_block', 'rooted_dirt'
]);

export function isProperMaterial(name) {
    return PROPER_MATERIALS.has(name)
        || (typeof name === 'string'
            && (name.endsWith('_planks')
                || name.endsWith('_log')
                || name.endsWith('_wood')
                || name.endsWith('_terracotta')
                || name.endsWith('_concrete')));
}

export function isProvisionalMaterial(name) {
    return PROVISIONAL_MATERIALS.has(name);
}

// Anything not in a tier is never built with — notably sand and gravel, which fall
// out of a wall and onto whoever is standing under it.
export function materialTier(name) {
    if (isProperMaterial(name)) return 'proper';
    if (isProvisionalMaterial(name)) return 'provisional';
    return null;
}

// The best material the agent can ACTUALLY finish this build with.
//
// Proper material always beats provisional, however much dirt is held: with enough
// cobblestone the house is built in stone from the start. Dirt wins only when nothing
// proper covers the job, which is exactly when a person would also grab dirt.
// What counts as "blocks I could build this house with", given an inventory list.
//
// Both gates in buildHouse used to disagree with the design policy. The pre-design
// gate counted PROPER material only, so an agent holding 96 dirt measured a stock of
// zero, went mining, and never sited a house at all. The supply gate then counted
// literal 'cobblestone', so even a sited dirt cabin could never be supplied. Passing
// the site's recorded material pins the count to that one block; passing nothing asks
// the broader question — is there ANYTHING here I could build with tonight.
export function buildableStock(items = [], material = null) {
    return items.reduce((n, item) => {
        if (material ? item.name !== material : !materialTier(item.name)) return n;
        return n + (item.count ?? 0);
    }, 0);
}

// When NOTHING covers the whole build, get as far as possible in ONE material.
//
// Falling back to the tier preference here is what sited an 80-cell cabin in
// cobblestone while carrying 61: it placed 24, ran dry, went mining, got stuck, and
// the site was abandoned. Choosing by distance-covered instead minimises both the
// shortfall and the number of supply runs; tier only breaks a tie.
export function furthestMaterial(invCounts = {}, minimum = 0) {
    let best = null;
    for (const [name, count] of Object.entries(invCounts)) {
        if (count < minimum || !materialTier(name)) continue;
        if (!best
            || count > invCounts[best]
            || (count === invCounts[best] && isProperMaterial(name) && !isProperMaterial(best))) {
            best = name;
        }
    }
    return best;
}

export function bestAvailableMaterial(invCounts = {}, needed = 0) {
    if (needed <= 0) return null;
    let proper = null, provisional = null;
    for (const [name, count] of Object.entries(invCounts)) {
        if (count < needed) continue;
        const tier = materialTier(name);
        if (tier === 'proper' && (!proper || count > invCounts[proper])) proper = name;
        else if (tier === 'provisional' && (!provisional || count > invCounts[provisional])) provisional = name;
    }
    return proper ?? provisional;
}
