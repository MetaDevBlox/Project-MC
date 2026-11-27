import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import {
    initSurvivalControl, recordKnownShelter, getKnownShelter, knownShelterUsable,
    clearKnownShelter, KNOWN_SHELTER_MAX_DISTANCE, KNOWN_SHELTER_MAX_AGE_MS,
    survivalPhaseState, flushSurvivalControl
} from '../lib/survival-control.js';

// LIVE, 2026-07-31. setVerifiedShelter was called once on success and never
// cleared, and the record persisted across restarts. The state file still claimed
// a verified shelter at -213,56,262 hours later while the body stood ~80 blocks
// away with no idea whether those walls still existed. Worse, that one historical
// record answered the question "am I safe right now?" for survivalPhaseState.
//
// They are two different facts:
//   KNOWN    — I built cover somewhere, and I could go back to it
//   INSIDE   — I am physically within verified cover at this moment
// A place cannot vouch for a body that is not in it.

const SITE = { x: -213, y: 56, z: 262 };

async function freshControl() {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'lore-shelter-'));
    await initSurvivalControl(dir);
    return dir;
}

test('a verified shelter is remembered as a place, with when and where', async () => {
    await freshControl();
    assert.equal(getKnownShelter(), null);

    recordKnownShelter(SITE, { valid: true });
    const known = getKnownShelter();
    assert.deepEqual(known.site, SITE);
    assert.ok(Number.isFinite(known.verifiedAt));
});

test('a remembered shelter is only usable near enough and recently enough', async () => {
    await freshControl();
    const now = 1_000_000;
    recordKnownShelter(SITE, { valid: true }, now);

    assert.equal(knownShelterUsable({
        position: { x: SITE.x + 5, y: SITE.y, z: SITE.z }, now
    }), true, 'standing beside it, it is usable');

    assert.equal(knownShelterUsable({
        position: { x: SITE.x + KNOWN_SHELTER_MAX_DISTANCE + 20, y: SITE.y, z: SITE.z }, now
    }), false, 'a shelter 100 blocks away is not cover for here');

    assert.equal(knownShelterUsable({
        position: { x: SITE.x, y: SITE.y, z: SITE.z },
        now: now + KNOWN_SHELTER_MAX_AGE_MS + 1
    }), false, 'a creeper may have opened it hours ago — re-verify, do not assume');
});

test('the survival phase asks whether the body is INSIDE cover, not whether one exists', () => {
    // The exact live shape: a shelter is remembered, the body is elsewhere.
    const outside = survivalPhaseState({
        insideShelter: false, foodReserve: 5, health: 20, hunger: 20
    });
    assert.ok(outside.reasons.includes('not_inside_shelter'),
        'a remembered place must not report the body as sheltered');

    const inside = survivalPhaseState({
        insideShelter: true, foodReserve: 5, health: 20, hunger: 20
    });
    assert.ok(!inside.reasons.includes('not_inside_shelter'));
    assert.equal(inside.active, false);
});

test('a shelter that failed verification is forgotten rather than kept as a promise', async () => {
    await freshControl();
    recordKnownShelter(SITE, { valid: true });
    assert.ok(getKnownShelter());

    clearKnownShelter('breached');
    assert.equal(getKnownShelter(), null);
    assert.equal(knownShelterUsable({ position: SITE }), false);
});

test('the remembered shelter survives a restart, since walls do', async () => {
    const dir = await freshControl();
    recordKnownShelter(SITE, { valid: true });
    await flushSurvivalControl();

    await initSurvivalControl(dir);
    assert.deepEqual(getKnownShelter().site, SITE,
        'a bunker is worth walking back to after a crash');
});

test('finding the remembered shelter broken while standing in it forgets it (wiring)', async () => {
    const src = await fs.readFile(new URL('../lib/actions.js', import.meta.url), 'utf8');
    const body = src.slice(src.indexOf('export function isProtectedShelter'),
        src.indexOf('export function isProtectedShelter') + 900);

    assert.match(body, /clearKnownShelter\(/,
        'a bunker the body is standing in and finds breached must stop being a promise');
    assert.match(body, /getKnownShelter\(/);
});

test('the phase and the readiness contract both speak of being INSIDE (wiring)', async () => {
    for (const file of ['../lib/planner.js', '../lib/actions.js', '../lib/affordances.js']) {
        const src = await fs.readFile(new URL(file, import.meta.url), 'utf8');
        assert.doesNotMatch(src, /verifiedShelter:/,
            `${file} still describes the body with a record about a place`);
    }
});
