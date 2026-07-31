import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import vec3Pkg from 'vec3';
const { Vec3 } = vec3Pkg;

import { startBrainstem, STUCK_WINDOW_MS } from '../lib/brainstem.js';
import { navigate, NAV_PRIORITY, updateNavigationEvidence } from '../lib/navigation.js';

// Every existing brainstem "wiring" test greps the SOURCE. None of them execute the
// reflex loop, which is how a plain ReferenceError inside the UNSTICK body reached a
// live run: the pure gate was covered, the loop body that calls it was not. The
// callback is async, so a throw becomes an unhandled rejection that the safety net
// swallows — the agent keeps running and simply never unsticks itself again.
function frozenBot({ position = new Vec3(-58.5, 67, -27.7) } = {}) {
    const air = { name: 'air', boundingBox: 'empty' };
    let finishRoute = null;
    return {
        entity: { position, yaw: 0, height: 1.62 },
        health: 20,
        food: 20,
        entities: {},
        inventory: { items: () => [], slots: [] },
        blockAt: () => air,
        canDigBlock: () => false,
        findBlock: () => null,
        world: { raycast: () => null },
        pathfinder: {
            movements: { canDig: false, liquidCost: 80, allow1by1towers: false, allowParkour: false },
            goto: () => new Promise(resolve => { finishRoute = resolve; }),
            setGoal: () => { finishRoute?.(); finishRoute = null; }
        },
        setControlState: () => {},
        look: () => Promise.resolve(),
        on: () => {},
        removeListener: () => {}
    };
}

// UNSTICK answers ONE question: the pathfinder believes it is walking, but the body
// is not moving — i.e. physically wedged. That requires a route to be in flight, so
// the test must hold one, exactly as the body loop does while executing an action.
// (The other failure — A* reporting no route at all — is CONFINEMENT, detected from
// NavigationImpossibleError rather than from displacement; see unreachable-target
// and navigation-executive tests.)
function startBodyTravel(bot) {
    const travelling = navigate(bot, { isEnd: () => false, x: 999, z: 999 }, {
        owner: 'body:gather_wood', priority: NAV_PRIORITY.BODY,
        timeoutMs: 120000, label: 'test travel', verifyGoal: false
    }).catch(() => {});
    updateNavigationEvidence(bot, {
        pathStatus: 'success', movementCommands: 12, pathSteps: 8, graceUntil: 0
    });
    return travelling;
}

async function runStuckFor(bot, mind, ms) {
    // 'Date' matters: the stuck detector measures its 2000ms window with Date.now(),
    // so without a mocked clock the window never elapses in test time.
    mock.timers.enable({ apis: ['setInterval', 'setTimeout', 'Date'] });
    const warnings = [];
    const realWarn = console.warn;
    console.warn = (...args) => warnings.push(args.join(' '));
    const rejections = [];
    const onRejection = err => rejections.push(err);
    process.on('unhandledRejection', onRejection);
    try {
        startBrainstem(bot, mind);
        startBodyTravel(bot);   // a route is in flight, as during any real action
        // Sample repeatedly across a window longer than the stuck threshold.
        for (let elapsed = 0; elapsed <= ms; elapsed += 500) {
            mock.timers.tick(500);
            await Promise.resolve();
        }
    } finally {
        console.warn = realWarn;
        process.removeListener('unhandledRejection', onRejection);
        mock.timers.reset();
    }
    return { warnings, rejections };
}

test('a body that never moves triggers the UNSTICK reflex without throwing', async () => {
    const bot = frozenBot();
    const mind = { getIntent: () => 'gather_wood' };
    const { warnings, rejections } = await runStuckFor(bot, mind, STUCK_WINDOW_MS + 1500);

    assert.deepEqual(rejections.map(r => r?.message ?? String(r)), [],
        'the UNSTICK loop must not throw into an unhandled rejection');
    assert.ok(warnings.some(line => /UNSTICK reflex/.test(line)),
        `UNSTICK must fire for a frozen body; saw: ${JSON.stringify(warnings)}`);
});

test('the UNSTICK warning names what the body was actually doing', async () => {
    const bot = frozenBot();
    const mind = { getIntent: () => 'gather_wood' };
    const { warnings } = await runStuckFor(bot, mind, STUCK_WINDOW_MS + 1500);
    const unstick = warnings.find(line => /UNSTICK reflex/.test(line));
    assert.match(unstick, /gather_wood/,
        'the operator log must say which intent was deadlocked');
});

test('an idle body is left alone', async () => {
    const bot = frozenBot();
    const mind = { getIntent: () => 'idle' };
    const { warnings, rejections } = await runStuckFor(bot, mind, STUCK_WINDOW_MS + 1500);
    assert.deepEqual(rejections, []);
    assert.ok(!warnings.some(line => /UNSTICK reflex/.test(line)),
        'nothing was asked of the body, so standing still is not a deadlock');
});

// The reflex ENTERING is not the reflex WORKING. The escape rung sat behind
// `stuck.sample(...)` called immediately after `stuck.reset()` — and the detector
// returns false on its first sample after a reset, always. escapeConfinement was
// unreachable: the body detected it was pinned, ran three recovery steps that a
// truly trapped body cannot benefit from, and then quietly gave up.
test('a body still pinned after reverse, jump and mine escalates to carving out', async () => {
    const bot = frozenBot();
    const mind = { getIntent: () => 'gather_wood' };
    let escapeAttempted = false;
    let routeCalls = 0;
    bot.pathfinder.goto = () => {
        routeCalls++;
        if (routeCalls === 1) return new Promise(resolve => {
            bot.pathfinder.setGoal = () => resolve();
        });
        // The escape route is the only one allowed to dig; recognise it by policy.
        if (bot.pathfinder.movements.canDig) {
            escapeAttempted = true;
            bot.entity.position.x += 6;   // carved free
            return Promise.resolve();
        }
        return Promise.resolve();          // ordinary routes achieve nothing here
    };
    const { warnings } = await runStuckFor(bot, mind, STUCK_WINDOW_MS + 6000);

    assert.ok(escapeAttempted,
        `escapeConfinement must run for a body that never moves; saw: ${JSON.stringify(warnings)}`);
    assert.ok(warnings.some(line => /carving out/.test(line)),
        'the escalation must be visible in the operator log');
});

test('a body that frees itself on the reverse step never escalates to carving', async () => {
    const bot = frozenBot();
    const mind = { getIntent: () => 'gather_wood' };
    let carved = false;
    bot.pathfinder.goto = () => {
        if (bot.pathfinder.movements.canDig) carved = true;
        bot.entity.position.x += 3;        // the gentle reverse already worked
        return Promise.resolve();
    };
    await runStuckFor(bot, mind, STUCK_WINDOW_MS + 6000);
    assert.equal(carved, false, 'digging is a last resort, not a routine unstick step');
});
