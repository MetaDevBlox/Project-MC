import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs/promises';

import {
    getSelfOxygen, installSelfOxygenGuard, oxygenFromMetadata
} from '../lib/oxygen.js';

function fakeBot({ selfId = 7, airKey = 1 } = {}) {
    const bot = new EventEmitter();
    bot.entity = { id: selfId, name: 'player' };
    bot.registry = {
        entitiesByName: {
            player: { metadataKeys: Array.from({ length: airKey + 1 }, (_, i) => i === airKey ? 'air_supply' : `key_${i}`) }
        }
    };
    bot._client = new EventEmitter();
    bot.oxygenLevel = 20;
    // Exact Mineflayer 4.37.1 failure ordering: its listener runs first and
    // contaminates bot.oxygenLevel from every entity's key 1 metadata.
    bot._client.on('entity_metadata', packet => {
        const entry = packet.metadata?.find(meta => meta.key === airKey);
        if (entry) bot.oxygenLevel = Math.round(entry.value / 15);
    });
    return bot;
}

test('metadata conversion accepts only a finite matching air entry', () => {
    assert.equal(oxygenFromMetadata({ metadata: [{ key: 1, value: 150 }] }), 10);
    assert.equal(oxygenFromMetadata({ metadata: [{ key: 2, value: 150 }] }), null);
    assert.equal(oxygenFromMetadata({ metadata: [{ key: 1, value: '150' }] }), null);
});

test('foreign drowning metadata cannot make dry LORE gasp', async () => {
    const bot = fakeBot();
    installSelfOxygenGuard(bot);
    for (const oxygen of [15, 10, 5, 0, -1]) {
        bot._client.emit('entity_metadata', {
            entityId: 99,
            metadata: [{ key: 1, value: oxygen * 15 }]
        });
        assert.equal(getSelfOxygen(bot), 20);
        assert.equal(bot.oxygenLevel, 20);
    }
    await Promise.resolve();
    assert.equal(bot.oxygenLevel, 20);
});

test('LORE self metadata updates the trusted value and foreign packets preserve it', () => {
    const bot = fakeBot();
    installSelfOxygenGuard(bot);
    bot._client.emit('entity_metadata', {
        entityId: 7,
        metadata: [{ key: 1, value: 150 }]
    });
    assert.equal(getSelfOxygen(bot), 10);
    bot._client.emit('entity_metadata', {
        entityId: 42,
        metadata: [{ key: 1, value: -15 }]
    });
    assert.equal(getSelfOxygen(bot), 10);
    assert.equal(bot.oxygenLevel, 10);
});

test('registry air key, respawn identity, and idempotent installation are honored', () => {
    const bot = fakeBot({ airKey: 5 });
    installSelfOxygenGuard(bot);
    const listeners = bot._client.listenerCount('entity_metadata');
    installSelfOxygenGuard(bot);
    assert.equal(bot._client.listenerCount('entity_metadata'), listeners);

    bot._client.emit('entity_metadata', {
        entityId: 7,
        metadata: [{ key: 5, value: 120 }]
    });
    assert.equal(getSelfOxygen(bot), 8);
    bot.entity = { id: 8, name: 'player' };
    bot.emit('respawn');
    assert.equal(getSelfOxygen(bot), 20);
    bot._client.emit('entity_metadata', {
        entityId: 7,
        metadata: [{ key: 5, value: 0 }]
    });
    assert.equal(getSelfOxygen(bot), 20, 'metadata for the dead entity id is ignored');
});

test('all safety consumers use trusted self oxygen rather than Mineflayer raw state', async () => {
    const files = ['brainstem.js', 'actions.js', 'planner.js', 'action-result.js'];
    for (const file of files) {
        const src = await fs.readFile(new URL(`../lib/${file}`, import.meta.url), 'utf8');
        const executable = src.split('\n').filter(line => !line.trimStart().startsWith('//')).join('\n');
        assert.doesNotMatch(executable, /bot\.oxygenLevel/, `${file} must not consume contaminated oxygen`);
    }
    const boot = await fs.readFile(new URL('../bot.js', import.meta.url), 'utf8');
    assert.match(boot, /loadPlugin\(installSelfOxygenGuard\)/);
});
