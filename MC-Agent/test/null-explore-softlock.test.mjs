import { test } from 'node:test';
import assert from 'node:assert/strict';

import fs from 'node:fs/promises';
import {
    createFoodSearchNavigator, foodSearchWaypoint,
    createEquivalentRefreshBudget, EQUIVALENT_REFRESH_LIMIT,
    transitionReason, FOOD_ROUTE_EQUIVALENT_SECTORS, intentArgsExecutable
} from '../lib/planner.js';

// LIVE SOFT-LOCK, 2026-07-31 21:53 (memory/ledger-14.jsonl, .survival-control.json).
//
// Every food sector was cooled down at once, so createFoodSearchNavigator.begin()
// returned null — and three call sites read .x straight off it:
//
//     console.log(`Food search sector selected: X:${target.x} ...`)   planner.js:1247
//     console.log(`... trying sector X:${next.x} ...`)                planner.js:1556
//     setIntent('explore', { ...next, safeGround: true }, ...)        planner.js:1557
//
// The read threw "Cannot read properties of null (reading 'x')". The spread turned
// null into {safeGround:true} — an explore intent with no destination at all, which
// equivalentExploreIntent then judged equivalent to itself forever. The ledger
// stops dead at 21:53 while .survival-control.json keeps being written to 22:11:
// 751 equivalent intents suppressed, 424 blocked-sector suppressions, and not one
// action executed in eighteen minutes.

const ORIGIN = { x: 0, z: 0 };

function exhaustedNavigator(now = () => 1000) {
    // Block all eight sectors, which is exactly the live condition.
    const blockedSectors = [];
    for (let sector = 0; sector < FOOD_ROUTE_EQUIVALENT_SECTORS; sector++) {
        blockedSectors.push({ sector, until: now() + 120000 });
    }
    return blockedSectors;
}

test('a waypoint is always finite, whatever index it is asked for', () => {
    for (const index of [0, 3, 7, 8, 25]) {
        const point = foodSearchWaypoint(ORIGIN, index);
        assert.ok(Number.isFinite(point.x) && Number.isFinite(point.z));
    }
});

test('exhausting every sector returns a typed terminal result, never a null target', () => {
    const navigator = createFoodSearchNavigator({
        now: () => 1000, blockedSectors: exhaustedNavigator()
    });

    const outcome = navigator.nextTarget(ORIGIN);
    assert.equal(outcome.ok, false);
    assert.equal(outcome.reason, 'sector_cycle_exhausted');
    assert.ok(Number.isFinite(outcome.retryAt), 'the caller must know when to try again');
    assert.equal(outcome.target, null, 'a null sector is never handed back as a target');
});

test('a usable sector is returned as a typed success with finite coordinates', () => {
    const navigator = createFoodSearchNavigator({ now: () => 1000 });

    const outcome = navigator.nextTarget(ORIGIN);
    assert.equal(outcome.ok, true);
    assert.ok(Number.isFinite(outcome.target.x) && Number.isFinite(outcome.target.z));
    assert.ok(Number.isInteger(outcome.target.sector));
});

test('exhaustion is announced exactly once and stops the rotation', () => {
    const announced = [];
    let suppressed = 0;
    const navigator = createFoodSearchNavigator({
        now: () => 1000,
        blockedSectors: exhaustedNavigator(),
        onSuppress: () => { suppressed++; },
        onExhausted: event => announced.push(event)
    });

    navigator.nextTarget(ORIGIN);
    const afterFirstScan = suppressed;
    navigator.nextTarget(ORIGIN);
    navigator.nextTarget(ORIGIN);

    assert.equal(announced.length, 1, 'one terminal event, not one per attempt');
    assert.equal(suppressed, afterFirstScan,
        'rotation stops on exhaustion — the live run logged 424 blocked-sector suppressions');
    assert.ok(navigator.exhausted());
});

test('the cycle reopens once a sector cooldown actually expires', () => {
    let clock = 1000;
    const navigator = createFoodSearchNavigator({
        now: () => clock, blockedSectors: exhaustedNavigator(() => 1000)
    });
    assert.equal(navigator.nextTarget(ORIGIN).ok, false);

    clock = 1000 + 120001;
    const reopened = navigator.nextTarget(ORIGIN);
    assert.equal(reopened.ok, true, 'exhaustion is a cooldown, not a permanent verdict');
    assert.equal(navigator.exhausted(), false);
});

test('begin() still answers null rather than throwing, for every legacy caller', () => {
    const navigator = createFoodSearchNavigator({
        now: () => 1000, blockedSectors: exhaustedNavigator()
    });
    assert.equal(navigator.begin(ORIGIN), null);
    assert.equal(navigator.current(), null);
    assert.equal(navigator.reached({ x: 0, z: 0 }), false, 'reached() must tolerate no target');
});

test('an equivalent intent that never moves the body is bounded', () => {
    const budget = createEquivalentRefreshBudget({ limit: EQUIVALENT_REFRESH_LIMIT });
    const key = 'explore:relocate:local:unspecified:safe_ground:rev:current';
    const stuck = { x: 10, z: 10 };

    let last;
    for (let attempt = 0; attempt <= EQUIVALENT_REFRESH_LIMIT; attempt++) {
        last = budget.record(key, stuck);
    }
    assert.equal(last.exhausted, true,
        'the live run refreshed the same target-less explore 751 times without executing once');
});

test('physical progress resets the refresh budget', () => {
    const budget = createEquivalentRefreshBudget({ limit: 2 });
    const key = 'explore:relocate:sector:3';

    budget.record(key, { x: 0, z: 0 });
    budget.record(key, { x: 0, z: 0 });
    const moved = budget.record(key, { x: 40, z: 0 });

    assert.equal(moved.exhausted, false, 'a body that is actually travelling is not stuck');
    assert.equal(moved.count, 1);
});

test('a different intent starts its own budget', () => {
    const budget = createEquivalentRefreshBudget({ limit: 2 });
    budget.record('explore:a', { x: 0, z: 0 });
    budget.record('explore:a', { x: 0, z: 0 });
    const other = budget.record('hunt_food:best:local', { x: 0, z: 0 });

    assert.equal(other.exhausted, false);
    assert.equal(other.count, 1);
});

test('a forced replan is not reported as a higher-priority preemption', () => {
    // `force` bypasses the dwell timer; it says nothing about priority. Labelling
    // every forced switch a preemption made food-search rotation and hunt recovery
    // read like emergencies in the control log.
    assert.equal(
        transitionReason({ force: true, priority: 20, activePriority: 20 }),
        'forced_replan');
    assert.equal(
        transitionReason({
            force: true, priority: 20, activePriority: 20,
            replanReason: 'sector_cycle_exhausted'
        }),
        'sector_cycle_exhausted',
        'a caller that knows why it is replanning gets to say so');
    assert.equal(
        transitionReason({ force: true, priority: 70, activePriority: 20 }),
        'higher_priority_preemption',
        'a real preemption is still named one');
    assert.equal(
        transitionReason({ force: false, priority: 20, activePriority: 20 }),
        'accepted');
});

test('a sector search without coordinates is not an executable command', () => {
    assert.equal(intentArgsExecutable('explore', {
        x: -202, z: 158, sectorSearch: true, safeGround: true
    }), true);
    assert.equal(intentArgsExecutable('explore', {
        safeGround: true, sectorSearch: true
    }), false, 'this is the exact intent the live run refreshed 751 times');

    // Free wandering and survival-recovery travel legitimately have no destination.
    assert.equal(intentArgsExecutable('explore', {}), true);
    assert.equal(intentArgsExecutable('explore', { safeGround: true }), true);
    assert.equal(intentArgsExecutable('explore', { survivalRecovery: true }), true);
    assert.equal(intentArgsExecutable('hunt_food', {}), true);
});

test('shelter and combat still preempt a protected or stuck intent', () => {
    // The bounded-refresh and clearing work must not have made the body harder to
    // interrupt. Priority comparison is what admits an emergency, and it is untouched.
    assert.equal(
        transitionReason({ force: true, priority: 70, activePriority: 30 }),
        'higher_priority_preemption', 'combat still preempts site establishment');
    assert.equal(
        transitionReason({ force: true, priority: 60, activePriority: 20 }),
        'higher_priority_preemption', 'the survival spine still preempts deliberation');
    assert.equal(
        transitionReason({
            force: true, priority: 70, activePriority: 70,
            sameTierTactical: 'creeper_danger_radius'
        }),
        'same_tier_tactical_replacement:creeper_danger_radius',
        'flee/fight swaps keep their own accurate label');
});

test('the planner rotates sectors through one guarded path (wiring)', async () => {
    const src = await fs.readFile(new URL('../lib/planner.js', import.meta.url), 'utf8');

    assert.doesNotMatch(src, /setIntent\('explore',\s*\{\s*\.\.\.next/,
        'spreading a possibly-null sector into an intent is the soft-lock itself');
    assert.doesNotMatch(src, /X:\$\{target\.x\}/,
        'a begin() result must never be dereferenced without a guard');
    assert.doesNotMatch(src, /X:\$\{next\.x\}/);

    assert.match(src, /function rotateFoodSector/);
    assert.match(src, /function clearInvalidIntent/);
    assert.match(src, /SECTOR_EXHAUSTED/,
        'sector exhaustion must be one explicit terminal event');
    assert.match(src, /clearInvalidIntent\('failed_no_progress'\)/,
        'a bounded no-progress refresh must clear the intent, not re-affirm it');
    assert.match(src, /clearInvalidIntent\(outcome\.reason\)/,
        'an exhausted cycle must terminate the explore it can no longer serve');
});

test('clearing an intent releases navigation and forces a fresh plan (wiring)', async () => {
    const src = await fs.readFile(new URL('../lib/planner.js', import.meta.url), 'utf8');
    const body = src.slice(src.indexOf('function clearInvalidIntent'),
        src.indexOf('function clearInvalidIntent') + 1400);

    assert.match(body, /interruptNavigation\(/, 'navigation ownership must be released');
    assert.match(body, /intent\.args = \{\}/, 'the broken arguments must not survive');
    assert.match(body, /intent\.action = 'idle'/);
    assert.match(body, /advanceStateRevision\(/,
        'the next cycle must recompute from world state, not resume the broken intent');
    assert.match(body, /refreshBudget\.reset\(\)/);
});
