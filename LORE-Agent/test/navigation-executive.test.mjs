import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { Vec3 } from 'vec3';

import {
    navigate, navigationSnapshot, NAV_PRIORITY,
    NavigationBusyError, NavigationInterruptedError, NavigationIncompleteError,
    NavigationImpossibleError, escapeConfinement
} from '../lib/navigation.js';

function goal(name, x) {
    return { name, x, isEnd: node => node.x === x };
}

function navigationBot() {
    let rejectActive = null;
    const position = new Vec3(0, 64, 0);
    const movements = { canDig: true, liquidCost: 1, allow1by1towers: true, allowParkour: true };
    const listeners = new Map();
    const bot = {
        entity: { position },
        on(event, handler) {
            if (!listeners.has(event)) listeners.set(event, new Set());
            listeners.get(event).add(handler);
        },
        removeListener(event, handler) { listeners.get(event)?.delete(handler); },
        emit(event, payload) {
            for (const handler of listeners.get(event) ?? []) handler(payload);
        },
        listenerCount(event) { return listeners.get(event)?.size ?? 0; },
        pathfinder: {
            movements,
            goto(target) {
                bot.policyDuringGoto = { ...movements };
                if (target.name === 'held') {
                    return new Promise((resolve, reject) => { rejectActive = reject; });
                }
                if (target.name === 'noop') return Promise.resolve();
                // Trapped until the route is allowed to dig/tower its way out.
                if (target.name === 'confined') {
                    if (!movements.canDig) {
                        bot.emit('path_update', { status: 'noPath', path: [] });
                        return Promise.resolve();
                    }
                    position.x += 4;
                    return Promise.resolve();
                }
                // A route A* cannot solve: pathfinder announces noPath with an EMPTY
                // path, and its own goto() helper resolves that as success.
                if (target.name === 'trapped') {
                    bot.emit('path_update', { status: 'noPath', path: [] });
                    return Promise.resolve();
                }
                // The OTHER way pathfinder reports the same verdict. From its own
                // lib/goto.js: a noPath status with a NON-empty path rejects with
                // err.name === 'NoPath'. This is the common shape in a real world and
                // the one that was never modelled here.
                if (target.name === 'nopath-reject') {
                    bot.emit('path_update', { status: 'noPath', path: [{ x: 0 }] });
                    const err = new Error('No path to the goal!');
                    err.name = 'NoPath';
                    return Promise.reject(err);
                }
                if (target.name === 'timeout-reject') {
                    const err = new Error('Took to long to decide path to goal!');
                    err.name = 'Timeout';
                    return Promise.reject(err);
                }
                position.x = target.x;
                return Promise.resolve();
            },
            setGoal(value) {
                if (value === null && rejectActive) {
                    const reject = rejectActive;
                    rejectActive = null;
                    reject(new Error('The goal was changed before it could be completed!'));
                }
            }
        }
    };
    return bot;
}

function withWaterRegistry(bot) {
    bot.registry = { blocksByName: { water: { id: 9 } } };
    bot.pathfinder.movements.blocksToAvoid = new Set([10]);
    return bot;
}

test('a lower-priority caller cannot cancel the current navigation owner', async () => {
    const bot = navigationBot();
    const first = navigate(bot, goal('held', 5), {
        owner: 'body', priority: NAV_PRIORITY.BODY, timeoutMs: 1000
    });
    await assert.rejects(navigate(bot, goal('other', 9), {
        owner: 'other-body', priority: NAV_PRIORITY.BODY
    }), NavigationBusyError);
    assert.equal(navigationSnapshot(bot).owner, 'body');
    bot.pathfinder.setGoal(null);
    await assert.rejects(first);
});

test('a higher-priority reflex preempts once, then owns the route', async () => {
    const bot = navigationBot();
    const first = navigate(bot, goal('held', 5), {
        owner: 'body', priority: NAV_PRIORITY.BODY, timeoutMs: 1000
    });
    const reflex = navigate(bot, goal('escape', 12), {
        owner: 'gasp', priority: NAV_PRIORITY.GASP, timeoutMs: 1000
    });
    await assert.rejects(first, NavigationInterruptedError);
    const result = await reflex;
    assert.equal(result.reached, true);
    assert.equal(bot.entity.position.x, 12);
    assert.equal(navigationSnapshot(bot), null);
});

test('a resolved no-movement route is not accepted as arrival', async () => {
    const bot = navigationBot();
    await assert.rejects(navigate(bot, goal('noop', 22), { timeoutMs: 1000 }),
        NavigationIncompleteError);
});

test('an unsolvable route reports being trapped, not arrival', async () => {
    const bot = navigationBot();
    await assert.rejects(navigate(bot, goal('trapped', 40), { timeoutMs: 1000 }),
        NavigationImpossibleError);
});

// explore passes verifyGoal:false, so the incomplete-arrival check is off. Being
// unable to move at all is a DIFFERENT fact from missing the destination, and it
// has to survive that opt-out — this is the 74x "moved 0.00 blocks" live failure.
test('being unable to move is reported even when goal verification is off', async () => {
    const bot = navigationBot();
    await assert.rejects(navigate(bot, goal('trapped', 40), { timeoutMs: 1000, verifyGoal: false }),
        NavigationImpossibleError);
});

test('a solvable route leaves no path_update listener behind', async () => {
    const bot = navigationBot();
    await navigate(bot, goal('walk', 3), { timeoutMs: 1000 });
    assert.equal(bot.listenerCount('path_update'), 0);
});

test('navigation policy is bounded and restored after each route', async () => {
    const bot = navigationBot();
    const before = { ...bot.pathfinder.movements };
    await navigate(bot, goal('walk', 3), { timeoutMs: 1000 });
    assert.deepEqual(bot.pathfinder.movements, before);
});

test('ordinary land travel treats water as a hard boundary and restores the movement set', async () => {
    const bot = withWaterRegistry(navigationBot());
    const original = bot.pathfinder.movements.blocksToAvoid;
    await navigate(bot, goal('walk', 3), { timeoutMs: 1000 });
    assert.equal(bot.policyDuringGoto.blocksToAvoid.has(9), true,
        'high cost is insufficient; water must be forbidden for a land route');
    assert.equal(bot.pathfinder.movements.blocksToAvoid, original);
    assert.deepEqual([...original], [10]);
});

test('deliberate swim mode may cross water toward a verified shoreline', async () => {
    const bot = withWaterRegistry(navigationBot());
    await navigate(bot, goal('walk', 3), { timeoutMs: 1000, mode: 'swim' });
    assert.equal(bot.policyDuringGoto.blocksToAvoid.has(9), false);
    assert.equal(bot.policyDuringGoto.liquidCost, 1);
});

// Ordinary travel must never excavate — "a navigation goal is not permission to
// dig". Escaping confinement is the single bounded exception.
test('escape mode is the only route policy permitted to carve', async () => {
    const bot = navigationBot();
    bot.pathfinder.movements.canDig = false;
    bot.pathfinder.movements.allow1by1towers = false;
    await navigate(bot, goal('walk', 3), { timeoutMs: 1000, mode: 'escape' });
    assert.equal(bot.policyDuringGoto.canDig, true);
    assert.equal(bot.policyDuringGoto.allow1by1towers, true);
});

test('escape policy is handed back after the route, leaving travel unable to dig', async () => {
    const bot = navigationBot();
    bot.pathfinder.movements.canDig = false;
    const before = { ...bot.pathfinder.movements };
    await navigate(bot, goal('walk', 3), { timeoutMs: 1000, mode: 'escape' });
    assert.deepEqual(bot.pathfinder.movements, before);
    assert.equal(bot.pathfinder.movements.canDig, false);
});

test('surface escape policy hard-blocks steps, breaks, placements, and drops below its starting Y', async () => {
    const bot = navigationBot();
    bot.pathfinder.movements.maxDropDown = 4;
    bot.pathfinder.movements.exclusionAreasStep = [];
    bot.pathfinder.movements.exclusionAreasBreak = [];
    bot.pathfinder.movements.exclusionAreasPlace = [];
    await navigate(bot, goal('walk', 3), {
        timeoutMs: 1000, mode: 'escape', minimumY: 64
    });
    assert.equal(bot.policyDuringGoto.maxDropDown, 0);
    for (const field of ['exclusionAreasStep', 'exclusionAreasBreak', 'exclusionAreasPlace']) {
        const guard = bot.policyDuringGoto[field].at(-1);
        assert.equal(guard({ position: new Vec3(0, 63, 0) }), 100);
        assert.equal(guard({ position: new Vec3(0, 64, 0) }), 0);
        assert.deepEqual(bot.pathfinder.movements[field], []);
    }
    assert.equal(bot.pathfinder.movements.maxDropDown, 4);
});

test('surface recovery floor also applies to ordinary land paths between climb attempts', async () => {
    const bot = navigationBot();
    bot.pathfinder.movements.maxDropDown = 4;
    bot.pathfinder.movements.exclusionAreasStep = [];
    bot.pathfinder.movements.exclusionAreasBreak = [];
    bot.pathfinder.movements.exclusionAreasPlace = [];
    await navigate(bot, goal('walk', 3), {
        timeoutMs: 1000, mode: 'land', minimumY: 64
    });
    assert.equal(bot.policyDuringGoto.maxDropDown, 0);
    assert.equal(bot.policyDuringGoto.canDig, false);
    for (const field of ['exclusionAreasStep', 'exclusionAreasBreak', 'exclusionAreasPlace']) {
        const guard = bot.policyDuringGoto[field].at(-1);
        assert.equal(guard({ position: new Vec3(0, 63, 0) }), 100);
        assert.equal(guard({ position: new Vec3(0, 64, 0) }), 0);
    }
});

test('escapeConfinement carves a trapped body free and reports the distance', async () => {
    const bot = navigationBot();
    bot.pathfinder.movements.canDig = false;
    const result = await escapeConfinement(bot, { goalFor: () => goal('confined', 99) });
    assert.equal(result.freed, true);
    assert.ok(result.distance >= 4, `expected real displacement, got ${result.distance}`);
});

test('escapeConfinement reports failure instead of throwing when still trapped', async () => {
    const bot = navigationBot();
    const result = await escapeConfinement(bot, { goalFor: () => goal('trapped', 99) });
    assert.equal(result.freed, false);
    assert.equal(result.distance, 0);
});

test('production code has exactly one pathfinder goal owner', async () => {
    const files = (await fs.readdir(new URL('../lib/', import.meta.url)))
        .filter(name => name.endsWith('.js'));
    for (const file of files) {
        if (file === 'navigation.js') continue;
        const source = await fs.readFile(new URL(`../lib/${file}`, import.meta.url), 'utf8');
        assert.doesNotMatch(source, /pathfinder\??\.(?:goto|setGoal)/, `${file} bypasses navigation executive`);
    }
});

// The escapeConfinement tests above inject `goalFor`, so the DEFAULT goal builder —
// the one the brainstem actually uses in production — was never executed. That is the
// same blind spot that let a ReferenceError reach a live run.
test('escapeConfinement builds a real goal when the caller supplies none', async () => {
    const bot = navigationBot();
    bot.pathfinder.movements.canDig = false;
    let received = null;
    bot.pathfinder.goto = target => {
        received = target;
        bot.entity.position.x += 5;
        return Promise.resolve();
    };
    const result = await escapeConfinement(bot);
    assert.ok(received, 'a goal must have been handed to the pathfinder');
    assert.equal(typeof received.isEnd, 'function', 'the default must be a usable pathfinder goal');
    assert.equal(result.freed, true);
});

// THE COBBLESTONE BRIDGE. Live: the agent laid a long stone causeway across open
// water and arrived starving on the far side with its building stock spent. Nobody
// asked it to bridge — mineflayer-pathfinder defaults scafoldingBlocks to dirt and
// cobblestone, and our own liquidCost of 80 made placing a bridge look far cheaper
// than swimming. Two safety settings multiplied into a resource leak.
//
// Ordinary travel therefore carries NO scaffolding: swim, walk round, or fail
// honestly. Only a body escaping confinement may spend blocks to get out, because
// there the alternative is being trapped.
test('ordinary travel is given no blocks to build with', async () => {
    const bot = navigationBot();
    bot.pathfinder.movements.scafoldingBlocks = [4, 3];
    await navigate(bot, goal('walk', 3), { timeoutMs: 1000 });
    assert.deepEqual(bot.policyDuringGoto.scafoldingBlocks, [],
        'a walk across a lake must not cost a stack of cobblestone');
});

test('escaping confinement may still place blocks', async () => {
    const bot = navigationBot();
    bot.pathfinder.movements.scafoldingBlocks = [4, 3];
    await navigate(bot, goal('walk', 3), { timeoutMs: 1000, mode: 'escape' });
    assert.deepEqual(bot.policyDuringGoto.scafoldingBlocks, [4, 3],
        'a trapped body may build its way out — that is what the budget is for');
});

test('the scaffolding policy is handed back like every other route setting', async () => {
    const bot = navigationBot();
    bot.pathfinder.movements.scafoldingBlocks = [4, 3];
    await navigate(bot, goal('walk', 3), { timeoutMs: 1000 });
    assert.deepEqual(bot.pathfinder.movements.scafoldingBlocks, [4, 3]);
});

// LIVE, 2026-07-24. The agent dug a 40-block staircase, ended up inside it, and then
// could not leave: 51 consecutive explore attempts failed with "No path to the goal!",
// it never moved from (10,71,24), and it starved to death at food 0 / hp 1 holding
// 222 cobblestone.
//
// The escape hatch existed and was never called. mineflayer-pathfinder reports "A*
// found no route" TWO ways (see its lib/goto.js): it resolves after a noPath update
// carrying an EMPTY path, or it REJECTS with err.name === 'NoPath' when the path is
// non-empty. Only the resolving shape was classified, so the rejection reached callers
// as a generic Error — and every recovery gated on `instanceof NavigationImpossibleError`
// was skipped for the exact condition it was written for.
test('a pathfinder no-path REJECTION is classified as impossible, not passed through raw', async () => {
    const bot = navigationBot();
    await assert.rejects(
        () => navigate(bot, goal('nopath-reject', 9), { timeoutMs: 1000 }),
        NavigationImpossibleError,
        'callers recover from confinement only when the body says it is confined'
    );
});

// A timeout means A* ran out of thinking time, not that the body is walled in. Carving
// through a wall because the search was slow would let ordinary travel excavate.
test('a pathfinder TIMEOUT is not mistaken for confinement', async () => {
    const bot = navigationBot();
    await assert.rejects(
        () => navigate(bot, goal('timeout-reject', 9), { timeoutMs: 1000 }),
        err => err.name === 'Timeout' && !(err instanceof NavigationImpossibleError),
        'only a genuine no-route verdict earns the digging budget'
    );
});
