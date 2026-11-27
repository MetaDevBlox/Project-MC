import { test } from 'node:test';
import assert from 'node:assert/strict';
import vec3Pkg from 'vec3';
const { Vec3 } = vec3Pkg;

import { digBlockAndCollect, toolClassFor } from '../lib/actions.js';

// MINING BY HAND WHILE HOLDING A PICKAXE. Reported from the world: the agent was
// "mining cobblestone by hand at times, or trying to mine coal with stone".
//
// digBlockAndCollect is the chokepoint for mine_stone, the quarry staircase,
// mine_iron, gather_wood and opportunistic prospecting — and it called bot.dig()
// without ever equipping anything. Its only tool check was canHarvestBlock, which
// asks whether a suitable tool is SOMEWHERE IN THE INVENTORY, not whether it is in
// hand. So the body confirmed "I own a pickaxe" and then swung whatever it happened
// to be holding: a sword, a torch, food.
//
// In Minecraft that is not merely slow — stone and ore broken without a pickaxe in
// hand drop NOTHING. Every such swing destroyed the block for zero yield, which is
// why coal kept vanishing and cobblestone counts crawled. mine_stone equipped once at
// entry, but crafting, eating, placing and prospecting all swap the held item, so the
// guarantee never survived contact with a real action sequence.
const PICKAXE_TYPE = 5;

function miner({
    held = 'wooden_sword',
    blockName = 'stone',
    harvestTools = { [String(PICKAXE_TYPE)]: true },
    carrying = [
        { name: 'stone_pickaxe', count: 1, type: PICKAXE_TYPE },
        { name: 'wooden_sword', count: 1, type: 9 }
    ]
} = {}) {
    const broken = new Set();
    const key = pos => `${pos.x},${pos.y},${pos.z}`;
    const stone = pos => ({
        name: blockName, boundingBox: 'block', position: pos,
        shapes: [[0, 0, 0, 1, 1, 1]],
        ...(harvestTools ? { harvestTools } : {})
    });
    const air = pos => ({ name: 'air', boundingBox: 'empty', position: pos, shapes: [] });

    const bot = {
        entity: { position: new Vec3(0.5, 64, 0.5), yaw: 0, height: 1.62 },
        game: { minY: -64, height: 384 },
        health: 20, food: 20, entities: {},
        heldItem: { name: held },
        digsWhileHolding: [],
        inventory: { items: () => carrying, slots: [] },
        registry: {
            blocksByName: harvestTools ? { [blockName]: { harvestTools } } : {}
        },
        blockAt(pos) {
            const p = new Vec3(Math.floor(pos.x), Math.floor(pos.y), Math.floor(pos.z));
            return broken.has(key(p)) ? air(p) : stone(p);
        },
        canDigBlock: () => true,
        canSeeBlock: () => true,
        findBlocks: () => [], findBlock: () => null,
        world: { raycast: () => null },
        equip(item) { bot.heldItem = { name: item.name }; return Promise.resolve(); },
        dig(block) {
            // Record what was actually in hand at the moment of the swing.
            bot.digsWhileHolding.push(bot.heldItem?.name ?? 'nothing');
            broken.add(key(block.position));
            return Promise.resolve();
        },
        setControlState: () => {}, look: () => Promise.resolve(),
        on: () => {}, removeListener: () => {},
        pathfinder: {
            movements: { canDig: false, liquidCost: 80, allow1by1towers: false, allowParkour: false },
            goto: () => Promise.resolve(),
            setGoal: () => {}
        }
    };
    return bot;
}

test('a pickaxe is in hand before stone is broken, not merely in the bag', async () => {
    const bot = miner({ held: 'wooden_sword' });
    const broke = await digBlockAndCollect(bot, new Vec3(1, 64, 0));

    assert.ok(broke, 'precondition: the block should be broken');
    assert.deepEqual(bot.digsWhileHolding, ['stone_pickaxe'],
        'stone broken with a sword in hand drops nothing at all — owning the pickaxe '
        + `is not the same as holding it (swung: ${JSON.stringify(bot.digsWhileHolding)})`);
});

test('an already-correct tool is left alone', async () => {
    const bot = miner({ held: 'stone_pickaxe' });
    await digBlockAndCollect(bot, new Vec3(1, 64, 0));
    assert.deepEqual(bot.digsWhileHolding, ['stone_pickaxe']);
});

// Minecraft only DECLARES a required tool where one is mandatory for a drop — stone
// and ore. Wood, dirt and sand declare nothing, because bare hands work. They are
// merely several times slower, so with no declaration the chooser fell through to its
// final else and reached for a PICKAXE: chopping trees and shovelling dirt with the
// wrong tool at roughly a third of the speed, all day.
test('the right tool class is chosen where Minecraft declares none', () => {
    assert.equal(toolClassFor('birch_log'), 'axe');
    assert.equal(toolClassFor('oak_planks'), 'axe');
    assert.equal(toolClassFor('crafting_table'), 'axe');
    assert.equal(toolClassFor('dirt'), 'shovel');
    assert.equal(toolClassFor('grass_block'), 'shovel');
    assert.equal(toolClassFor('gravel'), 'shovel');
    assert.equal(toolClassFor('snow'), 'shovel');
    assert.equal(toolClassFor('oak_leaves'), 'shears');
    assert.equal(toolClassFor('stone'), 'pickaxe');
    assert.equal(toolClassFor('iron_ore'), 'pickaxe');
});

test('a tree is chopped with an axe, not mined with a pickaxe', async () => {
    const bot = miner({
        held: 'stone_pickaxe',
        blockName: 'birch_log',
        harvestTools: null,                      // vanilla declares none for wood
        carrying: [
            { name: 'stone_pickaxe', count: 1, type: PICKAXE_TYPE },
            { name: 'stone_axe', count: 1, type: 12 }
        ]
    });
    await digBlockAndCollect(bot, new Vec3(1, 64, 0));
    assert.deepEqual(bot.digsWhileHolding, ['stone_axe'],
        'an axe fells wood about three times faster than a pickaxe');
});

test('bare hands are fine for leaves — no pickaxe is forced into them', async () => {
    const bot = miner({
        held: 'stone_pickaxe',
        blockName: 'oak_leaves',
        harvestTools: null,
        carrying: [{ name: 'stone_pickaxe', count: 1, type: PICKAXE_TYPE }]
    });
    await digBlockAndCollect(bot, new Vec3(1, 64, 0));
    assert.deepEqual(bot.digsWhileHolding, ['stone_pickaxe'],
        'nothing better is carried, so the hand is left as it was rather than churned');
});
