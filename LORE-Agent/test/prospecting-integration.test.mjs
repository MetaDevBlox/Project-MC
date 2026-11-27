import { test } from 'node:test';
import assert from 'node:assert/strict';
import vec3Pkg from 'vec3';
const { Vec3 } = vec3Pkg;

import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { harvestPassingOre } from '../lib/prospecting.js';
import {
    initSurvivalControl, beginSurfaceRecovery, endSurfaceRecovery
} from '../lib/survival-control.js';

// THE SCREENSHOT CASE: the agent tunnelled straight past an exposed lapis vein.
function tunnelBot({ items = [], ore = 'lapis_ore', oreAt = [2, 64, 0], canHarvest = true } = {}) {
    const position = new Vec3(0.5, 64, 0.5);
    const broken = new Set();
    const named = new Map([
        [`${oreAt[0]},${oreAt[1]},${oreAt[2]}`, ore],
        [`${oreAt[0]},${oreAt[1] + 1},${oreAt[2]}`, 'air'],
        // The occupied body column is breathable. Unlisted cells are stone so
        // this must be explicit in the physically verified shelter model.
        ['0,64,0', 'air'],
        ['0,65,0', 'air'],
        // isProtectedShelter treats solid-on-all-four-sides-plus-ceiling as a sealed
        // bunker (lib/actions.js isSealedIn). Leaving every unlisted cell as default
        // stone — including the ones flanking spawn — makes a plain mining tunnel
        // indistinguishable from an accidental 1x1 bunker under that same check, so
        // the gate fires before prospecting ever looks at the ore. Carve the cell the
        // bot arrived from open (both at foot and head height) to model an ordinary
        // mid-tunnel bot instead.
        ['-1,64,0', 'air'],
        ['-1,65,0', 'air']
    ]);
    const make = (x, y, z) => {
        const key = `${x},${y},${z}`;
        const name = broken.has(key) ? 'air' : (named.get(key) ?? 'stone');
        return {
            name, boundingBox: name === 'air' ? 'empty' : 'block',
            position: new Vec3(x, y, z),
            shapes: name === 'air' ? [] : [[0, 0, 0, 1, 1, 1]],
            harvestTools: canHarvest ? undefined : { 999: true }
        };
    };
    const bot = {
        entity: { position, height: 1.62 },
        health: 20,
        entities: {},
        inventory: { items: () => items, slots: [] },
        mined: [],
        blockAt: pos => make(Math.floor(pos.x), Math.floor(pos.y), Math.floor(pos.z)),
        findBlocks({ matching, count = 48 }) {
            const found = [];
            for (const [key] of named) {
                const [x, y, z] = key.split(',').map(Number);
                if (matching(make(x, y, z))) found.push(new Vec3(x, y, z));
                if (found.length >= count) break;
            }
            return found;
        },
        canDigBlock: () => true,
        registry: { blocksByName: {} },
        dig(block) {
            broken.add(`${block.position.x},${block.position.y},${block.position.z}`);
            bot.mined.push(block.name);
            return Promise.resolve();
        },
        world: { raycast: () => null },
        on: () => {}, removeListener: () => {},
        setControlState: () => {},
        pathfinder: {
            movements: { canDig: false, liquidCost: 80, allow1by1towers: false, allowParkour: false },
            goto(goal) {
                position.x = (goal.x ?? position.x) - 1;
                if (Number.isFinite(goal.y)) position.y = goal.y;
                position.z = goal.z ?? position.z;
                return Promise.resolve();
            },
            setGoal: () => {}
        }
    };
    return bot;
}

// THE ESCAPE THAT NEVER FINISHED. Live, buried 11 blocks under a mountain at y=96
// with the local surface at 107, the console repeated this exact pair forever:
//
//   ⬆️ Surface staircase: climbed 1 deliberate steps.
//   ⛏️ Passing coal_ore 3 blocks away — taking it.
//
// Every step gained toward open sky was immediately spent going back down for the
// same ore. 40 consecutive failed escapes, zero net movement, +3 coal.
//
// Prospecting stood down for hostiles, low health and sealed cover, but not for an
// escape in progress. The distinction that matters is NOT "am I underground" —
// prospecting inside a mining tunnel is the whole point of this module — it is
// whether the body has actively committed to climbing out.
test('an escape in progress is not spent going back down for ore', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'lore-prospect-'));
    await initSurvivalControl(dir);
    const bot = tunnelBot({ items: [{ name: 'stone_pickaxe', count: 1, type: 5 }] });
    try {
        beginSurfaceRecovery({ x: 0, y: 64, z: 0 }, 'buried');
        const result = await harvestPassingOre(bot, { unmetNeeds: [] });
        assert.deepEqual(result.mined, [],
            'one staircase step forward and one ore detour back is not progress');
        assert.deepEqual(bot.mined, []);
    } finally {
        endSurfaceRecovery('test_cleanup');
    }
});

test('with no escape underway an ordinary tunnel still prospects', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'lore-prospect-'));
    await initSurvivalControl(dir);
    endSurfaceRecovery('test_setup');
    const bot = tunnelBot({ items: [{ name: 'stone_pickaxe', count: 1, type: 5 }] });
    const result = await harvestPassingOre(bot, { unmetNeeds: [] });
    assert.deepEqual(result.mined, ['lapis_ore'],
        'being underground is not the trigger — mining tunnels are where this belongs');
});

test('an adequate pickaxe passing exposed lapis mines it', async () => {
    const bot = tunnelBot({ items: [{ name: 'stone_pickaxe', count: 1, type: 5 }] });
    const result = await harvestPassingOre(bot, { unmetNeeds: [] });
    assert.deepEqual(result.mined, ['lapis_ore']);
    assert.deepEqual(bot.mined, ['lapis_ore']);
});

test('without a usable pickaxe the same lapis is left intact', async () => {
    const bot = tunnelBot({ items: [], canHarvest: false });
    const result = await harvestPassingOre(bot, { unmetNeeds: [] });
    assert.deepEqual(result.mined, []);
    assert.deepEqual(bot.mined, [], 'breaking it would destroy it for nothing');
    // digBlockAndCollect independently refuses to dig an unharvestable block, so
    // mined staying empty alone cannot tell apart "selectPassingOre filtered the
    // candidate out" from "it picked the ore anyway and only the dig itself failed".
    // Position is the tell: reaching digBlockAndCollect means bodyNavigate ran and
    // the mock's goto() moved the bot, even though the subsequent dig is refused.
    // Only the tool-tier gate at selection time prevents that wasted approach.
    assert.deepEqual([bot.entity.position.x, bot.entity.position.y, bot.entity.position.z],
        [0.5, 64, 0.5], 'an ore the tool cannot harvest must never even be approached');
});

test('a hostile in reach postpones prospecting entirely', async () => {
    const bot = tunnelBot({ items: [{ name: 'stone_pickaxe', count: 1, type: 5 }] });
    bot.entities = {
        1: { name: 'zombie', type: 'hostile', position: new Vec3(3, 64, 0) }
    };
    const result = await harvestPassingOre(bot, { unmetNeeds: [] });
    assert.deepEqual(result.mined, [], 'fighting or fleeing outranks a detour');
});

test('low health postpones prospecting', async () => {
    const bot = tunnelBot({ items: [{ name: 'stone_pickaxe', count: 1, type: 5 }] });
    bot.health = 9;
    assert.deepEqual((await harvestPassingOre(bot, {})).mined, []);
});

test('nothing worth taking returns an empty result rather than throwing', async () => {
    const bot = tunnelBot({ items: [{ name: 'stone_pickaxe', count: 1, type: 5 }], ore: 'stone' });
    assert.deepEqual((await harvestPassingOre(bot, {})).mined, []);
});

// Otherwise identical to the passing case in the very first test above — same tool,
// same exposed ore, same full health, same empty entities — except the tunnel mouth
// behind spawn is re-sealed. Isolating that one variable is what makes this test
// actually prove the shelter gate is consulted, rather than merely being consistent
// with a world where nothing else happened to be minable either.
function sealedTunnelBot(opts) {
    const bot = tunnelBot(opts);
    const reseal = new Set(['-1,64,0', '-1,65,0']);
    const blockAt = bot.blockAt;
    bot.blockAt = pos => {
        const [x, y, z] = [Math.floor(pos.x), Math.floor(pos.y), Math.floor(pos.z)];
        if (reseal.has(`${x},${y},${z}`)) {
            return { name: 'stone', boundingBox: 'block', position: new Vec3(x, y, z), shapes: [[0, 0, 0, 1, 1, 1]] };
        }
        return blockAt(pos);
    };
    return bot;
}

test('a sealed shelter postpones prospecting even with an exposed ore and full health', async () => {
    const bot = sealedTunnelBot({ items: [{ name: 'stone_pickaxe', count: 1, type: 5 }] });
    const result = await harvestPassingOre(bot, { unmetNeeds: [] });
    assert.deepEqual(result.mined, [], 'sealed cover is a decision, not an obstacle to dig out of for ore');
    assert.deepEqual(bot.mined, []);
});

// Three exposed, harvestable, in-budget veins in a row — enough to prove a cap
// actually stopped the loop, which a single vein never can (it proves only that
// prospecting happened at all, not that it would have stopped on its own).
function multiOreBot({ items = [], oreSpots = [[2, 64, 0], [4, 64, 0], [6, 64, 0]], ore = 'lapis_ore' } = {}) {
    const position = new Vec3(0.5, 64, 0.5);
    const broken = new Set();
    const named = new Map([['-1,64,0', 'air'], ['-1,65,0', 'air']]);
    for (const [x, y, z] of oreSpots) {
        named.set(`${x},${y},${z}`, ore);
        named.set(`${x},${y + 1},${z}`, 'air');
    }
    const make = (x, y, z) => {
        const key = `${x},${y},${z}`;
        const name = broken.has(key) ? 'air' : (named.get(key) ?? 'stone');
        return {
            name, boundingBox: name === 'air' ? 'empty' : 'block',
            position: new Vec3(x, y, z),
            shapes: name === 'air' ? [] : [[0, 0, 0, 1, 1, 1]]
        };
    };
    const bot = {
        entity: { position, height: 1.62 },
        health: 20,
        entities: {},
        inventory: { items: () => items, slots: [] },
        mined: [],
        blockAt: pos => make(Math.floor(pos.x), Math.floor(pos.y), Math.floor(pos.z)),
        findBlocks({ matching, count = 48 }) {
            const found = [];
            for (const [key] of named) {
                const [x, y, z] = key.split(',').map(Number);
                if (matching(make(x, y, z))) found.push(new Vec3(x, y, z));
                if (found.length >= count) break;
            }
            return found;
        },
        canDigBlock: () => true,
        registry: { blocksByName: {} },
        dig(block) {
            broken.add(`${block.position.x},${block.position.y},${block.position.z}`);
            bot.mined.push(block.name);
            return Promise.resolve();
        },
        world: { raycast: () => null },
        on: () => {}, removeListener: () => {},
        setControlState: () => {},
        pathfinder: {
            movements: { canDig: false, liquidCost: 80, allow1by1towers: false, allowParkour: false },
            goto(goal) {
                position.x = (goal.x ?? position.x) - 1;
                if (Number.isFinite(goal.y)) position.y = goal.y;
                position.z = goal.z ?? position.z;
                return Promise.resolve();
            },
            setGoal: () => {}
        }
    };
    return bot;
}

test('a rich vein stops at the per-checkpoint cap instead of derailing the whole trip', async () => {
    const bot = multiOreBot({ items: [{ name: 'stone_pickaxe', count: 1, type: 5 }] });
    const result = await harvestPassingOre(bot, { unmetNeeds: [] });
    assert.equal(result.mined.length, 2, 'MAX_ORES_PER_CHECKPOINT is 2 — a third exposed vein must wait');
    assert.deepEqual(result.mined, ['lapis_ore', 'lapis_ore']);
    assert.equal(bot.blockAt(new Vec3(6, 64, 0)).name, 'lapis_ore', 'the third, uncapped vein must still be standing');
});

test('an explicit limit caps a checkpoint even tighter than the default', async () => {
    const bot = multiOreBot({ items: [{ name: 'stone_pickaxe', count: 1, type: 5 }] });
    const result = await harvestPassingOre(bot, { unmetNeeds: [], limit: 1 });
    assert.equal(result.mined.length, 1, 'the caller-supplied limit must be honoured, not just the default');
});

// The single most important contract of this module, and the ONLY binding constraint
// that mutation-testing found uncovered: prospecting is an opportunistic extra bolted
// onto the body loop, so a failed detour must never fail the action the agent actually
// chose. Removing the catch left every other test green, which means nothing was
// holding this guarantee.
test('a throwing world never propagates out of prospecting', async () => {
    const bot = tunnelBot({ items: [{ name: 'stone_pickaxe', count: 1, type: 5 }] });
    bot.dig = () => Promise.reject(new Error('block changed under us'));
    const result = await harvestPassingOre(bot, { unmetNeeds: [] });
    assert.deepEqual(result.mined, [], 'a failed dig yields nothing — but must not throw');
});

test('a synchronous fault in the world model is contained too', async () => {
    const bot = tunnelBot({ items: [{ name: 'stone_pickaxe', count: 1, type: 5 }] });
    bot.blockAt = () => { throw new Error('chunk unloaded mid-scan'); };
    const result = await harvestPassingOre(bot, { unmetNeeds: [] });
    assert.deepEqual(result.mined, [], 'the body loop must be able to carry on regardless');
});
