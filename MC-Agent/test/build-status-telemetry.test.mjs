import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';

import { buildStatusLine } from '../lib/architecture.js';

// Across 1,482 ledger rows in one world the cabin reached exactly 0 verified cells,
// and nothing in the logs ever said why. buildHouseBlockedBy is only reported when
// build_house actually RUNS — so when the spine never selects it, or the readiness
// gate silently refuses, there is no line anywhere saying "construction is blocked
// on X". Hours went into reconstructing that from state files.
//
// One line, emitted only when it CHANGES, so it stays high-signal.

test('a blocked cabin says what is blocking it', () => {
    const line = buildStatusLine({
        site: { blueprint: 'starter_cabin', placed: 0, total: 80, lifecycle: 'surveyed' },
        readiness: { canBuildHouse: false, buildHouseBlockedBy: ['food_reserve_low'] }
    });
    assert.match(line, /starter_cabin/);
    assert.match(line, /0\/80/);
    assert.match(line, /food_reserve_low/);
});

test('a ready cabin says it is ready', () => {
    const line = buildStatusLine({
        site: { blueprint: 'starter_cabin', placed: 12, total: 80, lifecycle: 'in_progress' },
        readiness: { canBuildHouse: true, buildHouseBlockedBy: [] }
    });
    assert.match(line, /12\/80/);
    assert.match(line, /ready/i);
});

test('no site at all is stated plainly rather than omitted', () => {
    const line = buildStatusLine({
        site: { blueprint: null, placed: 0, total: 0 },
        readiness: { canBuildHouse: false, buildHouseBlockedBy: ['construction_materials_low'] }
    });
    assert.match(line, /no site/i);
    assert.match(line, /construction_materials_low/);
});

test('the line changes when the blocker changes, so it can be deduped', () => {
    const a = buildStatusLine({
        site: { blueprint: 'starter_cabin', placed: 0, total: 80 },
        readiness: { canBuildHouse: false, buildHouseBlockedBy: ['food_reserve_low'] }
    });
    const b = buildStatusLine({
        site: { blueprint: 'starter_cabin', placed: 0, total: 80 },
        readiness: { canBuildHouse: false, buildHouseBlockedBy: ['health_low'] }
    });
    assert.notEqual(a, b, 'a different blocker must produce a different line');
});

test('the planner emits it only on change (wiring)', async () => {
    const src = await fs.readFile(new URL('../lib/planner.js', import.meta.url), 'utf8');
    assert.match(src, /buildStatusLine\(/, 'the planner must emit build status');
    assert.match(src, /lastBuildStatus/,
        'and dedupe it, or a per-cycle line drowns the log it is meant to clarify');
});
