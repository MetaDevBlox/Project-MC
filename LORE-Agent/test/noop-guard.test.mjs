import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { isNoOp, noOpNote, nextFutileStreak } from '../lib/planner.js';

test('isNoOp retains a bounded fallback for legacy untyped actions', () => {
    assert.equal(isNoOp(0, false), true);
    assert.equal(isNoOp(1, false), true);
    assert.equal(isNoOp(75, false), true);      // measured precondition bails were 31-75ms
    assert.equal(isNoOp(101, false), false);
    assert.equal(isNoOp(1, true), false);      // instant but productive: a cached success
    assert.equal(isNoOp(30000, false), false); // slow and unproductive: a real failure, not a no-op
});

test('typed action status, not timing, determines whether an action was a no-op', () => {
    assert.equal(isNoOp(5000, false, 'precondition_failed'), true);
    assert.equal(isNoOp(1, false, 'completed'), false);
    assert.equal(isNoOp(1, false, 'failed'), false);
});

test('noOpNote tells the mind the action bailed on a precondition, not that it failed', () => {
    const note = noOpNote('mine_tunnel');
    assert.match(note, /mine_tunnel/);
    assert.match(note, /precondition|immediately|did not run/i);
    // It must NOT read as a normal "tried and achieved nothing" outcome.
    assert.ok(!/achieved nothing this round/.test(note));
});

// One futile round = one increment, wherever it was noticed. The old body loop
// incremented in the isNoOp branch AND again in the repeatable-unproductive branch,
// so the "three futile rounds" bail actually fired after two.
test('nextFutileStreak counts one per futile round and resets on progress', () => {
    assert.equal(nextFutileStreak(0, false), 1);
    assert.equal(nextFutileStreak(2, false), 3);
    assert.equal(nextFutileStreak(5, true), 0);
});

test('the body loop has exactly one streak-increment path (wiring)', async () => {
    const src = await fs.readFile(new URL('../lib/planner.js', import.meta.url), 'utf-8');
    assert.ok(!src.includes('futileStreak++'),
        'raw increments reintroduce the double-count; all updates go through nextFutileStreak');
    assert.match(src, /futileStreak = nextFutileStreak\(/);
});

test('no-op records reach the ledger flagged, so they cannot pollute stats (wiring)', async () => {
    const src = await fs.readFile(new URL('../lib/planner.js', import.meta.url), 'utf-8');
    assert.match(src, /noop:\s*wasNoOp/, 'ledger.record must carry the noop flag');
});
