import { test } from 'node:test';
import assert from 'node:assert/strict';
import vec3Pkg from 'vec3';
const Vec3 = vec3Pkg.Vec3;

import {
    sealCurrentPocket, backoffUnlessThreatened, shelterTerminalReason
} from '../lib/actions.js';

// LIVE, 2026-07-31 — 56 emergency-shelter failures on a dark-forest seed.
//   51 of 56 held nine or more placeable blocks       (material was never the blocker)
//   50 of 56 changed no inventory at all              (nothing was placed OR dug)
//   missing invariants: walls 33/34/28/26, roof 28, defensible exit 26
// The cocoon placed each cell against one hard-coded reference block and abandoned
// the cell — and with it the wall, and then the roof that needs the wall — whenever
// that single neighbour happened to be air. Flat grass hides the flaw; forest floor
// does not. These fixtures are the terrain the agent actually died in.

const AIR = { name: 'air', boundingBox: 'empty' };
const GRASS = { name: 'short_grass', boundingBox: 'empty' };

function forest(solidNames = {}) {
    const world = new Map(Object.entries(solidNames));
    const placed = [];
    const dug = [];
    const key = pos => `${pos.x},${pos.y},${pos.z}`;

    const bot = {
        entity: {
            position: Object.assign(new Vec3(0.5, 70, 0.5), {}),
            id: 1
        },
        entities: {},
        inventory: {
            items: () => [{ name: 'dirt', count: 32, type: 3 }],
            slots: []
        },
        heldItem: null,
        blockAt(pos) {
            const name = world.get(key(pos));
            if (!name) return { ...AIR, position: pos };
            if (name === 'short_grass') return { ...GRASS, position: pos };
            return { name, boundingBox: 'block', position: pos };
        },
        canDigBlock: block => !!block && block.boundingBox === 'block',
        async dig(block) {
            dug.push(key(block.position));
            world.delete(key(block.position));
        },
        async equip() { /* one material type in these fixtures */ },
        async placeBlock(reference, face) {
            const target = reference.position.offset(face.x, face.y, face.z);
            const existing = world.get(key(target));
            if (existing && existing !== 'short_grass') {
                throw new Error(`No block has been placed: still ${existing}`);
            }
            world.set(key(target), 'dirt');
            placed.push(key(target));
        }
    };
    return { bot, world, placed, dug, key };
}

// A 3x3 patch of ground under the body and its four neighbours: ordinary flat floor.
function flatFloor(y = 69) {
    const ground = {};
    for (let x = -2; x <= 2; x++) {
        for (let z = -2; z <= 2; z++) ground[`${x},${y},${z}`] = 'grass_block';
    }
    return ground;
}

test('flat forest floor: the cocoon seals, which is the case that already worked', async () => {
    const { bot, placed } = forest(flatFloor());
    const result = await sealCurrentPocket(bot);

    assert.equal(result.sealed, true, result.verification?.missing?.join(', '));
    assert.ok(placed.length > 0, 'a sealed cocoon consumes blocks');
});

test('an unreachable support cell no longer costs the whole wall', async () => {
    // Dark oak roots leave a hollow under the +X wall, and the sub-floor cell cannot
    // be reached to fill it — the ordinary case of a placement the server refuses.
    // A trunk stands in the next column, so the wall itself is perfectly placeable
    // from the side. The old code never found out: the wall was gated on its support
    // cell, so one refused placement abandoned both wall cells, and the roof that
    // needs a wall went with them. That is the live signature — nothing placed, floor
    // verified, all four enclosures missing.
    const ground = flatFloor();
    delete ground['1,69,0'];
    ground['2,70,0'] = 'dark_oak_log';
    ground['2,71,0'] = 'dark_oak_log';
    const { bot, world } = forest(ground);

    const reachable = bot.placeBlock;
    bot.placeBlock = async (reference, face) => {
        const target = reference.position.offset(face.x, face.y, face.z);
        if (target.y === 69) throw new Error('Cannot place: no reach to the sub-floor cell');
        return reachable(reference, face);
    };

    const result = await sealCurrentPocket(bot);
    assert.equal(result.sealed, true,
        `a refused support cell must not defeat the wall: ${result.verification?.missing?.join(', ')}`);
    assert.ok(world.has('1,70,0') && world.has('1,71,0'),
        'the +X wall must be built from the trunk beside it');
});

test('a trunk against the body is used as cover rather than fought', async () => {
    const ground = flatFloor();
    ground['1,70,0'] = 'dark_oak_log';
    ground['1,71,0'] = 'dark_oak_log';
    const { bot, placed } = forest(ground);

    const result = await sealCurrentPocket(bot);
    assert.equal(result.sealed, true, result.verification?.missing?.join(', '));
    assert.ok(!placed.includes('1,70,0'), 'an existing solid trunk is already a wall');
});

test('every attempt reports which cells failed and exactly why', async () => {
    // Body floating with nothing solid anywhere: no cell can be placed at all. The
    // attempt must still terminate with a precise, machine-readable reason rather
    // than a generic "could not be sealed".
    const { bot } = forest({});
    const result = await sealCurrentPocket(bot);

    assert.equal(result.sealed, false);
    assert.ok(Array.isArray(result.failedCells) && result.failedCells.length > 0,
        'a failed attempt must name its failed cells');
    assert.ok(result.failedCells.every(cell => typeof cell.reason === 'string' && cell.reason),
        'each failed cell carries a terminal reason');
    assert.ok(result.failedCells.some(cell => cell.reason === 'no_support_face'),
        `nothing is solid here, so the honest reason is no_support_face: `
        + `${result.failedCells.map(cell => cell.reason).join(', ')}`);
});

test('shelter backoff releases the body the moment a hostile closes in', async () => {
    // The failure path used to `await sleep(retryDelayMs)` — up to 30 seconds — INSIDE
    // the action. The brainstem delegates every threat response through setIntent and
    // the body executor owns all flee navigation, so during that window the agent
    // stood motionless in the open at night and could not act on a creeper at all.
    // Both of the most recent deaths were creepers, at night, standing still.
    let slept = 0;
    let hostileAfter = 3;
    const result = await backoffUnlessThreatened({}, 30000, {
        pollMs: 250,
        sleepFn: async ms => { slept += ms; },
        hostileFn: () => (--hostileAfter <= 0 ? { name: 'creeper' } : null)
    });

    assert.equal(result.interrupted, true);
    assert.equal(result.reason, 'hostile_approached');
    assert.ok(slept < 30000, `the body must not be parked for the full backoff (slept ${slept}ms)`);
});

test('an undisturbed shelter backoff still serves its full delay', async () => {
    let slept = 0;
    const result = await backoffUnlessThreatened({}, 1000, {
        pollMs: 250,
        sleepFn: async ms => { slept += ms; },
        hostileFn: () => null
    });

    assert.equal(result.interrupted, false);
    assert.equal(result.reason, 'backoff_elapsed');
    assert.equal(slept, 1000, 'the retry storm guard is preserved when nothing threatens');
});

test('a bounded shelter attempt names one terminal reason', () => {
    assert.equal(
        shelterTerminalReason({ attempted: false, sitesTried: 2 }),
        'no_viable_site_within_range',
        'never reaching a placement is a different failure from failing to place');

    assert.equal(
        shelterTerminalReason({
            attempted: true,
            failedCells: [
                { reason: 'no_support_face' },
                { reason: 'placement_obstructed' },
                { reason: 'no_support_face' }
            ]
        }),
        'no_support_face',
        'the dominant cell failure is the terminal reason for the attempt');

    assert.equal(
        shelterTerminalReason({ attempted: true, failedCells: [] }),
        'verification_failed',
        'every cell placed and it still did not verify is its own diagnosis');
});
