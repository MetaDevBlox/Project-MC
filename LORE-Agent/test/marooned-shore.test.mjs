import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';

import { shouldSwimForShore } from '../lib/actions.js';

// LIVE, 2026-08-01, day 21, night, 20/20 health, inventory {kelp: 2}:
//
//   86 explore       / failed_no_progress  {"safeGroundReached":true,
//                                           "waterRouteRefused":true}   moved 0
//   31 gather_wood   / failed_verification                              moved 0
//    3 build_shelter / failed_verification  missing ["dry_floor", ...]
//                     terminalReason "no_viable_site_within_range"
//
// The body was standing at (-40.42, 62, 140.5) on a single sand block in shallow
// ocean. Its FEET cell is air, so classifyPosition returns SURFACE, not WATER —
// which means needsSurfaceRecovery is false, goToSurface never runs, and
// swimToVerifiedDryGround (which exists for exactly this) is never reached.
// Meanwhile ordinary land navigation treats water as a hard boundary, so the dry
// frontier search can never find a route off a one-block island. Marooned: unable
// to walk out, unable to shelter on a wet floor, unable to reach a tree.
//
// Third instance of one pattern: a capability locked inside a code path that is
// skipped precisely when it is needed.

test('a body with a dry route out simply walks', () => {
    assert.equal(shouldSwimForShore({
        dryFrontier: true, waterAdjacent: true
    }), false, 'water nearby is irrelevant while dry land is reachable');
});

test('marooned on dry blocks with water on every side, swimming is the way out', () => {
    assert.equal(shouldSwimForShore({
        dryFrontier: false, waterAdjacent: true
    }), true, 'this is the one-block island the agent sat on for an hour');
});

test('inland with no frontier is not a swimming problem', () => {
    assert.equal(shouldSwimForShore({
        dryFrontier: false, waterAdjacent: false
    }), false, 'a walled-in or enclosed body must not be told to swim');
});

test('already in the water, the ordinary recovery path owns it', () => {
    assert.equal(shouldSwimForShore({
        dryFrontier: false, waterAdjacent: true, inWater: true
    }), false, 'classifyPosition already routes a submerged body through goToSurface');
});

test('explore reaches for a shore before reporting no progress (wiring)', async () => {
    const src = await fs.readFile(new URL('../lib/actions.js', import.meta.url), 'utf8');
    const frontierAt = src.indexOf('const verified = findReachableDryFrontier(bot, {');
    const block = src.slice(frontierAt, frontierAt + 1600);

    assert.match(block, /shouldSwimForShore\(/,
        'a failed frontier search must ask whether the body is marooned');
    assert.match(block, /swimToVerifiedDryGround\(/,
        'and reach for the verified shore routine that already exists');
    assert.match(block, /marooned/,
        'the no-progress reason must name the real situation, not blame the terrain');
});
