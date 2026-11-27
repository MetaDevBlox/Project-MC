import { test } from 'node:test';
import assert from 'node:assert/strict';
import vec3Pkg from 'vec3';
const { Vec3 } = vec3Pkg;

import {
    isExposedBlock, reachableBlockCandidates, canSeeBlock
} from '../lib/perception.js';

const AIR = { name: 'air', boundingBox: 'empty' };
const LEAVES = { name: 'oak_leaves', boundingBox: 'block' };
const STONE = { name: 'stone', boundingBox: 'block' };

// A world built from an explicit block map; anything unlisted is stone (solid rock).
function worldBot(blocks, { eye = new Vec3(0.5, 65, 0.5) } = {}) {
    const at = pos => blocks.get(`${pos.x},${pos.y},${pos.z}`) ?? STONE;
    return {
        entity: { position: eye, height: 1.62 },
        blockAt: pos => {
            const block = at(pos);
            return { ...block, position: new Vec3(pos.x, pos.y, pos.z) };
        },
        findBlocks: ({ matching, count = 32 }) => {
            const found = [];
            for (const [key, block] of blocks) {
                const [x, y, z] = key.split(',').map(Number);
                const candidate = { ...block, position: new Vec3(x, y, z) };
                if (matching(candidate)) found.push(new Vec3(x, y, z));
                if (found.length >= count) break;
            }
            return found;
        }
    };
}

function place(entries) {
    const map = new Map();
    for (const [x, y, z, block] of entries) map.set(`${x},${y},${z}`, block);
    return map;
}

test('a block with an air face is exposed and therefore approachable', () => {
    const bot = worldBot(place([
        [5, 65, 0, { name: 'oak_log', boundingBox: 'block' }],
        [5, 65, 1, AIR]
    ]));
    assert.equal(isExposedBlock(bot, bot.blockAt(new Vec3(5, 65, 0))), true);
});

test('a block sealed inside solid rock on all six faces is not approachable', () => {
    const bot = worldBot(place([
        [5, 65, 0, { name: 'iron_ore', boundingBox: 'block' }]
    ]));
    assert.equal(isExposedBlock(bot, bot.blockAt(new Vec3(5, 65, 0))), false);
});

test('water counts as an exposed face — a submerged block can still be swum to', () => {
    const bot = worldBot(place([
        [5, 65, 0, { name: 'oak_log', boundingBox: 'block' }],
        [5, 66, 0, { name: 'water', boundingBox: 'empty' }]
    ]));
    assert.equal(isExposedBlock(bot, bot.blockAt(new Vec3(5, 65, 0))), true);
});

// THE LIVE BUG. Standing beside a forest, every log the agent could walk to was
// discarded because a leaf blocked the raycast to the trunk centre, so a tree six
// blocks away produced "No reachable trees within 48 blocks" 74 times.
test('a tree trunk behind its own canopy is still a reachable resource', () => {
    const bot = worldBot(place([
        [4, 65, 0, LEAVES], [4, 66, 0, LEAVES],   // canopy between us and the trunk
        [5, 65, 0, { name: 'oak_log', boundingBox: 'block' }],
        [5, 65, 1, AIR]                            // trunk has an open face
    ]));
    const found = reachableBlockCandidates(bot, {
        matching: b => b.name.endsWith('_log'), maxDistance: 48
    });
    assert.equal(found.length, 1, 'the trunk must survive canopy occlusion');
    assert.equal(found[0].name, 'oak_log');
});

test('ore buried in untouched rock is never offered as a target', () => {
    const bot = worldBot(place([
        [5, 65, 0, { name: 'iron_ore', boundingBox: 'block' }]
    ]));
    const found = reachableBlockCandidates(bot, {
        matching: b => b.name === 'iron_ore', maxDistance: 48
    });
    assert.equal(found.length, 0, 'x-ray through solid rock is not perception');
});

test('reachable candidates come back nearest-first', () => {
    const bot = worldBot(place([
        [20, 65, 0, { name: 'oak_log', boundingBox: 'block' }], [20, 66, 0, AIR],
        [3, 65, 0, { name: 'oak_log', boundingBox: 'block' }], [3, 66, 0, AIR]
    ]));
    const found = reachableBlockCandidates(bot, {
        matching: b => b.name.endsWith('_log'), maxDistance: 48
    });
    assert.equal(found[0].position.x, 3, 'the closer trunk must be chosen first');
});

// mineflayer's own canSeeBlock measures the ray's length to the block CORNER while
// aiming at the block CENTRE, cutting the cast up to 0.87 blocks short — it reports
// false for blocks in plain sight.
test('a block in the open is visible', () => {
    const bot = worldBot(place([
        [0, 65, 0, AIR], [0, 66, 0, AIR],
        [3, 65, 0, AIR], [4, 65, 0, { name: 'oak_log', boundingBox: 'block' }]
    ]));
    bot.world = { raycast: () => null };
    assert.equal(canSeeBlock(bot, bot.blockAt(new Vec3(4, 65, 0))), true);
});

test('a block the ray stops short of is still visible when the ray lands on it', () => {
    const target = new Vec3(4, 65, 0);
    const bot = worldBot(place([[4, 65, 0, { name: 'oak_log', boundingBox: 'block' }]]));
    bot.world = { raycast: () => ({ position: target }) };
    assert.equal(canSeeBlock(bot, bot.blockAt(target)), true);
});

test('a block behind a wall is not visible', () => {
    const bot = worldBot(place([[9, 65, 0, { name: 'oak_log', boundingBox: 'block' }]]));
    bot.world = { raycast: () => ({ position: new Vec3(2, 65, 0) }) };
    assert.equal(canSeeBlock(bot, bot.blockAt(new Vec3(9, 65, 0))), false);
});

test('an adjacent block is visible without consulting the raycast', () => {
    const bot = worldBot(place([[1, 65, 0, { name: 'oak_log', boundingBox: 'block' }]]));
    bot.world = { raycast: () => { throw new Error('raycast must not run for a touching block'); } };
    assert.equal(canSeeBlock(bot, bot.blockAt(new Vec3(1, 65, 0))), true);
});
