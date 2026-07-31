import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';

import { status, pushMonologue, MONOLOGUE_LIMIT } from '../lib/status.js';

// The audience-facing `narration` field only ever went to game chat; the web HUD
// showed the terse inner `tactic`. The monologue feed gives a viewer on the web
// link the running account the narration was designed to be.

test('spoken lines land in the feed with a timestamp', () => {
    status.monologue.length = 0;
    pushMonologue('Heading down the tunnel for more stone.');
    assert.equal(status.monologue.length, 1);
    assert.equal(status.monologue[0].text, 'Heading down the tunnel for more stone.');
    assert.ok(typeof status.monologue[0].t === 'number');
});

test('the feed is capped — oldest lines fall off', () => {
    status.monologue.length = 0;
    for (let i = 0; i < MONOLOGUE_LIMIT + 5; i++) pushMonologue(`line ${i}`);
    assert.equal(status.monologue.length, MONOLOGUE_LIMIT);
    assert.equal(status.monologue[0].text, 'line 5', 'oldest lines drop first');
    assert.equal(status.monologue.at(-1).text, `line ${MONOLOGUE_LIMIT + 4}`);
});

test('blank lines are ignored', () => {
    status.monologue.length = 0;
    pushMonologue('');
    pushMonologue('   ');
    pushMonologue(null);
    assert.equal(status.monologue.length, 0);
});

test('the planner feeds spoken narration into the HUD (wiring)', async () => {
    const src = await fs.readFile(new URL('../lib/planner.js', import.meta.url), 'utf-8');
    assert.match(src, /pushMonologue\(/, 'spoken narration must reach the monologue feed');
    assert.match(src, /narration:\s*plan\.narration/, 'lastPlan must carry the audience-facing narration for the HUD');
});

test('the web HUD receives one replacing thought and no duplicate text inventory', async () => {
    const src = await fs.readFile(new URL('../lib/dashboard.js', import.meta.url), 'utf-8');
    assert.match(src, /monologue:\s*status\.monologue\.at\(-1\)\s*\?\?\s*null/);
    assert.ok(!src.includes('id="inv"'), 'the redundant textual inventory list is removed');
    assert.ok(!/inventory:\s*bot\.entity\s*\?\s*bot\.inventory\.items/.test(src),
        'status payload no longer sends the redundant textual inventory');
    assert.match(src, />Current thought</, 'the audience panel is explicitly a single current thought');
});
