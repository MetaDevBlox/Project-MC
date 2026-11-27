import { test } from 'node:test';
import assert from 'node:assert/strict';

import { resourceSearchPlan } from '../lib/actions.js';

test('a reachable resource is harvested, not searched for', () => {
    const plan = resourceSearchPlan({
        reachable: [{ position: { x: 5, y: 64, z: 0 } }],
        remembered: [{ position: { x: 90, y: 64, z: 0 }, ageMs: 1000, distance: 90 }]
    });
    assert.equal(plan.mode, 'harvest');
});

// The live failure: nothing in sight, so the agent wandered in a random direction
// having thrown away the fact that it had walked past a forest minutes earlier.
test('nothing in reach but a remembered sighting travels back to it', () => {
    const plan = resourceSearchPlan({
        reachable: [],
        remembered: [{ position: { x: 90, y: 64, z: -20 }, ageMs: 30000, distance: 92 }]
    });
    assert.equal(plan.mode, 'travel');
    assert.deepEqual(plan.target, { x: 90, z: -20 });
});

test('the freshest nearby sighting is preferred over a stale distant one', () => {
    const plan = resourceSearchPlan({
        reachable: [],
        remembered: [
            { position: { x: 12, y: 64, z: 0 }, ageMs: 5000, distance: 12 },
            { position: { x: 200, y: 64, z: 0 }, ageMs: 1000, distance: 200 }
        ]
    });
    assert.equal(plan.target.x, 12);
});

test('with nothing reachable and nothing remembered, wandering is the honest answer', () => {
    assert.equal(resourceSearchPlan({ reachable: [], remembered: [] }).mode, 'wander');
});

// Standing on top of the remembered spot and still seeing nothing means the memory
// is wrong; walking to where we already are would spin forever.
test('a remembered spot we are already standing on is not a destination', () => {
    const plan = resourceSearchPlan({
        reachable: [],
        remembered: [{ position: { x: 1, y: 64, z: 1 }, ageMs: 5000, distance: 1 }]
    });
    assert.equal(plan.mode, 'wander');
});

test('the plan carries the sighting age so the caller can report honest provenance', () => {
    const plan = resourceSearchPlan({
        reachable: [],
        remembered: [{ position: { x: 90, y: 64, z: 0 }, ageMs: 42000, distance: 90 }]
    });
    assert.equal(plan.ageMs, 42000);
});
