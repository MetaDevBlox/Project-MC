import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Vec3 } from 'vec3';

import {
    CONTROL_MODE, INTENT_PRIORITY, initSurvivalControl, enterNightHold,
    refreshNightHold, exitNightHold, isNightHoldActive, getSurvivalControlState,
    recordFailedFoodSector, failedFoodSectors, intentSemanticKey, intentIsStale,
    flushSurvivalControl
} from '../lib/survival-control.js';
import {
    shouldMonitorMovement
} from '../lib/brainstem.js';
import {
    assessShelterExit, enumerateFoodSources
} from '../lib/actions.js';
import {
    inspectStableSurface
} from '../lib/perception.js';
import {
    createFoodSearchNavigator, createImmobilityDetector, validateGroundedLesson
} from '../lib/planner.js';
import {
    actionAffordance
} from '../lib/affordances.js';
import { survivalDirective, DIRECTIVE_FAILURE_LIMIT } from '../lib/drives.js';

const solid = (name, position) => ({
    name, position: position.clone(), boundingBox: 'block',
    shapes: [[0, 0, 0, 1, 1, 1]]
});
const empty = (name, position) => ({
    name, position: position.clone(), boundingBox: 'empty', shapes: []
});

function surfaceBot({ connected = true, hostile = null } = {}) {
    const position = new Vec3(0, 65, 0);
    const bot = {
        entity: { position, height: 1.62 },
        entities: hostile ? { [hostile.id]: hostile } : {},
        health: 20,
        food: 16,
        time: { timeOfDay: 6000 },
        inventory: { items: () => [], slots: [] },
        canDigBlock: () => true,
        blockAt(pos) {
            const x = Math.floor(pos.x), y = Math.floor(pos.y), z = Math.floor(pos.z);
            if (y === 64 && (connected || (x === 0 && z === 0))) return solid('stone', pos);
            return empty('air', pos);
        },
        world: { raycast: () => null },
        findBlocks: () => []
    };
    return bot;
}

test('NIGHT_HOLD is one persistent interval and survives restart', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'lore-hold-'));
    await initSurvivalControl(dir);
    assert.equal(enterNightHold({
        site: { x: 1, y: 60, z: 2 }, health: 18, inventoryKey: 'dirt:8'
    }), true);
    assert.equal(enterNightHold({ site: { x: 1, y: 60, z: 2 } }), false,
        'equivalent hold refreshes instead of creating another interval');
    assert.equal(isNightHoldActive(), true);
    await flushSurvivalControl();
    await initSurvivalControl(dir);
    assert.equal(getSurvivalControlState().mode, CONTROL_MODE.NIGHT_HOLD);
    refreshNightHold({ health: 18, inventoryKey: 'dirt:8' });
    assert.equal(exitNightHold('daylight_threshold'), true);
    assert.equal(isNightHoldActive(), false);
});

test('bounded underground shelter failures become one safest-cavity hold', () => {
    const directive = survivalDirective({
        night: true,
        sheltered: false,
        underground: true,
        inWater: false,
        placeableBlocks: 14,
        food: 11,
        hasEdible: false,
        failureStreaks: { build_shelter: DIRECTIVE_FAILURE_LIMIT }
    });
    assert.equal(directive.action, 'idle');
    assert.equal(directive.args.safestAvailableCavity, true);
    assert.equal(directive.force, true);
});

test('bounded shelter failures also hold a dry cavity through dusk', () => {
    const directive = survivalDirective({
        night: false,
        duskSoon: true,
        hasHome: false,
        sheltered: false,
        underground: true,
        inWater: false,
        placeableBlocks: 14,
        food: 11,
        hasEdible: false,
        failureStreaks: { build_shelter: DIRECTIVE_FAILURE_LIMIT }
    });
    assert.equal(directive.action, 'idle');
    assert.equal(directive.args.safestAvailableCavity, true);
    assert.match(directive.reason, /instead of relocating into darkness/);
});

test('persisted nearby shelter cooldown restores safest-cavity hold after restart', () => {
    const directive = survivalDirective({
        night: true,
        sheltered: false,
        underground: true,
        inWater: false,
        shelterSiteCoolingDown: true,
        placeableBlocks: 14,
        food: 11,
        hasEdible: false,
        failureStreaks: {}
    });
    assert.equal(directive.action, 'idle');
    assert.equal(directive.args.safestAvailableCavity, true);
});

test('intentional shelter hold is excluded from unstick monitoring', () => {
    assert.equal(shouldMonitorMovement({
        action: 'idle', travelling: true, holding: true
    }), false);
    assert.equal(shouldMonitorMovement({
        action: 'explore', travelling: true, holding: false
    }), true, 'real commanded travel remains monitored');
});

test('equivalent flee and shelter intents have stable semantic keys', () => {
    assert.equal(
        intentSemanticKey('flee', {
            threatId: 7, threatClass: 'skeleton', escapeObjective: 'break_line_of_sight'
        }),
        intentSemanticKey('flee', {
            threatId: 7, threatClass: 'skeleton', escapeObjective: 'break_line_of_sight',
            distance: 3
        })
    );
    assert.equal(
        intentSemanticKey('build_shelter', { reuse: true }),
        intentSemanticKey('build_shelter', { reuse: true })
    );
});

test('stale flee intent is rejected after expiry, revision, or threat disappearance', () => {
    const base = {
        action: 'flee', expiresAt: 5000, stateRevision: 4
    };
    assert.equal(intentIsStale(base, { now: 5001, revision: 4 }), true);
    assert.equal(intentIsStale(base, { now: 4000, revision: 5 }), true);
    assert.equal(intentIsStale(base, {
        now: 4000, revision: 4, threatExists: false
    }), true);
});

test('verified shelter exit stays closed near a hostile and opens in safe daylight', () => {
    const skeleton = {
        id: 9, name: 'skeleton', type: 'hostile', position: new Vec3(4, 65, 0)
    };
    assert.equal(assessShelterExit(surfaceBot({ hostile: skeleton })).safe, false);
    const safe = assessShelterExit(surfaceBot());
    assert.equal(safe.safe, true);
    assert.equal(safe.reason, 'safe_exit_window');
});

test('one open-sky block is not stable surface; connected dry ground is', () => {
    const ledge = inspectStableSurface(surfaceBot({ connected: false }));
    assert.equal(ledge.stable, false);
    assert.equal(ledge.reason, 'insufficient_connected_ground');
    const patch = inspectStableSurface(surfaceBot({ connected: true }));
    assert.equal(patch.stable, true);
    assert.ok(patch.connected >= 6);
});

test('unified food search includes inventory, drops, forage, and land prey', () => {
    const bot = surfaceBot();
    bot.inventory.items = () => [{ name: 'apple', count: 1 }];
    const drop = {
        id: 4, name: 'item', type: 'object', position: new Vec3(2, 65, 0),
        getDroppedItem: () => ({ name: 'beef', count: 1 })
    };
    const cow = {
        id: 5, name: 'cow', type: 'animal', position: new Vec3(5, 65, 0)
    };
    bot.entities = { 4: drop, 5: cow };
    const bushPos = new Vec3(3, 65, 1);
    bot.findBlocks = () => [bushPos];
    const originalBlockAt = bot.blockAt;
    bot.blockAt = pos => pos.equals(bushPos)
        ? {
            ...empty('sweet_berry_bush', pos),
            metadata: 3,
            getProperties: () => ({ age: 3 })
        }
        : originalBlockAt(pos);
    const types = enumerateFoodSources(bot).map(source => source.type);
    for (const expected of ['inventory', 'drop', 'forage', 'land_animal']) {
        assert.ok(types.includes(expected), `missing ${expected}`);
    }
});

test('empty food sectors persist across restart and expire normally', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'lore-sector-'));
    await initSurvivalControl(dir);
    recordFailedFoodSector({
        sector: 3, until: Date.now() + 60_000, reason: 'empty_food_sector'
    });
    await flushSurvivalControl();
    await initSurvivalControl(dir);
    assert.equal(failedFoodSectors().some(x => x.sector === 3), true);

    let now = 1000;
    const search = createFoodSearchNavigator({
        now: () => now,
        blockedSectors: [{ sector: 0, until: 2000 }]
    });
    const selected = search.begin({ x: 0, z: 0 });
    assert.notEqual(selected.sector, 0);
    now = 2001;
    const fresh = createFoodSearchNavigator({
        now: () => now,
        blockedSectors: [{ sector: 0, until: 2000 }]
    });
    assert.equal(fresh.begin({ x: 0, z: 0 }).sector, 0);
});

test('emergency survival hides creative blueprint and skill authoring', () => {
    assert.equal(actionAffordance({
        emergencySurvival: true
    }, 'design_blueprint').ready, false);
    assert.equal(actionAffordance({
        emergencySurvival: false
    }, 'design_blueprint').ready, true);
    assert.equal(actionAffordance({
        emergencySurvival: true
    }, 'write_skill').ready, false);
    assert.equal(actionAffordance({
        emergencySurvival: false
    }, 'write_skill').ready, true);
});

test('contradictory lessons are rejected and grounded ones remain tentative', () => {
    assert.equal(validateGroundedLesson(
        'Darkness provides light and safety.'
    ).accepted, false);
    const grounded = validateGroundedLesson(
        'The last hunt produced no food, so this sector is weak evidence.',
        { sourceAction: 'hunt_food', evidence: 'foodGained=0' }
    );
    assert.equal(grounded.accepted, true);
    assert.equal(grounded.tentative, true);
    assert.ok(grounded.confidence < 1);
});

test('navigation intent hierarchy is strictly ordered', () => {
    // SUFFOCATION and CONSTRUCTION were duplicate names for DROWNING and
    // COMMITTED_CONSTRUCTION that no source ever resolved to; the survivors carry
    // the same ordering.
    assert.ok(INTENT_PRIORITY.IMMEDIATE_THREAT > INTENT_PRIORITY.SHELTER_BREACH);
    assert.ok(INTENT_PRIORITY.SHELTER_BREACH > INTENT_PRIORITY.NIGHT_HOLD);
    assert.ok(INTENT_PRIORITY.FOOD_RECOVERY > INTENT_PRIORITY.NIGHT_HOLD);
    assert.ok(INTENT_PRIORITY.NIGHT_HOLD > INTENT_PRIORITY.COMMITTED_CONSTRUCTION);
    assert.ok(INTENT_PRIORITY.COMMITTED_CONSTRUCTION > INTENT_PRIORITY.GENERAL);
});

test('intentional hold periods never count as no-progress loops', () => {
    const detector = createImmobilityDetector({ limit: 2 });
    assert.equal(detector.record({ distance: 0, expectedStationary: true }), false);
    assert.equal(detector.record({ distance: 0, expectedStationary: true }), false);
    assert.equal(detector.stalled(), 0);
    assert.equal(detector.record({ distance: 0, expectedStationary: false }), false);
    assert.equal(detector.record({ distance: 0, expectedStationary: false }), true);
});

// World daylight is not local safety. A pack of hostiles standing under a dark
// canopy just outside the twelve-block entrance check used to read as a "safe exit
// window", and the agent opened its shelter into them.
test('a verified shelter stays shut when the ground around it is dangerous', () => {
    const pack = {};
    for (let id = 1; id <= 3; id++) {
        pack[id] = {
            id, name: 'zombie', type: 'hostile',
            position: new Vec3(14, 65, id)      // beyond the entrance radius, inside the pocket
        };
    }
    const bot = surfaceBot();
    bot.entities = pack;

    const decision = assessShelterExit(bot);
    assert.equal(decision.safe, false);
    assert.equal(decision.reason, 'local_conditions_dangerous');
});
