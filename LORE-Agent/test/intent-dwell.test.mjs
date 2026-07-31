import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';

import { canSwitchIntent, shouldRecordOutcome, INTENT_DWELL_MS, isSameIntent } from '../lib/planner.js';

// MEASURED LIVELOCK (day 3 ledger):
//   habit layer  ~0ms latency -> picked mine_stone -> median runtime 11443ms
//   LLM layer   ~5-10s latency -> picked hunt_food -> median runtime  1758ms
// 1758ms is MIND_INTERVAL. The LLM's choice was preempted by the next habit tick
// after exactly one sleep, because setIntent cancels in-flight pathfinding on any
// action change. Navigation actions (explore/hunt_food/return_home) need 10-30s,
// so they could never make progress: the agent sat at X:81 Y:49 Z:101 with zero
// food, unable to surface and hunt.

test('re-affirming the SAME action is always allowed and never cancels pathfinding', () => {
    // Same action must pass even inside the dwell window — setIntent only cancels
    // the pathfinder when the action actually changes.
    assert.equal(canSwitchIntent({
        currentAction: 'mine_stone', nextAction: 'mine_stone',
        now: 1000, lastSwitchAt: 999, force: false
    }), true);
});

test('an identical intent is not a new motor command, but changed args are', () => {
    assert.equal(isSameIntent('explore', { place: 'p2' }, 'explore', { place: 'p2' }), true);
    assert.equal(isSameIntent('explore', { place: 'p2' }, 'explore', { place: 'p3' }), false);
    assert.equal(isSameIntent('explore', {}, 'hunt_food', {}), false);
});

test('planner records only accepted intent changes and preserves identical runs (wiring)', async () => {
    const src = await fs.readFile(new URL('../lib/planner.js', import.meta.url), 'utf8');
    // Scoped to setIntent. Other functions legitimately bump the version — clearing
    // an unexecutable intent is one — and the invariant being pinned here is about
    // the accept path inside setIntent, not about the first bump in the file.
    const setIntentBody = src.slice(src.indexOf('function setIntent('));
    const sameGuard = setIntentBody.indexOf('if (isSameIntent(intent.action, intent.args, action, nextArgs)) return false');
    const versionBump = setIntentBody.indexOf('intent.version++');
    assert.ok(sameGuard >= 0 && sameGuard < versionBump,
        'identical commands must exit before the running intent version changes');

    const acceptance = src.indexOf('if (!setIntent(plan.action, plan.args, sig, {');
    const recording = src.indexOf('const decisionId = recordDecision({');
    assert.ok(acceptance >= 0 && acceptance < recording,
        'a rejected or identical plan must never enter the pending flight recorder');
    assert.match(src, /semanticEquivalent: intent\.action === action/,
        'stale metadata must not suppress a real command after the body settled to idle');
});

test('a different action is blocked inside the dwell window', () => {
    assert.equal(canSwitchIntent({
        currentAction: 'hunt_food', nextAction: 'mine_stone',
        now: 2000, lastSwitchAt: 0, force: false
    }), false, 'the habit tick preempted the LLM choice after 2s — the livelock');
});

test('a different action is allowed once the dwell window elapses', () => {
    assert.equal(canSwitchIntent({
        currentAction: 'hunt_food', nextAction: 'mine_stone',
        now: INTENT_DWELL_MS + 1, lastSwitchAt: 0, force: false
    }), true);
});

test('the dwell window is long enough for a navigation action to make progress', () => {
    // hunt_food's healthy median across days 0-2 (before the livelock) was ~6.6s.
    assert.ok(INTENT_DWELL_MS >= 6600,
        `dwell of ${INTENT_DWELL_MS}ms is shorter than a real navigation action`);
    // But not so long the mind cannot correct a bad choice within a cycle or two.
    assert.ok(INTENT_DWELL_MS <= 15000, `dwell of ${INTENT_DWELL_MS}ms makes the agent unresponsive`);
});

// Reflexes are survival-critical: gasp (drowning), creeper flee, self-preservation
// below 10 health. They must NEVER be held off by a routine dwell timer.
test('force bypasses the dwell window entirely', () => {
    assert.equal(canSwitchIntent({
        currentAction: 'mine_stone', nextAction: 'flee',
        now: 1, lastSwitchAt: 0, force: true
    }), true, 'a reflex was blocked by the dwell gate — this gets the agent killed');
});

test('the first intent is never blocked', () => {
    assert.equal(canSwitchIntent({
        currentAction: 'idle', nextAction: 'gather_wood',
        now: 0, lastSwitchAt: 0, force: false
    }), true);
});

// --- superseded outcome recording ---------------------------------------------
// The habit decayed 95% -> 65% purely by recording its own interruptions as
// behavioural failures, dropping below the 0.7 threshold so it stopped firing.
// An action cancelled by a new intent never got a fair trial and is evidence of
// nothing — it must not reach the habit tree OR the ledger.

test('an action that ran to completion under its own intent is recorded', () => {
    assert.equal(shouldRecordOutcome(7, 7), true);
});

test('an action superseded by a new intent is NOT recorded', () => {
    assert.equal(shouldRecordOutcome(8, 7), false,
        'a self-inflicted cancellation would be written as a real failure');
});
