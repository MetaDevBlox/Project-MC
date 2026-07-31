import { test } from 'node:test';
import assert from 'node:assert/strict';

import { scoreAction, DAMAGE_FAIL_HP } from '../lib/planner.js';

// recordOutcome(sig, action, productive) was the ENTIRE input to the habit tree.
// It never saw damage and never saw death:
//   - 35.2 hp lost across 92 night hunts; the habit tree was never shown a single hp
//   - ledger.recordDeath() increments a counter the habit tree does not read
//
// So an action that walks you into a zombie and kills you scored identically to one
// that filled your inventory. "Hunting at night is dangerous" was unlearnable —
// not because the agent is stupid, but because nothing ever told it.

test('achieving the goal unharmed is a win', () => {
    assert.equal(scoreAction({ achieved: true, damage: 0, died: false }), true);
});

test('achieving nothing is not a win', () => {
    assert.equal(scoreAction({ achieved: false, damage: 0, died: false }), false);
});

test('trivial chip damage does not cancel a real achievement', () => {
    assert.equal(scoreAction({ achieved: true, damage: 1, died: false }), true,
        'a single point of damage should not poison an otherwise good action');
});

test('a costly achievement is NOT a win — this is how danger becomes learnable', () => {
    assert.equal(scoreAction({ achieved: true, damage: DAMAGE_FAIL_HP, died: false }), false,
        'food bought with half your health is not a good trade at night');
});

test('dying makes an action a failure no matter what it achieved', () => {
    assert.equal(scoreAction({ achieved: true, damage: 0, died: true }), false,
        'you cannot succeed at an action that killed you');
    assert.equal(scoreAction({ achieved: true, damage: 20, died: true }), false);
});

test('damage without achievement is still just a failure', () => {
    assert.equal(scoreAction({ achieved: false, damage: 10, died: false }), false);
});

// Guard the threshold against being set somewhere useless.
test('the damage threshold is meaningful but not hair-trigger', () => {
    assert.ok(DAMAGE_FAIL_HP >= 3, `threshold ${DAMAGE_FAIL_HP} is so low that normal combat always fails`);
    assert.ok(DAMAGE_FAIL_HP <= 10, `threshold ${DAMAGE_FAIL_HP} is so high that only near-death counts`);
});

// Regression shape: the night hunt that gained food but cost 6hp to a zombie.
test('REGRESSION: a night hunt that gained food but took heavy damage scores as a loss', () => {
    assert.equal(scoreAction({ achieved: true, damage: 6, died: false }), false);
});
