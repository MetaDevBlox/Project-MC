import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';

import { shelterState } from '../lib/actions.js';

// AUDIT, 2026-07-31. Every other shelter decision in the agent asks the world —
// inspectEmergencyShelter runs a fresh block scan and no timer, lease or previous
// success may stand in for it. One place still held out: the "keep the hands busy
// while the mind thinks" fallback gated on `Date.now() >= shelterState.until`, a
// twelve-minute lease. It got both directions wrong — busywork could start inside
// cover once the lease lapsed, and was suppressed outside cover while it ran.
//
// shelterState.invalidatedAt was written on every failed verification and never
// read by anything.

test('the busy-work fallback asks whether the body is in cover, not a clock', async () => {
    const src = await fs.readFile(new URL('../lib/planner.js', import.meta.url), 'utf8');
    assert.doesNotMatch(src, /Date\.now\(\) >= shelterState\.until/,
        'a lease timer must not decide whether the agent is sheltered');
    assert.match(src, /steadyFallback && !isProtectedShelter\(bot\)/,
        'physical verification is the authority for being in cover');
});

test('the shelter lease and its unread invalidation stamp are gone', async () => {
    assert.equal('until' in shelterState, false,
        'nothing reads the lease any more, so nothing should write it');
    assert.equal('invalidatedAt' in shelterState, false,
        'a field written on every failure and never read is not state, it is noise');

    for (const file of ['../lib/actions.js', '../lib/planner.js', '../lib/reflex.js']) {
        const src = await fs.readFile(new URL(file, import.meta.url), 'utf8');
        assert.doesNotMatch(src, /shelterState\.until/, `${file} still writes the lease`);
        assert.doesNotMatch(src, /shelterState\.invalidatedAt/, `${file} still stamps it`);
    }
});

test('the surviving shelterState fields are the ones with readers', () => {
    for (const field of ['site', 'kind', 'failures', 'lastVerification']) {
        assert.ok(field in shelterState, `${field} is still load-bearing`);
    }
});
