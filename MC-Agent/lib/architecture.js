// Module 3 — the Architectural Grammar Engine (user-authored brief, 2026-07-19).
// A deterministic geometric compiler: LORE emits a tiny parametric layout
// (shape, dimensions, palette, purpose) and math projects it into a relative 3D
// block displacement matrix. The 3B core never draws geometry — it makes the
// architectural CHOICES, and the compiler guarantees the walls meet.
//
// Also owns: blueprint persistence (memory/blueprints/ — a SUBDIRECTORY, so
// reset-world's top-level-files-only archive pass leaves it alone and LORE's
// unique designs persist across world resets, per the brief), the persistent
// build site (memory/.buildsite.json — a half-built house survives restarts),
// and the schema-constrained design ritual.

import fs from 'node:fs/promises';
import path from 'node:path';
import * as llm from './llm.js';
import { atomicWriteJSON } from './util.js';
import { bestAvailableMaterial, furthestMaterial, isProvisionalMaterial } from './materials.js';
import { bestSiteCandidate } from './site-prep.js';
import { DATA_DIR, BASE_DIR } from './runtime-paths.js';

export const SHAPES = ['hollow_box', 'hollow_cylinder', 'solid_platform'];
export const CAPS = { radius: [2, 8], width: [3, 13], depth: [3, 13], height: [1, 10], maxBlocks: 600 };
export const STARTER_BLUEPRINT_MAX_BLOCKS = 80;

// Enough to start a shell even when the full build is not yet funded — the site is
// resumable, so beginning is better than waiting for a perfect stock. Mirrors
// CONSTRUCTION_BATCH_BLOCKS in actions.js, which cannot be imported here without
// creating a cycle.
export const CONSTRUCTION_BATCH_MINIMUM = 24;

// --- The geometric compiler (pure) ------------------------------------------------

function dim(v, [lo, hi], label) {
    const n = Math.trunc(Number(v));
    if (!Number.isFinite(n)) throw new Error(`layout: ${label} is not a number`);
    if (n < lo || n > hi) throw new Error(`layout: ${label} ${n} is outside ${lo}..${hi}`);
    return n;
}

// layout -> { cells: [{dx,dy,dz,role}], needs: {role: count} }
// Anchor convention: min-corner at ground level; deterministic bottom-up order.
export function compileLayout(layout) {
    if (!layout || typeof layout !== 'object') throw new Error('layout: not an object');
    if (!SHAPES.includes(layout.shape)) throw new Error(`layout: unknown shape "${layout.shape}"`);
    const cells = [];
    const put = (dx, dy, dz, role) => cells.push({ dx, dy, dz, role });

    if (layout.shape === 'solid_platform') {
        const w = dim(layout.width, CAPS.width, 'width');
        const d = dim(layout.depth, CAPS.depth, 'depth');
        for (let x = 0; x < w; x++) for (let z = 0; z < d; z++) put(x, 0, z, 'foundation');
    } else if (layout.shape === 'hollow_box') {
        const w = dim(layout.width, CAPS.width, 'width');
        const d = dim(layout.depth, CAPS.depth, 'depth');
        const h = dim(layout.height, CAPS.height, 'height');
        if (h < 3) throw new Error('layout: height must be at least 3 for a hollow shape');
        const doorway = layout.doorway !== false;
        const roof = layout.roof !== false;
        const doorX = Math.floor(w / 2);
        // A real floor is part of the structure. The old perimeter-only
        // foundation inherited grass, snow, holes, and emergency digs as the
        // cabin floor, so a mathematically complete house could still be a mess.
        for (let x = 0; x < w; x++) {
            for (let z = 0; z < d; z++) put(x, 0, z, 'foundation');
        }
        for (let x = 0; x < w; x++) {
            for (let z = 0; z < d; z++) {
                const onPerimeter = x === 0 || x === w - 1 || z === 0 || z === d - 1;
                if (!onPerimeter) continue;
                const corner = (x === 0 || x === w - 1) && (z === 0 || z === d - 1);
                for (let y = 1; y < h; y++) {
                    // Floor is y=0; feet/head clearance is y=1/2.
                    if (doorway && x === doorX && z === 0 && (y === 1 || y === 2)) continue;
                    put(x, y, z, corner ? 'accents' : 'walls');
                }
            }
        }
        if (roof) for (let x = 0; x < w; x++) for (let z = 0; z < d; z++) put(x, h, z, 'roof');
    } else { // hollow_cylinder
        const r = dim(layout.radius, CAPS.radius, 'radius');
        const h = dim(layout.height, CAPS.height, 'height');
        if (h < 3) throw new Error('layout: height must be at least 3 for a hollow shape');
        const doorway = layout.doorway !== false;
        const roof = layout.roof !== false;
        for (let dx = -r; dx <= r; dx++) {
            for (let dz = -r; dz <= r; dz++) {
                const dist = Math.hypot(dx, dz);
                const x = dx + r, z = dz + r; // shift to min-corner coords
                if (Math.round(dist) <= r) put(x, 0, z, 'foundation');
                if (Math.round(dist) === r) {
                    const cardinal = dz === 0 || dx === 0; // four axis pillars
                    for (let y = 1; y < h; y++) {
                        if (doorway && dx === r && dz === 0 && (y === 1 || y === 2)) continue;
                        put(x, y, z, cardinal ? 'accents' : 'walls');
                    }
                }
                if (roof && Math.round(dist) <= r) put(x, h, z, 'roof');
            }
        }
    }

    if (cells.length > CAPS.maxBlocks) {
        throw new Error(`layout: ${cells.length} blocks exceeds the ${CAPS.maxBlocks}-block cap — shrink it`);
    }
    const needs = {};
    for (const c of cells) needs[c.role] = (needs[c.role] ?? 0) + 1;
    cells.sort((a, b) => a.dy - b.dy || a.dz - b.dz || a.dx - b.dx);
    return { cells, needs };
}

function layoutBounds(layout) {
    if (layout.shape === 'hollow_cylinder') {
        const size = Math.trunc(Number(layout.radius)) * 2 + 1;
        return { width: size, depth: size, height: Math.trunc(Number(layout.height)) };
    }
    return {
        width: Math.trunc(Number(layout.width)),
        depth: Math.trunc(Number(layout.depth)),
        height: Math.trunc(Number(layout.height))
    };
}

function at(anchor, dx, dy, dz) {
    if (typeof anchor?.offset === 'function') return anchor.offset(dx, dy, dz);
    return { x: anchor.x + dx, y: anchor.y + dy, z: anchor.z + dz };
}

function solid(block) { return !!block && block.boundingBox === 'block'; }

// Small plants have no collision box, but "non-solid" is not the same thing as a
// clean home interior. Keep this deliberately botanical so torches, doors, and
// other useful non-solid furnishings are never mistaken for weeds.
const VEGETATION_RE = /(?:^|_)(?:grass|fern|mushroom|dandelion|poppy|orchid|allium|azure_bluet|tulip|oxeye_daisy|cornflower|lily_of_the_valley|wither_rose|torchflower|pitcher_plant|dead_bush|sapling|vine|roots|sprouts|seagrass)$/;
export function isVegetationObstruction(block) {
    return !!block && block.boundingBox === 'empty' && VEGETATION_RE.test(block.name ?? '');
}

export function doorwayCells(layout) {
    if (layout.doorway === false || layout.shape === 'solid_platform') return [];
    if (layout.shape === 'hollow_box') {
        const x = Math.floor(Number(layout.width) / 2);
        return [{ dx: x, dy: 1, dz: 0 }, { dx: x, dy: 2, dz: 0 }];
    }
    const r = Number(layout.radius);
    return [{ dx: r * 2, dy: 1, dz: r }, { dx: r * 2, dy: 2, dz: r }];
}

export function homeFixtureTargets(layout, anchor) {
    const { width: w, depth: d } = layoutBounds(layout);
    let coords;
    if (layout.shape === 'hollow_box') {
        coords = [[1, 1], [w - 2, 1], [1, d - 2], [w - 2, d - 2]];
    } else {
        const cx = Math.floor(w / 2), cz = Math.floor(d / 2);
        coords = [[cx, cz], [cx - 1, cz], [cx, cz - 1], [cx - 1, cz - 1]];
    }
    const seen = new Set();
    return coords
        .filter(([x, z]) => x >= 0 && z >= 0 && x < w && z < d)
        .filter(([x, z]) => {
            const key = `${x},${z}`;
            if (seen.has(key)) return false;
            seen.add(key);
            return true;
        })
        .map(([x, z]) => at(anchor, x, 1, z));
}

// Inspect the physical world. A completion cursor is bookkeeping; this report is
// the truth used for repair, milestone recording, and home registration.
export function verifyStructure(bot, layout, anchor, {
    requiredFixtures = ['crafting_table', 'furnace', 'chest'],
    requirePalette = false
} = {}) {
    const { cells } = compileLayout(layout);
    const missingCells = [];
    const wrongMaterialCells = [];
    for (let index = 0; index < cells.length; index++) {
        const cell = cells[index];
        const block = bot.blockAt(at(anchor, cell.dx, cell.dy, cell.dz));
        if (!solid(block)) {
            missingCells.push({ index, ...cell });
        } else if (requirePalette) {
            const expected = preferredMaterialForRole(layout, cell.role);
            if (expected && block.name !== expected) {
                wrongMaterialCells.push({ index, ...cell, found: block.name, expected });
            }
        }
    }

    const blockedDoorway = doorwayCells(layout).filter(cell =>
        solid(bot.blockAt(at(anchor, cell.dx, cell.dy, cell.dz))));
    const { width: w, depth: d, height: h } = layoutBounds(layout);
    let stableFloorCells = 0;
    let footprintCells = 0;
    let navigableColumns = 0;
    const blockedInterior = [];
    const interiorVegetation = [];
    const fixtures = new Set();
    for (let x = 0; x < w; x++) {
        for (let z = 0; z < d; z++) {
            const inFootprint = layout.shape === 'hollow_box'
                || Math.round(Math.hypot(x - Math.floor(w / 2), z - Math.floor(d / 2))) <= Number(layout.radius);
            if (!inFootprint) continue;
            footprintCells++;
            if (solid(bot.blockAt(at(anchor, x, 0, z)))) stableFloorCells++;
            const interior = layout.shape === 'hollow_box'
                ? x > 0 && x < w - 1 && z > 0 && z < d - 1
                : Math.hypot(x - Math.floor(w / 2), z - Math.floor(d / 2)) < Number(layout.radius) - 0.25;
            const feetBlock = bot.blockAt(at(anchor, x, 1, z));
            const headBlock = bot.blockAt(at(anchor, x, 2, z));
            const fixtureAtFeet = requiredFixtures.includes(feetBlock?.name);
            if (interior && isVegetationObstruction(feetBlock)) {
                interiorVegetation.push({ dx: x, dy: 1, dz: z, found: feetBlock.name });
            }
            if (interior && isVegetationObstruction(headBlock)) {
                interiorVegetation.push({ dx: x, dy: 2, dz: z, found: headBlock.name });
            }
            if (interior && !solid(feetBlock) && !solid(headBlock)) navigableColumns++;
            if (interior && ((solid(feetBlock) && !fixtureAtFeet) || solid(headBlock))) {
                if (solid(feetBlock) && !fixtureAtFeet) blockedInterior.push({ dx: x, dy: 1, dz: z });
                if (solid(headBlock)) blockedInterior.push({ dx: x, dy: 2, dz: z });
            }
            for (let y = 1; y < h; y++) {
                const name = bot.blockAt(at(anchor, x, y, z))?.name;
                if (requiredFixtures.includes(name)) fixtures.add(name);
            }
        }
    }

    const missingFixtures = requiredFixtures.filter(name => !fixtures.has(name));
    const pendingCells = [...missingCells, ...wrongMaterialCells].sort((a, b) => a.index - b.index);
    const structureComplete = pendingCells.length === 0;
    const doorwayClear = blockedDoorway.length === 0;
    const floorStable = stableFloorCells === footprintCells;
    const interiorNavigable = navigableColumns >= Math.min(4, Math.max(1, (w - 2) * (d - 2) - requiredFixtures.length));
    const usable = layout.shape !== 'solid_platform'
        && layout.roof !== false
        && layout.doorway !== false
        && structureComplete
        && doorwayClear
        && floorStable
        && blockedInterior.length === 0
        && interiorVegetation.length === 0
        && interiorNavigable;
    const homeReady = usable && missingFixtures.length === 0;

    return {
        structureComplete,
        usable,
        homeReady,
        missingCells,
        wrongMaterialCells,
        pendingCells,
        blockedDoorway,
        blockedInterior,
        interiorVegetation,
        missingFixtures,
        floorStable,
        interiorNavigable,
        navigableColumns,
        verifiedCells: cells.length - pendingCells.length,
        totalCells: cells.length
    };
}

// --- Palette mapping filter (pure) ------------------------------------------------
// Generic role keys -> absolute block ids, validated against inventory: prefer the
// layout's requested material when the stock covers the need; otherwise substitute
// the largest held placeable stack; report honest per-role shortfalls either way.
// invCounts must already be filtered to placeable blocks by the caller.
const ROLE_MATERIAL_KEYS = {
    foundation: 'foundation_material', walls: 'wall_material',
    accents: 'accent_material', roof: 'roof_material'
};

export function preferredMaterialForRole(layout, role) {
    if (role === 'roof') return layout?.roof_material ?? layout?.foundation_material;
    return layout?.[ROLE_MATERIAL_KEYS[role]];
}

export function layoutPalette(layout) {
    return {
        foundation: preferredMaterialForRole(layout, 'foundation') ?? null,
        walls: preferredMaterialForRole(layout, 'walls') ?? null,
        accents: preferredMaterialForRole(layout, 'accents') ?? null,
        roof: preferredMaterialForRole(layout, 'roof') ?? null
    };
}

// One structure, one material. The earlier "patchwork shell" came from MIXING
// materials, not from dirt — a layout materialised to a single block and verified
// against that block produces a clean house whatever the block is.
export function materialiseLayout(layout, material) {
    if (!material) return layout;
    return {
        ...layout,
        foundation_material: material,
        wall_material: material,
        accent_material: material,
        roof_material: material
    };
}

export function paletteFor(needs, layout, invCounts) {
    const assignment = {};
    const shortfall = {};
    const remaining = { ...invCounts };
    for (const role of Object.keys(needs)) {
        const want = preferredMaterialForRole(layout, role);
        const need = needs[role];
        let pick = null;
        if (want && (remaining[want] ?? 0) > 0) {
            // The agent CHOSE this material. Even a partial stock is honored — the
            // shortfall below tells the mind what to gather rather than silently
            // overriding an aesthetic decision with dirt.
            pick = want;
        } else {
            const stacks = Object.entries(remaining).sort((a, b) => b[1] - a[1]);
            pick = (stacks.find(([, c]) => c >= need) ?? stacks[0] ?? [want ?? 'cobblestone', 0])[0];
        }
        assignment[role] = pick;
        const have = remaining[pick] ?? 0;
        if (have < need) shortfall[role] = need - have;
        remaining[pick] = Math.max(0, have - need);
    }
    return { assignment, shortfall };
}

// --- Blueprint persistence --------------------------------------------------------

export const BUILTIN_BLUEPRINTS = {
    starter_cabin: {
        name: 'starter_cabin', shape: 'hollow_box', width: 5, depth: 5, height: 3,
        foundation_material: 'cobblestone', wall_material: 'cobblestone',
        accent_material: 'cobblestone', roof_material: 'cobblestone', doorway: true, roof: true,
        purpose: 'a first proper cabin with room to live in'
    },
    lookout_tower: {
        name: 'lookout_tower', shape: 'hollow_cylinder', radius: 3, height: 7,
        foundation_material: 'cobblestone', wall_material: 'cobblestone',
        accent_material: 'oak_log', roof_material: 'cobblestone', doorway: true, roof: true,
        purpose: 'a watchtower to see danger coming'
    }
};

let memoryDir = DATA_DIR;
const blueprintsDir = () => path.join(memoryDir, 'blueprints');
const siteFile = () => path.join(memoryDir, '.buildsite.json');

const EMPTY_SITE = {
    blueprint: null, anchor: null, phase: null, cursor: 0, placed: 0, total: 0,
    lifecycle: null, survey: null, attempts: {}, startedDay: null, material: null,
    palette: null, completions: [], abandoned: []
};
let site = { ...EMPTY_SITE };

export async function initArchitecture(baseDir = BASE_DIR) {
    memoryDir = path.join(baseDir, 'memory');
    site = { ...EMPTY_SITE, completions: [], abandoned: [] };
    await fs.mkdir(blueprintsDir(), { recursive: true }).catch(() => {});
    try {
        const loaded = JSON.parse(await fs.readFile(siteFile(), 'utf-8'));
        if (loaded && typeof loaded === 'object') site = { ...EMPTY_SITE, ...loaded };
    } catch { /* first run */ }
}

function slug(name) {
    return String(name ?? '').toLowerCase().replace(/[^a-z0-9_-]/g, '_').slice(0, 40);
}

export async function saveBlueprint(layout) {
    compileLayout(layout); // never persist an uncompilable design
    const name = slug(layout.name);
    if (!name) throw new Error('blueprint: unusable name');
    await atomicWriteJSON(path.join(blueprintsDir(), `${name}.json`), { ...layout, name });
    return name;
}

export async function loadBlueprint(name) {
    const n = slug(name);
    try {
        return JSON.parse(await fs.readFile(path.join(blueprintsDir(), `${n}.json`), 'utf-8'));
    } catch {
        return BUILTIN_BLUEPRINTS[n] ?? null;
    }
}

export async function listBlueprints() {
    const designed = (await fs.readdir(blueprintsDir()).catch(() => []))
        .filter(f => f.endsWith('.json')).map(f => f.replace(/\.json$/, ''));
    return [...new Set([...Object.keys(BUILTIN_BLUEPRINTS), ...designed])];
}

// --- The build site ---------------------------------------------------------------

function saveSite() { return atomicWriteJSON(siteFile(), site).catch(() => { /* best effort */ }); }

// `provisional` is DERIVED, never stored: the material is the fact, and "is this house
// finished" is a question asked of that fact. An unknown material is not dirt — never
// invent an upgrade job for a house that may already be stone.
export function siteState() {
    const palette = site.palette ?? (site.material
        ? { foundation: site.material, walls: site.material, accents: site.material, roof: site.material }
        : null);
    const provisional = palette
        ? Object.values(palette).some(isProvisionalMaterial)
        : isProvisionalMaterial(site.material);
    return { ...site, palette, provisional };
}

// One line saying whether the cabin can progress, and if not, what is stopping it.
//
// buildHouseBlockedBy was only ever reported when build_house actually RAN. When the
// spine never selected it, or the readiness gate refused it silently, nothing said
// so anywhere — a whole world reached 1,482 actions and 0 verified cabin cells with
// no log line explaining it. Emitted only when the text CHANGES, so it stays
// readable rather than becoming per-cycle noise.
export function buildStatusLine({ site = {}, readiness = {} } = {}) {
    const where = site.blueprint
        ? `${site.blueprint} ${site.placed ?? 0}/${site.total ?? 0}`
            + `${site.lifecycle ? ` (${site.lifecycle})` : ''}`
        : 'no site yet';
    const blockers = readiness.buildHouseBlockedBy ?? [];
    const verdict = readiness.canBuildHouse
        ? 'ready to build'
        : `blocked on ${blockers.length ? blockers.join(', ') : 'unknown'}`;
    return `BUILD_STATUS ${where} — ${verdict}`;
}

// Inside this many blocks the home is close enough that distance is not the point.
export const HOME_NEARBY_RADIUS = 24;

// What the home still owes, legible from anywhere. Fixtures can only be OBSERVED
// within ~20 blocks, so a body far away had no way to know its house was unfinished:
// live, the agent mined for hours 300 blocks out, carrying 16 torches and 2 doors,
// while its own cabin had no chest and no light. BUILD_STATUS said "no site yet",
// because the build really was done — only the furnishing was not.
//
// This states facts and distance. Whether to walk back, and when, is the agent's call.
export function homeStatusLine({ home = null, outstanding = null, position = null } = {}) {
    if (!home) return null;
    const at = `HOME ${home.x},${home.y},${home.z}`;
    const distance = position
        ? Math.round(Math.hypot(home.x - position.x, home.z - position.z))
        : null;
    const far = distance !== null && distance > HOME_NEARBY_RADIUS
        ? ` — ${distance} blocks away`
        : '';
    // Never observed is not the same as nothing owed. Fixtures can only be seen from
    // close by, so an all-clear that was never checked would both be a fabrication and
    // remove the one reason to go and look.
    if (outstanding === null || outstanding === undefined) {
        return `${at}${far} — fixtures unverified since it was built; check when next nearby`;
    }
    const owed = outstanding.filter(Boolean);
    return owed.length
        ? `${at}${far} — still needs ${owed.join(', ')}`
        : `${at}${far} — finished`;
}

// The volume around an active site whose block changes are worth keeping in an
// outcome record. Derived from the anchor rather than the compiled layout so the
// executor can ask for it on every action without a blueprint read; generous
// enough to cover any starter footprint plus its working apron.
export const SITE_EVIDENCE_MARGIN = 8;

export function siteEvidenceArea(active = siteState(), margin = SITE_EVIDENCE_MARGIN) {
    const anchor = active?.anchor;
    if (!active?.blueprint || !anchor
        || ![anchor.x, anchor.y, anchor.z].every(Number.isFinite)) return null;
    return {
        min: { x: anchor.x - margin, y: anchor.y - 3, z: anchor.z - margin },
        max: { x: anchor.x + margin, y: anchor.y + margin, z: anchor.z + margin }
    };
}

export function lockSite({ blueprint, anchor, total, day, material = null, palette = null }) {
    const resolvedPalette = palette ?? (material
        ? { foundation: material, walls: material, accents: material, roof: material }
        : null);
    site = {
        ...site, blueprint, anchor, total, material, palette: resolvedPalette,
        phase: 'building', lifecycle: 'surveyed', cursor: 0, placed: 0,
        attempts: {}, startedDay: day
    };
    saveSite();
}

export function updateSite(fields) {
    Object.assign(site, fields);
    if ((site.placed ?? 0) > 0 && !['functional', 'complete'].includes(site.lifecycle)) {
        site.lifecycle = site.placed >= site.total ? 'functional' : 'in_progress';
    } else if ((site.placed ?? 0) === 0 && site.blueprint && !site.lifecycle) {
        site.lifecycle = 'surveyed';
    }
    saveSite();
}

export function completeSite({ day }) {
    if (site.blueprint) {
        // The material rides along into the completion record. Once the site is
        // cleared this is the only surviving answer to "what is my house made of",
        // and upgrade_home is the job that question exists to schedule.
        site.completions.push({
            name: site.blueprint, anchor: site.anchor, day, placed: site.placed,
            total: site.total, material: site.material, palette: site.palette,
            lifecycle: 'complete'
        });
        while (site.completions.length > 24) site.completions.shift();
    }
    site = {
        ...site, blueprint: null, anchor: null, phase: null, cursor: 0, placed: 0,
        total: 0, lifecycle: null, survey: null, attempts: {}, startedDay: null,
        material: null, palette: null
    };
    saveSite();
}

export function clearSite() {
    site = {
        ...site, blueprint: null, anchor: null, phase: null, cursor: 0, placed: 0,
        total: 0, lifecycle: null, survey: null, attempts: {}, startedDay: null,
        material: null, palette: null
    };
    saveSite();
}

export function abandonSite(reason = 'zero-progress proposal invalidated') {
    if (site.blueprint) {
        site.abandoned.push({
            name: site.blueprint,
            anchor: site.anchor,
            placed: site.placed ?? 0,
            total: site.total ?? 0,
            material: site.material ?? null,
            reason: String(reason),
            at: Date.now(),
            lifecycle: 'abandoned'
        });
        while (site.abandoned.length > 24) site.abandoned.shift();
    }
    clearSite();
}

// The finished building the agent actually lives in. A home is a position; this is
// how that position finds its blueprint again — which is what makes an upgrade
// possible at all, since the site record is cleared the moment a build completes.
export function completionNear(pos, radius = 16) {
    if (!pos) return null;
    for (let i = site.completions.length - 1; i >= 0; i--) {
        const c = site.completions[i];
        if (!c.anchor) continue;
        if (Math.hypot(c.anchor.x - pos.x, c.anchor.y - pos.y, c.anchor.z - pos.z) <= radius) return c;
    }
    return null;
}

// Is the house at this position still a shell of dirt? The one question the prompt,
// the affordance list, and upgrade_home all need answered, kept in the module that
// owns what buildings are made of.
export function isProvisionalHome(pos) {
    const completion = completionNear(pos);
    const palette = completion?.palette ?? (completion?.material
        ? { foundation: completion.material, walls: completion.material,
            accents: completion.material, roof: completion.material }
        : null);
    return palette
        ? Object.values(palette).some(isProvisionalMaterial)
        : isProvisionalMaterial(completion?.material);
}

export function hasBuilt(name) {
    const n = slug(name);
    return site.completions.some(c => c.name === n);
}

// --- Site selection ---------------------------------------------------------------
// Spatial clearance validated in local block coordinates: mostly-solid ground
// under the footprint, mostly-clear air through the volume. Spiral of candidate
// anchors around the bot; null when nowhere nearby is viable.
// Widened from nine spots within 8 blocks. Taking the FIRST passable spot out of a
// handful is how a cabin ended up around a tree; a real choice needs real candidates.
const SITE_OFFSETS = [
    [0, 0],
    [6, 0], [-6, 0], [0, 6], [0, -6],
    [8, 8], [-8, 8], [8, -8], [-8, -8],
    [14, 0], [-14, 0], [0, 14], [0, -14],
    [16, 16], [-16, 16], [16, -16], [-16, -16]
];

// Anything that is not terrain to be levelled: trunks, leaves, plants. These are
// CLEARED before building rather than built around — the live failure was cobblestone
// flooring poured around a standing tree, because a trunk is only ~4% of a 75-cell
// volume and the old 90%-clear tolerance waved it through.
const OBSTRUCTION_RE = /_log$|_leaves$|_wood$|bamboo|cactus|sugar_cane|vine|mushroom_block/;

const solidBlock = block => !!block && block.boundingBox === 'block';
const unstableGround = name => /^(sand|red_sand|gravel|.+_concrete_powder)$/.test(name ?? '');

function connectedDryLine(bot, destination) {
    const origin = bot.entity.position.floored();
    const dx = destination.x - origin.x;
    const dz = destination.z - origin.z;
    const steps = Math.max(Math.abs(dx), Math.abs(dz));
    let y = origin.y;
    for (let step = 1; step <= steps; step++) {
        const x = Math.round(origin.x + dx * (step / steps));
        const z = Math.round(origin.z + dz * (step / steps));
        let found = null;
        for (const dy of [0, 1, -1]) {
            const feet = origin.offset(x - origin.x, y + dy - origin.y, z - origin.z);
            const floor = bot.blockAt(feet.offset(0, -1, 0));
            const body = bot.blockAt(feet);
            const head = bot.blockAt(feet.offset(0, 1, 0));
            if (solidBlock(floor) && !unstableGround(floor.name)
                && !/water|lava/.test(floor.name ?? '')
                && body?.boundingBox !== 'block' && head?.boundingBox !== 'block'
                && !/water|lava/.test(`${body?.name ?? ''} ${head?.name ?? ''}`)) {
                found = feet;
                break;
            }
        }
        if (!found) return false;
        y = found.y;
    }
    return true;
}

// One column of the pad: where its ground sits, and anything standing on it.
//
// `groundY` is the top solid block at or below the intended floor — what the pad has
// to be raised from or cut down to. Anything solid INSIDE the build volume is either
// terrain to cut or an obstruction to clear.
export function surveyBuildColumn(bot, anchor, x, z, height, searchDepth = 4) {
    const floorY = anchor.y - 1;
    let groundY = null;
    // Ground is support BELOW the future foundation. Looking down from the roof
    // mistakes a tree, hillside obstruction, or half-built wall for "ground" and
    // later earthworks can dig the structure it is meant to support.
    for (let y = floorY; y >= floorY - searchDepth; y--) {
        if (solidBlock(bot.blockAt(anchor.offset(x, y - anchor.y, z)))) { groundY = y; break; }
    }
    let obstructionFrom = null, obstructionTo = null, cut = 0;
    for (let y = anchor.y; y < anchor.y + height; y++) {
        const block = bot.blockAt(anchor.offset(x, y - anchor.y, z));
        if (!solidBlock(block)) continue;
        if (OBSTRUCTION_RE.test(block.name ?? '')) {
            if (obstructionFrom === null) obstructionFrom = y;
            obstructionTo = y;
        } else cut++;
    }
    return {
        x: anchor.x + x,
        z: anchor.z + z,
        groundY,
        cut,
        obstruction: obstructionFrom !== null ? { from: obstructionFrom, to: obstructionTo } : null
    };
}

// Survey a whole candidate pad and total the work it would take.
export function surveyBuildSite(bot, anchor, w, d, h) {
    const columns = [];
    let fill = 0, cut = 0, obstructions = 0;
    for (let x = 0; x < w; x++) {
        for (let z = 0; z < d; z++) {
            const column = surveyBuildColumn(bot, anchor, x, z, h);
            columns.push(column);
            // No ground within reach at all — a cliff edge or open water. Price it as
            // unbuildable rather than silently bridging a void.
            if (column.groundY === null) { fill += 8; continue; }
            if (column.groundY < anchor.y - 1) fill += (anchor.y - 1) - column.groundY;
            cut += column.cut;
            if (column.obstruction) obstructions += column.obstruction.to - column.obstruction.from + 1;
        }
    }
    return { columns, fill, cut, obstructions };
}

// The best pad within reach, or null. Scores every candidate instead of taking the
// first that passes, so a flat clearing six blocks away beats a tree-filled spot
// underfoot.
export function findBuildSite(bot, cells) {
    const w = Math.max(...cells.map(c => c.dx)) + 1;
    const d = Math.max(...cells.map(c => c.dz)) + 1;
    const h = Math.max(...cells.map(c => c.dy)) + 1;
    const feet = bot.entity.position.floored();
    const candidates = [];
    for (const [ox, oz] of SITE_OFFSETS) {
        const anchor = feet.offset(ox - Math.floor(w / 2), 0, oz - Math.floor(d / 2));
        const survey = surveyBuildSite(bot, anchor, w, d, h);
        const foundation = bot.blockAt(anchor.offset(0, -1, 0));
        if (!solidBlock(foundation) || unstableGround(foundation.name)) continue;
        let deepWater = false;
        for (let x = -2; x < w + 2 && !deepWater; x++) {
            for (let z = -2; z < d + 2 && !deepWater; z++) {
                let waterDepth = 0;
                for (let dy = 2; dy >= -5; dy--) {
                    if (/water/.test(bot.blockAt(anchor.offset(x, dy, z))?.name ?? '')) {
                        waterDepth++;
                        if (waterDepth > 2) deepWater = true;
                    } else if (waterDepth > 0) break;
                }
            }
        }
        if (deepWater) continue;
        if (!connectedDryLine(bot,
            anchor.offset(Math.floor(w / 2), 0, Math.floor(d / 2)))) continue;
        candidates.push({
            anchor,
            fill: survey.fill,
            cut: survey.cut,
            obstructions: survey.obstructions,
            distance: Math.hypot(ox, oz),
            elevation: anchor.y
        });
    }
    return bestSiteCandidate(candidates)?.anchor ?? null;
}

// --- The design ritual (LLM -> validated layout -> locked site) --------------------

const LAYOUT_SCHEMA = {
    type: 'object',
    properties: {
        name: { type: 'string' },
        shape: { type: 'string', enum: SHAPES },
        radius: { type: 'integer' }, width: { type: 'integer' },
        depth: { type: 'integer' }, height: { type: 'integer' },
        foundation_material: { type: 'string' }, wall_material: { type: 'string' },
        accent_material: { type: 'string' }, roof_material: { type: 'string' },
        doorway: { type: 'boolean' }, roof: { type: 'boolean' },
        purpose: { type: 'string' }
    },
    required: ['name', 'shape', 'radius', 'width', 'depth', 'height',
        'foundation_material', 'wall_material', 'accent_material', 'doorway', 'roof', 'purpose']
};

export async function designBlueprint(bot, { name, purpose, starterMode = false } = {}) {
    // A known name is a request to BUILD that design, not to reinvent it: site it
    // directly, no LLM involved.
    if (name) {
        const existing = await loadBlueprint(name);
        if (existing) {
            const compiled = compileLayout(existing);
            if (starterMode && compiled.cells.length > STARTER_BLUEPRINT_MAX_BLOCKS) {
                throw new Error(`design_blueprint: starter structures are limited to ${STARTER_BLUEPRINT_MAX_BLOCKS} blocks; "${slug(name)}" needs ${compiled.cells.length}.`);
            }
            const anchor = findBuildSite(bot, compiled.cells);
            if (!anchor) {
                throw new Error(`design_blueprint: "${slug(name)}" is ready but there is no flat-enough ground nearby — move somewhere open and try again.`);
            }
            // Build in the best material actually held. With enough cobblestone this
            // is a stone cabin from the first block; with only dirt it is a dirt cabin
            // tonight and an upgrade job tomorrow. Preferring a material that covers
            // the WHOLE build is what stops it committing to eighty cobblestone it has
            // no way to gather — the exact reason it had built one house ever.
            const counts = {};
            for (const item of bot.inventory.items()) counts[item.name] = (counts[item.name] ?? 0) + item.count;
            // Prefer a material that covers the WHOLE build; failing that, the one that
            // gets furthest in a single material rather than the one with the better
            // tier. Choosing tier here sited an 80-cell cabin in cobblestone while
            // carrying 61 — it placed 24, ran dry, and the site was abandoned.
            const material = bestAvailableMaterial(counts, compiled.cells.length)
                ?? furthestMaterial(counts, CONSTRUCTION_BATCH_MINIMUM);
            const layout = materialiseLayout(existing, material);
            if (material) await saveBlueprint({ ...layout, name: slug(name) });
            lockSite({
                blueprint: slug(name),
                anchor: { x: anchor.x, y: anchor.y, z: anchor.z },
                total: compiled.cells.length,
                material,
                palette: layoutPalette(layout),
                day: Math.floor((bot.time?.age ?? 0) / 24000)
            });
            updateSite({
                survey: {
                    at: Date.now(),
                    connectedDryTerrain: true,
                    deepWaterAdjacent: false,
                    unstableGround: false
                }
            });
            console.log(`🏗️ Sited "${slug(name)}" (${compiled.cells.length} blocks${material ? ` of ${material}` : ''}) at X:${anchor.x} Y:${anchor.y} Z:${anchor.z}.`);
            return { name: slug(name), total: compiled.cells.length, anchor, material };
        }
    }
    const inv = {};
    for (const i of bot.inventory.items()) inv[i.name] = (inv[i.name] ?? 0) + i.count;
    const stock = Object.entries(inv).sort((a, b) => b[1] - a[1]).slice(0, 10)
        .map(([n, c]) => `${c} ${n}`).join(', ') || 'nothing';
    let lastError = null;
    for (let attempt = 1; attempt <= 2; attempt++) {
        const raw = await llm.chat({
            system: 'You are LORE, architect of your own home. You design buildings as small parametric layouts; the construction engine handles all geometry.',
            user: `Design ONE building as JSON.${name ? `\nCall it: ${name}` : ''}${purpose ? `\nIts purpose: ${purpose}` : ''}
Materials you currently hold: ${stock}
Rules: shape is hollow_box (width 3-13, depth 3-13, height 3-10), hollow_cylinder (radius 2-8, height 3-10), or solid_platform (width/depth 3-13). Hollow buildings include a complete structural floor at y=0, two clear doorway cells above it, and normally a roof. Keep the total under ~500 blocks. Materials should be blocks you hold or can gather (cobblestone, dirt, oak_planks, oak_log...). doorway and roof are usually true.${lastError ? `\nYour previous design failed validation: ${lastError}. Fix exactly that.` : ''}`,
            maxTokens: 220,
            format: LAYOUT_SCHEMA
        });
        try {
            const layout = JSON.parse(raw);
            const compiled = compileLayout(layout);
            if (starterMode && compiled.cells.length > STARTER_BLUEPRINT_MAX_BLOCKS) {
                throw new Error(`starter structure needs ${compiled.cells.length} blocks; reduce it to ${STARTER_BLUEPRINT_MAX_BLOCKS} or fewer`);
            }
            const savedName = await saveBlueprint(layout);
            const anchor = findBuildSite(bot, compiled.cells);
            if (!anchor) {
                throw new Error(`designed "${savedName}" (${compiled.cells.length} blocks) but no flat-enough ground nearby — move somewhere open and design again, or build_blueprint after moving.`);
            }
            lockSite({
                blueprint: savedName,
                anchor: { x: anchor.x, y: anchor.y, z: anchor.z },
                total: compiled.cells.length,
                // The agent designed this one itself, so its own choice of wall stands.
                // Recording it is what keeps "is this house finished" honest for
                // self-designed buildings too.
                material: layout.wall_material ?? null,
                palette: layoutPalette(layout),
                day: Math.floor((bot.time?.age ?? 0) / 24000)
            });
            updateSite({
                survey: {
                    at: Date.now(),
                    connectedDryTerrain: true,
                    deepWaterAdjacent: false,
                    unstableGround: false
                }
            });
            console.log(`🏗️ Designed "${savedName}" (${compiled.cells.length} blocks) — site locked at X:${anchor.x} Y:${anchor.y} Z:${anchor.z}.`);
            return { name: savedName, total: compiled.cells.length, anchor };
        } catch (err) {
            lastError = err.message;
            if (attempt === 2 || /no flat-enough ground/.test(err.message)) throw err;
        }
    }
    throw new Error(`design_blueprint: could not produce a valid layout (${lastError})`);
}
