import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';

import { startPlanner, needsSpawnRecovery } from '../lib/planner.js';

test('spawn recovery is active only while spawnRecovery, hostile time, and not sealed/secure', () => {
    const base = { spawnRecovery: true, hostileTime: true, sealed: false, secureAtHome: false };
    assert.equal(needsSpawnRecovery(base), true);
    assert.equal(needsSpawnRecovery({ ...base, spawnRecovery: false }), false);
    assert.equal(needsSpawnRecovery({ ...base, hostileTime: false }), false);
    assert.equal(needsSpawnRecovery({ ...base, sealed: true }), false);
    assert.equal(needsSpawnRecovery({ ...base, secureAtHome: true }), false);
});

// THE LIVE LOOP, ~14 cycles in one session:
//   Body switching to: build_shelter -> "too far from home after dark" -> flee ->
//   Body switching to: build_shelter -> ... repeat.
// needsSpawnShelter used to require a completely empty inventory. build_shelter's
// own digging produces a block within the same action, so the override vanished
// mid-dig while the agent was still naked and still being chased — recreating
// exactly the flee-loop it exists to prevent.
function freshSpawnBot() {
    const bot = new EventEmitter();
    bot.entity = {
        position: {
            x: 0, y: 64, z: 0, distanceTo: () => 999,
            clone() { return this; }, offset() { return this; }, floored() { return this; }
        },
        yaw: 0
    };
    bot.health = 20;
    bot.food = 20;
    bot.entities = {};
    bot.inventory = { items: () => [], slots: [] };
    bot.blockAt = () => ({ boundingBox: 'empty' }); // never sealed in this fixture
    bot.pathfinder = { setGoal() {}, goto: async () => {} };
    bot.time = { age: 100000, timeOfDay: 13000 }; // hostile time
    bot.chat = () => {};
    return bot;
}

test('a single dug block does not cancel spawn recovery mid-dig', () => {
    const bot = freshSpawnBot();
    const mind = startPlanner(bot, { state: { nearbyEntities: [], inventory: [] }, skills: {} });

    assert.equal(mind.needsSpawnShelter(), true,
        'freshly spawned, empty-handed, at night: recovery must be active');

    bot.inventory.items = () => [{ name: 'dirt', count: 1 }];
    assert.equal(mind.needsSpawnShelter(), true,
        'a single dug block must not cancel the override — the danger has not changed');
});

test('spawn recovery still ends once real cover is achieved', () => {
    const bot = freshSpawnBot();
    const mind = startPlanner(bot, { state: { nearbyEntities: [], inventory: [] }, skills: {} });
    assert.equal(mind.needsSpawnShelter(), true);

    bot.blockAt = () => ({ boundingBox: 'block', shapes: [] }); // sealed on every side
    assert.equal(mind.needsSpawnShelter(), false, 'real cover must still end the override');
});
