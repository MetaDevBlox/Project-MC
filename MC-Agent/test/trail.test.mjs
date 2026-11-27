import { test } from 'node:test';
import assert from 'node:assert/strict';
import vec3Pkg from 'vec3';
const { Vec3 } = vec3Pkg;

import {
    pruneLoop, capTrail, recordCrumb, trailCrumbs, routeToSurface, nearestSurfaceCrumb,
    formatTrailPrompt, clearTrail,
    CRUMB_SPACING, LOOP_RADIUS, TRAIL_CAP
} from '../lib/trail.js';

const crumb = (x, y, z, surface = false) => ({ x, y, z, at: 1000, surface });

// A bot standing at a position, optionally on dry surface ground.
function bodyAt(x, y, z, { surface = false } = {}) {
    const air = pos => ({ name: 'air', boundingBox: 'empty', position: pos, shapes: [] });
    const stone = pos => ({ name: 'stone', boundingBox: 'block', position: pos, shapes: [[0, 0, 0, 1, 1, 1]] });
    return {
        entity: { position: new Vec3(x, y, z), height: 1.62 },
        game: { minY: -64, height: 384 },
        // Surface: solid floor, clear body cells, open sky. Otherwise: enclosed.
        blockAt(pos) {
            const py = Math.floor(pos.y);
            if (!surface) return py === Math.floor(y) || py === Math.floor(y) + 1 ? air(pos) : stone(pos);
            return py < Math.floor(y) ? stone(pos) : air(pos);
        }
    };
}

test('pruneLoop keeps a trail that never doubles back', () => {
    const trail = [crumb(0, 64, 0), crumb(4, 64, 0), crumb(8, 64, 0)];
    assert.equal(pruneLoop(trail, crumb(12, 64, 0), LOOP_RADIUS).length, 4);
});

// THE RULE THAT KEEPS IT SHORT. Walking back to where you already were means the
// stretch in between was a round trip and cannot be on the shortest way out.
test('pruneLoop discards the round trip when the body returns to a known crumb', () => {
    const trail = [
        crumb(0, 64, 0),    // A
        crumb(4, 64, 0),    // B
        crumb(8, 64, 0),    // C
        crumb(8, 64, 6),    // D
        crumb(8, 64, 12)    // E
    ];
    // Back beside C.
    const pruned = pruneLoop(trail, crumb(9, 64, 1), LOOP_RADIUS);
    assert.deepEqual(pruned.map(c => [c.x, c.z]), [[0, 0], [4, 0], [8, 0]],
        'the D-E detour must be dropped, the A-B-C spine kept');
});

// When the body is near SEVERAL old crumbs at once, cutting back to the earliest one
// yields the shortest remaining route home. Cutting to the most recent would leave a
// stretch on the trail that is provably not needed. Two crumbs must both be in range
// for this to mean anything — with only one match, oldest and newest are the same
// answer and the rule is untestable.
test('pruneLoop returns the trail to the OLDEST matching crumb, not the newest', () => {
    const trail = [
        crumb(0, 64, 0),    // A — in range of the new crumb
        crumb(3, 64, 0),    // B — also in range
        crumb(30, 64, 0),   // C — far away
        crumb(60, 64, 0)    // D — the immediate predecessor, always excluded
    ];
    const pruned = pruneLoop(trail, crumb(1, 64, 0), LOOP_RADIUS);
    assert.equal(pruned.length, 1, 'cutting to A (index 0) leaves the shortest route');
    assert.equal(pruned[0].x, 0);
});

// The anchor is the only crumb that says "open sky is here". A naive drop-oldest
// discards it exactly when the descent is long — which is exactly when the agent is
// deepest and needs it most. The descent here is LONGER than the cap, because that is
// the only case where the naive and correct implementations actually differ.
test('capTrail keeps the surface anchor even when the descent alone exceeds the cap', () => {
    const trail = [
        ...Array.from({ length: 5 }, (_, i) => crumb(i, 64, 0)),      // ancient history
        crumb(100, 64, 0, true),                                       // the entrance
        ...Array.from({ length: 12 }, (_, i) => crumb(100, 60 - i, 0)) // a deep descent
    ];
    const capped = capTrail(trail, 8);
    assert.ok(capped.length <= 8, `cap must hold, got ${capped.length}`);
    assert.equal(capped[0].surface, true, 'the anchor must survive and lead the trail');
    assert.equal(capped[0].x, 100);
    assert.equal(capped[capped.length - 1].y, 49, 'the newest descent crumb must survive');
});

test('capTrail with no surface anchor keeps the newest crumbs', () => {
    const trail = Array.from({ length: 12 }, (_, i) => crumb(0, 64 - i, 0));
    const capped = capTrail(trail, 5);
    assert.equal(capped.length, 5);
    assert.equal(capped[capped.length - 1].y, 53, 'nothing to protect, so keep what is recent');
});

test('capTrail leaves a short trail untouched', () => {
    const trail = [crumb(0, 64, 0), crumb(4, 64, 0)];
    assert.deepEqual(capTrail(trail, TRAIL_CAP), trail);
});

test('a first crumb is always recorded', () => {
    clearTrail();
    assert.ok(recordCrumb(bodyAt(0, 64, 0)));
    assert.equal(trailCrumbs().length, 1);
});

test('a body that has barely moved drops no new crumb', () => {
    clearTrail();
    recordCrumb(bodyAt(0, 64, 0));
    assert.equal(recordCrumb(bodyAt(CRUMB_SPACING - 1, 64, 0)), null);
    assert.equal(trailCrumbs().length, 1);
});

test('a body that has moved far enough drops a crumb', () => {
    clearTrail();
    recordCrumb(bodyAt(0, 64, 0));
    assert.ok(recordCrumb(bodyAt(CRUMB_SPACING + 1, 64, 0)));
    assert.equal(trailCrumbs().length, 2);
});

test('a crumb records whether the body was on dry surface at the time', () => {
    clearTrail();
    recordCrumb(bodyAt(0, 64, 0, { surface: true }));
    assert.equal(trailCrumbs()[0].surface, true);
    recordCrumb(bodyAt(0, 50, 0));
    assert.equal(trailCrumbs()[1].surface, false);
});

test('no entity means no crumb — never record mid-death or mid-teleport', () => {
    clearTrail();
    assert.equal(recordCrumb({}), null);
    assert.equal(recordCrumb(null), null);
    assert.equal(trailCrumbs().length, 0);
});

test('routeToSurface returns the slice from the body back to open sky, nearest first', () => {
    clearTrail();
    recordCrumb(bodyAt(0, 64, 0, { surface: true }));
    recordCrumb(bodyAt(0, 60, 0));
    recordCrumb(bodyAt(0, 56, 0));
    const route = routeToSurface(new Vec3(0, 56, 0));
    assert.ok(route);
    assert.equal(route[0].y, 56, 'the first hop is the crumb nearest the body');
    assert.equal(route[route.length - 1].y, 64, 'the last hop is the surface');
    assert.equal(route[route.length - 1].surface, true);
});

test('routeToSurface returns null with no trail at all', () => {
    clearTrail();
    assert.equal(routeToSurface(new Vec3(0, 56, 0)), null);
});

test('routeToSurface returns null from the high point of an anchorless trail', () => {
    clearTrail();
    recordCrumb(bodyAt(0, 50, 0));
    recordCrumb(bodyAt(0, 46, 0));
    assert.equal(routeToSurface(new Vec3(0, 50, 0)), null,
        'already standing at the highest ground it knows — the trail has nothing left to offer');
});

test('routeToSurface returns null when the body is not standing on its own trail', () => {
    clearTrail();
    recordCrumb(bodyAt(0, 64, 0, { surface: true }));
    recordCrumb(bodyAt(0, 60, 0));
    assert.equal(routeToSurface(new Vec3(500, 60, 500)), null,
        'a far-away body has no usable route home from this trail');
});

test('formatTrailPrompt is silent when there is no route', () => {
    clearTrail();
    assert.equal(formatTrailPrompt(new Vec3(0, 56, 0)), '');
});

test('formatTrailPrompt states the hop count and the surface height', () => {
    clearTrail();
    recordCrumb(bodyAt(0, 64, 0, { surface: true }));
    recordCrumb(bodyAt(0, 60, 0));
    recordCrumb(bodyAt(0, 56, 0));
    const line = formatTrailPrompt(new Vec3(0, 56, 0));
    assert.match(line, /3/, 'the hop count must be stated');
    assert.match(line, /64/, 'the surface height must be stated');
    assert.match(line, /way out|route|surface/i);
});

test('clearTrail empties the trail', () => {
    clearTrail();
    recordCrumb(bodyAt(0, 64, 0));
    clearTrail();
    assert.equal(trailCrumbs().length, 0);
});

test('a swimmer can use the nearest remembered dry position as a fallback bearing', () => {
    clearTrail();
    recordCrumb(bodyAt(0, 64, 0, { surface: true }));
    recordCrumb(bodyAt(12, 64, 0));
    const remembered = nearestSurfaceCrumb(new Vec3(30, 62, 0));
    assert.ok(remembered);
    assert.equal(remembered.surface, true);
    assert.equal(remembered.x, 0);
    assert.equal(Math.round(remembered.distance), 30);
});

// THE CONSTANT COLLISION. Crumbs are recorded CRUMB_SPACING (3) apart, which is inside
// LOOP_RADIUS (4) — so without excluding the immediately-preceding crumb from the loop
// search, every ordinary forward step closes a "loop" against its own predecessor and
// is discarded. Measured before the fix: a straight 3-block-per-step descent kept 4
// crumbs out of 8. A trail that deletes itself as it is laid is worse than none.
test('a straight descent at the minimum spacing keeps every crumb', () => {
    clearTrail();
    for (let i = 0; i < 8; i++) recordCrumb(bodyAt(0, 64 - i * CRUMB_SPACING, 0));
    assert.equal(trailCrumbs().length, 8,
        'no step of a straight walk is a loop, whatever the spacing');
});

test('a genuine loop is still pruned at the minimum spacing', () => {
    clearTrail();
    // Out along X, then back to the start: the return must collapse the excursion.
    for (let i = 0; i < 5; i++) recordCrumb(bodyAt(i * CRUMB_SPACING, 64, 0));
    recordCrumb(bodyAt(0, 64, 0));
    assert.ok(trailCrumbs().length <= 2,
        `returning to the start must collapse the excursion, got ${trailCrumbs().length}`);
});

// THE COLD-START GAP, from the first live run. The sampler shipped while the agent
// was ALREADY underground, so every crumb it ever laid was surface:false — and
// routeToSurface returned null, leaving the whole subsystem inert exactly when it was
// needed. A trail without an anchor still knows which way is up: the highest ground
// the body ever stood on. Climbing to it beats digging blind from the bottom, and the
// ordinary dig rungs take over from that higher, older point.
test('with no surface anchor, the trail still leads to the highest ground it knows', () => {
    clearTrail();
    // The live incident: a descent recorded 38 -> 13, not one crumb on open ground.
    for (let y = 38; y >= 13; y -= CRUMB_SPACING) recordCrumb(bodyAt(0, y, 0));
    const route = routeToSurface(new Vec3(0, 13, 0));
    assert.ok(route, 'the highest known point is still better than digging blind');
    assert.equal(route[route.length - 1].y, 38, 'the route must end at the highest crumb');
    assert.ok(route[0].y < 20, 'and start beside the body');
});

test('a flat anchorless trail promises nothing', () => {
    clearTrail();
    for (let x = 0; x <= 9; x += CRUMB_SPACING) recordCrumb(bodyAt(x, 13, 0));
    assert.equal(routeToSurface(new Vec3(9, 13, 0)), null,
        'no height to gain means no route worth walking');
});

test('the anchorless prompt says higher ground, never open sky', () => {
    clearTrail();
    for (let y = 38; y >= 13; y -= CRUMB_SPACING) recordCrumb(bodyAt(0, y, 0));
    const line = formatTrailPrompt(new Vec3(0, 13, 0));
    assert.match(line, /38/, 'the height it can reach must be stated');
    assert.doesNotMatch(line, /open sky/i,
        'promising open sky from an anchorless trail would be a lie');
});
