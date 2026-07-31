import { test } from 'node:test';
import assert from 'node:assert/strict';
import vec3Pkg from 'vec3';
const { Vec3 } = vec3Pkg;

import { executeAction } from '../lib/actions.js';

// THE PLAINS DEADLOCK. Post-respawn the agent rebuilt the whole wooden tier by
// itself, then burned 30 consecutive mine_stone attempts on open grassland — every
// one failing "no safe visible collectable stone" — while standing on top of
// infinite stone covered by three blocks of dirt. mine_stone (rightly) harvests only
// EXPOSED faces; what it lacked was the one move a human makes without thinking:
// dig a divot through the topsoil. Quarrying stays a divot, never a shaft, and
// nothing about the no-x-ray PERCEPTION rule changes — the prompt still reports only
// what is visible.
function plainsBot({
    pickaxe = true,
    stoneDepth = 4,      // feet at y=64, stone top at 64 - stoneDepth
    midLayer = 'dirt',   // the covering layers between grass and stone
    fluidLayerY = null   // optional water sheet inside the covering column
} = {}) {
    const position = new Vec3(0.5, 64, 0.5);
    const stoneY = 64 - stoneDepth;
    const broken = new Set();
    const key = (x, y, z) => `${x},${y},${z}`;
    const make = (x, y, z) => {
        if (broken.has(key(x, y, z))) {
            return { name: 'air', boundingBox: 'empty', position: new Vec3(x, y, z), shapes: [] };
        }
        let name;
        if (fluidLayerY !== null && y === fluidLayerY) name = 'water';
        else if (y >= 64) name = 'air';
        else if (y === 63) name = 'grass_block';
        else if (y > stoneY) name = midLayer;
        else name = 'stone';
        const empty = name === 'air' || name === 'water';
        return {
            name, boundingBox: empty ? 'empty' : 'block',
            position: new Vec3(x, y, z),
            shapes: empty ? [] : [[0, 0, 0, 1, 1, 1]]
        };
    };
    const bot = {
        entity: { position, yaw: 0, height: 1.62 },
        game: { minY: -64, height: 384 },
        health: 20,
        food: 20,
        entities: {},
        inventory: {
            items: () => pickaxe ? [{ name: 'wooden_pickaxe', count: 1, type: 5 }] : [],
            slots: []
        },
        registry: { blocksByName: {} },
        digs: [],
        blockAt: pos => make(Math.floor(pos.x), Math.floor(pos.y), Math.floor(pos.z)),
        findBlocks({ matching, count = 48 }) {
            const found = [];
            for (let x = -8; x <= 8 && found.length < count; x++) {
                for (let z = -8; z <= 8 && found.length < count; z++) {
                    if (matching(make(x, stoneY, z))) found.push(new Vec3(x, stoneY, z));
                }
            }
            return found;
        },
        findBlock: () => null,
        canDigBlock: () => true,
        world: { raycast: () => null },
        equip: () => Promise.resolve(),
        dig(block) {
            broken.add(key(block.position.x, block.position.y, block.position.z));
            bot.digs.push(block.name);
            return Promise.resolve();
        },
        setControlState: () => {},
        look: () => Promise.resolve(),
        on: () => {}, removeListener: () => {},
        pathfinder: {
            movements: { canDig: false, liquidCost: 80, allow1by1towers: false, allowParkour: false },
            goto(goal) {
                if (Number.isFinite(goal.y)) {
                    position.x = goal.x - 1;
                    position.y = goal.y;
                    position.z = goal.z;
                } else {
                    position.x = goal.x ?? position.x;
                    position.z = goal.z ?? position.z;
                }
                return Promise.resolve();
            },
            setGoal: () => {}
        }
    };
    return bot;
}

test('standing on a plain with a pickaxe, mine_stone quarries down to the stone', async () => {
    const bot = plainsBot();
    const result = await executeAction(bot, 'mine_stone', {}, {});
    assert.ok(bot.digs.includes('stone'),
        `stone must actually be mined; dug: ${JSON.stringify(bot.digs)}`);
    const firstStone = bot.digs.indexOf('stone');
    assert.ok(bot.digs.slice(0, firstStone).every(n => n === 'grass_block' || n === 'dirt'),
        'the topsoil comes off first — top-down, nothing left hanging overhead');
    assert.notEqual(result.status, 'no_progress',
        'thirty consecutive no-progress reports on top of infinite stone was the bug');
});

test('without a pickaxe the quarry never fires — the tool gate still leads', async () => {
    const bot = plainsBot({ pickaxe: false });
    await executeAction(bot, 'mine_stone', {}, {});
    assert.ok(!bot.digs.includes('stone'),
        'breaking stone without a pickaxe destroys it for nothing');
});

test('a water sheet inside the covering column vetoes that quarry entirely', async () => {
    const bot = plainsBot({ fluidLayerY: 62 });
    await executeAction(bot, 'mine_stone', {}, {});
    assert.equal(bot.digs.length, 0,
        'digging through a covering column with water in it floods the divot — four of six recorded deaths were exactly this class of mistake');
});

test('gravity blocks in the covering column veto the quarry', async () => {
    const bot = plainsBot({ midLayer: 'gravel' });
    await executeAction(bot, 'mine_stone', {}, {});
    assert.equal(bot.digs.length, 0,
        'gravel falls into the divot — onto the digger');
});

test('stone deeper than a divot is left for mine_tunnel', async () => {
    const bot = plainsBot({ stoneDepth: 7 });
    await executeAction(bot, 'mine_stone', {}, {});
    assert.equal(bot.digs.length, 0,
        'a quarry is a divot, never a shaft — deep stone is deliberate-excavation territory');
});
