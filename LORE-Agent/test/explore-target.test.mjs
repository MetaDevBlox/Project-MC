import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';

import { exploreTarget } from '../lib/actions.js';

// Targeted exploration: the mind travels to a remembered place by TAG
// (explore {"place":"p7"}) or raw {x,z} as fallback. exploreTarget is the pure
// gate: it validates, detects arrival, and clamps absurd coordinates a 3B can
// emit — explore is REPEATABLE, so long journeys proceed leg by leg.

const HERE = { x: 0, y: 64, z: 0 };

test('no args or junk args: wander freely (null)', () => {
    assert.equal(exploreTarget(null, HERE), null);
    assert.equal(exploreTarget({}, HERE), null);
    assert.equal(exploreTarget({ x: 'abc', z: 10 }, HERE), null);
    assert.equal(exploreTarget({ x: Infinity, z: 10 }, HERE), null);
});

test('already at the target: wander freely instead of pacing in place', () => {
    assert.equal(exploreTarget({ x: 5, z: 5 }, HERE), null, '~7m away counts as arrived');
});

test('a sane target passes through, negatives intact', () => {
    assert.deepEqual(exploreTarget({ x: 120, z: -200 }, HERE), { x: 120, z: -200 });
});

test('an absurd target is clamped to a 256-block leg along the bearing', () => {
    const t = exploreTarget({ x: 10000, z: 0 }, HERE);
    assert.equal(Math.round(t.x), 256);
    assert.equal(Math.round(t.z), 0);
    const diag = exploreTarget({ x: -10000, z: -10000 }, HERE);
    const dist = Math.sqrt(diag.x * diag.x + diag.z * diag.z);
    assert.ok(Math.abs(dist - 256) < 1, `clamped distance ${dist} ≈ 256`);
    assert.ok(diag.x < 0 && diag.z < 0, 'bearing preserved');
});

test('explore consumes place tags and raw coordinates (wiring)', async () => {
    const src = await fs.readFile(new URL('../lib/actions.js', import.meta.url), 'utf-8');
    assert.match(src, /resolvePlace\(/, 'explore resolves {"place":"pN"} tags via the Atlas');
    assert.match(src, /exploreTarget\(/, 'explore routes args through the pure gate');
});
