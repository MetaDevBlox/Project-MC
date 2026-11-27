// Pure cinematic follow-camera dynamics. The camera follows an independent,
// damped focus anchor rather than attaching to the agent's instantaneous pose.

export const CINEMATIC_CAMERA = Object.freeze({
    horizontalFocusTauMs: 360,
    lookTauMs: 140,
    cameraTauMs: 420,
    groundedVerticalTauMs: 900,
    airborneVerticalTauMs: 1800,
    groundedSettleMs: 200,
    jumpDeadZone: 1.75,
    teleportSnapDistance: 32
});

function alpha(dtMs, tauMs) {
    return 1 - Math.exp(-Math.max(0, dtMs) / tauMs);
}

function lerp(a, b, amount) {
    return a + (b - a) * amount;
}

function distance(a, b) {
    const dx = a.x - b.x, dy = a.y - b.y, dz = a.z - b.z;
    return Math.sqrt(dx * dx + dy * dy + dz * dz);
}

function desiredCamera(focus, orbit, playerHeight) {
    const { distance: radius, orbitYaw, orbitPitch } = orbit;
    return {
        x: focus.x + Math.sin(orbitYaw) * Math.cos(orbitPitch) * radius,
        y: focus.y + Math.sin(orbitPitch) * radius - playerHeight,
        z: focus.z + Math.cos(orbitYaw) * Math.cos(orbitPitch) * radius
    };
}

export function createCinematicCamera(position, orbit, playerHeight = 1.6) {
    const focus = { x: position.x, y: position.y, z: position.z };
    return {
        focus,
        look: { ...focus },
        camera: desiredCamera(focus, orbit, playerHeight),
        verticalAnchor: position.y,
        groundedCandidateY: position.y,
        groundedForMs: 0,
        lastAgent: { ...focus }
    };
}

// Returns a new state so the behavior is straightforward to unit-test. Brief
// airborne motion inside jumpDeadZone never moves the vertical anchor. A real
// elevation change begins only after a stable landing, while large falls/swims
// still pull the camera along slowly so the agent cannot leave the frame.
export function stepCinematicCamera(state, {
    position,
    onGround,
    orbit,
    dtMs = 50,
    playerHeight = 1.6
}) {
    if (!state || distance(position, state.lastAgent) >= CINEMATIC_CAMERA.teleportSnapDistance) {
        return createCinematicCamera(position, orbit, playerHeight);
    }

    const focusAmount = alpha(dtMs, CINEMATIC_CAMERA.horizontalFocusTauMs);
    const focus = {
        x: lerp(state.focus.x, position.x, focusAmount),
        y: state.verticalAnchor,
        z: lerp(state.focus.z, position.z, focusAmount)
    };

    let verticalAnchor = state.verticalAnchor;
    let groundedCandidateY = state.groundedCandidateY;
    let groundedForMs = state.groundedForMs;

    if (onGround) {
        if (Math.abs(position.y - groundedCandidateY) > 0.08) {
            groundedCandidateY = position.y;
            groundedForMs = 0;
        } else {
            groundedForMs += dtMs;
        }
        if (groundedForMs >= CINEMATIC_CAMERA.groundedSettleMs) {
            verticalAnchor = lerp(verticalAnchor, groundedCandidateY,
                alpha(dtMs, CINEMATIC_CAMERA.groundedVerticalTauMs));
        }
    } else {
        groundedForMs = 0;
        // Ignore a normal jump entirely. Only sustained vertical travel beyond the
        // dead zone (falling, swimming, climbing) starts a deliberately slow catch-up.
        if (Math.abs(position.y - verticalAnchor) > CINEMATIC_CAMERA.jumpDeadZone) {
            verticalAnchor = lerp(verticalAnchor, position.y,
                alpha(dtMs, CINEMATIC_CAMERA.airborneVerticalTauMs));
        }
    }
    focus.y = verticalAnchor;
    // The hovering rig may lag behind travel, but its gaze catches the agent more
    // quickly so LORE remains the subject rather than drifting out of frame.
    const lookAmount = alpha(dtMs, CINEMATIC_CAMERA.lookTauMs);
    const look = {
        x: lerp(state.look?.x ?? state.focus.x, position.x, lookAmount),
        y: verticalAnchor,
        z: lerp(state.look?.z ?? state.focus.z, position.z, lookAmount)
    };

    const target = desiredCamera(focus, orbit, playerHeight);
    const cameraAmount = alpha(dtMs, CINEMATIC_CAMERA.cameraTauMs);
    const camera = {
        x: lerp(state.camera.x, target.x, cameraAmount),
        y: lerp(state.camera.y, target.y, cameraAmount),
        z: lerp(state.camera.z, target.z, cameraAmount)
    };

    return {
        focus,
        look,
        camera,
        verticalAnchor,
        groundedCandidateY,
        groundedForMs,
        lastAgent: { x: position.x, y: position.y, z: position.z }
    };
}
