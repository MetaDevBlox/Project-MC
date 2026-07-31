import { test } from 'node:test';
import assert from 'node:assert/strict';
import vec3Pkg from 'vec3';
const { Vec3 } = vec3Pkg;

import { executeAction } from '../lib/actions.js';
import { NavigationInterruptedError } from '../lib/navigation.js';
import { recordCrumb, clearTrail } from '../lib/trail.js';

// THE LIVE TRAP. Buried at Y=37 with a broken pickaxe and 375 cobblestone, the agent
// spent hours failing to surface. The staircase it had dug was right there. Walking a
// trail it already made must always be tried before mining a new hole.
function buriedBot({ y = 37, blockedHops = new Set() } = {}) {
    const position = new Vec3(0.5, y, 0.5);
    const stone = pos => ({
        name: 'stone', boundingBox: 'block', position: pos.clone(),
        shapes: [[0, 0, 0, 1, 1, 1]], diggable: true
    });
    const air = pos => ({ name: 'air', boundingBox: 'empty', position: pos.clone(), shapes: [] });
    const bot = {
        entity: { position, yaw: 0, height: 1.62 },
        game: { minY: -64, height: 384 },
        health: 20,
        food: 20,
        inventory: { items: () => [], slots: [] },
        blockAt(pos) {
            const x = Math.floor(pos.x), by = Math.floor(pos.y), z = Math.floor(pos.z);
            // Open at the body, and open above Y=63 (daylight). Solid elsewhere.
            if (x === 0 && z === 0 && (by === Math.floor(position.y) || by === Math.floor(position.y) + 1)) return air(pos);
            // A real stable surface has a connected floor, not one open-sky
            // column perched above air.
            return by > 64 ? air(pos) : stone(pos);
        },
        findBlocks: () => [],
        canDigBlock: () => true,
        canSeeBlock: () => false,
        world: { raycast: () => null },
        equip: () => Promise.resolve(),
        dig: () => { bot.digs++; return Promise.resolve(); },
        digs: 0,
        hops: [],
        setControlState: () => {},
        look: () => Promise.resolve(),
        on: () => {}, removeListener: () => {},
        pathfinder: {
            movements: { canDig: false, liquidCost: 80, allow1by1towers: false, allowParkour: false },
            goto(goal) {
                bot.hops.push(goal);
                const key = `${goal.x},${goal.y},${goal.z}`;
                if (blockedHops.has(key)) return Promise.reject(new Error('blocked'));
                if (Number.isFinite(goal.y)) {
                    position.x = goal.x ?? position.x;
                    position.y = goal.y;
                    position.z = goal.z ?? position.z;
                }
                return Promise.resolve();
            },
            setGoal: () => {}
        }
    };
    return bot;
}

// Lay a trail from the surface down to the body, as a real descent would.
function layDescentTrail(bot, fromY, toY) {
    clearTrail();
    const real = bot.entity.position.clone();
    for (let y = fromY; y >= toY; y -= 4) {
        bot.entity.position.set(0.5, y, 0.5);
        recordCrumb(bot);
    }
    bot.entity.position.set(real.x, real.y, real.z);
}

test('a buried agent with a trail walks out instead of digging', async () => {
    const bot = buriedBot({ y: 37 });
    layDescentTrail(bot, 65, 37);
    bot.digs = 0;
    await executeAction(bot, 'gather_wood', {}, {});
    assert.ok(bot.hops.length > 0, 'it must attempt to walk its trail');
    assert.equal(bot.digs, 0, 'walking a known route must not require breaking a single block');
});

test('the retrace climbs toward the surface', async () => {
    const bot = buriedBot({ y: 37 });
    layDescentTrail(bot, 65, 37);
    const startY = bot.entity.position.y;
    await executeAction(bot, 'gather_wood', {}, {});
    assert.ok(bot.entity.position.y > startY,
        `retracing must gain height; went from ${startY} to ${bot.entity.position.y}`);
});

// A stale trail must never become a second way to be trapped.
// A stale trail must never become a SECOND way to be trapped. A cave-in, a lava flow,
// or a block placed since means the recorded route is a lie from that hop onward — so
// the first failure abandons the whole retrace and hands control to the digging rungs.
//
// Asserting `hops.length > 0` is NOT enough to prove that: a version that swallows the
// failed hop and blunders on through the remaining ones also produces hops. The
// distinguishing evidence is that the fallback actually RAN, which means blocks were
// broken. (Verified by mutation: swallowing the failure leaves digs at 0.)
test('a trail broken mid-route abandons the trail and falls through to digging', async () => {
    const bot = buriedBot({ y: 37, blockedHops: new Set(['0,49,0']) });
    layDescentTrail(bot, 65, 37);
    bot.digs = 0;
    await executeAction(bot, 'gather_wood', {}, {});
    assert.ok(bot.hops.length > 0, 'it still tries the trail first');
    assert.ok(bot.digs > 0,
        'a broken trail must hand over to digging, not skip the gap and carry on');
});

test('with no trail at all the agent behaves exactly as before', async () => {
    clearTrail();
    const bot = buriedBot({ y: 37 });
    const result = await executeAction(bot, 'gather_wood', {}, {});
    assert.ok(result, 'no trail is not an error, just the old behaviour');
});

// FROM THE SECOND LIVE RUN. Every retrace attempt printed "The old route is blocked —
// falling back to digging" within a second of starting — but the route was fine. A
// skeleton flee-storm was seizing navigation every 750ms, and the retrace's catch
// treated that seizure as a cave-in. Misdiagnosis has a cost: the fallback digging
// also got preempted, and the trail's reputation was trashed by a threat reflex.
// A preemption must propagate as what it is; only a genuine route failure (timeout,
// no-path, stopped short) means the trail is actually unusable.
test('a reflex seizing the body mid-retrace is not misread as a blocked trail', async () => {
    const bot = buriedBot({ y: 37 });
    layDescentTrail(bot, 65, 37);
    bot.digs = 0;
    bot.pathfinder.goto = () => Promise.reject(
        new NavigationInterruptedError('retrace hop: interrupted by brainstem:cover (flee-seek-cover)'));
    await assert.rejects(executeAction(bot, 'gather_wood', {}, {}),
        NavigationInterruptedError,
        'the seizure must propagate — the action was preempted, not the trail blocked');
    assert.equal(bot.digs, 0, 'a preempted body must not start digging a new shaft');
});
