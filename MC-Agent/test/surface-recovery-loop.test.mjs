import test from 'node:test';
import assert from 'node:assert/strict';
import vec3Pkg from 'vec3';

import {
    executeAction, estimateLocalSurfaceY, isDrySurfacePosition,
    isUnderground, needsSurfaceRecovery
} from '../lib/actions.js';
import { survivalDirective } from '../lib/drives.js';
import { fallbackActionReady } from '../lib/planner.js';
import { classifyPosition, POSITION_KIND, visibleBlockCandidates } from '../lib/perception.js';
import {
    initSurvivalControl, beginSurfaceRecovery, updateSurfaceRecovery,
    getSurfaceRecovery, endSurfaceRecovery, flushSurvivalControl
} from '../lib/survival-control.js';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const { Vec3 } = vec3Pkg;

function terrainBot({ feetY = 64, shaft = false } = {}) {
    const position = new Vec3(0, feetY, 0);
    const air = pos => ({ name: 'air', boundingBox: 'empty', position: pos.clone(), shapes: [] });
    const stone = pos => ({
        name: 'stone', boundingBox: 'block', position: pos.clone(),
        shapes: [[0, 0, 0, 1, 1, 1]]
    });
    return {
        entity: { position },
        game: { minY: -64, height: 384 },
        inventory: { items: () => [] },
        blockAt(pos) {
            const x = Math.floor(pos.x), y = Math.floor(pos.y), z = Math.floor(pos.z);
            if (shaft && x === 0 && z === 0) return y <= feetY - 1 ? stone(pos) : air(pos);
            const terrainTop = shaft ? 63 : feetY - 1;
            return y <= terrainTop ? stone(pos) : air(pos);
        }
    };
}

test('an open vertical shaft is below the surface even with clear sky overhead', () => {
    const bot = terrainBot({ feetY: 36, shaft: true });
    assert.equal(isUnderground(bot), false, 'the legacy overhead-only signal demonstrates the regression');
    assert.equal(estimateLocalSurfaceY(bot), 64);
    assert.equal(needsSurfaceRecovery(bot), true);
    assert.equal(isDrySurfacePosition(bot), false,
        'a stone floor at Y36 is not surface ground when nearby terrain is at Y64');
});

test('ordinary flat ground remains a valid dry surface', () => {
    const bot = terrainBot({ feetY: 64 });
    assert.equal(estimateLocalSurfaceY(bot), 64);
    assert.equal(needsSurfaceRecovery(bot), false);
    assert.equal(isDrySurfacePosition(bot), true);
});

test('a shallow bank or depression remains surface instead of becoming an imaginary mine', () => {
    const bot = terrainBot({ feetY: 64 });
    const original = bot.blockAt.bind(bot);
    bot.blockAt = pos => {
        if ((Math.abs(pos.x) >= 1 || Math.abs(pos.z) >= 1) && pos.y <= 65) {
            return { name: 'dirt', boundingBox: 'block', position: pos.clone(), shapes: [[0, 0, 0, 1, 1, 1]] };
        }
        return original(pos);
    };
    assert.equal(classifyPosition(bot), POSITION_KIND.SURFACE);
    assert.equal(needsSurfaceRecovery(bot), false);
});

test('actual water is classified from the body cells, not inferred from oxygen noise', () => {
    const bot = terrainBot({ feetY: 64 });
    const original = bot.blockAt.bind(bot);
    bot.blockAt = pos => pos.y === 64
        ? { name: 'water', boundingBox: 'empty', position: pos.clone(), shapes: [] }
        : original(pos);
    assert.equal(classifyPosition(bot), POSITION_KIND.WATER);
    assert.equal(needsSurfaceRecovery(bot), true);
});

// What the mind is TOLD about the world still requires line of sight — this is the
// epistemic firewall, and it is separate from what the body may walk to and harvest
// (reachableBlockCandidates). Perception now casts the ray itself rather than
// delegating to mineflayer's bot.canSeeBlock, whose range is measured to the block
// corner while aimed at the block centre.
test('resource perception excludes chunk-known blocks behind terrain', () => {
    const visible = new Vec3(6, 64, 0);
    const hidden = new Vec3(24, 58, 0);
    const wall = new Vec3(3, 62, 0);
    const bot = {
        entity: { position: new Vec3(0.5, 64, 0.5), height: 1.62 },
        findBlocks: () => [visible, hidden],
        blockAt: pos => ({ name: 'oak_log', boundingBox: 'block', position: pos }),
        world: {
            // The ray reaches the near trunk; the far one is stopped by terrain.
            raycast: (_from, _dir, range) => range > 20
                ? { position: wall }
                : { position: visible }
        }
    };
    assert.deepEqual(visibleBlockCandidates(bot, {
        matching: block => block?.name === 'oak_log', maxDistance: 32, count: 8
    }).map(block => block.position), [visible]);
});

test('exploration reports no progress when pathfinder resolves without movement', async () => {
    const bot = terrainBot({ feetY: 64 });
    bot.pathfinder = {
        movements: { canDig: false },
        goto: async () => {},
        setGoal: () => {}
    };
    const result = await executeAction(bot, 'explore', { x: 32, z: 0 }, {});
    assert.equal(result.status, 'no_progress');
    assert.equal(result.details.destinationReached, false);
    assert.equal(result.details.distanceMoved, 0);
    assert.ok(result.details.distanceToTarget > 3);
});

test('stale mining fallbacks expire when the required pickaxe is gone', () => {
    assert.equal(fallbackActionReady('mine_stone', []), false);
    assert.equal(fallbackActionReady('mine_tunnel', [{ name: 'sand', count: 3 }]), false);
    assert.equal(fallbackActionReady('mine_stone', [{ name: 'wooden_pickaxe', count: 1 }]), true);
    assert.equal(fallbackActionReady('mine_iron', [{ name: 'wooden_pickaxe', count: 1 }]), false);
    assert.equal(fallbackActionReady('mine_iron', [{ name: 'stone_pickaxe', count: 1 }]), true);
    assert.equal(fallbackActionReady('gather_wood', []), true);
});

test('daylight enforces the missing tool dependency but returns agency after it is met', () => {
    const base = {
        hasHome: false, placeableBlocks: 3, food: 20, hasEdible: true,
        night: false, sheltered: false
    };
    const wood = survivalDirective(base);
    assert.equal(wood.action, 'gather_wood');
    assert.notEqual(wood.advisory, true, 'wood is a physical prerequisite, not an optional mining suggestion');

    const craft = survivalDirective({ ...base, canCraftPickaxe: true });
    assert.equal(craft.action, 'craft_tools');
    assert.notEqual(craft.advisory, true);

    const ready = survivalDirective({ ...base, hasPickaxe: true });
    assert.equal(ready.action, 'mine_stone');
    assert.equal(ready.advisory, true, 'once equipped, the model may choose its own productive next goal');
});

test('any empty-handed underground night state refuses to deepen the shaft', () => {
    const directive = survivalDirective({
        hasHome: false, placeableBlocks: 0, food: 20, hasEdible: false,
        night: true, sheltered: false, recentRespawn: false, underground: true,
        hasPickaxe: false, canCraftPickaxe: false
    });
    assert.equal(directive.action, 'idle');
    assert.equal(directive.force, true);
    assert.match(directive.reason, /refusing to dig deeper/i);
});

// THE LIVE DEATH. `underground` is `needsSurfaceRecovery(bot)`, which is also true
// while actually submerged (perception.js POSITION_KIND.WATER) — so the rule above
// was ALSO forcing a drowning agent to hold perfectly still with 0 blocks. `idle` is
// a hard no-op (actions.js `case 'idle': default: break;`), so nothing ever called
// goToSurface's carve-out escape; only the GASP reflex fired, which buys a breath but
// never relocates the body. The agent died "doing idle" mid-drown. Holding a sealed
// cavity is correct when buried in solid rock; it is fatal when the danger is water,
// not rock, because there is no cavity to hold — the body is filling with water right
// now regardless of what it stands on.
test('drowning with nothing to seal with escapes toward the surface instead of holding position', () => {
    const directive = survivalDirective({
        hasHome: false, placeableBlocks: 0, food: 20, hasEdible: false,
        night: true, sheltered: false, recentRespawn: false, underground: true,
        inWater: true, hasPickaxe: false, canCraftPickaxe: false
    });
    assert.notEqual(directive.action, 'idle', 'a drowning agent must never be told to hold still');
    assert.equal(directive.action, 'explore');
    assert.equal(directive.args?.safeGround, true, 'explore must be told to route through goToSurface, not wander horizontally');
    assert.equal(directive.force, true);
});

test('drowning while carrying plenty of blocks still escapes rather than trying to wall in underwater', () => {
    const directive = survivalDirective({
        hasHome: false, placeableBlocks: 40, food: 20, hasEdible: false,
        night: true, sheltered: false, recentRespawn: false, underground: true,
        inWater: true, hasPickaxe: false, canCraftPickaxe: false
    });
    assert.equal(directive.action, 'explore', 'blocks cannot seal out water that is already filling the cell');
    assert.equal(directive.args?.safeGround, true);
});

test('an active surface recovery episode owns daylight planning ahead of food and exploration', () => {
    const directive = survivalDirective({
        hasHome: false, placeableBlocks: 40, food: 2, hasEdible: false,
        night: false, underground: true, forageNearby: true,
        surfaceRecoveryActive: true
    });
    assert.equal(directive.action, 'explore');
    assert.deepEqual(directive.args, { safeGround: true, survivalRecovery: true });
    assert.equal(directive.force, true);
});

test('surface recovery altitude floor is monotonic until explicit verified release', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'lore-surface-recovery-'));
    await initSurvivalControl(dir);
    beginSurfaceRecovery({ x: 1, y: 44, z: 2 }, 'test');
    updateSurfaceRecovery({ x: 2, y: 48, z: 2 });
    updateSurfaceRecovery({ x: 2, y: 45, z: 3 });
    assert.equal(getSurfaceRecovery().floorY, 48);
    assert.equal(endSurfaceRecovery('verified_stable_surface'), true);
    assert.equal(getSurfaceRecovery(), null);
    await flushSurvivalControl();
    await fs.rm(dir, { recursive: true, force: true });
});
