import { test } from 'node:test';
import assert from 'node:assert/strict';

import { isDeathBroadcast } from '../lib/telemetry.js';

// The death-cause capture matched ANY system message starting with the username —
// including "LORE has made the advancement [Stone Age]" and join/leave broadcasts.
// The next death reflection would then solemnly analyse an achievement as its cause
// of death, and that fiction becomes permanent doctrine in the memory vault.

test('real death broadcasts are captured', () => {
    assert.equal(isDeathBroadcast('LORE was slain by Zombie', 'LORE'), true);
    assert.equal(isDeathBroadcast('LORE drowned', 'LORE'), true);
    assert.equal(isDeathBroadcast('LORE fell from a high place', 'LORE'), true);
    assert.equal(isDeathBroadcast('LORE hit the ground too hard', 'LORE'), true);
    assert.equal(isDeathBroadcast('LORE blew up', 'LORE'), true);
});

test('advancement, challenge and goal broadcasts are not deaths', () => {
    assert.equal(isDeathBroadcast('LORE has made the advancement [Stone Age]', 'LORE'), false);
    assert.equal(isDeathBroadcast('LORE has completed the challenge [Monster Hunter]', 'LORE'), false);
    assert.equal(isDeathBroadcast('LORE has reached the goal [Sky\'s the Limit]', 'LORE'), false);
});

test('join and leave broadcasts are not deaths', () => {
    assert.equal(isDeathBroadcast('LORE joined the game', 'LORE'), false);
    assert.equal(isDeathBroadcast('LORE left the game', 'LORE'), false);
});

test('other players\' messages are never captured', () => {
    assert.equal(isDeathBroadcast('Steve was slain by Zombie', 'LORE'), false);
});
