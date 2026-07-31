import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import {
    initSurvivalControl, beginSiteEstablishment, getSiteEstablishment,
    recordSiteReturnAttempt, endSiteEstablishment, siteEstablishmentExhausted,
    SITE_RETURN_ATTEMPT_LIMIT, flushSurvivalControl, INTENT_PRIORITY,
    priorityForController, survivalActionAllowed
} from '../lib/survival-control.js';

// LIVE, 2026-07-31 (memory/.buildsite.json). Three cabins were sited and none ever
// received a single block:
//   -94,70,146   abandoned: "site is 85 blocks away, beyond the 64-block limit"
//   -177,79,171  abandoned: "site is 69 blocks away, beyond the 64-block limit"
//   -134,71,226  still 0/80, and the agent was ~160 blocks away when audited
// Nothing was wrong with the sites. Night holds, flees, deaths and surface
// recoveries simply carried the body away before the first block went down, and
// distance alone then abandoned the plan. The loop is: select, drift, abandon,
// select. A site has to survive being walked away from.

const ANCHOR = { x: -134, y: 71, z: 226 };

async function freshControl() {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'lore-site-'));
    await initSurvivalControl(dir);
    return dir;
}

test('choosing a site opens a protected establishment episode', async () => {
    await freshControl();
    assert.equal(getSiteEstablishment(), null, 'no site, no episode');

    const episode = beginSiteEstablishment(ANCHOR, 'starter_cabin');
    assert.ok(episode);
    assert.deepEqual(episode.anchor, ANCHOR);
    assert.equal(episode.returnAttempts, 0);
    assert.equal(getSiteEstablishment().blueprint, 'starter_cabin');
});

test('the episode survives a restart, because displacement usually is one', async () => {
    const dir = await freshControl();
    beginSiteEstablishment(ANCHOR, 'starter_cabin');
    await flushSurvivalControl();

    await initSurvivalControl(dir);
    const restored = getSiteEstablishment();
    assert.ok(restored, 'a half-established site must outlive the process that chose it');
    assert.deepEqual(restored.anchor, ANCHOR);
});

test('being carried away from the site is not a reason to abandon it', async () => {
    await freshControl();
    beginSiteEstablishment(ANCHOR, 'starter_cabin');

    // A night hold 160 blocks away, then a death, then a respawn.
    assert.equal(siteEstablishmentExhausted(), false,
        'distance alone never exhausts a site — the old 64-block rule is what killed three cabins');
});

test('only bounded, repeated failure to get back exhausts the site', async () => {
    await freshControl();
    beginSiteEstablishment(ANCHOR, 'starter_cabin');

    for (let attempt = 1; attempt < SITE_RETURN_ATTEMPT_LIMIT; attempt++) {
        recordSiteReturnAttempt({ reached: false, reason: 'no_route' });
        assert.equal(siteEstablishmentExhausted(), false,
            `attempt ${attempt} of ${SITE_RETURN_ATTEMPT_LIMIT} must not abandon the plan`);
    }
    recordSiteReturnAttempt({ reached: false, reason: 'no_route' });
    assert.equal(siteEstablishmentExhausted(), true,
        'a site the body genuinely cannot reach is a different matter from a distant one');
});

test('getting back to the site clears the failed-return budget', async () => {
    await freshControl();
    beginSiteEstablishment(ANCHOR, 'starter_cabin');
    recordSiteReturnAttempt({ reached: false, reason: 'no_route' });
    recordSiteReturnAttempt({ reached: false, reason: 'no_route' });
    recordSiteReturnAttempt({ reached: true });

    assert.equal(getSiteEstablishment().returnAttempts, 0);
    assert.equal(siteEstablishmentExhausted(), false);
});

test('the first verified block ends the episode and commits the site', async () => {
    await freshControl();
    beginSiteEstablishment(ANCHOR, 'starter_cabin');
    assert.equal(endSiteEstablishment('first_verified_placement'), true);
    assert.equal(getSiteEstablishment(), null,
        'once a block is physically down the site defends itself — placed > 0 is the record');
});

test('site establishment outranks ordinary deliberation and yields to survival', () => {
    const establishing = priorityForController('site_establishment', {
        siteEstablishment: true
    });
    assert.ok(establishing > INTENT_PRIORITY.MODEL,
        'the mind must not be able to wander off a site it just chose');
    assert.ok(establishing < INTENT_PRIORITY.SURVIVAL_SPINE,
        'hunger, night and combat still interrupt — this is a protected phase, not a trance');
    assert.ok(establishing < INTENT_PRIORITY.COMBAT_FLEE);
});

test('long-range wandering is suppressed while a site is being established', () => {
    const phase = { active: false, reasons: [] };
    const establishing = { active: true, anchor: ANCHOR };

    assert.equal(survivalActionAllowed('explore', phase, {}, establishing).allowed, false,
        'an unrelated 96-block explore is exactly what carried the body off three sites');
    assert.equal(
        survivalActionAllowed('explore', phase, { siteReturn: true }, establishing).allowed,
        true,
        'travelling back TO the site is the one journey that must stay available');
    assert.equal(survivalActionAllowed('build_house', phase, {}, establishing).allowed, true);
    assert.equal(survivalActionAllowed('hunt_food', phase, {}, establishing).allowed, true,
        'survival work is a legitimate interruption');
});
