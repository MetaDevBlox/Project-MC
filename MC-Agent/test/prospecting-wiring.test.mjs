import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import vec3Pkg from 'vec3';
const { Vec3 } = vec3Pkg;

import { executeAction } from '../lib/actions.js';

const planner = await fs.readFile(new URL('../lib/planner.js', import.meta.url), 'utf8');
const actions = await fs.readFile(new URL('../lib/actions.js', import.meta.url), 'utf8');

test('the body loop prospects between actions, fed by the live Drives needs', () => {
    assert.match(planner, /harvestPassingOre\(bot, \{ unmetNeeds: unmetNeedIds\(\) \}\)/,
        'prospecting must run between actions with the real open-need list');
});

test('the planner injects the prospect hook into deps', () => {
    assert.match(planner, /prospect: target => harvestPassingOre\(target/,
        'the tunnel call site receives prospecting by injection');
});

// The repo has zero circular imports and must keep zero. actions.js importing
// prospecting.js would create one, since prospecting.js imports actions.js. This is
// why the hook is injected through deps rather than imported directly.
test('actions.js never imports prospecting.js', () => {
    assert.doesNotMatch(actions, /from '\.\/prospecting\.js'/,
        'that import would close a cycle — the hook is injected via deps instead');
});

test('the excavation loop calls the injected hook rather than importing one', () => {
    assert.match(actions, /await deps\?\.prospect\?\.\(bot\)/,
        'mine_tunnel must checkpoint mid-excavation');
});

// Behavioural, not textual: a tunnel that descends must actually invoke the hook,
// and must still work when no hook is supplied (every other caller passes none).
function tunnelBot() {
    const position = new Vec3(0.5, 64, 0.5);
    const cleared = new Set();
    const key = (x, y, z) => `${x},${y},${z}`;
    const make = (x, y, z) => {
        const name = cleared.has(key(x, y, z)) ? 'air' : 'stone';
        return {
            name, boundingBox: name === 'air' ? 'empty' : 'block',
            position: new Vec3(x, y, z),
            shapes: name === 'air' ? [] : [[0, 0, 0, 1, 1, 1]],
            diggable: true
        };
    };
    return {
        entity: { position, yaw: 0, height: 1.62 },
        health: 20,
        food: 20,
        entities: {},
        inventory: { items: () => [{ name: 'stone_pickaxe', count: 1, type: 5 }], slots: [] },
        registry: { blocksByName: {} },
        blockAt: pos => make(Math.floor(pos.x), Math.floor(pos.y), Math.floor(pos.z)),
        findBlocks: () => [],
        findBlock: () => null,
        canDigBlock: () => true,
        equip: () => Promise.resolve(),
        dig(block) {
            cleared.add(key(block.position.x, block.position.y, block.position.z));
            return Promise.resolve();
        },
        world: { raycast: () => null },
        on: () => {}, removeListener: () => {},
        setControlState: () => {},
        pathfinder: {
            movements: { canDig: false, liquidCost: 80, allow1by1towers: false, allowParkour: false },
            goto(goal) {
                if (Number.isFinite(goal.y)) {
                    position.x = goal.x; position.y = goal.y; position.z = goal.z;
                }
                return Promise.resolve();
            },
            setGoal: () => {}
        }
    };
}

test('a descending tunnel checkpoints for ore as it goes', async () => {
    const bot = tunnelBot();
    let checkpoints = 0;
    await executeAction(bot, 'mine_tunnel', {}, {
        prospect: () => { checkpoints++; return Promise.resolve({ mined: [] }); }
    });
    assert.ok(checkpoints > 0,
        'the tunnel must offer prospecting a look at what it just exposed');
});

test('excavation still runs when no prospect hook is supplied', async () => {
    const bot = tunnelBot();
    const result = await executeAction(bot, 'mine_tunnel', {}, {});
    assert.ok(result, 'a missing hook is optional, not a crash');
});
