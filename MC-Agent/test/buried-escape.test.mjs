import test from 'node:test';
import assert from 'node:assert/strict';
import vec3Pkg from 'vec3';
const { Vec3 } = vec3Pkg;

import { executeAction } from '../lib/actions.js';

// THE LIVE TRAP. Ledger evidence, 190+ consecutive entries at distance 0.0:
//   gather_wood no_progress "still underground after a deliberate upward escape attempt"
//   explore     no_progress "still underground after a deliberate upward escape attempt"
//
// The agent dug a bunker, ended up at y=62 classified UNDERGROUND, and goToSurface
// could not find a staircase step. It then `break`s out of its climb loop and returns
// false WITHOUT EVER ATTEMPTING A ROUTE — so:
//   * no navigation ticket is ever created, so the UNSTICK reflex (which requires the
//     body to be travelling) never fires;
//   * gather_wood and explore both return at the surface-recovery gate, before the
//     confinement escalation that lives in explore's navigate() catch.
// Every escape mechanism sat behind a door the trap itself had closed. Being buried
// is exactly when digging out is correct, and it was the one thing never tried.
function buriedBot({ y = 62 } = {}) {
    const position = new Vec3(0.5, y, 0.5);
    const stone = pos => ({
        name: 'stone', boundingBox: 'block', position: pos.clone(), shapes: [[0, 0, 0, 1, 1, 1]],
        diggable: true
    });
    const air = pos => ({ name: 'air', boundingBox: 'empty', position: pos.clone(), shapes: [] });

    const bot = {
        entity: { position, yaw: 0, height: 1.62 },
        game: { minY: -64, height: 384 },
        health: 20,
        food: 20,
        inventory: { items: () => [], slots: [] },
        // Solid rock everywhere except the two cells the body occupies.
        blockAt(pos) {
            const x = Math.floor(pos.x), by = Math.floor(pos.y), z = Math.floor(pos.z);
            const inBody = x === 0 && z === 0 && (by === y || by === y + 1);
            return inBody ? air(pos) : stone(pos);
        },
        findBlocks: () => [],
        // Nothing here can be cleared by hand, so findSurfaceStairStep finds no step.
        canDigBlock: () => false,
        canSeeBlock: () => false,
        world: { raycast: () => null },
        equip: () => Promise.resolve(),
        dig: () => Promise.resolve(),
        setControlState: () => {},
        look: () => Promise.resolve(),
        on: () => {}, removeListener: () => {},
        digRoutes: [],
        escapeGoals: [],
        pathfinder: {
            movements: { canDig: false, liquidCost: 80, allow1by1towers: false, allowParkour: false },
            goto(goal) {
                // HONEST mock. The previous version moved the body +6 in Y for ANY
                // goal, which made a purely horizontal GoalXZ look like a successful
                // climb — so the test passed while the live agent dug sideways at
                // Y=37 for hours and never surfaced. A mock that grants movement the
                // real goal could not produce tests nothing.
                if (!bot.pathfinder.movements.canDig) return Promise.resolve();
                bot.digRoutes.push(true);
                bot.escapeGoals.push(goal);
                // Only a goal that actually asks for height delivers height.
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

test('a buried body is allowed to dig out instead of reporting no progress forever', async () => {
    const bot = buriedBot();
    await executeAction(bot, 'gather_wood', {}, {});
    assert.ok(bot.digRoutes.length > 0,
        'surface recovery must escalate to a dig-capable route when no staircase step exists');
});

test('explore also escapes rather than returning at the surface-recovery gate', async () => {
    const bot = buriedBot();
    await executeAction(bot, 'explore', { x: 40, z: 0 }, {});
    assert.ok(bot.digRoutes.length > 0,
        'explore must not report no-progress from inside a hole it never tried to leave');
});

// The escape is a last resort, not a routine step: an agent that is already on the
// surface must never start carving.
test('an agent already on the surface never spends the dig budget', async () => {
    const position = new Vec3(0.5, 64, 0.5);
    const stone = pos => ({
        name: 'stone', boundingBox: 'block', position: pos.clone(), shapes: [[0, 0, 0, 1, 1, 1]], diggable: true
    });
    const air = pos => ({ name: 'air', boundingBox: 'empty', position: pos.clone(), shapes: [] });
    const bot = {
        entity: { position, yaw: 0, height: 1.62 },
        game: { minY: -64, height: 384 },
        health: 20, food: 20,
        inventory: { items: () => [], slots: [] },
        blockAt: pos => (Math.floor(pos.y) <= 63 ? stone(pos) : air(pos)),
        findBlocks: () => [],
        canDigBlock: () => true,
        world: { raycast: () => null },
        equip: () => Promise.resolve(),
        dig: () => Promise.resolve(),
        setControlState: () => {},
        on: () => {}, removeListener: () => {},
        digRoutes: [],
        pathfinder: {
            movements: { canDig: false, liquidCost: 80, allow1by1towers: false, allowParkour: false },
            goto(goal) {
                if (bot.pathfinder.movements.canDig) bot.digRoutes.push(true);
                position.x = goal.x ?? position.x;
                position.z = goal.z ?? position.z;
                return Promise.resolve();
            },
            setGoal: () => {}
        }
    };
    await executeAction(bot, 'explore', { x: 20, z: 0 }, {});
    assert.equal(bot.digRoutes.length, 0,
        'a body on open ground has no reason to carve');
});

// THE LIVE FAILURE, hours of it. The agent sat at Y=37 with 375 cobblestone and a
// broken pickaxe, attempting gather_wood / explore / hunt_food over and over, each
// dying at the surface-recovery gate. goToSurface DID reach its carve-out rung — but
// escapeConfinement's default goal is a GoalXZ, which is purely horizontal. A buried
// body was being dug SIDEWAYS while the surface sat 27 blocks overhead.
test('a buried body is carved UPWARD, not sideways', async () => {
    const bot = buriedBot({ y: 37 });
    const startY = bot.entity.position.y;
    await executeAction(bot, 'gather_wood', {}, {});
    assert.ok(bot.escapeGoals.length > 0, 'an escape route must be attempted at all');
    const climbed = bot.entity.position.y - startY;
    assert.ok(climbed > 0,
        `a buried body must gain height; gained ${climbed} (a horizontal goal gains none)`);
});

test('the escape route explicitly targets the surface, not a random bearing', async () => {
    const bot = buriedBot({ y: 37 });
    await executeAction(bot, 'explore', { x: 40, z: 0 }, {});
    const [goal] = bot.escapeGoals;
    assert.ok(goal, 'an escape goal must have been issued');
    assert.ok(Number.isFinite(goal.y),
        'the goal must carry a target height — a GoalXZ cannot dig a body out of the ground');
    assert.ok(goal.y > 37, `the target must be ABOVE the body, got y=${goal.y}`);
});
