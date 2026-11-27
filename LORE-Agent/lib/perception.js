// Grounded perception and epistemic boundaries.
// Mineflayer has chunk data for protocol reasons, but LORE's mind should only be
// told about things a player could currently see. Safety code may still react to
// nearby threats; planning and place discovery use these visibility filters.

import vec3Pkg from 'vec3';
const { Vec3 } = vec3Pkg;

const FLUID_RE = /water|lava/;
const SIX_FACES = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]];
const ADJACENT_DISTANCE = 2;
const SURFACE_DIRECTIONS = [
    [1, 0], [-1, 0], [0, 1], [0, -1],
    [1, 1], [1, -1], [-1, 1], [-1, -1]
];

export const POSITION_KIND = Object.freeze({
    SURFACE: 'surface',
    WATER: 'water',
    UNDERGROUND: 'underground',
    OPEN_SHAFT: 'open_shaft',
    PIT: 'pit',
    UNSAFE: 'unsafe'
});

function emptyCell(block) {
    return !!block && block.boundingBox === 'empty' && !FLUID_RE.test(block.name ?? '');
}

function solidTerrain(block) {
    return !!block && block.boundingBox === 'block'
        && !block.name?.endsWith('_leaves')
        && !block.name?.endsWith('_log')
        && !block.name?.endsWith('_wood');
}

function overheadCover(bot, feet) {
    let solid = 0;
    for (let dy = 2; dy <= 9; dy++) {
        const block = bot.blockAt(feet.offset(0, dy, 0));
        if (solidTerrain(block)) solid++;
    }
    return solid >= 2;
}

function median(values) {
    if (!values.length) return null;
    const sorted = [...values].sort((a, b) => a - b);
    return sorted[Math.floor(sorted.length / 2)];
}

// Robust local terrain estimate. The old minimum selected the bottom of a nearby
// pond or ravine and the first replacement selected one tall bank; both could turn
// normal shoreline into an imaginary underground emergency. The median describes
// the ordinary surrounding walkable surface while ignoring either outlier.
export function estimateLocalSurfaceY(bot, origin = bot.entity.position.floored(), {
    radius = 2, maxRise = 96
} = {}) {
    const minY = Number.isFinite(bot.game?.minY) ? bot.game.minY : -64;
    const height = Number.isFinite(bot.game?.height) ? bot.game.height : 384;
    const top = Math.min(minY + height - 1, origin.y + maxRise);
    const bottom = Math.max(minY, origin.y - 2);
    const surfaces = [];

    for (let ring = 1; ring <= radius; ring++) {
        for (const [ux, uz] of SURFACE_DIRECTIONS) {
            for (let y = top; y >= bottom; y--) {
                const floorPos = origin.offset(ux * ring, y - origin.y, uz * ring);
                const floor = bot.blockAt(floorPos);
                if (!solidTerrain(floor)) continue;
                if (!emptyCell(bot.blockAt(floorPos.offset(0, 1, 0)))) continue;
                if (!emptyCell(bot.blockAt(floorPos.offset(0, 2, 0)))) continue;
                surfaces.push(y + 1);
                break;
            }
        }
    }
    return median(surfaces);
}

// A body can climb about this much unaided.
const STEP_UP_REACH = 2;

// Is there an adjacent cell the body can simply STEP UP onto? That is what separates
// a hillside from a hole, and height relative to the neighbours cannot: on a slope
// every neighbour is higher by definition. Live, a body on an open mountainside at
// y=110 below a ~119 peak was classified OPEN_SHAFT purely because the median
// neighbouring surface sat eight blocks above it, so surface recovery chased a target
// reachable only by scaling a cliff — 68 of 71 actions failing on walkable ground.
//
// Deliberately requires a step UP, not merely somewhere to stand. The floor of a 3x3
// pit offers plenty of adjacent footing and is still a pit; only a rising step is
// evidence of a way out.
export function hasAdjacentStepUp(bot, origin, reach = STEP_UP_REACH) {
    for (const [ux, uz] of SURFACE_DIRECTIONS) {
        for (let dy = reach; dy >= 1; dy--) {
            const feet = origin.offset(ux, dy, uz);
            if (!solidTerrain(bot.blockAt(feet.offset(0, -1, 0)))) continue;
            if (!emptyCell(bot.blockAt(feet))) continue;
            if (!emptyCell(bot.blockAt(feet.offset(0, 1, 0)))) continue;
            return true;
        }
    }
    return false;
}

export function classifyPosition(bot, origin = bot.entity.position.floored()) {
    const body = bot.blockAt(origin);
    const head = bot.blockAt(origin.offset(0, 1, 0));
    const floor = bot.blockAt(origin.offset(0, -1, 0));
    if (FLUID_RE.test(body?.name ?? '') || FLUID_RE.test(head?.name ?? '')) return POSITION_KIND.WATER;
    if (overheadCover(bot, origin)) return POSITION_KIND.UNDERGROUND;

    const localSurfaceY = estimateLocalSurfaceY(bot, origin);
    const depth = Number.isFinite(localSurfaceY) ? localSurfaceY - origin.y : 0;
    // Being lower than the surrounding terrain only means "shaft" when there is no
    // way to walk out of it. On a slope every neighbour is higher by definition.
    if (depth >= 4 && !hasAdjacentStepUp(bot, origin)) return POSITION_KIND.OPEN_SHAFT;
    if (depth >= 2 && (!solidTerrain(floor) || !emptyCell(body) || !emptyCell(head))) return POSITION_KIND.PIT;
    if (solidTerrain(floor) && emptyCell(body) && emptyCell(head)) return POSITION_KIND.SURFACE;
    return POSITION_KIND.UNSAFE;
}

export function isUnderground(bot) {
    return classifyPosition(bot) === POSITION_KIND.UNDERGROUND;
}

export function needsSurfaceRecovery(bot) {
    return [POSITION_KIND.WATER, POSITION_KIND.UNDERGROUND, POSITION_KIND.OPEN_SHAFT, POSITION_KIND.PIT]
        .includes(classifyPosition(bot));
}

export function isDrySurfacePosition(bot) {
    if (classifyPosition(bot) !== POSITION_KIND.SURFACE) return false;
    const feet = bot.entity.position.floored();
    for (let dy = 2; dy <= 5; dy++) {
        const above = bot.blockAt(feet.offset(0, dy, 0));
        if (/^(sand|red_sand|gravel|.+_concrete_powder)$/.test(above?.name ?? '')) return false;
    }
    return true;
}

export const STABLE_SURFACE_RADIUS = 2;
export const STABLE_SURFACE_MIN_CONNECTED = 6;
export const STABLE_SURFACE_MIN_SKY_COLUMNS = 3;

function stableStandingCell(bot, feet) {
    const floor = bot.blockAt(feet.offset(0, -1, 0));
    const body = bot.blockAt(feet);
    const head = bot.blockAt(feet.offset(0, 1, 0));
    return solidTerrain(floor) && emptyCell(body) && emptyCell(head)
        && !/^(sand|red_sand|gravel|.+_concrete_powder)$/.test(floor?.name ?? '');
}

function columnSeesSky(bot, feet) {
    for (let dy = 2; dy <= 8; dy++) {
        if (solidTerrain(bot.blockAt(feet.offset(0, dy, 0)))) return false;
    }
    return true;
}

// A single open-sky ledge is not a usable surface. Food search and settlement
// survey need a patch on which the body can take several lateral steps and still
// return, with headroom and more than one view of the sky.
export function inspectStableSurface(bot, origin = bot?.entity?.position?.floored?.(), {
    radius = STABLE_SURFACE_RADIUS,
    minConnected = STABLE_SURFACE_MIN_CONNECTED,
    minSkyColumns = STABLE_SURFACE_MIN_SKY_COLUMNS
} = {}) {
    if (!origin || typeof bot?.blockAt !== 'function') {
        return { stable: false, reason: 'missing_world_probe', connected: 0, skyColumns: 0 };
    }
    if (!stableStandingCell(bot, origin)) {
        return { stable: false, reason: 'origin_not_walkable', connected: 0, skyColumns: 0 };
    }
    const queue = [origin];
    const visited = new Map([[`${origin.x},${origin.y},${origin.z}`, origin]]);
    let deepWaterEdges = 0;
    while (queue.length) {
        const current = queue.shift();
        for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
            let next = null;
            for (const dy of [0, 1, -1]) {
                const candidate = current.offset(dx, dy, dz);
                if (Math.hypot(candidate.x - origin.x, candidate.z - origin.z) > radius) continue;
                if (stableStandingCell(bot, candidate)) {
                    next = candidate;
                    break;
                }
            }
            if (!next) {
                const edge = current.offset(dx, 0, dz);
                const body = bot.blockAt(edge);
                const below = bot.blockAt(edge.offset(0, -1, 0));
                if (/water/.test(`${body?.name ?? ''} ${below?.name ?? ''}`)) {
                    const twoBelow = bot.blockAt(edge.offset(0, -2, 0));
                    if (/water/.test(twoBelow?.name ?? '')) deepWaterEdges++;
                }
                continue;
            }
            const key = `${next.x},${next.y},${next.z}`;
            if (!visited.has(key)) {
                visited.set(key, next);
                queue.push(next);
            }
        }
    }
    const cells = [...visited.values()];
    const skyColumns = cells.filter(cell => columnSeesSky(bot, cell)).length;
    const immediateReturns = cells.filter(cell =>
        Math.abs(cell.x - origin.x) + Math.abs(cell.z - origin.z) === 1).length;
    const reason = cells.length < minConnected ? 'insufficient_connected_ground'
        : immediateReturns < 2 ? 'no_return_path'
            : skyColumns < minSkyColumns ? 'insufficient_sky_visibility'
                : deepWaterEdges > cells.length ? 'deep_water_edge'
                    : null;
    return {
        stable: !reason,
        reason,
        connected: cells.length,
        skyColumns,
        immediateReturns,
        deepWaterEdges,
        cells: cells.map(cell => ({ x: cell.x, y: cell.y, z: cell.z }))
    };
}

export function isStableSurfacePosition(bot, origin) {
    return inspectStableSurface(bot, origin).stable;
}

// Line of sight, cast correctly.
//
// mineflayer's own bot.canSeeBlock (lib/plugins/blocks.js) measures the ray's
// permitted length to the block's CORNER (`headPos.distanceTo(block.position)`)
// while aiming it at the block's CENTRE — so the cast is cut up to sqrt(0.75) ≈
// 0.87 blocks short and terminates before ever testing the target. It reports
// "cannot see" for blocks in plain sight, at every diagonal angle.
export function canSeeBlock(bot, block) {
    if (!block?.position) return false;
    if (!bot.world?.raycast || !bot.entity?.position) return true;
    const eye = bot.entity.position.offset(0, bot.entity.height ?? 1.62, 0);
    const centre = block.position.offset(0.5, 0.5, 0.5);
    const delta = centre.minus(eye);
    const distance = delta.norm();
    // Touching it. The eye sits 1.62 above the feet, so a block one step away is
    // already ~1.5 out and a diagonal neighbour ~1.83; a raycast at this range is
    // numerically fragile and reports false misses against blocks we are leaning on.
    if (distance <= ADJACENT_DISTANCE) return true;
    try {
        // Reach past the centre so the target itself is always inside the cast.
        const hit = bot.world.raycast(eye, delta.scaled(1 / distance), distance + 1);
        return !hit || hit.position.equals(block.position);
    } catch { return false; }
}

// Is this block open to the world on at least one face?
//
// This is the honest test for "could I walk up to this and harvest it", and it is
// what resource targeting needs — as opposed to canSeeBlock, which answers the much
// narrower "is the centre of this block on an unobstructed ray from my eyes right
// now". Ore sealed inside untouched rock has six solid faces and stays invisible, so
// this grants no x-ray; a tree trunk inside its own canopy is exposed and stays
// targetable, which is the whole point.
export function isExposedBlock(bot, block) {
    if (!block?.position || typeof bot.blockAt !== 'function') return false;
    for (const [dx, dy, dz] of SIX_FACES) {
        const neighbour = bot.blockAt(block.position.offset(dx, dy, dz));
        if (!neighbour) continue;                       // unloaded chunk — not proof of a seal
        if (neighbour.boundingBox !== 'block') return true; // air, water, grass, flowers
    }
    return false;
}

// Candidate resources the body could actually go and harvest, nearest first.
//
// Deliberately NOT gated on line of sight. Live evidence: gather_wood found 48 logs
// within 48 blocks, canSeeBlock discarded all 48 because leaves sat in front of the
// trunks, and the agent reported "No reachable trees within 48 blocks" while standing
// beside a forest. Occlusion by foliage is not absence.
export function reachableBlockCandidates(bot, { matching, maxDistance = 32, count = 48 } = {}) {
    if (typeof bot.findBlocks !== 'function') return [];
    const positions = bot.findBlocks({ matching, maxDistance, count }) ?? [];
    const origin = bot.entity?.position;
    return positions
        .map(pos => bot.blockAt(pos))
        .filter(block => block && isExposedBlock(bot, block))
        .sort((a, b) => (origin ? origin.distanceTo(a.position) - origin.distanceTo(b.position) : 0));
}

export function visibleBlockCandidates(bot, { matching, maxDistance = 32, count = 32 } = {}) {
    if (typeof bot.findBlocks !== 'function') return [];
    const positions = bot.findBlocks({ matching, maxDistance, count }) ?? [];
    return positions
        .map(pos => bot.blockAt(pos))
        .filter(block => canSeeBlock(bot, block));
}

export function canSeeEntity(bot, entity) {
    if (!bot.entity?.position || !entity?.position) return false;
    if (!bot.world?.raycast) return true;
    const eye = bot.entity.position.offset(0, 1.62, 0);
    const target = entity.position.offset?.(0, Math.min(1, entity.height ?? 1), 0)
        ?? new Vec3(entity.position.x, entity.position.y + 0.8, entity.position.z);
    const delta = target.minus(eye);
    const distance = delta.norm();
    if (distance <= 0.1) return true;
    try {
        const hit = bot.world.raycast(eye, delta.scaled(1 / distance), distance);
        return !hit;
    } catch { return false; }
}

export function visibleEntities(bot, predicate = () => true, range = 32) {
    if (!bot.entity) return [];
    return Object.values(bot.entities ?? {}).filter(entity => entity?.position
        && bot.entity.position.distanceTo(entity.position) <= range
        && predicate(entity)
        && canSeeEntity(bot, entity));
}

export function nearestVisibleEntity(bot, predicate = () => true, range = 32) {
    const entities = visibleEntities(bot, predicate, range);
    return entities.sort((a, b) => bot.entity.position.distanceTo(a.position)
        - bot.entity.position.distanceTo(b.position))[0] ?? null;
}

const siteCache = new WeakMap();

export function assessLocalSite(bot, { range = 32, cacheMs = 10000 } = {}) {
    const cached = siteCache.get(bot);
    if (cached && Date.now() - cached.at < cacheMs
        && bot.entity?.position?.distanceTo?.(cached.position) < 4) return cached.site;
    const logs = visibleBlockCandidates(bot, {
        matching: block => block?.name?.endsWith('_log'), maxDistance: range, count: 32
    });
    const stone = visibleBlockCandidates(bot, {
        matching: block => /^(stone|cobblestone|deepslate|sandstone)$/.test(block?.name ?? ''),
        maxDistance: range, count: 32
    });
    const water = visibleBlockCandidates(bot, {
        matching: block => block?.name?.includes('water'), maxDistance: range, count: 32
    });
    const entities = visibleEntities(bot, () => true, range);
    const animals = entities.filter(entity => entity.type === 'animal' || entity.type === 'water_creature');
    const feet = bot.entity.position.floored();
    const observedGround = SURFACE_DIRECTIONS.filter(([dx, dz]) =>
        /grass_block|dirt|sand|stone|podzol|mycelium/.test(
            bot.blockAt(feet.offset(dx, -1, dz))?.name ?? '')).length;
    const site = {
        positionKind: classifyPosition(bot),
        evidence: logs.length + stone.length + water.length + entities.length + observedGround,
        visibleLogs: logs.length,
        visibleStone: stone.length,
        visibleWater: water.length,
        visibleAnimals: animals.length,
        animalSpecies: [...new Set(animals.map(entity => entity.name))],
        observedGround
    };
    siteCache.set(bot, { at: Date.now(), position: bot.entity.position.clone(), site });
    return site;
}

export function formatSiteAssessment(site) {
    if (!site || site.evidence === 0) return 'Local site quality: UNKNOWN (not enough visible evidence).';
    const resources = [
        `${site.visibleLogs} visible logs`,
        `${site.visibleAnimals} visible food animals${site.animalSpecies.length ? ` (${site.animalSpecies.join(', ')})` : ''}`,
        `${site.visibleStone} visible stone`,
        `${site.visibleWater} visible water blocks`
    ];
    return `Observed local site (${site.positionKind}): ${resources.join('; ')}. Unseen resources remain UNKNOWN.`;
}
