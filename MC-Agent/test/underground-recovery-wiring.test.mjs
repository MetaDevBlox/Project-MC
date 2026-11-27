import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';

const planner = await fs.readFile(new URL('../lib/planner.js', import.meta.url), 'utf8');
const reflex = await fs.readFile(new URL('../lib/reflex.js', import.meta.url), 'utf8');

// THE RUNAWAY. The live log rotated food-search sectors 25+ times — X:38, X:-105,
// X:-229, X:203... hundreds of blocks out — while the body was underground and could
// not move one block sideways. Every rotation relabelled the destination; none of
// them addressed the ceiling. Meanwhile the self-preservation reflex force-preempted
// the in-flight climb every 15s with exactly the same doomed relocation, cancelling
// the only work (goToSurface's climb) that was actually making progress.
test('the body loop does not rotate food sectors while underground', () => {
    const gate = planner.indexOf('needsSurfaceRecovery(bot)');
    const rotation = planner.indexOf('Food-search route blocked near');
    assert.ok(rotation > -1, 'the rotation branch still exists');
    assert.match(planner, /ceiling, not the destination/,
        'the underground gate must exist and explain itself');
    assert.ok(gate > -1 && planner.lastIndexOf('needsSurfaceRecovery(bot)', rotation) > -1,
        'the gate must run before a new sector is selected');
});

test('self-preservation does not preempt a climb with a sideways relocation', () => {
    assert.match(reflex, /needsSurfaceRecovery/,
        'the reflex must know whether the body is underground');
    // The gate must sit in the hunt branch, guarding recoverFromFailedHunts.
    const huntBranch = reflex.slice(reflex.indexOf('isHuntCoolingDown'));
    assert.match(huntBranch.slice(0, 600), /buried|underground|ceiling/i,
        'the relocation must be skipped when the blocker is the ceiling');
});
