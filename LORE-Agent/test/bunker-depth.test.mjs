import { test } from 'node:test';
import assert from 'node:assert/strict';
import vec3Pkg from 'vec3';
const { Vec3 } = vec3Pkg;

import { bunkerExcavationPlan, bunkerDepthFloor, MAX_BUNKER_DESCENT } from '../lib/actions.js';

// LIVE, 2026-07-24. mine_tunnel was called 31 times and descended EVERY time, because
// each call plans three fresh stairs from wherever the body currently stands — which,
// after the previous call, is the bottom of the last staircase. Y77 -> Y38 in one day,
// Z locked at 24. The agent ended up forty blocks under its own goals: it could not
// reach animals (starved), and build_house refused because it could not surface.
//
// A bunker is night cover and a workshop. It is not a mine shaft, and nothing about
// sheltering requires descending without limit.
const start = new Vec3(0, 70, 0);

test('an unbounded plan still cuts its three steps — ordinary behaviour is unchanged', () => {
    const plan = bunkerExcavationPlan(start, [1, 0]);
    assert.equal(plan.stairs.length, 3);
    assert.equal(plan.landing.y, 67);
});

test('the staircase stops at the depth floor instead of digging through it', () => {
    // Floor one block below start: only the first step is legal.
    const plan = bunkerExcavationPlan(start, [1, 0], { floorY: 69 });
    assert.equal(plan.stairs.length, 1);
    assert.ok(plan.stairs.every(s => s.feet.y >= 69), 'no step may cut below the floor');
});

test('at the floor the bunker stops descending entirely but still opens a room', () => {
    const plan = bunkerExcavationPlan(start, [1, 0], { floorY: 70 });
    assert.equal(plan.stairs.length, 0, 'already as deep as this bunker goes');
    assert.equal(plan.room.length, 4, 'the workshop it is FOR still gets dug');
});

// stairs.at(-1) is undefined once the staircase is empty — the landing and its
// pockets must not be derived from nothing.
test('a bunker with no stairs still reports a coherent landing and pockets', () => {
    const plan = bunkerExcavationPlan(start, [1, 0], { floorY: 70 });
    assert.ok(plan.landing, 'a landing is still needed for placing the workstations');
    assert.deepEqual({ x: plan.landing.x, y: plan.landing.y, z: plan.landing.z },
        { x: 0, y: 70, z: 0 }, 'with no descent the landing is where it stands');
    assert.equal(plan.pockets.length, 2);
    assert.ok(plan.pockets.every(p => Number.isFinite(p.feet.y)));
});

test('a floor far below never restricts the ordinary three steps', () => {
    const plan = bunkerExcavationPlan(start, [1, 0], { floorY: 0 });
    assert.equal(plan.stairs.length, 3);
});

test('the descent budget is a stated, sane number', () => {
    assert.ok(Number.isFinite(MAX_BUNKER_DESCENT));
    assert.ok(MAX_BUNKER_DESCENT >= 4 && MAX_BUNKER_DESCENT <= 24,
        'deep enough for a real workshop, shallow enough to climb out of');
});

test('the budget would have stopped the live 39-block staircase', () => {
    // Bunker begun at Y77; the live run reached Y38.
    const floorY = 77 - MAX_BUNKER_DESCENT;
    assert.ok(floorY > 38, `a bunker floor of ${floorY} still strands the agent at 38`);
});

// THE WIRING, which the plan test alone cannot catch: the budget must be measured
// from the bunker's ENTRANCE. Measuring from the caller's current position re-baselines
// every pass at the bottom of the previous staircase, so the limit never binds — the
// precise mechanism behind Y77 -> Y38.
test('the depth floor is anchored to the bunker entrance, not the current position', () => {
    const site = { x: 0, y: 70, z: 0 };
    const deepInside = new Vec3(9, 61, 9);      // nine steps down an existing shaft
    assert.equal(bunkerDepthFloor(site, deepInside), 70 - MAX_BUNKER_DESCENT,
        'the budget is spent from the entrance, however deep the body already is');
});

test('a body already past the floor gets no further descent at all', () => {
    const site = { x: 0, y: 70, z: 0 };
    const past = new Vec3(20, 55, 20);
    const floorY = bunkerDepthFloor(site, past);
    const plan = bunkerExcavationPlan(past, [1, 0], { floorY });
    assert.equal(plan.stairs.length, 0, 'already deeper than this bunker may go');
});

test('with no recorded bunker the body position seeds the budget', () => {
    assert.equal(bunkerDepthFloor(null, new Vec3(0, 70, 0)), 70 - MAX_BUNKER_DESCENT);
    assert.equal(bunkerDepthFloor(undefined, new Vec3(0, 70, 0)), 70 - MAX_BUNKER_DESCENT);
});

test('an unknowable position yields no floor rather than a nonsense one', () => {
    assert.equal(bunkerDepthFloor(null, null), null);
    assert.equal(bunkerDepthFloor({}, {}), null);
});
