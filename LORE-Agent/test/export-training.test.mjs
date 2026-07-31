import { test } from 'node:test';
import assert from 'node:assert/strict';

import { resolveSystemRefs, toSftRecord, buildDpoPairs } from '../scripts/export-training.mjs';

// The dataset exporter: decisions-<day>.jsonl → SFT / DPO training files.
// SFT trains on the agent's best days (productive decisions only); DPO contrasts
// productive vs unproductive plans made in the SAME situation signature.

function rec(over = {}) {
    return {
        id: 100, t: 1, day: 1, sig: 'day|exposed|clear', action: 'gather_wood', goal: 'g',
        system: 'PERSONA', state: 'STATE', raw: '{"action":"gather_wood"}',
        resolution: 'resolved',
        outcome: { productive: true, ms: 5000, yield: 3, damage: 0, noop: false },
        ...over
    };
}

test('resolveSystemRefs rehydrates deduped personas and drops orphans', () => {
    const rows = [
        rec({ id: 1 }),
        rec({ id: 2, system: undefined, systemRef: 1, state: 'STATE 2' }),
        rec({ id: 3, system: undefined, systemRef: 999, state: 'STATE 3' }) // orphan ref
    ];
    const out = resolveSystemRefs(rows);
    assert.equal(out.length, 2, 'the orphan is dropped, not exported with a missing persona');
    assert.equal(out[1].system, 'PERSONA', 'the ref was rehydrated');
    assert.equal(out[1].state, 'STATE 2');
});

test('toSftRecord exports only productive, resolved, non-noop decisions', () => {
    const good = toSftRecord(rec());
    assert.deepEqual(good.messages.map(m => m.role), ['system', 'user', 'assistant']);
    assert.equal(good.messages[2].content, '{"action":"gather_wood"}');
    assert.equal(toSftRecord(rec({ outcome: { productive: false, ms: 1, yield: 0, damage: 0, noop: false } })), null);
    assert.equal(toSftRecord(rec({ outcome: { productive: true, ms: 0, yield: 0, damage: 0, noop: true } })), null);
    assert.equal(toSftRecord(rec({ resolution: 'unresolved', outcome: undefined })), null);
});

test('buildDpoPairs contrasts productive vs unproductive within one situation', () => {
    const rows = [
        rec({ id: 1, raw: 'GOOD PLAN' }),
        rec({ id: 2, raw: 'BAD PLAN', outcome: { productive: false, ms: 1, yield: 0, damage: 0, noop: false } }),
        rec({ id: 3, sig: 'night|sheltered', raw: 'OTHER SITUATION' }) // different sig: no partner
    ];
    const pairs = buildDpoPairs(rows);
    assert.equal(pairs.length, 1);
    assert.equal(pairs[0].chosen, 'GOOD PLAN');
    assert.equal(pairs[0].rejected, 'BAD PLAN');
    assert.equal(pairs[0].system, 'PERSONA');
    assert.equal(pairs[0].prompt, 'STATE', 'the chosen decision\'s own context frames the pair');
    assert.equal(pairs[0].sig, 'day|exposed|clear');
});

test('a noop plan is a legitimate DPO rejection — choosing a dead action is the mistake to train away', () => {
    const rows = [
        rec({ id: 1, raw: 'GOOD' }),
        rec({ id: 2, raw: 'NOOP PICK', outcome: { productive: false, ms: 0, yield: 0, damage: 0, noop: true } })
    ];
    assert.equal(buildDpoPairs(rows)[0].rejected, 'NOOP PICK');
});

test('buildDpoPairs caps pairs per situation to keep buckets from exploding quadratically', () => {
    const rows = [];
    for (let i = 0; i < 10; i++) rows.push(rec({ id: i, raw: `G${i}` }));
    for (let i = 10; i < 20; i++) rows.push(rec({ id: i, raw: `B${i}`, outcome: { productive: false, ms: 1, yield: 0, damage: 0, noop: false } }));
    const pairs = buildDpoPairs(rows, { cap: 12 });
    assert.equal(pairs.length, 12, 'capped, not 10x10=100');
});

test('records without a sig never pair — there is no situation to contrast', () => {
    const rows = [
        rec({ id: 1, sig: null, raw: 'G' }),
        rec({ id: 2, sig: null, raw: 'B', outcome: { productive: false, ms: 1, yield: 0, damage: 0, noop: false } })
    ];
    assert.equal(buildDpoPairs(rows).length, 0);
});
