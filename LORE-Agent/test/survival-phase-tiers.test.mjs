import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
    survivalPhaseState, survivalActionAllowed,
    ACUTE_PHASE_REASONS, CREATIVE_GATED_ACTIONS, CONSTRUCTION_GATED_ACTIONS
} from '../lib/survival-control.js';

// LIVE, 2026-07-31. Nine of eleven build_blueprint attempts were refused with
// "unavailable while survival_phase:food_reserve_low". build_house does its own
// readiness check and then delegates to build_blueprint — which the executor's
// survival gate then blocked for a reason build_house had already weighed. The
// same flat gate also held write_skill, use_skill and design_blueprint shut, so
// while the reserve sat at zero the entire thrive layer was dark.
//
// Not every unmet need is an emergency. "I am hurt / it is night / I am mid-escape"
// must stop work. "I have not banked three steaks yet" is a readiness matter, and
// construction has its own contract for that.

const clear = () => survivalPhaseState({
    verifiedShelter: true, foodReserve: 5, health: 20, hunger: 20
});

test('a phase separates acute danger from mere unpreparedness', () => {
    const unprepared = survivalPhaseState({
        verifiedShelter: false, foodReserve: 0, health: 20, hunger: 20
    });
    assert.equal(unprepared.active, true, 'still a survival phase');
    assert.equal(unprepared.acute, false, 'but nothing here is an emergency');

    const hurt = survivalPhaseState({
        verifiedShelter: true, foodReserve: 5, health: 4, hunger: 20
    });
    assert.equal(hurt.acute, true);
    assert.ok(hurt.acuteReasons.includes('health_low'));
});

test('every acute reason is a genuine emergency, and the reserve is not one', () => {
    assert.ok(ACUTE_PHASE_REASONS.includes('health_low'));
    assert.ok(ACUTE_PHASE_REASONS.includes('unsafe_night'));
    assert.ok(ACUTE_PHASE_REASONS.includes('survival_recovery_active'));
    assert.ok(!ACUTE_PHASE_REASONS.includes('food_reserve_low'),
        'an unbanked reserve is a readiness matter, not an emergency');
    assert.ok(!ACUTE_PHASE_REASONS.includes('no_verified_shelter'));
});

test('construction survives unpreparedness and stops for real danger', () => {
    const unprepared = survivalPhaseState({
        verifiedShelter: false, foodReserve: 0, health: 20, hunger: 20
    });
    for (const action of CONSTRUCTION_GATED_ACTIONS) {
        assert.equal(survivalActionAllowed(action, unprepared).allowed, true,
            `${action} was refused for a reason build_house already weighed — the 0/80 cabin`);
    }

    const night = survivalPhaseState({
        verifiedShelter: false, foodReserve: 5, health: 20, hunger: 20, unsafeNight: true
    });
    for (const action of CONSTRUCTION_GATED_ACTIONS) {
        const decision = survivalActionAllowed(action, night);
        assert.equal(decision.allowed, false, `${action} must stop for acute danger`);
        assert.match(decision.reason, /acute/);
    }
});

test('creative work still waits for the whole survival floor', () => {
    const unprepared = survivalPhaseState({
        verifiedShelter: false, foodReserve: 0, health: 20, hunger: 20
    });
    for (const action of CREATIVE_GATED_ACTIONS) {
        assert.equal(survivalActionAllowed(action, unprepared).allowed, false,
            `${action} is thriving, and thriving waits for the floor`);
    }
});

test('with the floor met, everything is available again', () => {
    const phase = clear();
    assert.equal(phase.active, false);
    for (const action of [...CREATIVE_GATED_ACTIONS, ...CONSTRUCTION_GATED_ACTIONS, 'explore']) {
        assert.equal(survivalActionAllowed(action, phase).allowed, true, action);
    }
});

test('recovery travel remains exempt, as it always was', () => {
    const recovering = survivalPhaseState({
        verifiedShelter: false, foodReserve: 0, health: 20, hunger: 20, activeRecovery: true
    });
    assert.equal(survivalActionAllowed('explore', recovering, {}).allowed, false);
    assert.equal(survivalActionAllowed('explore', recovering, { safeGround: true }).allowed, true);
    assert.equal(
        survivalActionAllowed('explore', recovering, { survivalRecovery: true }).allowed, true);
});
