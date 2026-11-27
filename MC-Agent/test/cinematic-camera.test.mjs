import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';

import {
    CINEMATIC_CAMERA, createCinematicCamera, stepCinematicCamera
} from '../lib/cinematic-camera.js';

const ORBIT = { distance: 7, orbitYaw: 0, orbitPitch: 0.35 };
const at = (x, y, z) => ({ x, y, z });

test('ordinary airborne jump motion does not move or tilt the cinematic anchor', () => {
    let state = createCinematicCamera(at(0, 64, 0), ORBIT);
    const initialCameraY = state.camera.y;
    for (const y of [64.3, 64.8, 65.25, 64.9, 64.2]) {
        state = stepCinematicCamera(state, {
            position: at(0, y, 0), onGround: false, orbit: ORBIT, dtMs: 50
        });
    }
    assert.equal(state.focus.y, 64);
    assert.equal(state.look.y, 64);
    assert.equal(state.verticalAnchor, 64);
    assert.equal(state.camera.y, initialCameraY,
        'camera height should not reproduce the entity jump arc');
});

test('a genuine landed elevation change settles gradually instead of snapping', () => {
    let state = createCinematicCamera(at(0, 64, 0), ORBIT);
    for (let n = 0; n < 6; n++) {
        state = stepCinematicCamera(state, {
            position: at(0, 65, 0), onGround: true, orbit: ORBIT, dtMs: 50
        });
    }
    assert.ok(state.verticalAnchor > 64 && state.verticalAnchor < 65,
        `expected a partial vertical catch-up, got ${state.verticalAnchor}`);
    for (let n = 0; n < 80; n++) {
        state = stepCinematicCamera(state, {
            position: at(0, 65, 0), onGround: true, orbit: ORBIT, dtMs: 50
        });
    }
    assert.ok(state.verticalAnchor > 64.95, 'camera eventually catches a real terrain change');
});

test('horizontal following glides behind travel while keeping the agent in frame', () => {
    let state = createCinematicCamera(at(0, 64, 0), ORBIT);
    state = stepCinematicCamera(state, {
        position: at(10, 64, 0), onGround: true, orbit: ORBIT, dtMs: 50
    });
    assert.ok(state.focus.x > 0 && state.focus.x < 10, 'focus should ease, not attach or remain fixed');
    assert.ok(state.look.x > state.focus.x,
        'the gaze should catch the subject faster than the hovering rig moves');
    for (let n = 0; n < 60; n++) {
        state = stepCinematicCamera(state, {
            position: at(10, 64, 0), onGround: true, orbit: ORBIT, dtMs: 50
        });
    }
    assert.ok(state.focus.x > 9.9, 'focus should catch up after travel ends');
});

test('large teleports snap the camera instead of flying across the whole world', () => {
    const state = createCinematicCamera(at(0, 64, 0), ORBIT);
    const next = stepCinematicCamera(state, {
        position: at(CINEMATIC_CAMERA.teleportSnapDistance + 10, 80, 0),
        onGround: true, orbit: ORBIT, dtMs: 50
    });
    assert.deepEqual(next.focus, at(CINEMATIC_CAMERA.teleportSnapDistance + 10, 80, 0));
    assert.equal(next.verticalAnchor, 80);
});

test('agent-cam is wired to the cinematic follower', async () => {
    const src = await fs.readFile(new URL('../lib/agentcam.js', import.meta.url), 'utf-8');
    assert.match(src, /stepCinematicCamera\(/);
    assert.match(src, /onGround:\s*bot\.entity\.onGround/);
    assert.ok(!src.includes('* 0.22'), 'the old rigid per-axis chase interpolation is gone');
});
