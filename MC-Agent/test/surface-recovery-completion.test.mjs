import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import {
    initSurvivalControl, beginSurfaceRecovery, getSurfaceRecovery,
    surfaceRecoverySatisfied, surfaceRecoveryStalled, reconcileSurfaceRecovery,
    SURFACE_RECOVERY_STALL_MS, flushSurvivalControl
} from '../lib/survival-control.js';

// LIVE, 2026-08-01, from the first tick after a restart:
//
//   Spine: [explore] — surface recovery is in progress - preserving every gained
//                      level until stable grass is verified
//   explore keeps accomplishing nothing here — stopping to rethink.
//   ...forever. navigationOwner null every pass, revision +3 each time.
//
// The persisted episode had best {x:-293,y:68,z:260}; the body was standing at
// [-293,67,260] — on the surface, at the episode's own goal. endSurfaceRecovery is
// only ever reached from inside goToSurface, and explore only calls goToSurface when
// needsSurfaceRecovery(bot) is TRUE. The one path that can close the episode is
// therefore skipped precisely when the episode has already succeeded, and the flag
// outlives restarts. The spine forced explore forever against a body with nowhere
// left to climb.

const ORIGIN = { x: -289, y: 64, z: 258 };

async function freshControl() {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'lore-surface-'));
    await initSurvivalControl(dir);
    return dir;
}

test('an episode is satisfied once the body is on stable surface', () => {
    assert.equal(surfaceRecoverySatisfied({ needsRecovery: false, stableSurface: true }), true,
        'standing on verified surface IS the goal — the episode is done');
    assert.equal(surfaceRecoverySatisfied({ needsRecovery: true, stableSurface: false }), false);
    assert.equal(surfaceRecoverySatisfied({ needsRecovery: false, stableSurface: false }), false,
        'out of the cave but not yet on stable ground is still in progress');
});

test('an episode that stops gaining height goes stale, whatever it believes', async () => {
    await freshControl();
    beginSurfaceRecovery(ORIGIN, 'surface_required_by_body_action');

    assert.equal(surfaceRecoveryStalled({ now: Date.now() }), false, 'a fresh episode is not stale');
    assert.equal(
        surfaceRecoveryStalled({ now: Date.now() + SURFACE_RECOVERY_STALL_MS + 1 }), true,
        'no height gained for the whole window means the climb is not happening');
});

test('a satisfied episode can be closed from outside goToSurface', async () => {
    await freshControl();
    beginSurfaceRecovery(ORIGIN);
    assert.ok(getSurfaceRecovery(), 'episode is open');

    const ended = reconcileSurfaceRecovery({ needsRecovery: false, stableSurface: true });
    assert.equal(ended, 'already_on_stable_surface');
    assert.equal(getSurfaceRecovery(), null,
        'the live loop ran because nothing outside goToSurface could close this');
});

test('reconciliation leaves a genuine climb alone', async () => {
    await freshControl();
    beginSurfaceRecovery(ORIGIN);

    assert.equal(reconcileSurfaceRecovery({ needsRecovery: true, stableSurface: false }), null);
    assert.ok(getSurfaceRecovery(), 'a body still underground keeps its recovery episode');
});

test('a stalled climb is abandoned rather than demanded forever', async () => {
    await freshControl();
    beginSurfaceRecovery(ORIGIN);

    const ended = reconcileSurfaceRecovery(
        { needsRecovery: true, stableSurface: false },
        { now: Date.now() + SURFACE_RECOVERY_STALL_MS + 1 });
    assert.equal(ended, 'stalled_no_height_gain',
        'the spine must be able to try something else eventually');
    assert.equal(getSurfaceRecovery(), null);
});

test('the episode survives a restart, but not the first look at a surfaced body', async () => {
    const dir = await freshControl();
    beginSurfaceRecovery(ORIGIN);
    await flushSurvivalControl();

    await initSurvivalControl(dir);
    assert.ok(getSurfaceRecovery(), 'resuming a real climb across a restart is correct');

    reconcileSurfaceRecovery({ needsRecovery: false, stableSurface: true });
    assert.equal(getSurfaceRecovery(), null);
});

test('the planner reconciles before asking the spine (wiring)', async () => {
    const src = await fs.readFile(new URL('../lib/planner.js', import.meta.url), 'utf8');
    const reconcileAt = src.indexOf('reconcileSurfaceRecovery(');
    const directiveAt = src.indexOf('const directive = survivalDirective(');
    assert.ok(reconcileAt > 0, 'the planner must reconcile the episode against the world');
    assert.ok(reconcileAt < directiveAt,
        'a satisfied episode must be closed BEFORE the spine reads surfaceRecoveryActive');
});
