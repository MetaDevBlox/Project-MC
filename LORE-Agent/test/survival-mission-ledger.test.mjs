import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import {
    initSurvivalMilestones, milestoneState, observeNightShelter,
    recordCabinProgress, recordPhysicalMilestone
} from '../lib/survival-milestones.js';
import { ACTION_STATUS } from '../lib/action-result.js';
import { isRegenerationEvidence, physicalLedgerStatus } from '../lib/planner.js';

test('milestones accept measured evidence only and persist cabin thresholds', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'lore-survival-milestones-'));
    await initSurvivalMilestones(dir);
    assert.equal(await recordPhysicalMilestone('food_acquired', {
        verified: false, foodGained: 0
    }), false);
    assert.equal(milestoneState().milestones.food_acquired, undefined);

    await recordCabinProgress(48, 80, { anchor: { x: 1, y: 64, z: 2 } });
    const marks = milestoneState().milestones;
    assert.ok(marks.cabin_24_verified);
    assert.ok(marks.cabin_48_verified);
    assert.equal(marks.cabin_72_verified, undefined);
});

test('a full-night milestone is withheld if physical shelter is lost during the night', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'lore-night-milestone-'));
    await initSurvivalMilestones(dir);
    await observeNightShelter({
        night: false, sheltered: true, timeOfDay: 11000, site: { x: 0, y: 64, z: 0 }
    });
    await observeNightShelter({
        night: true, sheltered: true, timeOfDay: 12600, site: { x: 0, y: 64, z: 0 }
    });
    await observeNightShelter({ night: true, sheltered: false, timeOfDay: 18000 });
    await observeNightShelter({ night: false, sheltered: false, timeOfDay: 1000 });
    assert.equal(milestoneState().milestones.night_survived_in_verified_shelter, undefined);

    await observeNightShelter({
        night: false, sheltered: true, timeOfDay: 11000, site: { x: 0, y: 64, z: 0 }
    });
    await observeNightShelter({
        night: true, sheltered: true, timeOfDay: 12600, site: { x: 0, y: 64, z: 0 }
    });
    await observeNightShelter({ night: true, sheltered: true, timeOfDay: 20000 });
    await observeNightShelter({ night: false, sheltered: true, timeOfDay: 1000 });
    assert.ok(milestoneState().milestones.night_survived_in_verified_shelter);
    assert.equal(
        milestoneState().milestones.night_survived_in_verified_shelter.evidence.fullNight,
        true
    );
});

test('joining a shelter midway through night does not count as surviving the full night', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'lore-partial-night-'));
    await initSurvivalMilestones(dir);
    await observeNightShelter({
        night: true, sheltered: true, timeOfDay: 19000, site: { x: 0, y: 64, z: 0 }
    });
    await observeNightShelter({ night: false, sheltered: true, timeOfDay: 1000 });
    assert.equal(milestoneState().milestones.night_survived_in_verified_shelter, undefined);
});

test('ledger status distinguishes progress, verification failure, safety abort, and abandonment', () => {
    assert.equal(physicalLedgerStatus({
        status: ACTION_STATUS.COMPLETED,
        details: { blocksPlaced: 4, structureProgress: true }
    }, { productive: true }), ACTION_STATUS.PROGRESSED);
    assert.equal(physicalLedgerStatus({
        status: ACTION_STATUS.NO_PROGRESS,
        details: { failedVerification: true }
    }), ACTION_STATUS.FAILED_VERIFICATION);
    assert.equal(physicalLedgerStatus({
        status: ACTION_STATUS.NO_PROGRESS,
        details: { abortedSafety: true }
    }), ACTION_STATUS.ABORTED_SAFETY);
    assert.equal(physicalLedgerStatus({
        status: ACTION_STATUS.NO_PROGRESS,
        details: { abandoned: true }
    }), ACTION_STATUS.ABANDONED);
});

test('respawn health restoration can never be recorded as regeneration', () => {
    assert.equal(isRegenerationEvidence({
        healthGained: 17.17, food: 20, deathsBefore: 7, deathsAfter: 8
    }), false);
    assert.equal(isRegenerationEvidence({
        healthGained: 1, food: 17, deathsBefore: 7, deathsAfter: 7
    }), false, 'natural regeneration is mechanically unavailable below 18 hunger');
    assert.equal(isRegenerationEvidence({
        healthGained: 1, food: 19, deathsBefore: 7, deathsAfter: 7
    }), true);
});

test('legacy regeneration milestones without death evidence are discarded on load', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'lore-false-regeneration-'));
    const memory = path.join(dir, 'memory');
    await fs.mkdir(memory, { recursive: true });
    const falseEvent = {
        name: 'regeneration_started',
        at: 1,
        evidence: { verified: true, healthGained: 17.17, food: 20, action: 'build_shelter' }
    };
    await fs.writeFile(path.join(memory, '.survival-milestones.json'), JSON.stringify({
        milestones: { regeneration_started: falseEvent },
        events: [falseEvent]
    }));
    await initSurvivalMilestones(dir);
    assert.equal(milestoneState().milestones.regeneration_started, undefined);
    assert.deepEqual(milestoneState().events, []);
});
