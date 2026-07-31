import test from 'node:test';
import assert from 'node:assert/strict';
import { attachAgentCamWorldView, serializeViewerEntity } from '../lib/agentcam-entities.js';

test('serializeViewerEntity includes dropped-stack identity and motion', () => {
    const packet = serializeViewerEntity({
        id: 17,
        name: 'item',
        type: 'object',
        position: { x: 1, y: 64, z: -3 },
        velocity: { x: 0.1, y: 0.2, z: 0.3 },
        width: 0.25,
        height: 0.25,
        yaw: 0,
        pitch: 0,
        onGround: false,
        getDroppedItem: () => ({ name: 'oak_log', displayName: 'Oak Log', count: 7 })
    });

    assert.deepEqual(packet.item, { name: 'oak_log', displayName: 'Oak Log', count: 7 });
    assert.deepEqual(packet.velocity, { x: 0.1, y: 0.2, z: 0.3 });
    assert.equal(packet.onGround, false);
});

test('serializeViewerEntity tolerates item metadata arriving later', () => {
    const packet = serializeViewerEntity({
        id: 18,
        name: 'item',
        position: { x: 0, y: 0, z: 0 },
        getDroppedItem: () => { throw new Error('metadata missing'); }
    });
    assert.equal(packet.item, undefined);
});

test('attachAgentCamWorldView emits enriched spawn/update and remains removable', () => {
    const handlers = new Map();
    const emitted = [];
    const item = {
        id: 2,
        name: 'item',
        position: { x: 2, y: 65, z: 2 },
        getDroppedItem: () => ({ name: 'apple', displayName: 'Apple', count: 1 })
    };
    const bot = {
        username: 'LORE',
        entity: { id: 1 },
        entities: { 1: null, 2: item },
        on(event, listener) { handlers.set(event, listener); }
    };
    bot.entities[1] = bot.entity;
    const worldView = { listeners: {}, loadChunk() {} };
    const socket = { emit(event, payload) { emitted.push([event, payload]); } };

    attachAgentCamWorldView(bot, worldView, socket);

    assert.ok(handlers.has('entityUpdate'));
    assert.equal(worldView.listeners.LORE.entityUpdate, handlers.get('entityUpdate'));
    assert.equal(emitted[0][0], 'entity');
    assert.equal(emitted[0][1].item.name, 'apple');
});
