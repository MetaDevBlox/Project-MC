import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';

import { travelEnclosureBlock, TRAVEL_ACTIONS } from '../lib/actions.js';

// LIVE, 2026-08-01, 25 minutes after a restart: 231 actions, ONE productive (a
// build_shelter that re-sealed a bunker the body was already inside), position
// unchanged at [-293,67,260] the whole time.
//
//   38 explore           / failed_no_progress   "no verified dry terrain continues
//                                                in that direction"   (7-17ms, moved 0)
//   39 process_materials / precondition_failed
//    9 gather_wood       / failed_verification
//
// The body was sealed inside its own bunker on open ground. Opening an enclosure
// only ever happened inside goToSurface, and goToSurface only runs when
// needsSurfaceRecovery(bot) is TRUE — which it is not, because the bunker is at
// surface level. So the one routine that can open the door was skipped precisely
// when the door needed opening, and every travel action failed in milliseconds
// against walls nobody was allowed to remove.
//
// Structurally identical to the surface-recovery spin fixed the same day: a
// capability locked inside a code path that is skipped exactly when it is needed.

test('travel actions are the ones that need a way out', () => {
    for (const action of ['explore', 'hunt_food', 'gather_wood', 'mine_stone', 'forage']) {
        assert.ok(TRAVEL_ACTIONS.includes(action), `${action} cannot run without leaving`);
    }
    for (const action of ['craft_tools', 'idle', 'build_shelter', 'sleep_in_bed']) {
        assert.ok(!TRAVEL_ACTIONS.includes(action),
            `${action} is legitimate work to do while sealed in`);
    }
});

test('a sealed body that may safely leave is told to open the enclosure', () => {
    const decision = travelEnclosureBlock({
        sealed: true, exit: { safe: true, reason: 'safe_exit_window' }
    });
    assert.equal(decision.blocked, false);
    assert.equal(decision.open, true, 'the doorway must actually be opened, not assumed');
});

test('a sealed body that must not leave reports why, honestly', () => {
    const decision = travelEnclosureBlock({
        sealed: true, exit: { safe: false, reason: 'hostile_near_entrance' }
    });
    assert.equal(decision.blocked, true);
    assert.equal(decision.reason, 'sealed_in:hostile_near_entrance',
        'not "no verified dry terrain" — the walls are the reason, and they are ours');
    assert.equal(decision.open, false, 'night safety still outranks travel');
});

test('an unsealed body is never asked to open anything', () => {
    const decision = travelEnclosureBlock({ sealed: false, exit: { safe: true } });
    assert.equal(decision.blocked, false);
    assert.equal(decision.open, false);
});

test('the executor opens the enclosure before any travel action (wiring)', async () => {
    const src = await fs.readFile(new URL('../lib/actions.js', import.meta.url), 'utf8');

    assert.match(src, /travelEnclosureBlock\(/,
        'the executor must consult the enclosure gate');
    // The check has to precede explore's frontier search, or the misleading
    // "no verified dry terrain" answer comes back first.
    const gateAt = src.indexOf('travelEnclosureBlock({');
    const frontierAt = src.indexOf('findReachableDryFrontier(bot, {');
    assert.ok(gateAt > 0 && gateAt < frontierAt,
        'a body that cannot leave its own walls must say so before searching for terrain');
});
