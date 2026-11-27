import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';

import { nightHoldReleaseReason, NIGHT_HOLD_MAX_MS } from '../lib/survival-control.js';

// LIVE, fresh world, 2026-08-01 16:09-16:42+:
//
//   hold entered 16:09:51  "verified dusk cover is complete - holding its boundary
//                           intact until daylight"
//   lastVerifiedAt 16:42:23    (still refreshing — the loop is alive)
//   lastRevisionReason "daylight_safety:unsafe", unchanged since 16:14:03
//   no ledger rows for 53 minutes
//
// Release needs daylightSafe = !night && !nearestHostile(bot, 8). A full Minecraft
// day is about twenty real minutes, so daylight came and went at least once in that
// window — which means a mob sat within eight blocks of the cocoon the whole time
// and the hold could never open. The agent was safe, sealed, at 20/20 health, and
// completely stuck.
//
// Holding through a night is correct. Holding through a day because something is
// loitering outside is not: assessShelterExit is the gate that governs actually
// opening the walls, and it re-checks hostiles itself. The mode lock is the cruder
// outer layer and must not outlast the night it was made for.

test('an ordinary hold still waits for a safe daylight exit', () => {
    assert.equal(nightHoldReleaseReason({
        safeDaylightExit: false, night: true, heldMs: 60_000
    }), null, 'a fresh hold during the night stays put');

    assert.equal(nightHoldReleaseReason({
        safeDaylightExit: true, heldMs: 60_000
    }), 'verified_safe_daylight_exit');
});

test('a hold that has outlasted the night releases even with a mob outside', () => {
    assert.equal(nightHoldReleaseReason({
        safeDaylightExit: false, night: false, heldMs: NIGHT_HOLD_MAX_MS + 1
    }), 'hold_outlasted_night',
        'this is the 33-minute lock that stopped the agent for an hour');
});

test('night still overrides the timeout — the dark is the whole point', () => {
    assert.equal(nightHoldReleaseReason({
        safeDaylightExit: false, night: true, heldMs: NIGHT_HOLD_MAX_MS * 3
    }), null, 'a long night is still a night; walking out into it is worse');
});

test('real emergencies keep priority over the timeout', () => {
    assert.equal(nightHoldReleaseReason({
        higherPriorityEmergency: true, night: false, heldMs: NIGHT_HOLD_MAX_MS + 1
    }), 'higher_priority_emergency');
    assert.equal(nightHoldReleaseReason({
        damage: true, night: false, heldMs: NIGHT_HOLD_MAX_MS + 1
    }), 'damage_during_hold');
});

test('the ceiling is longer than a night and shorter than a day', () => {
    assert.ok(NIGHT_HOLD_MAX_MS > 9 * 60 * 1000, 'a Minecraft night is ~9 real minutes');
    assert.ok(NIGHT_HOLD_MAX_MS < 20 * 60 * 1000, 'and a full cycle is ~20');
});

test('the planner passes how long the hold has run (wiring)', async () => {
    const src = await fs.readFile(new URL('../lib/planner.js', import.meta.url), 'utf8');
    const call = src.slice(src.indexOf('nightHoldReleaseReason({'),
        src.indexOf('nightHoldReleaseReason({') + 500);
    assert.match(call, /heldMs/, 'the timeout cannot fire without the elapsed time');
    assert.match(call, /night/, 'and it must know whether it is still dark');
});
