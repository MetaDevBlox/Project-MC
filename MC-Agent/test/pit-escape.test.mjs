import test from 'node:test';
import assert from 'node:assert/strict';
import vec3Pkg from 'vec3';
const { Vec3 } = vec3Pkg;

import { executeAction } from '../lib/actions.js';

// HONEST PROVENANCE: these were written while chasing a live pin (0/80 actions moved,
// 48 of them explore no_progress blaming "open water" while an RCON probe found 22 of
// 24 surrounding columns dry). They do NOT reproduce that pin — both passed on first
// run. That is itself the useful finding: a body in a dry pit ALREADY escapes, because
// a pit floor five blocks down is not isDrySurfacePosition, so explore takes the
// goToSurface branch and carves out. The live cause lies elsewhere and is still open.
//
// Kept as regression guards for the behaviour that was verified working here: a dry
// pit must be climbed out of, and a refusal must never invent water that is not there.
// Both are cheap, and the second one encodes the misdiagnosis this message caused.
function pitBot({ floorY = 71, groundY = 76, radius = 1 } = {}) {
    const position = new Vec3(0.5, floorY + 1, 0.5);
    const solid = pos => ({
        name: 'dirt', boundingBox: 'block', position: pos.clone(),
        shapes: [[0, 0, 0, 1, 1, 1]], diggable: true
    });
    const air = pos => ({ name: 'air', boundingBox: 'empty', position: pos.clone(), shapes: [] });

    const bot = {
        entity: { position, yaw: 0, height: 1.62 },
        game: { minY: -64, height: 384 },
        health: 20,
        food: 20,
        entities: {},
        time: { timeOfDay: 1000 },
        inventory: { items: () => [{ name: 'dirt', count: 32, type: 9 }], slots: [] },
        registry: { blocksByName: {} },
        // Inside the pit shaft the column is open to the sky; outside it, ordinary
        // ground stands five blocks higher than the pit floor.
        blockAt(pos) {
            const x = Math.floor(pos.x), by = Math.floor(pos.y), z = Math.floor(pos.z);
            const insidePit = Math.abs(x) <= radius && Math.abs(z) <= radius;
            const top = insidePit ? floorY : groundY;
            return by <= top ? solid(pos) : air(pos);
        },
        findBlocks: () => [],
        findBlock: () => null,
        canDigBlock: () => true,
        canSeeBlock: () => true,
        world: { raycast: () => null },
        equip: () => Promise.resolve(),
        dig: () => Promise.resolve(),
        placeBlock: () => Promise.resolve(),
        setControlState: () => {},
        look: () => Promise.resolve(),
        on: () => {}, removeListener: () => {},
        escapeGoals: [],
        pathfinder: {
            movements: { canDig: false, liquidCost: 80, allow1by1towers: false, allowParkour: false },
            // Honest mock, same rule as buried-escape: only a goal that actually asks
            // for height delivers height, and only a dig-capable route moves at all.
            goto(goal) {
                if (!bot.pathfinder.movements.canDig) return Promise.resolve();
                bot.escapeGoals.push(goal);
                if (Number.isFinite(goal?.y)) position.y = goal.y;
                else {
                    if (Number.isFinite(goal?.x)) position.x = goal.x;
                    if (Number.isFinite(goal?.z)) position.z = goal.z;
                }
                return Promise.resolve();
            },
            setGoal: () => {}
        }
    };
    return bot;
}

// THE MOUNTAINTOP REFUSAL. Live at (285,100,-126), verified against the real world:
//
//   classifyPosition        : surface      <- it had escaped the cave successfully
//   needsSurfaceRecovery    : false
//   findReachableDryFrontier: null
//   -> NO-PROGRESS "staying on known ground instead of entering open water"
//
// 287 of 296 actions failed this way, 149 of them consecutively without moving, on an
// open mountaintop with no water within sight. findReachableDryFrontier is a flat walk
// that only expands to neighbours within ~1 block of step height; on steep ground it
// finds no leg 8 blocks out even though the body is perfectly safe and the real
// pathfinder can traverse the slope. The frontier walk is a ROUTE FINDER, not the
// goal: "reach safe dry ground" is already satisfied when you are standing on it.
test('already standing on safe dry ground satisfies a safe-ground request', async () => {
    // A small plateau ringed by cliff, so no frontier exists 8 blocks out.
    const position = new Vec3(0.5, 100, 0.5);
    const solid = pos => ({
        name: 'stone', boundingBox: 'block', position: pos, shapes: [[0, 0, 0, 1, 1, 1]]
    });
    const empty = pos => ({ name: 'air', boundingBox: 'empty', position: pos, shapes: [] });
    const bot = {
        entity: { position, yaw: 0, height: 1.62 },
        game: { minY: -64, height: 384 },
        health: 20, food: 20, entities: {}, time: { timeOfDay: 1000 },
        inventory: { items: () => [], slots: [] },
        blockAt(pos) {
            const x = Math.floor(pos.x), y = Math.floor(pos.y), z = Math.floor(pos.z);
            const p = new Vec3(x, y, z);
            const onPlateau = Math.abs(x) <= 2 && Math.abs(z) <= 2;
            return y <= (onPlateau ? 99 : 119) ? solid(p) : empty(p);
        },
        findBlocks: () => [], findBlock: () => null,
        canDigBlock: () => true, canSeeBlock: () => true,
        world: { raycast: () => null },
        equip: () => Promise.resolve(), dig: () => Promise.resolve(),
        setControlState: () => {}, look: () => Promise.resolve(),
        on: () => {}, removeListener: () => {},
        pathfinder: {
            movements: { canDig: false, liquidCost: 80, allow1by1towers: false, allowParkour: false },
            goto: () => Promise.resolve(), setGoal: () => {}
        }
    };

    const result = await executeAction(bot, 'explore', { safeGround: true }, {});
    assert.notEqual(result?.status, 'no_progress',
        'the body is on dry, stable, open ground — that IS the safe ground it was sent to find');
    assert.ok(!/open water/.test(result?.reason ?? ''),
        `there is no water anywhere near this mountaintop: ${result?.reason}`);
});

test('a body penned in a dry pit tries to climb out instead of blaming open water', async () => {
    const bot = pitBot();
    await executeAction(bot, 'explore', { safeGround: true }, {});
    assert.ok(bot.escapeGoals.length > 0,
        'no dry frontier AND no water means penned in by terrain, which is goToSurface\'s job — '
        + 'reporting no-progress here is what pinned the live agent for 80 straight actions');
});

test('the pit refusal never claims water when there is none nearby', async () => {
    const bot = pitBot();
    const result = await executeAction(bot, 'explore', { safeGround: true }, {});
    if (result?.status === 'no_progress') {
        assert.ok(!/open water/.test(result.reason ?? ''),
            `a dry dirt wall is not open water; blaming it sent me hunting an ocean that was not there: ${result.reason}`);
    }
});
