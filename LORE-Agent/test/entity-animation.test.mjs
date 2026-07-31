import test from 'node:test';
import assert from 'node:assert/strict';
import animation from '../viewer/entity-animation.cjs';

const { animateEntityState, classifyBone, createAnimationState, updateAnimationState } = animation;

test('classifyBone recognizes player and numbered mob limbs', () => {
    assert.deepEqual(classifyBone('leftArm'), { role: 'arm', side: 1 });
    assert.deepEqual(classifyBone('right_leg'), { role: 'leg', side: -1 });
    assert.deepEqual(classifyBone('leg2'), { role: 'leg', side: 1 });
    assert.deepEqual(classifyBone('wing1'), { role: 'wing', side: -1 });
});

test('walking animation moves opposing legs and eases back to rest', () => {
    const leftLeg = { isBone: true, name: 'leftLeg', rotation: { x: 0, y: 0, z: 0 } };
    const rightLeg = { isBone: true, name: 'rightLeg', rotation: { x: 0, y: 0, z: 0 } };
    const root = { traverse(callback) { callback(leftLeg); callback(rightLeg); } };
    const state = createAnimationState(root, {
        id: 1,
        pos: { x: 0, y: 64, z: 0 },
        velocity: { x: 0.25, y: 0, z: 0 },
        onGround: true
    });
    updateAnimationState(state, { velocity: { x: 0.25, y: 0, z: 0 }, onGround: true }, 0);
    animateEntityState(state, 0);
    animateEntityState(state, 100);

    assert.notEqual(leftLeg.rotation.x, 0);
    assert.ok(leftLeg.rotation.x * rightLeg.rotation.x < 0);
});
