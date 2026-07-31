import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
    toolCondition, worstToolCondition, formatToolCondition,
    TOOL_WORN_FRACTION, TOOL_CRITICAL_FRACTION
} from '../lib/tool-durability.js';

// A wooden pickaxe is 59 uses. The live agent mined for hours, snapped its only
// pickaxe underground, and was then unable to craft another (wood is on the surface)
// or reach the surface. Nothing anywhere had ever told it the tool was wearing out —
// the trap was set long before it sprang.
const pick = (name, used, max) => ({ name, durabilityUsed: used, maxDurability: max });

test('a fresh tool reports full remaining life', () => {
    const c = toolCondition(pick('wooden_pickaxe', 0, 59));
    assert.equal(c.remaining, 59);
    assert.equal(c.fraction, 1);
    assert.equal(c.worn, false);
    assert.equal(c.critical, false);
});

test('a half-spent tool reports the real remaining count', () => {
    const c = toolCondition(pick('wooden_pickaxe', 30, 59));
    assert.equal(c.remaining, 29);
    assert.ok(Math.abs(c.fraction - 29 / 59) < 1e-9);
});

test('a tool past the worn threshold is flagged worn but not yet critical', () => {
    const used = Math.ceil(59 * (1 - TOOL_WORN_FRACTION)) + 1;
    const c = toolCondition(pick('wooden_pickaxe', used, 59));
    assert.equal(c.worn, true);
    assert.equal(c.critical, false);
});

test('a nearly-spent tool is flagged critical', () => {
    const used = Math.ceil(59 * (1 - TOOL_CRITICAL_FRACTION)) + 1;
    const c = toolCondition(pick('wooden_pickaxe', used, 59));
    assert.equal(c.critical, true);
    assert.equal(c.worn, true, 'critical implies worn — it is the more urgent band of the same axis');
});

test('an item with no durability at all is not a wearing tool', () => {
    assert.equal(toolCondition({ name: 'cobblestone', maxDurability: undefined }), null);
    assert.equal(toolCondition(null), null);
});

test('the worst tool of a kind is the one that decides urgency', () => {
    const worst = worstToolCondition([
        pick('stone_pickaxe', 5, 131),
        pick('wooden_pickaxe', 57, 59)
    ], name => name.endsWith('_pickaxe'));
    assert.equal(worst.name, 'wooden_pickaxe');
    assert.equal(worst.remaining, 2);
});

// A spare changes everything: snapping one pickaxe with another in the bag is an
// inconvenience, not the trap. Urgency must be about the LAST tool of its kind.
test('the best tool is what matters when a spare exists', () => {
    const best = worstToolCondition([
        pick('wooden_pickaxe', 57, 59),
        pick('iron_pickaxe', 0, 250)
    ], name => name.endsWith('_pickaxe'), { onlyIfLast: true });
    assert.equal(best, null, 'a healthy spare means no tool emergency');
});

test('no matching tool at all reports nothing rather than throwing', () => {
    assert.equal(worstToolCondition([], name => name.endsWith('_pickaxe')), null);
    assert.equal(worstToolCondition(null, () => true), null);
});

test('a healthy tool produces no prompt line', () => {
    assert.equal(formatToolCondition(toolCondition(pick('iron_pickaxe', 1, 250))), '');
});

test('a worn tool says what it is, how much is left, and what to do about it', () => {
    const line = formatToolCondition(toolCondition(pick('wooden_pickaxe', 50, 59)));
    assert.match(line, /wooden_pickaxe/);
    assert.match(line, /9/, 'the remaining use count must be stated, not just "low"');
    assert.match(line, /wood|surface|replace/i, 'it must name the recovery, not only the problem');
});

test('a critical tool warns that breaking it underground is the trap', () => {
    const line = formatToolCondition(toolCondition(pick('wooden_pickaxe', 57, 59)));
    assert.match(line, /2/);
    assert.match(line, /underground|strand|trap|surface/i);
});
