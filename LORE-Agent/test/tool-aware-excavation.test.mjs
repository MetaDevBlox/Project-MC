import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { Vec3 } from 'vec3';

import {
    canHarvestBlock, emergencyBunkerEntryPlan, findEmergencyShelterSite, isGravityBlockName,
    withPathfinderDigging
} from '../lib/actions.js';

function solid(name, harvestTools = undefined) {
    return {
        name, boundingBox: 'block', position: new Vec3(0, 0, 0),
        ...(harvestTools ? { harvestTools } : {})
    };
}

test('hand-harvestable dirt is distinct from breakable but uncollectable stone', () => {
    const bareHands = { inventory: { items: () => [] } };
    assert.equal(canHarvestBlock(bareHands, solid('dirt')), true);
    assert.equal(canHarvestBlock(bareHands, solid('sand')), true);
    assert.equal(canHarvestBlock(bareHands, solid('stone', { 100: true, 101: true })), false);
    assert.equal(canHarvestBlock(bareHands, solid('sandstone', { 100: true, 101: true })), false);
});

test('a carried qualifying pickaxe makes stone collectable before descent', () => {
    const bot = { inventory: { items: () => [{ name: 'wooden_pickaxe', type: 100 }] } };
    assert.equal(canHarvestBlock(bot, solid('stone', { 100: true, 101: true })), true);
    assert.equal(canHarvestBlock(bot, solid('iron_ore', { 200: true })), false,
        'a wooden pick must not authorize destroying ore it cannot harvest');
});

function flatSurfaceBot(material, tool = null) {
    return {
        entity: { position: new Vec3(0, 64, 0) },
        inventory: { items: () => tool ? [tool] : [] },
        canDigBlock: block => block?.boundingBox === 'block',
        blockAt(pos) {
            const p = pos.floored();
            if (p.y > 63) return { name: 'air', boundingBox: 'empty', position: p };
            return {
                name: material, boundingBox: 'block', position: p,
                ...(material === 'stone' ? { harvestTools: { 100: true } } : {})
            };
        }
    };
}

test('new bunkers accept hand-harvestable earth but reject empty-handed stone', () => {
    assert.ok(findEmergencyShelterSite(flatSurfaceBot('dirt'), null, 1));
    assert.equal(findEmergencyShelterSite(flatSurfaceBot('stone'), null, 1), null);
    assert.ok(findEmergencyShelterSite(flatSurfaceBot('stone', {
        name: 'wooden_pickaxe', type: 100, count: 1
    }), null, 1));
});

test('the emergency entry is a diagonal stair and never a straight-down shaft', () => {
    const start = new Vec3(-2, 69, -5);
    const plan = emergencyBunkerEntryPlan(start, [1, 0], 3);
    assert.deepEqual(plan.map(step => [step.feet.x, step.feet.y, step.feet.z]), [
        [-1, 68, -5], [0, 67, -5], [1, 66, -5]
    ]);
    assert.ok(plan.every(step => step.feet.x !== start.x || step.feet.z !== start.z),
        'no tread may occupy the original vertical column');
    assert.ok(plan.every((step, index) => step.feet.y === start.y - index - 1));
});

test('sand, gravel, and concrete powder are rejected as excavation structure', () => {
    for (const name of ['sand', 'red_sand', 'gravel', 'white_concrete_powder']) {
        assert.equal(isGravityBlockName(name), true, name);
    }
    assert.equal(isGravityBlockName('sandstone'), false);
    assert.equal(isGravityBlockName('dirt'), false);
});

test('surface navigation disables pathfinder mining only for the bounded operation', async () => {
    const movements = { canDig: true };
    const goals = [];
    const bot = { pathfinder: { movements, setGoal: goal => goals.push(goal) } };
    await assert.rejects(withPathfinderDigging(bot, false, async () => {
        assert.equal(movements.canDig, false);
        throw new Error('route failed');
    }), /route failed/);
    assert.equal(movements.canDig, true, 'later deliberate mining must regain its policy');
    assert.deepEqual(goals, [], 'an ordinary failure must not cancel a newer reflex route');

    await assert.rejects(withPathfinderDigging(bot, false, async () => {
        throw new Error('explore timed out after 1ms');
    }), /timed out/);
    assert.deepEqual(goals, [], 'the compatibility wrapper cannot cancel the navigation executive');
});

test('tool and direction contracts are wired into every excavation entry point', async () => {
    const src = await fs.readFile(new URL('../lib/actions.js', import.meta.url), 'utf8');
    const clearStart = src.indexOf('async function clearSafeBunkerCell');
    const clearEnd = src.indexOf('async function sealCurrentPocket', clearStart);
    const clearBody = src.slice(clearStart, clearEnd);
    assert.match(clearBody, /canHarvestBlock\(bot, block\)/);

    const shelterStart = src.indexOf('async function excavateEmergencyBunker');
    const shelterEnd = src.indexOf('async function enterKnownBunker', shelterStart);
    const shelterBody = src.slice(shelterStart, shelterEnd);
    assert.match(shelterBody, /emergencyBunkerEntryPlan/);
    assert.doesNotMatch(shelterBody, /offset\(0, -1, 0\)/,
        'emergency shelter must not dig the block directly below the body');

    const gatherStart = src.indexOf("case 'gather_wood':");
    const gatherEnd = src.indexOf("case 'mine_stone':", gatherStart);
    const gatherBody = src.slice(gatherStart, gatherEnd);
    assert.ok(gatherBody.indexOf('goToSurface(bot)') < gatherBody.indexOf('findResourceTargets('),
        'wood search must surface before scanning for trees');

    const exploreStart = src.indexOf("case 'explore':");
    const exploreEnd = src.indexOf("case 'use_skill':", exploreStart);
    const exploreBody = src.slice(exploreStart, exploreEnd);
    assert.match(exploreBody, /bodyNavigate\(bot/,
        'ordinary exploration must use the navigation executive');
});

test('pathfinding and unstick cannot hand-mine uncollectable stone', async () => {
    const [boot, actions, brainstem] = await Promise.all([
        fs.readFile(new URL('../bot.js', import.meta.url), 'utf8'),
        fs.readFile(new URL('../lib/actions.js', import.meta.url), 'utf8'),
        fs.readFile(new URL('../lib/brainstem.js', import.meta.url), 'utf8')
    ]);
    assert.match(boot, /movements\.canDig\s*=\s*false/);

    const recovery = actions.slice(
        actions.indexOf('async function stuckRecovery'),
        actions.indexOf('// Pressure relief', actions.indexOf('async function stuckRecovery'))
    );
    assert.match(recovery, /canHarvestBlock\(bot, blk\)/);
    assert.match(recovery, /!isGravityBlockName\(blk\.name\)/);

    const obstruction = brainstem.slice(brainstem.indexOf('async function mineObstructionAhead'));
    assert.match(obstruction, /canHarvestBlock\(bot, blk\)/);
    assert.match(obstruction, /!isGravityBlockName\(blk\.name\)/);
});
