import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';

import { startPlanner } from '../lib/planner.js';
import { startReflexes } from '../lib/reflex.js';

// mineflayer-pvp's stop() is async (PVP.js:80 returns a promise). Calling it bare
// inside a SYNCHRONOUS try/catch means a rejection escapes the catch entirely —
// and Node 26 defaults to --unhandled-rejections=throw, so that kills the agent.
// brainstem.js:196 already guards with .catch(); reflex.js and planner.js did not.
function botWithRejectingPvp() {
    const bot = new EventEmitter();
    bot.entity = { position: { x: 0, y: 64, z: 0, distanceTo: () => 99, clone() { return this; }, offset() { return this; }, floored() { return this; } }, yaw: 0 };
    bot.health = 5;   // below 10 so the self-preservation reflex engages
    bot.food = 20;
    bot.entities = {};
    bot.inventory = { items: () => [], slots: [] };
    bot.pathfinder = { setGoal() {}, goto: async () => {} };
    bot.pvp = {
        target: { name: 'zombie', position: { x: 1, y: 64, z: 1 } },
        stop: async () => { throw new Error('path_stop listener exploded'); }
    };
    bot.time = { age: 0, timeOfDay: 18000 };
    bot.chat = () => {};
    return bot;
}

// Captures rejections that reach the process level — i.e. ones nobody caught.
async function collectUnhandled(fn, settleMs = 250) {
    const escaped = [];
    const onUnhandled = (reason) => escaped.push(reason);
    process.on('unhandledRejection', onUnhandled);
    try {
        await fn();
        await new Promise(r => setTimeout(r, settleMs));
    } finally {
        process.off('unhandledRejection', onUnhandled);
    }
    return escaped;
}

test('setIntent does not leak an unhandled rejection when pvp.stop() rejects', async () => {
    const bot = botWithRejectingPvp();
    const mind = startPlanner(bot, { state: { nearbyEntities: [], inventory: [] }, skills: {} });

    const escaped = await collectUnhandled(async () => {
        // Switching action triggers the pvp.stop() path inside setIntent.
        mind.setIntent('flee', {}, null);
        mind.setIntent('explore', {}, null);
    });

    assert.deepEqual(escaped.map(e => e?.message ?? String(e)), [],
        'a pvp.stop() rejection escaped setIntent — this terminates the process on Node 26');
});

test('the self-preservation reflex does not leak an unhandled rejection from pvp.stop()', async () => {
    const bot = botWithRejectingPvp();
    const mind = { setIntent: () => {}, getIntent: () => 'idle' };

    let reflexes;
    const escaped = await collectUnhandled(async () => {
        reflexes = startReflexes(bot, mind);
        // The health reflex ticks every 2s; wait for one tick to land.
        await new Promise(r => setTimeout(r, 2400));
    }, 300);
    reflexes.stop();

    assert.deepEqual(escaped.map(e => e?.message ?? String(e)), [],
        'a pvp.stop() rejection escaped the self-preservation reflex');
});
