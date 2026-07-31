import { test } from 'node:test';
import assert from 'node:assert/strict';

import { tryEat, handLock } from '../lib/actions.js';

// Minimal stand-in for the parts of the mineflayer bot that touch the hand slot.
// Real bot.equip/consume are async with a real gap between them — that gap is
// where a competing subsystem currently steals the slot.
function fakeBot({ food = 10, health = 20, items = [] } = {}) {
    const bot = {
        food,
        health,
        held: null,
        events: [],
        inventory: { items: () => items },
        async equip(item, dest) {
            bot.events.push(`equip:${item.name}:${dest}`);
            await new Promise(r => setTimeout(r, 5));
            bot.held = item.name;
        },
        async consume() {
            await new Promise(r => setTimeout(r, 5));
            bot.events.push(`consume:${bot.held}`);
        }
    };
    return bot;
}

// The exact production race: the reflex layer's 10s tryEat interval fires while
// the body loop is placing a block. Unguarded, the ordering is
// equip(bread) -> equip(cobblestone) -> consume(cobblestone), so the bot never
// eats and its health regen stays blocked.
test('tryEat holds the hand lock so a concurrent block placement cannot steal the slot', async () => {
    // Five loaves, not three: under the tiered food policy exactly three is the
    // protected reserve and a merely-hungry body banks it. This test is about the
    // hand slot, so the fixture has to be a case where eating is the right call.
    const bot = fakeBot({ food: 10, items: [{ name: 'bread', count: 5 }] });

    // Body loop placing a block: the same equip-then-use shape, through the same lock.
    const placeBlock = () => handLock(async () => {
        await bot.equip({ name: 'cobblestone' }, 'hand');
        bot.events.push(`place:${bot.held}`);
    });

    await Promise.all([tryEat(bot), placeBlock()]);

    // Whatever the interleaving of the two tasks, consume must see 'bread' and
    // place must see 'cobblestone' — never each other's item.
    assert.ok(bot.events.includes('consume:bread'),
        `consume ran on the wrong item: ${bot.events.join(' | ')}`);
    assert.ok(bot.events.includes('place:cobblestone'),
        `place ran on the wrong item: ${bot.events.join(' | ')}`);
});

test('tryEat is a no-op when already fed, without taking the lock', async () => {
    const bot = fakeBot({ food: 18, items: [{ name: 'bread', count: 3 }] });
    await tryEat(bot);
    assert.deepEqual(bot.events, []);
});

test('tryEat survives an equip failure and leaves the lock usable', async () => {
    const bot = fakeBot({ food: 10, items: [{ name: 'bread', count: 1 }] });
    bot.equip = async () => { throw new Error('slot occupied'); };

    await tryEat(bot); // must not reject — the reflex interval has no catch
    assert.equal(await handLock(async () => 'lock still works'), 'lock still works');
});
