import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';

import { EMERGENCY_PLAN_STARVING_FOOD, RECOVERY_FOOD, EMERGENCY_FOOD } from '../lib/food-policy.js';
import { SURVIVAL_THRESHOLDS } from '../lib/survival-control.js';

// AUDIT, 2026-07-31. "Starving" had three encodings: STARVING_FOOD = 2 in
// actions.js (used by the fishing abort), a bare `<= 4` written separately in
// reflex.js and actions.js (both feeding emergencyPlan), and EMERGENCY_FOOD = 6 in
// the food policy. The first and last are genuinely different questions and keep
// their own names. The middle one was the defect: two call sites of ONE predicate
// carrying the same magic number with nothing keeping them in step.

test('everything that computes "starving" reads one constant', async () => {
    // emergencyPlan (reflex.js) and huntFoodPlan (actions.js) both take a `starving`
    // flag and both computed it as a bare `<= 4` at their own call site.
    for (const file of ['../lib/reflex.js', '../lib/actions.js']) {
        const src = await fs.readFile(new URL(file, import.meta.url), 'utf8');
        const computations = [...src.matchAll(/starving:\s*([^,\n]+)/g)].map(m => m[1].trim());
        assert.ok(computations.length > 0, `${file} no longer computes starving`);
        for (const expression of computations) {
            assert.match(expression, /EMERGENCY_PLAN_STARVING_FOOD/,
                `${file} still carries its own copy of the number: ${expression}`);
        }
    }
});

test('the starvation thresholds are ordered and each means something different', () => {
    assert.ok(EMERGENCY_PLAN_STARVING_FOOD < EMERGENCY_FOOD,
        'the flee-range narrowing fires later than the spend-the-reserve tier');
    assert.ok(EMERGENCY_FOOD < RECOVERY_FOOD);
});

test('regeneration evidence reads the threshold rather than repeating it', async () => {
    const src = await fs.readFile(new URL('../lib/planner.js', import.meta.url), 'utf8');
    const body = src.slice(src.indexOf('export function isRegenerationEvidence'),
        src.indexOf('export function isRegenerationEvidence') + 400);
    assert.doesNotMatch(body, /food >= 18/,
        'the regeneration number lives in SURVIVAL_THRESHOLDS');
    assert.match(body, /REGENERATION_FOOD/);
    assert.equal(SURVIVAL_THRESHOLDS.REGENERATION_FOOD, RECOVERY_FOOD,
        'eating drives at the same hunger regeneration needs');
});
