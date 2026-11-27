import test from 'node:test';
import assert from 'node:assert/strict';
import vec3Pkg from 'vec3';
const { Vec3 } = vec3Pkg;

import { executeAction } from '../lib/actions.js';

// A world with two trees. The first is unreachable (A* finds no route to it); the
// second is fine. A resource action must skip the bad target and harvest the good
// one — NOT abort the whole action on the first unreachable candidate.
//
// Regression: making no-route a real error (so the agent could finally tell "blocked"
// from "arrived") also made it FATAL to the enclosing action, because
// digBlockAndCollect only recovers from errors whose message contains "timed out".
// Live symptom, repeated for every action in the log:
//   Action 'gather_wood' interrupted: goto block: no legal route exists...
//   Body error during gather_wood: ...
// The agent found a tree, could not reach that ONE tree, and gave up entirely
// instead of trying the other 47 candidates it had just enumerated.
function twoTreeBot({ unreachable = [] } = {}) {
    const position = new Vec3(0, 64, 0);
    const logs = [new Vec3(5, 64, 0), new Vec3(9, 64, 0)];
    const broken = new Set();
    const air = pos => ({ name: 'air', boundingBox: 'empty', position: pos.clone(), shapes: [] });
    const oak = pos => ({
        name: 'oak_log', boundingBox: 'block', position: pos.clone(), shapes: [[0, 0, 0, 1, 1, 1]]
    });
    const stone = pos => ({
        name: 'stone', boundingBox: 'block', position: pos.clone(), shapes: [[0, 0, 0, 1, 1, 1]]
    });
    const isLog = pos => logs.some(l => l.x === Math.floor(pos.x)
        && l.y === Math.floor(pos.y) && l.z === Math.floor(pos.z))
        && !broken.has(`${Math.floor(pos.x)},${Math.floor(pos.y)},${Math.floor(pos.z)}`);

    const bot = {
        entity: { position, yaw: 0, height: 1.62 },
        game: { minY: -64, height: 384 },
        inventory: { items: () => [] },
        digs: [],
        blockAt(pos) {
            if (isLog(pos)) return oak(pos);
            return Math.floor(pos.y) <= 63 ? stone(pos) : air(pos);
        },
        findBlocks: ({ matching }) => logs
            .filter(l => matching(oak(l)))
            .filter(l => !broken.has(`${l.x},${l.y},${l.z}`)),
        canDigBlock: () => true,
        equip: () => Promise.resolve(),
        dig(block) {
            broken.add(`${block.position.x},${block.position.y},${block.position.z}`);
            bot.digs.push(block.position.clone());
            return Promise.resolve();
        },
        world: { raycast: () => null },
        on: () => {}, removeListener: () => {},
        setControlState: () => {},
        pathfinder: {
            movements: { canDig: false, liquidCost: 80, allow1by1towers: false, allowParkour: false },
            goto(goal) {
                const blocked = unreachable.some(u => goal.x === u.x && goal.z === u.z);
                if (blocked) {
                    bot.emitPathUpdate({ status: 'noPath', path: [] });
                    return Promise.resolve();
                }
                // GoalGetToBlock is satisfied by standing NEXT TO the block, not on
                // it — land adjacent so the executive's arrival check passes.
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
        },
        emitPathUpdate: () => {}
    };
    const handlers = new Set();
    bot.on = (event, fn) => { if (event === 'path_update') handlers.add(fn); };
    bot.removeListener = (event, fn) => { if (event === 'path_update') handlers.delete(fn); };
    bot.emitPathUpdate = payload => { for (const fn of handlers) fn(payload); };
    return bot;
}

test('an unreachable tree is skipped so the next candidate can still be harvested', async () => {
    const bot = twoTreeBot({ unreachable: [{ x: 5, z: 0 }] });
    const result = await executeAction(bot, 'gather_wood', {}, {});
    assert.notEqual(result.status, 'failed',
        'one unreachable candidate must not fail the whole action');
    assert.ok(bot.digs.length > 0,
        'the reachable tree must still be harvested after skipping the unreachable one');
    assert.equal(bot.digs[0].x, 9, 'the second, reachable trunk is the one that gets chopped');
});

test('a canHarvestBlock-less bot still does not crash the action on no-route', async () => {
    const bot = twoTreeBot({ unreachable: [{ x: 5, z: 0 }, { x: 9, z: 0 }] });
    const result = await executeAction(bot, 'gather_wood', {}, {});
    assert.notEqual(result.status, 'failed',
        'every candidate being unreachable is a no-progress result, not a thrown failure');
});

// Two DIFFERENT failures that must not be conflated:
//   "no route to that one tree"  -> blacklist the target, try the next candidate
//   "no route anywhere at all"   -> the body is confined; carve out
// explore's goal is "get to open ground in roughly this direction". If even that has
// no route, the body itself is boxed in, and that is the one case that justifies
// spending the escape budget.
test('explore hitting a dead end escalates to carving out of confinement', async () => {
    const bot = twoTreeBot();
    let carved = false;
    bot.pathfinder.goto = () => {
        if (bot.pathfinder.movements.canDig) {
            carved = true;
            bot.entity.position.x += 5;
            return Promise.resolve();
        }
        bot.emitPathUpdate({ status: 'noPath', path: [] });
        return Promise.resolve();
    };
    await executeAction(bot, 'explore', { x: 40, z: 0 }, {});
    assert.equal(carved, true,
        'a body with no route anywhere must attempt to carve itself free');
});

test('explore does not carve into a failed route when open water is the boundary', async () => {
    const bot = twoTreeBot();
    const originalBlockAt = bot.blockAt;
    bot.blockAt = pos => {
        if (Math.floor(pos.x) >= 2 && Math.floor(pos.x) <= 8
            && Math.floor(pos.y) === 64) {
            return {
                name: 'water',
                boundingBox: 'empty',
                position: pos.clone(),
                shapes: []
            };
        }
        return originalBlockAt(pos);
    };
    let carved = false;
    bot.pathfinder.goto = () => {
        if (bot.pathfinder.movements.canDig) carved = true;
        bot.emitPathUpdate({ status: 'noPath', path: [] });
        return Promise.resolve();
    };
    const result = await executeAction(bot, 'explore', { x: 40, z: 0 }, {});
    assert.equal(carved, false, 'water refusal must not spend the confinement escape budget');
    assert.equal(result.details?.waterRouteRefused, true);
});

test('a normal explore never spends the escape budget', async () => {
    const bot = twoTreeBot();
    let carved = false;
    bot.pathfinder.goto = goal => {
        if (bot.pathfinder.movements.canDig) carved = true;
        bot.entity.position.x = goal.x ?? bot.entity.position.x;
        bot.entity.position.z = goal.z ?? bot.entity.position.z;
        return Promise.resolve();
    };
    await executeAction(bot, 'explore', { x: 40, z: 0 }, {});
    assert.equal(carved, false, 'digging is reserved for a body that cannot move at all');
});
