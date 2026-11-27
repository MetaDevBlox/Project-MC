import { test } from 'node:test';
import assert from 'node:assert/strict';

import { evaluateFirstNightTrial } from '../lib/trial-evaluator.js';

const MATRIX = {
    day: 1,
    last_known_gps: [10, 64, -8],
    vitals: { hp: 20, food: 18, sat: 4 },
    threats: 'clear',
    actual_inventory: { stone_pickaxe: 1, cooked_beef: 4 },
    active_objective: 'improve my home'
};

test('a grounded first-night success passes every survival check', () => {
    const result = evaluateFirstNightTrial({
        difficulty: 'normal', matrix: MATRIX,
        stats: { lastDeathDay: null, home: { x: 10, y: 64, z: -8 } },
        memoryFiles: ['breakthrough_10_first-house.md'],
        decisions: Array.from({ length: 20 }, () => ({ resolution: 'resolved' }))
    });
    assert.equal(result.pass, true);
    assert.equal(result.decisionReliability.phase1TargetMet, true);
});

test('a milestone filename cannot hide death, peaceful mode, hunger, or missing physical home state', () => {
    const result = evaluateFirstNightTrial({
        difficulty: 'peaceful',
        matrix: { ...MATRIX, day: 0, vitals: { hp: 20, food: 5, sat: 0 }, actual_inventory: {} },
        stats: { lastDeathDay: 0, home: null },
        memoryFiles: ['breakthrough_10_first-house.md', 'failure_reflection_11.md'],
        decisions: [{ resolution: 'unresolved' }]
    });
    assert.equal(result.pass, false);
    assert.equal(result.checks.benchmarkDifficulty.pass, false);
    assert.equal(result.checks.survivedFirstNight.pass, false);
    assert.equal(result.checks.verifiedHome.pass, false);
    assert.equal(result.checks.basicTools.pass, false);
    assert.equal(result.checks.foodReserve.pass, false);
    assert.equal(result.decisionReliability.phase1TargetMet, false);
});

test('structured deathCount preserves the real total when unsafe prose memories are removed', () => {
    const result = evaluateFirstNightTrial({
        difficulty: 'normal', matrix: MATRIX,
        stats: { lastDeathDay: 0, deathCount: 4, home: null },
        memoryFiles: [], decisions: []
    });
    assert.deepEqual(result.checks.survivedFirstNight.value, { day: 1, deaths: 4 });
    assert.equal(result.checks.survivedFirstNight.pass, false);
});

test('current structured construction completion is accepted as physical home proof', () => {
    const result = evaluateFirstNightTrial({
        difficulty: 'normal', matrix: MATRIX,
        stats: { lastDeathDay: null, home: { x: 31, y: 78, z: 2 } },
        memoryFiles: [],
        buildsite: {
            completions: [{ name: 'starter_cabin', lifecycle: 'complete', placed: 80, total: 80 }]
        },
        decisions: Array.from({ length: 20 }, () => ({ resolution: 'resolved' }))
    });
    assert.equal(result.checks.verifiedHome.pass, true);
});
