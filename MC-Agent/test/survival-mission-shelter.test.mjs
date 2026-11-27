import test from 'node:test';
import assert from 'node:assert/strict';
import { Vec3 } from 'vec3';

import {
    inspectEmergencyShelter, isProtectedShelter, rejectShelterSite,
    shelterSiteRejected, shelterState, openShelterDoorway, isSealedIn
} from '../lib/actions.js';

const block = (name, position, solid = true) => ({
    name,
    position: position.clone(),
    boundingBox: solid ? 'block' : 'empty',
    shapes: solid ? [[0, 0, 0, 1, 1, 1]] : []
});

function bunkerBot({ roof = true, openSide = false, waterInside = false, entities = {} } = {}) {
    const feet = new Vec3(0, 64, 0);
    const solids = new Set(['0,63,0']);
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        if (openSide && dx === 1 && dz === 0) continue;
        solids.add(`${dx},64,${dz}`);
        solids.add(`${dx},65,${dz}`);
    }
    if (roof) solids.add('0,66,0');
    const bot = {
        entity: { position: feet, height: 1.62 },
        entities,
        inventory: { items: () => [] },
        canDigBlock: () => true,
        blockAt(pos) {
            const key = `${Math.floor(pos.x)},${Math.floor(pos.y)},${Math.floor(pos.z)}`;
            if (waterInside && key === '0,64,0') return block('water', pos, false);
            return solids.has(key) ? block('stone', pos) : block('air', pos, false);
        },
        world: { raycast: () => null }
    };
    bot._solids = solids;
    return bot;
}

test('emergency shelter requires measured floor, roof, walls, dry interior, and an exit', () => {
    const report = inspectEmergencyShelter(bunkerBot());
    assert.equal(report.valid, true);
    assert.equal(report.floorVerified, true);
    assert.equal(report.roofVerified, true);
    assert.equal(report.wallsVerified, true);
    assert.equal(report.entranceSecured, true);
    assert.equal(report.waterIntrusion, false);
});

test('a time lease or previous shelter success cannot bless missing physical cover', () => {
    shelterState.until = Date.now() + 60_000;
    shelterState.site = { x: 0, y: 64, z: 0 };
    const bot = bunkerBot({ roof: false });
    assert.equal(inspectEmergencyShelter(bot).missing.includes('solid_roof'), true);
    assert.equal(isProtectedShelter(bot), false);
});

test('open, flooded, and creeper-threatened pockets fail shelter verification', () => {
    assert.equal(inspectEmergencyShelter(bunkerBot({ openSide: true })).valid, false);
    assert.equal(inspectEmergencyShelter(bunkerBot({ waterInside: true })).valid, false);
    const creeper = {
        id: 9, name: 'creeper', type: 'hostile', position: new Vec3(3, 64, 0)
    };
    const report = inspectEmergencyShelter(bunkerBot({ entities: { 9: creeper } }));
    assert.equal(report.valid, false);
    assert.equal(report.creeperThreat, true);
});

test('failed shelter coordinates are excluded from immediate retry', () => {
    const site = new Vec3(901, 64, -337);
    assert.equal(shelterSiteRejected(site), false);
    rejectShelterSite(site);
    assert.equal(shelterSiteRejected(site), true);
});

test('a daylight action can physically reopen a verified sealed shelter', async () => {
    const bot = bunkerBot();
    bot.registry = { blocksByName: { water: { id: 9 } } };
    bot.pathfinder = {
        movements: {
            canDig: false,
            liquidCost: 1,
            allow1by1towers: false,
            allowParkour: false,
            allowSprinting: false,
            scafoldingBlocks: [],
            blocksToAvoid: new Set()
        },
        async goto(goal) {
            bot.entity.position = new Vec3(goal.x, goal.y, goal.z);
        },
        setGoal() {}
    };
    bot.on = () => {};
    bot.removeListener = () => {};
    bot.dig = async target => {
        const p = target.position;
        bot._solids.delete(`${p.x},${p.y},${p.z}`);
    };

    assert.equal(isSealedIn(bot), true);
    assert.equal(await openShelterDoorway(bot), true);
    assert.equal(isSealedIn(bot), false);
    assert.equal(bot._solids.has('1,64,0'), false);
    assert.equal(bot._solids.has('1,65,0'), false);
});
