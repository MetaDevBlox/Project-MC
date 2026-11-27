import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import vec3Pkg from 'vec3';
const Vec3 = vec3Pkg.Vec3;

import {
    compileLayout, paletteFor, SHAPES, CAPS,
    initArchitecture, saveBlueprint, loadBlueprint, listBlueprints, BUILTIN_BLUEPRINTS,
    siteState, lockSite, updateSite, completeSite, hasBuilt,
    doorwayCells, homeFixtureTargets, verifyStructure, preferredMaterialForRole,
    siteEvidenceArea
} from '../lib/architecture.js';

// Module 3 — the Architectural Grammar Engine. A deterministic geometric
// compiler: LORE emits a tiny parametric layout (shape, dims, palette), math
// produces the voxel displacement matrix. The 3B never draws geometry.

const CABIN = {
    name: 'test_cabin', shape: 'hollow_box', width: 7, depth: 5, height: 4,
    foundation_material: 'cobblestone', wall_material: 'oak_planks',
    accent_material: 'oak_log', doorway: true, roof: true, purpose: 'test'
};
const TOWER = {
    name: 'test_tower', shape: 'hollow_cylinder', radius: 4, height: 5,
    foundation_material: 'cobblestone', wall_material: 'cobblestone',
    accent_material: 'oak_log', doorway: true, roof: true, purpose: 'test'
};

test('hollow_box compiles to perimeter walls, corner accents, roof, and a doorway gap', () => {
    const { cells, needs } = compileLayout(CABIN);
    const perimeter = 2 * 7 + 2 * 5 - 4; // 20
    assert.equal(needs.foundation, 7 * 5, 'the cabin has a complete structural floor');
    assert.equal(needs.roof, 7 * 5, 'full roof slab');
    assert.equal(needs.accents, 4 * 3, 'four corner columns through the wall layers');
    assert.equal(needs.walls, (perimeter - 4) * 3 - 2, 'walls minus corners and both doorway cells');
    const doorX = Math.floor(7 / 2);
    assert.ok(cells.some(c => c.dx === doorX && c.dz === 0 && c.dy === 0 && c.role === 'foundation'),
        'the doorway has solid flooring');
    assert.ok(!cells.some(c => c.dx === doorX && c.dz === 0 && (c.dy === 1 || c.dy === 2)),
        'the two walk-through doorway cells are omitted');
});

test('the compiler is deterministic and bottom-up ordered', () => {
    const a = compileLayout(CABIN);
    const b = compileLayout(CABIN);
    assert.deepEqual(a.cells, b.cells, 'same layout, same matrix, always');
    for (let i = 1; i < a.cells.length; i++) {
        assert.ok(a.cells[i].dy >= a.cells[i - 1].dy, 'lower layers always come first');
    }
});

test('hollow_cylinder: mathematically sound circle with clean wall continuity', () => {
    const { cells } = compileLayout(TOWER);
    const ring = cells.filter(c => c.dy === 3); // full wall layer above the doorway
    assert.ok(ring.length >= 8, 'a radius-4 ring is a real circle, not a speck');
    for (const c of ring) {
        const neighbors = ring.filter(o => o !== c
            && Math.abs(o.dx - c.dx) <= 1 && Math.abs(o.dz - c.dz) <= 1);
        assert.ok(neighbors.length >= 2,
            `ring cell (${c.dx},${c.dz}) has ${neighbors.length} neighbors — the wall has a gap`);
    }
    // The centre has a floor, but its walkable interior remains open below the roof.
    assert.ok(cells.some(c => c.dx === 4 && c.dz === 4 && c.dy === 0 && c.role === 'foundation'));
    assert.ok(!cells.some(c => c.dx === 4 && c.dz === 4 && c.dy > 0 && c.dy < 5), 'hollow means navigable above its floor');
    // Roof disc covers the center.
    assert.ok(cells.some(c => c.dx === 4 && c.dz === 4 && c.dy === 5 && c.role === 'roof'));
    // Doorway on the +x axis.
    assert.ok(!cells.some(c => c.dx === 8 && c.dz === 4 && (c.dy === 1 || c.dy === 2)));
});

function completeCabinWorld(layout = CABIN) {
    const anchor = new Vec3(10, 64, -20);
    const blocks = new Map();
    const key = p => `${p.x},${p.y},${p.z}`;
    const put = (pos, name = 'cobblestone') => blocks.set(key(pos), { name, boundingBox: 'block', position: pos });
    const { cells } = compileLayout(layout);
    for (const cell of cells) put(anchor.offset(cell.dx, cell.dy, cell.dz),
        preferredMaterialForRole(layout, cell.role) ?? 'cobblestone');
    for (let x = 0; x < layout.width; x++) {
        for (let z = 0; z < layout.depth; z++) put(anchor.offset(x, -1, z), 'stone');
    }
    const targets = homeFixtureTargets(layout, anchor);
    put(targets[0], 'crafting_table');
    put(targets[1], 'furnace');
    put(targets[2], 'chest');
    const bot = {
        blockAt(pos) {
            return blocks.get(key(pos)) ?? { name: 'air', boundingBox: 'empty', position: pos };
        }
    };
    return { anchor, blocks, bot, key, cells };
}

test('home verification requires the physical structure, entrance, floor, interior, and fixtures', () => {
    const world = completeCabinWorld();
    const report = verifyStructure(world.bot, CABIN, world.anchor);
    assert.equal(report.structureComplete, true);
    assert.equal(report.homeReady, true);
    assert.deepEqual(report.missingFixtures, []);

    const roof = world.cells.find(cell => cell.role === 'roof');
    world.blocks.delete(world.key(world.anchor.offset(roof.dx, roof.dy, roof.dz)));
    const damaged = verifyStructure(world.bot, CABIN, world.anchor);
    assert.equal(damaged.homeReady, false);
    assert.equal(damaged.missingCells.length, 1, 'a roof hole creates a repair task');
});

test('a blocked doorway or absent workstation withholds HOME', () => {
    const blocked = completeCabinWorld();
    const door = doorwayCells(CABIN)[0];
    blocked.blocks.set(blocked.key(blocked.anchor.offset(door.dx, door.dy, door.dz)),
        { name: 'dirt', boundingBox: 'block' });
    assert.equal(verifyStructure(blocked.bot, CABIN, blocked.anchor).homeReady, false);

    const unfurnished = completeCabinWorld();
    const furnace = homeFixtureTargets(CABIN, unfurnished.anchor)[1];
    unfurnished.blocks.delete(unfurnished.key(furnace));
    const report = verifyStructure(unfurnished.bot, CABIN, unfurnished.anchor);
    assert.equal(report.homeReady, false);
    assert.deepEqual(report.missingFixtures, ['furnace']);
});

test('a damaged floor, interior obstruction, or mismatched starter material becomes a repair task', () => {
    const damagedFloor = completeCabinWorld();
    damagedFloor.blocks.delete(damagedFloor.key(damagedFloor.anchor.offset(3, 0, 2)));
    const floorReport = verifyStructure(damagedFloor.bot, CABIN, damagedFloor.anchor);
    assert.equal(floorReport.floorStable, false);
    assert.equal(floorReport.structureComplete, false);

    const obstructed = completeCabinWorld();
    obstructed.blocks.set(obstructed.key(obstructed.anchor.offset(3, 1, 2)),
        { name: 'dirt', boundingBox: 'block' });
    const obstructionReport = verifyStructure(obstructed.bot, CABIN, obstructed.anchor);
    assert.equal(obstructionReport.usable, false);
    assert.equal(obstructionReport.blockedInterior.length, 1);

    const mismatched = completeCabinWorld();
    const wall = mismatched.cells.find(cell => cell.role === 'walls');
    mismatched.blocks.set(mismatched.key(mismatched.anchor.offset(wall.dx, wall.dy, wall.dz)),
        { name: 'dirt', boundingBox: 'block' });
    const strictReport = verifyStructure(mismatched.bot, CABIN, mismatched.anchor, { requirePalette: true });
    assert.equal(strictReport.structureComplete, false);
    assert.equal(strictReport.wrongMaterialCells.length, 1);
});

test('mushrooms and other vegetation inside the cabin become cleanup work', () => {
    const overgrown = completeCabinWorld();
    const mushroomPos = overgrown.anchor.offset(3, 1, 2);
    overgrown.blocks.set(overgrown.key(mushroomPos),
        { name: 'brown_mushroom', boundingBox: 'empty', position: mushroomPos });
    const report = verifyStructure(overgrown.bot, CABIN, overgrown.anchor);
    assert.equal(report.usable, false, 'a physically enclosed but overgrown cabin is not clean yet');
    assert.deepEqual(report.interiorVegetation, [
        { dx: 3, dy: 1, dz: 2, found: 'brown_mushroom' }
    ]);
});

test('solid_platform is exactly width x depth of foundation', () => {
    const { cells, needs } = compileLayout({ ...CABIN, name: 'pad', shape: 'solid_platform', width: 5, depth: 4 });
    assert.equal(cells.length, 20);
    assert.equal(needs.foundation, 20);
    assert.ok(cells.every(c => c.dy === 0));
});

test('malformed parameters degrade with typed errors, never a crash', () => {
    assert.throws(() => compileLayout(null), /layout/);
    assert.throws(() => compileLayout({ ...CABIN, shape: 'pyramid' }), /shape/);
    assert.throws(() => compileLayout({ ...TOWER, radius: 1 }), /radius/);
    assert.throws(() => compileLayout({ ...CABIN, width: 20 }), /width/);
    assert.throws(() => compileLayout({ ...CABIN, height: 0 }), /height/);
    assert.throws(() => compileLayout({ ...CABIN, height: 2 }), /at least 3/);
    assert.throws(() => compileLayout({ ...CABIN, width: 'huge' }), /width/);
    assert.throws(() => compileLayout({ ...CABIN, width: 13, depth: 13, height: 10 }), /exceeds|cap/i,
        'the total-blocks ceiling holds even when every dimension is individually legal');
    assert.ok(SHAPES.length === 3 && CAPS.maxBlocks <= 600);
});

test('paletteFor prefers the requested material and validates against inventory', () => {
    const { needs } = compileLayout(CABIN);
    const rich = { cobblestone: 200, oak_planks: 200, oak_log: 50, dirt: 300 };
    const { assignment, shortfall } = paletteFor(needs, CABIN, rich);
    assert.equal(assignment.walls, 'oak_planks');
    assert.equal(assignment.foundation, 'cobblestone');
    assert.equal(assignment.accents, 'oak_log');
    assert.deepEqual(shortfall, {}, 'a stocked inventory has no shortfall');
});

test('paletteFor substitutes what is actually held, and reports honest shortfalls', () => {
    const { needs } = compileLayout(CABIN);
    const poor = { dirt: 500, oak_log: 2 };
    const { assignment, shortfall } = paletteFor(needs, CABIN, poor);
    assert.equal(assignment.walls, 'dirt', 'no planks held — build with what exists');
    assert.ok(shortfall.accents > 0, 'two logs cannot trim twelve corners — the gap is named');
});

// --- persistence + build site ------------------------------------------------------

let dir;

before(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'lore-arch-'));
    await initArchitecture(dir);
});

test('designed blueprints persist and shadow builtins; builtins always exist', async () => {
    const names = await listBlueprints();
    assert.ok(names.includes('starter_cabin') && names.includes('lookout_tower'),
        'the two builtin designs ship as data');
    assert.ok(compileLayout(BUILTIN_BLUEPRINTS.starter_cabin).cells.length > 0, 'builtins compile');
    await saveBlueprint({ ...CABIN, name: 'river_house' });
    assert.ok((await listBlueprints()).includes('river_house'));
    const back = await loadBlueprint('river_house');
    assert.equal(back.width, 7, 'a designed blueprint round-trips from disk');
    await saveBlueprint({ ...TOWER, name: 'starter_cabin' });
    assert.equal((await loadBlueprint('starter_cabin')).shape, 'hollow_cylinder',
        'a designed blueprint shadows the builtin of the same name');
});

test('the build site locks, advances, completes, and survives re-init', async () => {
    const d2 = await fs.mkdtemp(path.join(os.tmpdir(), 'lore-arch-site-'));
    await initArchitecture(d2);
    assert.equal(siteState().blueprint, null);
    lockSite({ blueprint: 'river_house', anchor: { x: 10, y: 64, z: -20 }, total: 113, day: 3 });
    updateSite({ cursor: 40, placed: 38 });
    await new Promise(r => setTimeout(r, 120));
    await initArchitecture(d2);
    const site = siteState();
    assert.equal(site.blueprint, 'river_house', 'a half-built house survives a restart');
    assert.equal(site.phase, 'building');
    assert.equal(site.cursor, 40);
    completeSite({ day: 4 });
    assert.equal(siteState().blueprint, null, 'completion clears the active site');
    assert.equal(hasBuilt('river_house'), true, 'the completion is remembered for project proofs');
    assert.equal(hasBuilt('never_built'), false);
});

test('construction is wired into actions, planner, projects, places, reset, and HUD (wiring)', async () => {
    const read = rel => fs.readFile(new URL(rel, import.meta.url), 'utf-8');
    const actions = await read('../lib/actions.js');
    assert.match(actions, /case 'design_blueprint'/);
    assert.match(actions, /case 'build_blueprint'/);
    assert.match(actions, /verifyStructure/, 'completion is grounded in world inspection');
    assert.ok(!actions.includes('placed >= 20'), 'placement counts can never establish HOME');
    assert.ok(!actions.includes('solidEnough'), '85% complete is not complete');
    const planner = await read('../lib/planner.js');
    assert.match(planner, /build_blueprint/, 'the mind is told construction exists');
    assert.match(planner, /Construction:/, 'an active site is surfaced every cycle');
    const projects = await read('../lib/projects.js');
    assert.match(projects, /built:/, 'finished buildings are provable milestones');
    const places = await read('../lib/places.js');
    assert.match(places, /building/, 'finished buildings join the Atlas — a city is a cluster of them');
    const reset = await read('../scripts/reset-world.mjs');
    assert.match(reset, /'\.buildsite\.json'/, 'the site resets with the world (designs survive — subdir)');
    const dash = await read('../lib/dashboard.js');
    assert.match(dash, /construction/, 'the HUD shows build progress');
});

test('an active site publishes the volume whose block changes are worth keeping', () => {
    assert.equal(siteEvidenceArea({ blueprint: null, anchor: null }), null,
        'no site means no privileged volume');

    const area = siteEvidenceArea({
        blueprint: 'starter_cabin', anchor: { x: -134, y: 71, z: 226 }
    });
    assert.ok(area, 'an anchored site has an evidence volume');
    assert.ok(area.min.x <= -134 && area.max.x >= -134);
    assert.ok(area.min.y < 71, 'the volume reaches below the anchor for foundation work');
    assert.ok(area.max.y > 71, 'and above it for walls and roof');
});
