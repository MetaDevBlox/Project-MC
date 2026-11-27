import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';

import { readinessDependencyAction, survivalReadiness } from '../lib/survival-control.js';
import { foodPolicy, RESERVE_TARGET } from '../lib/food-policy.js';

// LIVE DEADLOCK, fresh world, 80 minutes with no action executed at all:
//
//   Spine: [idle] — eating held food before beginning committed construction
//   ...repeated, forever, ledger silent.
//
// readinessDependencyAction answers hunger_low with "idle and eat what you hold".
// The tiered food policy holds a reserve of three and refuses to eat at RECOVERY
// tier. The agent had exactly three edibles and hunger under 14, so the gate waited
// for hunger to rise while the policy refused to let it eat. Neither side was wrong
// on its own; together they stopped the agent completely.
//
// Two of my own changes, each individually tested, deadlocking on contact.
//
// The tie-break: if the food cannot be spent, the answer is to go and get more —
// which terminates, because hunting either succeeds or reports a real failure.

const HUNGRY = () => survivalReadiness({
    foodReserve: RESERVE_TARGET, hunger: 12, health: 20,
    constructionBlocks: 24, requiredConstructionBlocks: 24
});

test('the readiness gate and the food policy agree on this case', () => {
    const readiness = HUNGRY();
    assert.ok(readiness.buildHouseBlockedBy.includes('hunger_low'));

    const decision = foodPolicy({ food: 12, health: 20, edibles: RESERVE_TARGET });
    assert.equal(decision.eat, false, 'the policy protects the reserve here');

    // So the gate must not answer "eat" — nothing will.
    const dependency = readinessDependencyAction(readiness, { canEatNow: decision.eat });
    assert.equal(dependency.action, 'hunt_food',
        'if the held food cannot be spent, get more instead of idling on it');
});

test('when eating IS permitted, eating is still the answer', () => {
    const readiness = survivalReadiness({
        foodReserve: RESERVE_TARGET + 3, hunger: 12, health: 20,
        constructionBlocks: 24, requiredConstructionBlocks: 24
    });
    const decision = foodPolicy({ food: 12, health: 20, edibles: RESERVE_TARGET + 3 });
    assert.equal(decision.eat, true, 'surplus above the reserve is spendable');

    const dependency = readinessDependencyAction(readiness, { canEatNow: decision.eat });
    assert.equal(dependency.action, 'idle');
    assert.equal(dependency.args.survivalDependency, 'eat_existing_food');
});

test('the default stays permissive so no caller silently changes behaviour', () => {
    const dependency = readinessDependencyAction(HUNGRY());
    assert.equal(dependency.action, 'idle', 'unspecified means "eating is fine"');
});

test('the spine tells the gate whether food can actually be spent (wiring)', async () => {
    const drives = await fs.readFile(new URL('../lib/drives.js', import.meta.url), 'utf8');
    assert.match(drives, /canEatNow/,
        'the directive must pass the policy verdict through, or the deadlock returns');
    const planner = await fs.readFile(new URL('../lib/planner.js', import.meta.url), 'utf8');
    assert.match(planner, /canEatNow/,
        'and the planner has to compute it from foodPolicy');
});
