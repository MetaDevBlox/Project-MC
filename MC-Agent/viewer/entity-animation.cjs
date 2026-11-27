'use strict';

function compactBoneName(name = '') {
  return String(name).toLowerCase().replace(/[^a-z0-9]/g, '');
}

function classifyBone(name) {
  const compact = compactBoneName(name);
  if (!compact) return null;
  if (compact.includes('head') || compact === 'neck') return { role: 'head', side: 0 };
  if (compact.includes('wing')) {
    return { role: 'wing', side: compact.includes('left') || /[02468]$/.test(compact) ? 1 : -1 };
  }
  if (compact.includes('arm') || compact.includes('hand')) {
    return { role: 'arm', side: compact.includes('left') ? 1 : -1 };
  }
  if (compact.includes('leg') || compact.includes('foot')) {
    const left = compact.includes('left');
    const right = compact.includes('right');
    const numeric = compact.match(/(\d+)$/);
    const side = left ? 1 : right ? -1 : numeric ? (Number(numeric[1]) % 2 === 0 ? 1 : -1) : 1;
    return { role: 'leg', side };
  }
  return null;
}

function createAnimationState(root, entity = {}) {
  const bones = [];
  root.traverse((node) => {
    if (!node.isBone) return;
    const classification = classifyBone(node.name);
    if (!classification) return;
    bones.push({
      bone: node,
      role: classification.role,
      side: classification.side,
      baseX: node.rotation.x,
      baseY: node.rotation.y,
      baseZ: node.rotation.z
    });
  });

  return {
    root,
    bones,
    name: entity.name || 'entity',
    speed: 0,
    verticalVelocity: 0,
    onGround: entity.onGround !== false,
    pitch: entity.pitch || 0,
    action: entity.action || null,
    phase: (Number(entity.id) || 0) * 0.73,
    lastTime: null,
    lastPosition: entity.pos ? { ...entity.pos } : null
  };
}

function updateAnimationState(state, entity, now) {
  if (!state || !entity) return state;
  if (entity.name) state.name = entity.name;
  if (entity.onGround !== undefined) state.onGround = entity.onGround;
  if (Number.isFinite(entity.pitch)) state.pitch = entity.pitch;
  if (entity.action !== undefined) state.action = entity.action;
  let measuredSpeed = null;
  let measuredVertical = null;
  if (entity.pos && state.lastPosition && Number.isFinite(now)) {
    const elapsed = Math.max(0.016, (now - (state.lastPacketTime || now - 50)) / 1000);
    const distance = Math.hypot(
      entity.pos.x - state.lastPosition.x,
      entity.pos.z - state.lastPosition.z
    );
    measuredSpeed = distance / elapsed;
    measuredVertical = (entity.pos.y - state.lastPosition.y) / elapsed;
  }
  if (entity.velocity || measuredSpeed !== null) {
    const reportedSpeed = entity.velocity
      ? Math.hypot(entity.velocity.x || 0, entity.velocity.z || 0)
      : 0;
    const targetSpeed = Math.max(reportedSpeed, measuredSpeed || 0);
    state.speed += (targetSpeed - state.speed) * 0.65;
    state.verticalVelocity = Math.abs(measuredVertical || 0) > Math.abs(entity.velocity?.y || 0)
      ? measuredVertical
      : (entity.velocity?.y || 0);
  }
  if (entity.pos) state.lastPosition = { ...entity.pos };
  if (Number.isFinite(now)) state.lastPacketTime = now;
  return state;
}

function animateEntityState(state, now) {
  if (!state || !state.bones.length) return;
  const dt = state.lastTime == null ? 0 : Math.min(0.1, (now - state.lastTime) / 1000);
  state.lastTime = now;
  const moving = state.speed > 0.035;
  const strideRate = 4.5 + Math.min(state.speed, 5) * 2.4;
  if (moving) state.phase += dt * strideRate;

  const targetAmplitude = moving ? Math.min(0.9, 0.22 + state.speed * 0.34) : 0;
  const airborne = state.onGround === false || Math.abs(state.verticalVelocity) > 0.18;
  const walk = Math.sin(state.phase) * targetAmplitude;
  const flap = Math.sin(now / 72) * 0.75;
  const actionSwing = state.action === 'mine' || state.action === 'attack'
    ? -1.15 + Math.sin(now / 95) * 0.7
    : null;

  for (const part of state.bones) {
    let targetX = part.baseX;
    let targetY = part.baseY;
    let targetZ = part.baseZ;

    if (part.role === 'leg') {
      targetX += airborne ? -0.18 * part.side : walk * part.side;
    } else if (part.role === 'arm') {
      targetX += walk * -part.side * 0.85;
      if (actionSwing !== null && part.side < 0) targetX = part.baseX + actionSwing;
    } else if (part.role === 'wing') {
      targetZ += flap * part.side;
    } else if (part.role === 'head') {
      targetX += Math.max(-0.65, Math.min(0.65, state.pitch || 0));
      if (!moving) targetY += Math.sin(now / 1200 + state.phase) * 0.035;
    }

    // Frame-rate-independent easing keeps movement organic instead of snapping
    // bones to each 20 Hz network packet.
    const blend = 1 - Math.exp(-Math.max(dt, 1 / 60) * 13);
    part.bone.rotation.x += (targetX - part.bone.rotation.x) * blend;
    part.bone.rotation.y += (targetY - part.bone.rotation.y) * blend;
    part.bone.rotation.z += (targetZ - part.bone.rotation.z) * blend;
  }
}

module.exports = {
  animateEntityState,
  classifyBone,
  createAnimationState,
  updateAnimationState
};
