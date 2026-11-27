import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';

import { INTENT_PRIORITY, priorityForController } from '../lib/survival-control.js';

// setIntent computes priority from `source` and never destructured the `priority`
// option — yet seven call sites across brainstem.js, reflex.js and planner.js passed
// one. Every value happened to agree with its source, so nothing misbehaved; the
// code simply read as though callers chose priority when the source alone decides.
// A future caller passing a priority its source does not imply would have been
// silently ignored, which is the worst way for a control system to disagree.

const SOURCE_EXPECTATIONS = [
    ['brainstem:creeper', INTENT_PRIORITY.COMBAT_FLEE],
    ['brainstem:skeleton', INTENT_PRIORITY.COMBAT_FLEE],
    ['self-preservation:health', INTENT_PRIORITY.COMBAT_FLEE],
    ['self-preservation:shelter', INTENT_PRIORITY.SURVIVAL_SPINE],
    ['self-preservation:spawn', INTENT_PRIORITY.SURVIVAL_SPINE],
    ['self-preservation:food', INTENT_PRIORITY.SURVIVAL_SPINE],
    ['survival_spine', INTENT_PRIORITY.SURVIVAL_SPINE],
    ['night_hold', INTENT_PRIORITY.NIGHT_HOLD],
    ['inventory_safety', INTENT_PRIORITY.INVENTORY_SAFETY],
    ['site_establishment', INTENT_PRIORITY.SITE_ESTABLISHMENT],
    ['model', INTENT_PRIORITY.MODEL],
    ['brainstem:gasp', INTENT_PRIORITY.DROWNING]
];

test('the source alone determines priority, for every source in use', () => {
    for (const [source, expected] of SOURCE_EXPECTATIONS) {
        assert.equal(priorityForController(source), expected, source);
    }
});

test('no caller passes a priority setIntent would ignore (wiring)', async () => {
    const offending = /priority:\s*INTENT_PRIORITY/;
    for (const file of ['../lib/planner.js', '../lib/reflex.js', '../lib/brainstem.js']) {
        const src = await fs.readFile(new URL(file, import.meta.url), 'utf8');
        // Scan each setIntent call's own option object. A `priority:` in a log
        // payload or a navigation ticket is a different, legitimate ladder.
        const offenders = [];
        for (const match of src.matchAll(/setIntent\??\.?\(/g)) {
            const span = src.slice(match.index, match.index + 700);
            const end = span.indexOf('});');
            const call = end >= 0 ? span.slice(0, end + 3) : span;
            if (offending.test(call)) offenders.push(call.slice(0, 80));
        }
        assert.deepEqual(offenders, [],
            `${file} passes a priority to setIntent, which derives it from source instead`);
    }
});

test('setIntent documents that source is the authority (wiring)', async () => {
    const src = await fs.readFile(new URL('../lib/planner.js', import.meta.url), 'utf8');
    const body = src.slice(src.indexOf('function setIntent('),
        src.indexOf('function setIntent(') + 1200);
    assert.match(body, /intentPriorityFor\(action, source\)/,
        'priority must be derived where it cannot be contradicted');
});

test('inventory safety outranks model work but not committed construction', () => {
    assert.ok(INTENT_PRIORITY.INVENTORY_SAFETY > INTENT_PRIORITY.MODEL);
    assert.ok(INTENT_PRIORITY.INVENTORY_SAFETY < INTENT_PRIORITY.COMMITTED_CONSTRUCTION);
    assert.ok(INTENT_PRIORITY.INVENTORY_SAFETY < INTENT_PRIORITY.NIGHT_HOLD);
});
