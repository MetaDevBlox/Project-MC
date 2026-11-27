import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';

import { emergencyPlan } from '../lib/reflex.js';

// The 1HP/0-food mining livelock, observed live on day 11: mine_tunnel sets
// shelterState (+120s) while tunneling, and the old self-preservation reflex
// early-returned whenever shelterState was active ("already safe inside") — so the
// only system that could force hunt_food was parked the entire time it mined.
// Walls do not feed you. And with a zombie_villager pacing at 12-24 blocks, the
// old threat check always chose flee over hunt, so it never went to get food.
//
// emergencyPlan is the pure per-tick decision: health/food/shelter/threat in,
// one recovery move out. Reflex-priority — it may interrupt anything.

test('healthy agent: no emergency', () => {
    assert.equal(emergencyPlan({ health: 20, hasFood: false, sheltered: false, threatDist: null, starving: false }), 'none');
    assert.equal(emergencyPlan({ health: 10, hasFood: true, sheltered: true, threatDist: 3, starving: false }), 'none');
});

test('hurt but carrying food, already sheltered: just eat', () => {
    assert.equal(emergencyPlan({ health: 9, hasFood: true, sheltered: true, threatDist: null, starving: false }), 'eat');
});

test('hurt with food in the open and no threat: wall in and eat', () => {
    assert.equal(emergencyPlan({ health: 9, hasFood: true, sheltered: false, threatDist: null, starving: false }), 'shelter-eat');
});

test('hurt with food but a threat closing in: safety before dinner', () => {
    assert.equal(emergencyPlan({ health: 9, hasFood: true, sheltered: false, threatDist: 5, starving: false }), 'flee');
});

test('THE LIVELOCK: starving, no food, distant lurker — hunt, do not keep fleeing', () => {
    assert.equal(emergencyPlan({ health: 1, hasFood: false, sheltered: false, threatDist: 12, starving: true }), 'hunt',
        'a mob pacing at 12+ blocks must not stop a starving agent from getting food');
});

test('starving with a threat genuinely on top of it: still flee first', () => {
    assert.equal(emergencyPlan({ health: 1, hasFood: false, sheltered: false, threatDist: 5, starving: true }), 'flee');
});

test('hurt, foodless but not starving: the old wide flee caution is kept', () => {
    assert.equal(emergencyPlan({ health: 9, hasFood: false, sheltered: false, threatDist: 20, starving: false }), 'flee');
});

test('THE MINE_TUNNEL CASE: sheltered, no food, no threat — walls do not feed you, go hunt', () => {
    assert.equal(emergencyPlan({ health: 1, hasFood: false, sheltered: true, threatDist: null, starving: true }), 'hunt',
        'shelterState must no longer park the hunger emergency while the agent starves inside a tunnel');
});

test('sheltered, no food, threat right outside: hold — breaching into a mob at 1HP is death', () => {
    assert.equal(emergencyPlan({ health: 1, hasFood: false, sheltered: true, threatDist: 8, starving: true }), 'hold');
});

test('night shelter outranks foodless low-health hunting', () => {
    assert.equal(emergencyPlan({
        health: 1, hasFood: false, sheltered: true,
        threatDist: null, starving: true, night: true
    }), 'hold');
});

test('low-health agent exposed at night seeks cover instead of food', () => {
    assert.equal(emergencyPlan({
        health: 1, hasFood: false, sheltered: false,
        threatDist: null, starving: true, night: true
    }), 'shelter');
});

test('the reflex loop actually consults emergencyPlan — shelterState no longer parks it (wiring)', async () => {
    const src = await fs.readFile(new URL('../lib/reflex.js', import.meta.url), 'utf-8');
    assert.match(src, /emergencyPlan\(\{/, 'the health timer must route through the pure plan');
    assert.ok(!src.includes('if (Date.now() < shelterState.until) return;'),
        'the blanket shelterState early-return is the exact line that let the agent starve inside mine_tunnel');
});
