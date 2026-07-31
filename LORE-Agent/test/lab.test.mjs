import { test } from 'node:test';
import assert from 'node:assert/strict';

import { decideVerdict, normalizeKind } from '../lib/lab.js';

const goodStats = { tries: 3, productiveRate: 0.66, yieldPerMin: 4, damagePerTry: 0.5, deaths: 0 };

test('adopt requires LLM approval AND floors met', () => {
    assert.equal(decideVerdict(goodStats, 3, 'adopt'), 'adopt');
    assert.equal(decideVerdict(goodStats, 3, 'reject'), 'reject');
});

test('never adopt with zero trials', () => {
    assert.equal(decideVerdict(goodStats, 0, 'adopt'), 'reject');
});

test('never adopt with no stats', () => {
    assert.equal(decideVerdict(null, 3, 'adopt'), 'reject');
});

test('never adopt an experiment that never worked once', () => {
    const neverWorked = { ...goodStats, productiveRate: 0 };
    assert.equal(decideVerdict(neverWorked, 3, 'adopt'), 'reject');
});

// --- coded adopt floors vs the 3B's opinion ---------------------------------------
// The archived run ADOPTED "smelt_lava_crouch_damage_reduction" — a hallucinated
// mechanic whose trial "yield" was incidental digging. The LLM judged the baseline
// comparison; from here the comparison is code and the LLM only gets a veto.

test('never adopt an experiment window containing a death', () => {
    assert.equal(decideVerdict({ ...goodStats, deaths: 1 }, 3, 'adopt'), 'reject',
        'windowed deaths are now real — a lethal experiment can never be adopted');
});

const baseline = { tries: 20, productiveRate: 0.5, yieldPerMin: 3, damagePerTry: 0.5, deaths: 0 };

test('LLM enthusiasm cannot adopt an experiment that does not beat its baseline', () => {
    const worse = { tries: 3, productiveRate: 0.33, yieldPerMin: 1, damagePerTry: 0.5, deaths: 0 };
    assert.equal(decideVerdict(worse, 3, 'adopt', baseline), 'reject',
        'adoption must be earned in the ledger, not argued in the verdict');
});

test('a measurable improvement on a primary metric adopts (with LLM approval)', () => {
    const better = { tries: 3, productiveRate: 0.66, yieldPerMin: 5, damagePerTry: 0.5, deaths: 0 };
    assert.equal(decideVerdict(better, 3, 'adopt', baseline), 'adopt');
    assert.equal(decideVerdict(better, 3, 'reject', baseline), 'reject',
        'the LLM keeps its veto even over good numbers');
});

test('an improvement bought with heavy damage is rejected', () => {
    const bloody = { tries: 3, productiveRate: 0.8, yieldPerMin: 6, damagePerTry: 4, deaths: 0 };
    assert.equal(decideVerdict(bloody, 3, 'adopt', baseline), 'reject',
        'trading the agent\'s health for yield is not an improvement');
});

test('no baseline data: the old floors and the LLM verdict stand alone', () => {
    assert.equal(decideVerdict(goodStats, 3, 'adopt', null), 'adopt');
});

test('normalizeKind converts colliding skill_new to skill_rewrite', () => {
    assert.equal(normalizeKind('skill_new', 'night_moat', ['night_moat']), 'skill_rewrite');
});

test('normalizeKind converts phantom skill_rewrite to skill_new', () => {
    assert.equal(normalizeKind('skill_rewrite', 'never_written', ['night_moat']), 'skill_new');
});

test('normalizeKind passes valid kinds through unchanged', () => {
    assert.equal(normalizeKind('skill_new', 'fresh_idea', ['night_moat']), 'skill_new');
    assert.equal(normalizeKind('skill_rewrite', 'night_moat', ['night_moat']), 'skill_rewrite');
});
