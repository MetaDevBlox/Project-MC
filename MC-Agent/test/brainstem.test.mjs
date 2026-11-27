import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createArbiter, createStuckDetector, MIN_STATE_MS, STUCK_DELTA, gaspShouldRelease, GASP_MAX_MS, gaspStep, reverseVector, shouldMonitorMovement, classifyThreat, meleeThreatResponse, suffocatingBlock, CREEPER_RANGE, SKELETON_RANGE, MELEE_RANGE } from '../lib/brainstem.js';

function wallProbe(feetBlock, headBlock) {
    return {
        entity: { position: { floored: () => ({ offset: (_x, y) => ({ y }) }) } },
        blockAt: pos => pos.y === 0 ? feetBlock : headBlock
    };
}

test('a solid in either body cell triggers wall escape, but a door does not', () => {
    const stone = { name: 'stone', boundingBox: 'block' };
    const air = { name: 'air', boundingBox: 'empty' };
    assert.equal(suffocatingBlock(wallProbe(stone, air)), stone);
    assert.equal(suffocatingBlock(wallProbe(air, stone)), stone);
    assert.equal(suffocatingBlock(wallProbe({ name: 'spruce_door', boundingBox: 'block' }, air)), null);
});

test('arbiter suppresses state switches inside the cooldown window', () => {
    let t = 1000;
    const arb = createArbiter(() => t);
    assert.equal(arb.request('flee'), true);   // first switch allowed
    t += 100;
    assert.equal(arb.request('gather'), false); // within 500ms window -> suppressed
    assert.equal(arb.request('flee'), true);    // re-affirming SAME state is always free
    t += 600;
    assert.equal(arb.request('gather'), true);  // past the window -> allowed
    assert.equal(arb.current(), 'gather');
});

test('arbiter cooldown equals max(500ms, 10 ticks)', () => {
    assert.equal(MIN_STATE_MS, 500);
});

test('stuck detector fires only after <=0.5 blocks across a 2000ms window', () => {
    const d = createStuckDetector();
    assert.equal(d.sample([0, 0, 0], 0), false);      // anchor set
    assert.equal(d.sample([0.2, 0, 0.2], 500), false); // still moving-ish, within window
    assert.equal(d.sample([0.3, 0, 0.1], 1500), false); // < 2000ms since anchor
    assert.equal(d.sample([0.3, 0, 0.1], 2100), true);  // >= 2000ms, displacement <= 0.5
});

test('stuck detector re-anchors when the bot actually moves', () => {
    const d = createStuckDetector();
    d.sample([0, 0, 0], 0);
    assert.equal(d.sample([10, 0, 0], 800), false); // moved > 0.5 -> re-anchor
    assert.equal(d.sample([10.1, 0, 0], 2900), true); // stuck again 2000ms after re-anchor (800+2100)
});

test('STUCK_DELTA is 0.5 per spec', () => {
    assert.equal(STUCK_DELTA, 0.5);
});

test('gaspShouldRelease breaks off when Y stops rising or the cap is hit (anti-fly)', () => {
    // Rising normally: keep going.
    assert.equal(gaspShouldRelease({ startedAt: 0, startY: 60, lastY: 62, y: 63 }, 1000), false);
    // Y flat for a sample while "surfacing" -> we are wedged, not swimming: release.
    assert.equal(gaspShouldRelease({ startedAt: 0, startY: 60, lastY: 62, y: 62 }, 1000), true);
    // Hard duration cap: never hold jump forever, whatever the oxygen reading says.
    assert.equal(gaspShouldRelease({ startedAt: 0, startY: 60, lastY: 62, y: 63 }, GASP_MAX_MS + 1), true);
});

test('gaspStep: engage starts a new episode holding jump', () => {
    const decision = gaspStep({ active: false, startedAt: 0, lastY: 0 }, { needs: true, y: 60, now: 1000 });
    assert.equal(decision.engage, true);
    assert.equal(decision.jump, true);
    assert.equal(decision.swim, false);
    assert.equal(decision.restored, false);
    assert.equal(decision.state.active, true);
    assert.equal(decision.state.startedAt, 1000);
    assert.equal(decision.state.lastY, 60);
});

test('gaspStep: ascending under the cap keeps jump held, no swim', () => {
    const prev = { active: true, startedAt: 1000, lastY: 60 };
    const decision = gaspStep(prev, { needs: true, y: 62, now: 1200 });
    assert.equal(decision.engage, false);
    assert.equal(decision.jump, true);
    assert.equal(decision.swim, false);
    assert.equal(decision.state.startedAt, 1000); // preserved
    assert.equal(decision.state.lastY, 62);
});

test('gaspStep: wedged (no Y progress) releases jump and swims sideways', () => {
    const prev = { active: true, startedAt: 1000, lastY: 62 };
    const decision = gaspStep(prev, { needs: true, y: 62, now: 1300 });
    assert.equal(decision.jump, false);
    assert.equal(decision.swim, true);
    assert.equal(decision.state.startedAt, 1000); // still preserved
});

test('gaspStep: GASP_MAX_MS cap is cumulative across an episode with wedge/re-engage cycling', () => {
    // Episode starts at now=0.
    let state = { active: false, startedAt: 0, lastY: 0 };
    let decision = gaspStep(state, { needs: true, y: 60, now: 0 });
    assert.equal(decision.engage, true);
    assert.equal(decision.state.startedAt, 0);
    state = decision.state;

    // Simulate a series of wedge (no ascent) ticks. startedAt must never be restamped,
    // even though each release conceptually looks like a fresh "re-engage" scenario in
    // the old buggy code.
    for (let now = 100; now <= GASP_MAX_MS; now += 100) {
        decision = gaspStep(state, { needs: true, y: 60, now }); // y never rises -> wedged
        assert.equal(decision.state.startedAt, 0, `startedAt must stay 0 at now=${now}`);
        state = decision.state;
    }

    // At/after the cap, jump must be false regardless of ascent, and startedAt is
    // still the original episode start.
    const atCap = gaspStep(state, { needs: true, y: 60, now: GASP_MAX_MS + 1 });
    assert.equal(atCap.jump, false);
    assert.equal(atCap.swim, true);
    assert.equal(atCap.state.startedAt, 0);

    // Even if Y suddenly rises (looks like ascending), the cap still forces release.
    const atCapAscending = gaspStep(state, { needs: true, y: 999, now: GASP_MAX_MS + 1 });
    assert.equal(atCapAscending.jump, false);
    assert.equal(atCapAscending.state.startedAt, 0);
});

test('gaspStep: air restored clears the episode and jump', () => {
    const prev = { active: true, startedAt: 1000, lastY: 62 };
    const decision = gaspStep(prev, { needs: false, y: 65, now: 1500 });
    assert.equal(decision.restored, true);
    assert.equal(decision.jump, false);
    assert.equal(decision.engage, false);
    assert.equal(decision.state.active, false);
    assert.equal(decision.state.startedAt, 0);
});

test('gaspStep: stays off when never drowning', () => {
    const prev = { active: false, startedAt: 0, lastY: 0 };
    const decision = gaspStep(prev, { needs: false, y: 65, now: 1500 });
    assert.equal(decision.engage, false);
    assert.equal(decision.jump, false);
    assert.equal(decision.swim, false);
    assert.equal(decision.restored, false);
    assert.equal(decision.state.active, false);
});

test('reverseVector steps backward along the facing yaw', () => {
    // yaw 0 faces -Z in mineflayer; backward is +Z.
    const [x, y, z] = reverseVector([100, 64, 100], 0, 1.5);
    assert.ok(Math.abs(x - 100) < 1e-6);
    assert.equal(y, 64);
    assert.ok(Math.abs(z - 101.5) < 1e-6);
});

// The stuck detector used to be gated on an allow-list of "long horizon" intent
// NAMES. In the live 10-minute freeze the intent was always gather_wood /
// smelt_iron / craft_tools / build_shelter — never a listed name — so the one
// reflex whose job is "you have not moved, break out" never evaluated a single
// sample while the body stood still for the entire session. Monitoring is now
// keyed on whether the body is SUPPOSED to be moving.
test('a working intent is monitored even when it is not a named journey', () => {
    for (const action of ['gather_wood', 'smelt_iron', 'craft_tools', 'build_shelter', 'flee']) {
        assert.equal(shouldMonitorMovement({ action, travelling: true }), true, `${action} must be monitored`);
    }
});

test('the journeys the old allow-list covered are still monitored', () => {
    for (const action of ['return_home', 'explore', 'recover_items', 'mine_tunnel', 'hunt_food']) {
        assert.equal(shouldMonitorMovement({ action, travelling: true }), true);
    }
});

test('an idle body is not expected to be moving', () => {
    assert.equal(shouldMonitorMovement({ action: 'idle' }), false);
    assert.equal(shouldMonitorMovement({ action: null }), false);
});

test('deliberately stationary work is not a pathfinding deadlock', () => {
    assert.equal(shouldMonitorMovement({ action: 'mine_stone', travelling: true, digging: true }), false);
    assert.equal(shouldMonitorMovement({ action: 'fight', travelling: true, fighting: true }), false);
    assert.equal(shouldMonitorMovement({ action: 'collect_items', travelling: true, collecting: true }), false);
    assert.equal(shouldMonitorMovement({ action: 'build_shelter', travelling: true, climbing: true }), false);
});

test('holding still inside sealed cover is success, not a deadlock', () => {
    assert.equal(shouldMonitorMovement({ action: 'explore', travelling: true, sheltered: true }), false);
});

test('classifyThreat honors the spec radii for the specialised threats', () => {
    assert.equal(classifyThreat('creeper', 6, 'hostile'), 'creeper');   // within 5-7
    assert.equal(classifyThreat('creeper', 9, 'hostile'), null);        // too far for creeper
    assert.equal(classifyThreat('skeleton', 14, 'hostile'), 'skeleton'); // within 15
    assert.equal(classifyThreat('skeleton', 20, 'hostile'), null);
    assert.equal(CREEPER_RANGE, 7);
    assert.equal(SKELETON_RANGE, 15);
});

test('zombies and other melee hostiles still trigger a flee (45% of prior deaths)', () => {
    assert.equal(classifyThreat('zombie', 3, 'hostile'), 'melee');
    assert.equal(classifyThreat('zombie', 12, 'hostile'), null); // outside melee range
    assert.equal(classifyThreat('spider', 5, 'hostile'), 'melee');
    assert.equal(classifyThreat('drowned', 5, 'hostile'), 'melee');
    assert.equal(MELEE_RANGE, 8);
});

test('passive mobs are never threats', () => {
    assert.equal(classifyThreat('sheep', 2, 'animal'), null);
    assert.equal(classifyThreat('llama', 2, 'animal'), null);
});

test('classifyThreat pins exact range boundaries (creeper-at-8 must be null, never melee)', () => {
    // Creeper boundary: 7 is the max, 8 is out of range
    assert.equal(classifyThreat('creeper', 7, 'hostile'), 'creeper');
    assert.equal(classifyThreat('creeper', 8, 'hostile'), null);
    // Skeleton boundary: 15 is the max, 16 is out of range
    assert.equal(classifyThreat('skeleton', 15, 'hostile'), 'skeleton');
    assert.equal(classifyThreat('skeleton', 16, 'hostile'), null);
    // Melee boundary: 8 is the max, 9 is out of range
    assert.equal(classifyThreat('zombie', 8, 'hostile'), 'melee');
    assert.equal(classifyThreat('zombie', 9, 'hostile'), null);
});

test('classifyThreat never treats friendly golems/allays as threats, even though type is "mob"', () => {
    assert.equal(classifyThreat('iron_golem', 2, 'mob'), null);
    assert.equal(classifyThreat('snow_golem', 2, 'mob'), null);
    assert.equal(classifyThreat('allay', 2, 'mob'), null);
    // Genuine hostiles still classify normally.
    assert.equal(classifyThreat('zombie', 3, 'hostile'), 'melee');
});

test('gaspStep: rising but partial air keeps the recovery episode active', () => {
    const prev = { active: true, startedAt: 1000, lastY: 62 };
    const partial = gaspStep(prev, { needs: false, oxygen: 8, y: 63, now: 1300 });
    assert.equal(partial.state.active, true);
    assert.equal(partial.restored, false);

    const full = gaspStep(partial.state, { needs: false, oxygen: 20, y: 63, now: 1400 });
    assert.equal(full.state.active, false);
    assert.equal(full.restored, true);
});

test('an armed, healthy one-on-one with an ordinary melee mob is fought deliberately', () => {
    assert.equal(meleeThreatResponse({
        name: 'zombie', distance: 7, armed: true, health: 20, nearbyThreats: 1
    }), 'fight');
    assert.equal(meleeThreatResponse({
        name: 'spider', distance: 5, armed: true, health: 16, nearbyThreats: 1
    }), 'fight');
});

test('combat policy flees when wounded, outnumbered, unarmed, or facing a high-risk melee mob', () => {
    const safe = { name: 'zombie', distance: 6, armed: true, health: 20, nearbyThreats: 1 };
    assert.equal(meleeThreatResponse({ ...safe, armed: false }), 'flee');
    assert.equal(meleeThreatResponse({ ...safe, health: 8 }), 'flee');
    assert.equal(meleeThreatResponse({ ...safe, nearbyThreats: 2 }), 'flee');
    assert.equal(meleeThreatResponse({ ...safe, name: 'drowned' }), 'flee');
    assert.equal(meleeThreatResponse({ ...safe, name: 'drowned', distance: 2 }), 'fight',
        'cornered fight-back remains available as a last resort');
});

// A body is only "deadlocked" if it is actually TRYING to travel. Without this the
// gate declared a deadlock during any stationary work: the planner's deliberate
// `await sleep(5000)` shelter back-off (planner.js "Shelter sites failed — pausing"),
// block placement, crafting, and smelting all stand still on purpose. UNSTICK would
// then interrupt navigation and, at the last rung, carve through the shelter it was
// in the middle of building.
test('standing still is only a deadlock while the body is actually travelling', () => {
    assert.equal(shouldMonitorMovement({ action: 'build_shelter', travelling: true }), true);
    assert.equal(shouldMonitorMovement({ action: 'build_shelter', travelling: false }), false);
});

test('a deliberate pause between shelter attempts is never mistaken for confinement', () => {
    // planner.js backs off for 5s after failed shelter sites; the intent stays
    // build_shelter and no navigation is in flight.
    assert.equal(shouldMonitorMovement({ action: 'build_shelter', travelling: false }), false);
});

test('travelling actions are still monitored, which is what caught the live freeze', () => {
    for (const action of ['gather_wood', 'explore', 'hunt_food', 'return_home']) {
        assert.equal(shouldMonitorMovement({ action, travelling: true }), true);
    }
});

test('the stationary-work exclusions still hold even while travelling', () => {
    assert.equal(shouldMonitorMovement({ action: 'mine_stone', travelling: true, digging: true }), false);
    assert.equal(shouldMonitorMovement({ action: 'fight', travelling: true, fighting: true }), false);
    assert.equal(shouldMonitorMovement({ action: 'explore', travelling: true, sheltered: true }), false);
});
