import test from 'node:test';
import assert from 'node:assert/strict';

import {
    evaluateUnstickEvidence, STUCK_MIN_MOVEMENT_COMMANDS
} from '../lib/brainstem.js';
import {
    survivalReadiness, readinessDependencyAction,
    trustedSameTierTacticalReplacement, equivalentExploreIntent,
    controlProposalAllowed, INTENT_PRIORITY
} from '../lib/survival-control.js';
import { actionAffordance } from '../lib/affordances.js';
import { survivalDirective } from '../lib/drives.js';
import { emergencyCocoonPlan } from '../lib/actions.js';
import vec3Pkg from 'vec3';
import fs from 'node:fs/promises';

const Vec3 = vec3Pkg.Vec3;

const nav = extra => ({
    owner: 'body:explore',
    destination: { x: 30, y: null, z: 0 },
    pathStatus: 'success',
    movementCommands: STUCK_MIN_MOVEMENT_COMMANDS,
    graceUntil: 0,
    ...extra
});

test('unstick requires failed commanded movement and excludes legitimate pauses', () => {
    const base = {
        action: 'explore', navigation: nav(), positionDelta: 0.1,
        now: 10_000, activity: { position: { x: 0, y: 70, z: 0 } }
    };
    assert.equal(evaluateUnstickEvidence({
        ...base, navigation: nav({ pathStatus: 'calculating', graceUntil: 0 })
    }).declaredStuck, false);
    for (const activity of ['digging', 'collecting', 'knockback']) {
        const report = evaluateUnstickEvidence({
            ...base, activity: { ...base.activity, [activity]: true }
        });
        assert.equal(report.declaredStuck, false, activity);
        assert.equal(report.reason, `activity_${activity}`);
    }
    // A foreign owner is still protected at ordinary command counts — it is simply
    // no longer INVISIBLE. See the pinned-under-sub-navigation tests below.
    assert.equal(evaluateUnstickEvidence({
        ...base, navigation: nav({ owner: 'body:flee' })
    }).declaredStuck, false);
    assert.equal(evaluateUnstickEvidence(base).declaredStuck, true);
});

// THE INVISIBLE PIN. Live, with the body walking to a furnace:
//
//   navigationOwner "infrastructure:furnace"  destination (30,76,2)
//   movementCommands 38 -> 88 -> ... -> 884   positionDelta 0   declaredStuck false
//
// 884 movement commands and not one block of travel, and the reflex never looked,
// because it bailed out whenever navigation was owned by anything other than the
// current action. Sub-navigation — walking to a workstation, goto-block while
// digging — is exactly when the body is MOST likely to be pinned, and it was the one
// case the detector refused to examine. This is the small-area pacing.
test('a body pinned under a sub-navigation is eventually declared stuck', () => {
    const report = evaluateUnstickEvidence({
        action: 'build_house',
        navigation: nav({
            owner: 'infrastructure:furnace',
            destination: { x: 30, y: 76, z: 2 },
            movementCommands: 884
        }),
        positionDelta: 0, now: 10_000,
        activity: { position: { x: 0, y: 76, z: 16 } }
    });
    assert.equal(report.declaredStuck, true,
        '884 commanded moves and zero displacement is stuck no matter who is steering');
});

// The old guard existed for a reason: the body loop must not fight a sub-navigation
// that is merely taking its time. Foreign owners get a far longer rope, not none.
test('a sub-navigation still doing ordinary work is left alone', () => {
    const report = evaluateUnstickEvidence({
        action: 'build_house',
        navigation: nav({
            owner: 'infrastructure:furnace',
            destination: { x: 30, y: 76, z: 2 },
            movementCommands: STUCK_MIN_MOVEMENT_COMMANDS + 1
        }),
        positionDelta: 0, now: 10_000,
        activity: { position: { x: 0, y: 76, z: 16 } }
    });
    assert.equal(report.declaredStuck, false);
    assert.equal(report.reason, 'movement_commands_below_threshold');
});

test('flee is not interrupted during calculation or post-recalculation grace', () => {
    const report = evaluateUnstickEvidence({
        action: 'flee',
        navigation: nav({ owner: 'body:flee', pathStatus: 'partial', graceUntil: 12_000 }),
        positionDelta: 0, now: 10_000,
        activity: { position: { x: 0, y: 70, z: 0 } }
    });
    assert.equal(report.declaredStuck, false);
    assert.equal(report.reason, 'grace_period');
});

test('trusted equal-tier combat tactics use deterministic predicates', () => {
    const approved = trustedSameTierTacticalReplacement({
        from: 'fight', to: 'flee', fromSource: 'brainstem:melee',
        toSource: 'self-preservation:health', priority: INTENT_PRIORITY.COMBAT_FLEE,
        telemetry: { healthFell: true }
    });
    assert.deepEqual(approved, { allowed: true, reason: 'health_fell' });
    assert.equal(trustedSameTierTacticalReplacement({
        from: 'fight', to: 'explore', fromSource: 'brainstem:melee',
        toSource: 'brainstem:melee', priority: INTENT_PRIORITY.COMBAT_FLEE,
        telemetry: { healthFell: true }
    }).allowed, false);
});

test('protected NIGHT_HOLD suspends survival exploration but yields to combat', () => {
    assert.equal(controlProposalAllowed({
        nightHoldActive: true, transaction: null,
        source: 'survival_spine', priority: INTENT_PRIORITY.SURVIVAL_SPINE
    }).allowed, false);
    assert.equal(controlProposalAllowed({
        nightHoldActive: true, transaction: null,
        source: 'brainstem:creeper', priority: INTENT_PRIORITY.COMBAT_FLEE
    }).allowed, true);
});

test('canonical readiness agrees with house affordance and spine dependency', () => {
    const blocked = survivalReadiness({
        foodReserve: 1, hunger: 12, health: 20,
        verifiedShelter: true, safeDaylight: true,
        constructionBlocks: 27, requiredConstructionBlocks: 24
    });
    assert.equal(blocked.canBuildHouse, false);
    assert.deepEqual(blocked.buildHouseBlockedBy,
        ['food_reserve_low', 'hunger_low']);
    assert.equal(readinessDependencyAction(blocked).action, 'idle');
    assert.equal(actionAffordance({
        hasHome: false, underground: false, placeableBlocks: 27,
        houseBlocks: 24, readiness: blocked
    }, 'build_house').ready, false);
    assert.notEqual(survivalDirective({
        hasHome: false, placeableBlocks: 27, food: 12, health: 20,
        hasEdible: true, readiness: blocked
    }).action, 'build_house');

    const ready = survivalReadiness({
        foodReserve: 3, hunger: 18, health: 20,
        verifiedShelter: true, safeDaylight: true,
        constructionBlocks: 27, requiredConstructionBlocks: 24
    });
    assert.equal(ready.canBuildHouse, true);
    assert.equal(actionAffordance({
        hasHome: false, underground: false, placeableBlocks: 27,
        houseBlocks: 24, readiness: ready
    }, 'build_house').ready, true);
    assert.equal(survivalDirective({
        hasHome: false, placeableBlocks: 27, food: 18, health: 20,
        hasEdible: true, readiness: ready
    }).action, 'build_house');
});

test('equivalent explore targets refresh only for overlapping purpose and safety', () => {
    const current = {
        x: 32, z: 32, radius: 16, objectiveType: 'relocate',
        relocationReason: 'hunt_failed', safetyMode: 'safe_ground'
    };
    assert.equal(equivalentExploreIntent(current, { ...current, x: 40, z: 35 }), true);
    assert.equal(equivalentExploreIntent(current, { ...current, x: 80, z: 80 }), false);
    assert.equal(equivalentExploreIntent(current, { ...current, safetyChanged: true }), false);
});

test('emergency cocoon plan is fixed and has eight wall cells plus roof', () => {
    const plan = emergencyCocoonPlan(new Vec3(1, 70, 2));
    assert.equal(plan.requiredCells.length, 9);
    assert.deepEqual(
        plan.roofCell,
        new Vec3(1, 72, 2)
    );
    assert.equal(new Set(plan.requiredCells.map(p => `${p.x},${p.y},${p.z}`)).size, 9);
});

test('no-route flee retains its transaction while entering emergency cover', async () => {
    const source = await fs.readFile(new URL('../lib/actions.js', import.meta.url), 'utf8');
    const flee = source.slice(source.indexOf("case 'flee':"), source.indexOf("case 'explore':"));
    assert.match(flee, /NavigationImpossibleError/);
    assert.match(flee, /from: 'FLEE_MOVEMENT', to: 'EMERGENCY_COVER'/);
    assert.match(flee, /executeAction\(bot, 'build_shelter',[\s\S]*?deps, actionRun\)/);
    assert.doesNotMatch(flee, /setIntent/);
});

test('NIGHT_HOLD commits only after an accepted intent and logs one committed entry', async () => {
    const source = await fs.readFile(new URL('../lib/planner.js', import.meta.url), 'utf8');
    const request = source.indexOf("const holdAccepted = setIntent('idle'");
    const commit = source.indexOf('const entered = enterNightHold', request);
    const enteredLog = source.indexOf('MODE_ENTERED', commit);
    assert.ok(request >= 0 && commit > request && enteredLog > commit);
    assert.match(source.slice(request, commit), /MODE_REQUEST/);
});
