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
    const block = src.slice(frontierAt, frontierAt + 1200);

    assert.match(block, /escapeMaroonedBody\(/,
        'a failed frontier search must ask whether the body is marooned');
    assert.match(block, /marooned/,
        'the no-progress reason must name the real situation, not blame the terrain');

    // The escape itself is one routine both dead ends share.
    const helper = src.slice(src.indexOf('async function escapeMaroonedBody'));
    assert.match(helper.slice(0, 800), /shouldSwimForShore\(/);
    assert.match(helper.slice(0, 800), /swimToVerifiedDryGround\(/,
        'it must reach for the verified shore routine that already exists');
});

// The live ledger showed explore dead-ending in TWO shapes, not one:
//
//   21x  {"safeGroundReached":true,"waterRouteRefused":true,"target":{...}}
//          the dry-frontier search found nothing            (fixed first)
//   16x  {"destinationReached":false,"safeGroundReached":true,"waterRouteRefused":true}
//          A* found no route and the direct line crosses water
//
// Both are the same predicament — dry underfoot, water all round, nowhere to walk —
// and both must reach for the shore rather than reporting a terrain problem.
test('both explore dead ends reach for a shore, not just the frontier one', async () => {
    const src = await fs.readFile(new URL('../lib/actions.js', import.meta.url), 'utf8');

    const attempts = [...src.matchAll(/escapeMaroonedBody\(/g)];
    assert.ok(attempts.length >= 2,
        `both water dead ends must attempt the shore escape (found ${attempts.length})`);

    // The navigation-impossible branch is the one that was missed.
    const catchBranch = src.slice(src.indexOf('the selected route cannot be completed'));
    const preceding = src.slice(0, src.indexOf('the selected route cannot be completed'));
    assert.match(preceding.slice(-900), /escapeMaroonedBody\(/,
        'the route-crosses-water branch must try the shore before giving up');
    assert.ok(catchBranch.length > 0);
});
