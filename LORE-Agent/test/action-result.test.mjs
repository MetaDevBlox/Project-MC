import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';

import {
    ACTION_STATUS, beginActionRun, beginActionStep, completeActionStep,
    failPrecondition, failActionStep, noProgressActionStep, inventorySnapshot, inventoryDeltas,
    positionDelta, vitalSnapshot, vitalDeltas, entitySnapshot, entityDeltas,
    observeBlockChanges
} from '../lib/action-result.js';
import { executeAction, isDroppedItemEntity } from '../lib/actions.js';

test('an action run preserves requested action and records delegated motor work', () => {
    const run = beginActionRun('hunt_food');
    beginActionStep(run, 'hunt_food');
    const explore = beginActionStep(run, 'explore');
    const result = completeActionStep(run, explore, { destinationReached: true });

    assert.equal(result.requestedAction, 'hunt_food');
    assert.equal(result.actualAction, 'explore');
    assert.equal(result.status, ACTION_STATUS.COMPLETED);
    assert.deepEqual(result.trace.map(x => [x.action, x.status]), [
        ['hunt_food', 'delegated'],
        ['explore', 'completed']
    ]);
});

test('precondition failure is explicit and does not depend on elapsed milliseconds', () => {
    const run = beginActionRun('mine_tunnel');
    const step = beginActionStep(run, 'mine_tunnel');
    const result = failPrecondition(run, step, 'no adjacent rock face');

    assert.equal(result.status, ACTION_STATUS.PRECONDITION_FAILED);
    assert.equal(result.reason, 'no adjacent rock face');
});

test('an attempted action that achieved nothing is not labelled completed', () => {
    const run = beginActionRun('hunt_food');
    const step = beginActionStep(run, 'hunt_food');
    const result = noProgressActionStep(run, step, 'target yielded no food', { foodSecured: false });

    assert.equal(result.status, ACTION_STATUS.NO_PROGRESS);
    assert.equal(result.reason, 'target yielded no food');
    assert.equal(result.details.foodSecured, false);
    assert.equal(result.trace[0].status, ACTION_STATUS.NO_PROGRESS);
});

test('inventory deltas preserve item identity when crafting reduces total count', () => {
    const before = inventorySnapshot([
        { name: 'cobblestone', count: 3 },
        { name: 'stick', count: 2 }
    ]);
    const after = inventorySnapshot([{ name: 'stone_pickaxe', count: 1 }]);

    assert.deepEqual(inventoryDeltas(before, after), {
        cobblestone: -3,
        stick: -2,
        stone_pickaxe: 1
    });
});

test('position and vital deltas are typed, rounded, and directional', () => {
    assert.deepEqual(positionDelta(
        { x: 1, y: 64, z: -2 },
        { x: 4, y: 65, z: 2 }
    ), {
        from: { x: 1, y: 64, z: -2 },
        to: { x: 4, y: 65, z: 2 },
        dx: 3, dy: 1, dz: 4, distance: 5.1
    });
    // Raw Mineflayer oxygenLevel is deliberately not trusted: older versions can
    // overwrite it with another entity's air metadata. Self-air integration is
    // covered by self-oxygen.test; delta arithmetic remains independently typed.
    const before = vitalSnapshot({ health: 20, food: 14, oxygenLevel: 20 });
    const after = vitalSnapshot({ health: 16.5, food: 15, oxygenLevel: 18 });
    assert.deepEqual(vitalDeltas(before, after), { health: -3.5, food: 1, oxygen: 0 });
    assert.deepEqual(vitalDeltas(
        { health: 20, food: 14, oxygen: 20 },
        { health: 16.5, food: 15, oxygen: 18 }
    ), { health: -3.5, food: 1, oxygen: -2 });
});

test('entity deltas preserve which observed entities appeared and disappeared', () => {
    const before = entitySnapshot({
        1: { id: 1, name: 'zombie', type: 'hostile', position: { x: 1, y: 2, z: 3 } }
    });
    const after = entitySnapshot({
        2: { id: 2, username: 'Steve', type: 'player', position: { x: 4, y: 5, z: 6 } }
    });
    const delta = entityDeltas(before, after);
    assert.equal(delta.disappeared[0].name, 'zombie');
    assert.equal(delta.appeared[0].name, 'Steve');
});

test('block observation is scoped to one action and capped', () => {
    const bot = new EventEmitter();
    const observer = observeBlockChanges(bot, 1);
    bot.emit('blockUpdate',
        { name: 'stone', position: { x: 1, y: 2, z: 3 } },
        { name: 'air', position: { x: 1, y: 2, z: 3 } });
    bot.emit('blockUpdate',
        { name: 'dirt', position: { x: 2, y: 2, z: 3 } },
        { name: 'air', position: { x: 2, y: 2, z: 3 } });
    const changes = observer.stop();
    bot.emit('blockUpdate',
        { name: 'grass_block', position: { x: 3, y: 2, z: 3 } },
        { name: 'air', position: { x: 3, y: 2, z: 3 } });

    assert.deepEqual(changes, [{
        position: { x: 1, y: 2, z: 3 }, from: 'stone', to: 'air'
    }]);
    assert.equal(observer.stop().length, 1, 'stopping twice is safe and records nothing later');
});

test('executeAction returns a typed precondition result when the bot is not spawned', async () => {
    const result = await executeAction({}, 'explore', {}, {});
    assert.equal(result.status, ACTION_STATUS.PRECONDITION_FAILED);
    assert.equal(result.requestedAction, 'explore');
    assert.equal(result.actualAction, 'explore');
});

test('unexpected executor errors are attached to the run and rethrown', async () => {
    const error = new Error('skill exploded');
    const bot = {
        entity: { position: {} },
        pathfinder: { setGoal() {} }
    };
    const deps = { skills: { async runSkill() { throw error; } } };

    await assert.rejects(
        executeAction(bot, 'use_skill', { name: 'broken_skill' }, deps),
        err => {
            assert.equal(err, error);
            assert.equal(err.actionResult.status, ACTION_STATUS.FAILED);
            assert.equal(err.actionResult.actualAction, 'use_skill');
            return true;
        }
    );
});

test('failActionStep records a stable failure reason', () => {
    const run = beginActionRun('explore');
    const step = beginActionStep(run, 'explore');
    const result = failActionStep(run, step, new Error('path timed out'));
    assert.equal(result.status, ACTION_STATUS.FAILED);
    assert.equal(result.reason, 'path timed out');
});

test('dropped item recognition covers Mineflayer item entity shapes only', () => {
    assert.equal(isDroppedItemEntity({ name: 'item' }), true);
    assert.equal(isDroppedItemEntity({ name: 'item_stack' }), true);
    assert.equal(isDroppedItemEntity({ objectType: 'Item' }), true);
    assert.equal(isDroppedItemEntity({ getDroppedItem: () => ({ name: 'cobblestone' }) }), true);
    assert.equal(isDroppedItemEntity({ name: 'zombie' }), false);
});

test('dropped item recognition never touches prismarine-entity deprecated getters', () => {
    let deprecatedReads = 0;
    const entity = Object.create({
        get objectType() {
            deprecatedReads++;
            return 'Item';
        }
    });
    entity.name = 'zombie';

    assert.equal(isDroppedItemEntity(entity), false);
    assert.equal(deprecatedReads, 0);
});
