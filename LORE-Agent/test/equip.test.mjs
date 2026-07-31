import { test } from 'node:test';
import assert from 'node:assert/strict';

import { equipArmor, armorOwnedCount } from '../lib/actions.js';

function mockBot(items, slots = []) {
    return {
        inventory: { items: () => items, slots },
        equip: async function (item, dest) { this._equipped.push([item.name, dest]); },
        _equipped: []
    };
}

test('equipArmor equips owned pieces to their slots and shield off-hand', async () => {
    const bot = mockBot([
        { name: 'iron_helmet' }, { name: 'leather_boots' }, { name: 'shield' }, { name: 'oak_log' }
    ]);
    await equipArmor(bot);
    assert.deepEqual(bot._equipped, [
        ['iron_helmet', 'head'],
        ['leather_boots', 'feet'],
        ['shield', 'off-hand']
    ]);
});

test('equipArmor is a no-op with nothing equippable', async () => {
    const bot = mockBot([{ name: 'dirt' }]);
    await equipArmor(bot);
    assert.deepEqual(bot._equipped, []);
});

test('armorOwnedCount counts pieces across the whole window including worn slots', () => {
    const bot = mockBot([], [null, { name: 'iron_chestplate' }, { name: 'stone_sword' }, { name: 'leather_helmet' }]);
    assert.equal(armorOwnedCount(bot), 2);
});

test('equipArmor never downgrades a worn piece', async () => {
    const slots = []; slots[8] = { name: 'iron_boots' };
    const bot = mockBot([{ name: 'leather_boots' }], slots);
    await equipArmor(bot);
    assert.deepEqual(bot._equipped, []);
});

test('equipArmor upgrades a worn piece when a better one is carried', async () => {
    const slots = []; slots[8] = { name: 'leather_boots' };
    const bot = mockBot([{ name: 'iron_boots' }], slots);
    await equipArmor(bot);
    assert.deepEqual(bot._equipped, [['iron_boots', 'feet']]);
});
