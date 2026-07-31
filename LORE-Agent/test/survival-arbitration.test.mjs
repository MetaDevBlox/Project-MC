import test from 'node:test';
import assert from 'node:assert/strict';

import {
    INTENT_PRIORITY, TRANSACTION_MODE, priorityForController,
    controlProposalAllowed, survivalPhaseState, survivalActionAllowed,
    nightHoldReleaseReason, intentIsStale
} from '../lib/survival-control.js';
import { validateActionObjective } from '../lib/action-compatibility.js';
import { breakthroughKey } from '../lib/memory.js';
import { VALID_ACTIONS } from '../lib/actions.js';

test('NIGHT_HOLD survives repeated ordinary model proposals', () => {
    for (const action of ['build_shelter', 'craft_tools', 'explore', 'write_skill']) {
        const priority = priorityForController('model');
        assert.equal(priority, INTENT_PRIORITY.MODEL, `${action} inherited emergency priority`);
        assert.deepEqual(controlProposalAllowed({
            nightHoldActive: true, transaction: null, source: 'model', priority
        }), { allowed: false, reason: 'protected_night_hold' });
    }
});

test('trusted emergencies interrupt hold and safe daylight releases it', () => {
    const emergencyPriority = priorityForController('brainstem:skeleton');
    assert.equal(emergencyPriority, INTENT_PRIORITY.COMBAT_FLEE);
    assert.equal(controlProposalAllowed({
        nightHoldActive: true, transaction: null,
        source: 'brainstem:skeleton', priority: emergencyPriority
    }).allowed, true);
    assert.equal(nightHoldReleaseReason({ safeDaylightExit: true }),
        'verified_safe_daylight_exit');
    assert.equal(nightHoldReleaseReason({
        safeDaylightExit: true, breach: true, displacement: true
    }), 'verified_safe_daylight_exit',
    'dawn boundary changes must be logged as the verified daylight release');
    assert.equal(nightHoldReleaseReason({}), null);
});

test('priority is code-owned by controller source, never model action name', () => {
    assert.equal(priorityForController('model'), 20);
    assert.equal(priorityForController('model', { committedConstruction: true }), 20);
    assert.equal(priorityForController('committed_construction', {
        committedConstruction: true
    }), 35);
    assert.equal(priorityForController('night_hold'), 50);
    assert.equal(priorityForController('survival_spine'), 60);
    assert.equal(priorityForController('brainstem:zombie'), 70);
    assert.equal(priorityForController('brainstem:gasp'), 100);
});

test('action-objective compatibility accepts supported work and rejects mismatches', () => {
    assert.equal(validateActionObjective({
        action: 'build_shelter',
        objective: 'Survive this night',
        expectedOutcome: 'A sealed shelter around me'
    }, { builtInActions: VALID_ACTIONS }).compatible, true);
    assert.equal(validateActionObjective({
        action: 'build_shelter',
        objective: 'Build a furnace',
        expectedOutcome: 'A furnace in inventory'
    }, { builtInActions: VALID_ACTIONS }).compatible, false);
    assert.equal(validateActionObjective({
        action: 'craft_tools',
        objective: 'Hunt food',
        expectedOutcome: 'Raw beef gained'
    }, { builtInActions: VALID_ACTIONS }).compatible, false);
    const duplicate = validateActionObjective({
        action: 'write_skill',
        args: { name: 'hunt_food' },
        objective: 'Write a food hunting skill',
        expectedOutcome: 'Reusable skill'
    }, { builtInActions: VALID_ACTIONS });
    assert.equal(duplicate.compatible, false);
    assert.match(duplicate.reason, /builtin_action_already_exists/);
});

test('survival phase hides creative and long-range actions, then restores them', () => {
    const recovery = survivalPhaseState({
        verifiedShelter: false, foodReserve: 0, health: 10,
        hunger: 8, activeRecovery: true, unsafeNight: true
    });
    for (const action of [
        'write_skill', 'use_skill', 'design_blueprint', 'build_blueprint', 'explore'
    ]) {
        assert.equal(survivalActionAllowed(action, recovery).allowed, false, action);
    }
    assert.equal(survivalActionAllowed('explore', recovery, { safeGround: true }).allowed, true);
    const stable = survivalPhaseState({
        verifiedShelter: true, foodReserve: 6, health: 20,
        hunger: 20, activeRecovery: false, unsafeNight: false
    });
    for (const action of ['write_skill', 'use_skill', 'design_blueprint', 'build_blueprint']) {
        assert.equal(survivalActionAllowed(action, stable).allowed, true, action);
    }
});

test('exclusive transactions reject ordinary alternatives but allow emergencies', () => {
    const transaction = {
        mode: TRANSACTION_MODE.COMMITTED_BUILD,
        priority: INTENT_PRIORITY.COMMITTED_CONSTRUCTION
    };
    assert.equal(controlProposalAllowed({
        nightHoldActive: false, transaction, source: 'model', priority: 20
    }).allowed, false);
    assert.equal(controlProposalAllowed({
        nightHoldActive: false, transaction,
        source: 'brainstem:zombie', priority: 70
    }).allowed, true);
});

test('stale flee, shelter, and crafting intents are discarded uniformly', () => {
    for (const action of ['flee', 'build_shelter', 'craft_tools']) {
        assert.equal(intentIsStale({
            action, createdRevision: 4, createdAt: 1000, expiresAt: 5000
        }, { now: 2000, revision: 5, threatExists: true }), true, action);
    }
});

test('breakthrough scopes produce stable lifetime and world keys', () => {
    assert.equal(breakthroughKey('first_verified_shelter', 'lifetime'),
        'first_verified_shelter:lifetime');
    assert.equal(breakthroughKey('first_verified_shelter', 'world', 'world-7'),
        'first_verified_shelter:world:world-7');
    assert.equal(breakthroughKey('first_surface_cocoon', 'world', 'world-7'),
        'first_surface_cocoon:world:world-7');
});
