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

// LIVE, 2026-08-01 10:12, WITH the marooned escape running:
//
//   {"safeGroundReached":true,"swamToShore":true}  moved 2   x11
//   position drifted (-40.5,62,140.5) -> (-45.58,61.89,141.53) in two minutes
//
// The escape fired correctly and the swim succeeded — onto the next sand mound two
// blocks away. findNearestDrySurfaceSite starts at radius 2 and returns the first
// hit, and stableDryPatch accepts any cell with 3 of 5 dry neighbours, which a
// sandbar in shallow ocean satisfies. So the agent crawled along the shallows two
// blocks at a time, each hop reported as reaching shore, never arriving anywhere it
// could stand and work.
//
// Escaping the water needs somewhere worth escaping TO: connected land with sky,
// not the next lump of sand.
test('a marooned escape demands real land, not the next sandbar', async () => {
    const src = await fs.readFile(new URL('../lib/actions.js', import.meta.url), 'utf8');
    const helper = src.slice(src.indexOf('async function escapeMaroonedBody'),
        src.indexOf('async function escapeMaroonedBody') + 1600);

    assert.match(helper, /requireStable:\s*true/,
        'the destination must be verified connected surface, not a 3-of-5 dry patch');
    assert.match(helper, /minDistance:\s*(?:[89]|[1-9]\d)/,
        'a two-block hop is not an escape — the target must be genuinely away from here');

    // ...but a preference, not an ultimatum. The crawl is slow and it is how the
    // body actually reached shore live, so it must remain available when no
    // connected surface is in range.
    const swims = [...helper.matchAll(/swimToVerifiedDryGround\(/g)];
    assert.equal(swims.length, 2,
        'prefer real land, then fall back rather than refusing to move');
});

test('the shore search can be told to require stable connected ground (wiring)', async () => {
    const src = await fs.readFile(new URL('../lib/actions.js', import.meta.url), 'utf8');
    const finder = src.slice(src.indexOf('export function findNearestDrySurfaceSite'),
        src.indexOf('export function findNearestDrySurfaceSite') + 1800);

    assert.match(finder, /requireStable/,
        'the finder must accept the stronger requirement');
    assert.match(finder, /isStableSurfacePosition\(/,
        'and enforce it with the existing connected-surface predicate');
});

// LIVE REGRESSION, 2026-08-01 17:26-17:53, introduced by the fix above:
//
//   95x  "explore: no dry route continues from here and no reachable shore within range"
//
// The agent was standing at (10,69,230) on a forested continent with a lake beside
// it. waterAdjacent was true — there IS water one block away — so every failed
// frontier search was treated as marooning, the shore swim found nothing (it was
// already on land), and explore dead-ended. Being NEXT TO water is not the same as
// being SURROUNDED by it, and the earlier fix could not tell the difference.
//
// A body standing on connected, open surface is on a landmass. Whatever went wrong
// with that particular bearing, swimming is not the answer.
test('standing on connected land beside a lake is not marooned', () => {
    assert.equal(shouldSwimForShore({
        dryFrontier: false, waterAdjacent: true, stableSurface: true
    }), false, 'a continent with a lake on it is not a one-block island');
});

test('a one-block island is still marooned', () => {
    assert.equal(shouldSwimForShore({
        dryFrontier: false, waterAdjacent: true, stableSurface: false
    }), true, 'no connected surface underfoot is what marooning actually means');
});

test('the live escape asks whether the body is on a landmass (wiring)', async () => {
    const src = await fs.readFile(new URL('../lib/actions.js', import.meta.url), 'utf8');
    const helper = src.slice(src.indexOf('async function escapeMaroonedBody'),
        src.indexOf('async function escapeMaroonedBody') + 1600);
    assert.match(helper, /stableSurface:/,
        'proximity to water alone caused 95 dead ends — connectedness is the test');
});
