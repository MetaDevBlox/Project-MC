import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';

// LIVE, permanent-day world, straight after boot:
//
//   Spine: [hunt_food] — securing a food reserve before beginning committed construction
//   hunt_food could not start — "edible food is already held, but hunger does not
//                                currently permit consumption."   x3
//   Spine: [explore] — hunt_food has failed 3 times in a row here
//
// The readiness gate sends the agent to hunt_food precisely BECAUSE it needs more
// food. hunt_food then short-circuits on "I already hold food", tries to eat it,
// gets refused by the reserve policy, and fails the precondition — without ever
// hunting. The earlier deadlock was not fixed by routing it here; it was moved.
//
// Being unable to eat what you carry is a reason to go and get more, not a reason
// to refuse the errand.
test('holding uneatable food does not cancel the hunt', async () => {
    const src = await fs.readFile(new URL('../lib/actions.js', import.meta.url), 'utf8');
    const start = src.indexOf("const heldFood = foodSources.find(source => source.type === 'inventory');");
    const branch = src.slice(start, start + 1400);

    assert.doesNotMatch(branch, /return failPrecondition\(actionRun, step,\s*\n?\s*'hunt_food: edible food is already held/,
        'refusing to hunt because the held food is being protected is the deadlock');
    assert.match(branch, /hungerGained > 0/,
        'eating first is still right when it actually helps');
});

test('eating what is held still completes the action when it works', async () => {
    const src = await fs.readFile(new URL('../lib/actions.js', import.meta.url), 'utf8');
    const start = src.indexOf("const heldFood = foodSources.find(source => source.type === 'inventory');");
    const branch = src.slice(start, start + 1400);
    assert.match(branch, /foodSecured: true/,
        'a successful meal is a successful hunt_food');
});
