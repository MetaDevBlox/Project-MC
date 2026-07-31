import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import vec3Pkg from 'vec3';
const { Vec3 } = vec3Pkg;

import { startBrainstem } from '../lib/brainstem.js';

// THE FLEE STORM. The live agent died at 1 HP after ~40 consecutive
// "FLEE reflex: skeleton at 14 blocks — seeking cover" ticks — most of them against a
// skeleton on the other side of solid rock. The threat scan was distance-only, and
// mineflayer reports entities through walls (protocol data), so a skeleton in a
// neighbouring cave preempted every escape attempt the body made, forever. An arrow
// needs a clear line; a skeleton that cannot see the body cannot hurt it, and cover
// that is already working must not be abandoned to go "seek cover".
function caveBot({ skeletonVisible }) {
    const air = { name: 'air', boundingBox: 'empty', shapes: [] };
    const position = new Vec3(0.5, 20, 0.5);
    const bot = {
        entity: { position, yaw: 0, height: 1.62 },
        health: 20,
        food: 20,
        entities: {
            7: { id: 7, name: 'skeleton', type: 'hostile', position: new Vec3(12, 20, 0.5), height: 1.99 }
        },
        inventory: { items: () => [], slots: [] },
        blockAt: pos => ({ ...air, position: pos }),
        canDigBlock: () => false,
        findBlock: () => null,
        world: {
            // Visible: the ray reaches the skeleton unobstructed. Hidden: it stops in
            // the rock wall three blocks out.
            raycast: () => skeletonVisible ? null : { position: new Vec3(3, 20, 0) }
        },
        pathfinder: {
            movements: { canDig: false, liquidCost: 80, allow1by1towers: false, allowParkour: false },
            goto: () => Promise.resolve(),
            setGoal: () => {}
        },
        setControlState: () => {},
        look: () => Promise.resolve(),
        on: () => {}, removeListener: () => {}
    };
    return bot;
}

async function runFleeTicks(bot, ms = 4000) {
    mock.timers.enable({ apis: ['setInterval', 'setTimeout', 'Date'] });
    const intents = [];
    const mind = {
        getIntent: () => 'mine_stone',
        setIntent: (action) => { intents.push(action); return true; },
        needsSpawnShelter: () => false,
        isSecureAtHome: () => false
    };
    try {
        startBrainstem(bot, mind);
        for (let elapsed = 0; elapsed <= ms; elapsed += 250) {
            mock.timers.tick(250);
            await Promise.resolve(); await Promise.resolve(); await Promise.resolve();
        }
    } finally {
        mock.timers.reset();
    }
    return intents;
}

test('a skeleton behind solid rock does not trigger the flee reflex', async () => {
    const intents = await runFleeTicks(caveBot({ skeletonVisible: false }));
    assert.ok(!intents.includes('flee'),
        'a skeleton with no line of sight cannot shoot — fleeing it through a wall is paralysis');
});

test('a skeleton in plain sight still triggers the flee reflex', async () => {
    const intents = await runFleeTicks(caveBot({ skeletonVisible: true }));
    assert.ok(intents.includes('flee'),
        'the reflex must still fire for a skeleton that can actually draw its bow');
});
