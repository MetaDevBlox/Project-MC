import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';

import { createProgressionMemory, DEPENDENCY_ATTEMPT_LIMIT } from '../lib/progression.js';

const planner = await fs.readFile(new URL('../lib/planner.js', import.meta.url), 'utf8');

// THIRTY-SEVEN MINUTES OF NOTHING. The process was alive, the ledger was empty, and
// the console held one pair repeating every nine seconds, roughly 250 times:
//
//   ACTION_COMPAT design_blueprint ... compatible: true
//   CONTROL  idle -> design_blueprint  accepted: false
//            reason: "survival_phase:not_inside_shelter"
//
// The mind proposed a creative-gated action, the control layer refused it, and the
// mind proposed the identical thing again. The body never left idle, so no action ran
// and not one row reached the ledger — the run looked dead from every angle. The
// survival spine never stepped in because nothing was wrong: full health, full food,
// peaceful, permanent day. "Nothing urgent" is not the same as "nothing to do".
//
// Standing still is the one response that cannot change the condition being
// complained about. The refusal is the same shape as every other stall in this
// project — a guard answering identically forever with no memory that it has.

test('a plan refused past the limit stops being pursued', () => {
    const memory = createProgressionMemory();
    for (let i = 0; i < DEPENDENCY_ATTEMPT_LIMIT; i++) {
        assert.ok(memory.demand('design_blueprint', 'survival_phase:not_inside_shelter'),
            'while still plausible the plan is worth another try');
    }
    assert.equal(memory.demand('design_blueprint', 'survival_phase:not_inside_shelter'), null,
        'past the limit the caller must act differently rather than refuse again');
    assert.equal(memory.stalled(), true);
});

// A refusal for a NEW reason is new information and deserves a fresh hearing.
test('a different refusal reason restarts the count', () => {
    const memory = createProgressionMemory();
    for (let i = 0; i < DEPENDENCY_ATTEMPT_LIMIT + 3; i++) {
        memory.demand('design_blueprint', 'survival_phase:not_inside_shelter');
    }
    assert.ok(memory.demand('design_blueprint', 'site_establishment_in_progress'),
        'a refusal for a different reason has not been proven futile yet');
    assert.equal(memory.stalled(), false);
});

const refusal = planner.slice(
    planner.indexOf('if (!survivalPermission.allowed) {'),
    planner.indexOf('if (!survivalPermission.allowed) {') + 1800);

test('the refusal path remembers repeats instead of silently continuing', () => {
    assert.match(refusal, /refusedPlans\.demand\(/,
        'a refused plan must be counted, or the mind re-proposes it forever');
});

test('a body left idle by a stuck plan is given work it can actually do', () => {
    assert.match(refusal, /intent\.action === 'idle'/,
        'the fallback applies only when the body is genuinely doing nothing');
    assert.match(refusal, /fallbackActionReady\(/,
        'the substitute must be something the inventory can actually support');
    assert.match(refusal, /setIntent\(/,
        'noticing the stall is useless unless the body is actually redirected');
});
