import { test } from 'node:test';
import assert from 'node:assert/strict';

import { createImmobilityDetector, IMMOBILITY_LIMIT } from '../lib/planner.js';

// A body-level backstop, independent of any single action's internals.
//
// UNSTICK is a reflex: it asks "the pathfinder thinks it is walking, but is the body
// moving?" and correctly requires an in-flight route. That leaves a blind spot — an
// action can fail WITHOUT ever attempting to navigate, and then nothing is watching.
// Both live freezes lived in that gap:
//   * 74 explore attempts, each resolving in ~63ms having moved 0.00 blocks
//   * 190+ "still underground" attempts that never requested a route at all
// This measures the only thing that ultimately matters: across whole actions, is this
// agent getting anywhere?
test('a few unproductive-but-mobile actions never trip the net', () => {
    const net = createImmobilityDetector();
    for (let i = 0; i < 20; i++) {
        assert.equal(net.record({ distance: 12 }), false);
    }
});

test('consecutive actions with no movement at all eventually escalate', () => {
    const net = createImmobilityDetector();
    let escalated = false;
    for (let i = 0; i < IMMOBILITY_LIMIT; i++) escalated = net.record({ distance: 0 });
    assert.equal(escalated, true, 'a body that never moves must eventually be freed');
});

test('one real move resets the count — the agent is plainly fine', () => {
    const net = createImmobilityDetector();
    net.record({ distance: 0 });
    net.record({ distance: 0 });
    net.record({ distance: 40 });
    let escalated = false;
    for (let i = 0; i < IMMOBILITY_LIMIT - 1; i++) escalated = net.record({ distance: 0 });
    assert.equal(escalated, false, 'the streak must restart after genuine movement');
});

// Holding still is the CORRECT behaviour in a sealed night bunker or while idle.
// Carving out of deliberate cover would be actively harmful.
test('deliberately stationary states never trip the net', () => {
    const net = createImmobilityDetector();
    let escalated = false;
    for (let i = 0; i < IMMOBILITY_LIMIT * 3; i++) {
        escalated = net.record({ distance: 0, expectedStationary: true });
    }
    assert.equal(escalated, false, 'sheltering and idling are not immobility faults');
});

test('an expected-stationary stretch also clears an existing streak', () => {
    const net = createImmobilityDetector();
    net.record({ distance: 0 });
    net.record({ distance: 0 });
    net.record({ distance: 0, expectedStationary: true });
    assert.equal(net.stalled(), 0);
});

test('the net rearms after it fires, rather than escalating every action forever', () => {
    const net = createImmobilityDetector();
    for (let i = 0; i < IMMOBILITY_LIMIT; i++) net.record({ distance: 0 });
    assert.equal(net.record({ distance: 0 }), false, 'must rearm, not fire on every subsequent action');
});
