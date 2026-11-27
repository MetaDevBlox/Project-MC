import { test } from 'node:test';
import assert from 'node:assert/strict';

import { createMutex } from '../lib/util.js';

// The held-item slot is ONE physical resource. tryEat (reflex, 10s), tryPlace
// (body loop), and equipBestWeapon (brainstem flee, 750ms) all write it. Without
// a lock they interleave as equip(A) -> equip(B) -> use(A) -> use(B), so the
// "use" lands on whatever the other subsystem equipped last.
test('mutex serializes equip-then-use pairs that would otherwise interleave', async () => {
    const lock = createMutex();
    const events = [];
    const held = { item: null };

    // Simulates equip-then-use with a real await between the two halves —
    // that await is exactly where the interleaving happens unguarded.
    const equipAndUse = (name) => lock(async () => {
        held.item = name;
        events.push(`equip:${name}`);
        await new Promise(r => setTimeout(r, 5));
        events.push(`use:${held.item}`);
    });

    await Promise.all([equipAndUse('bread'), equipAndUse('cobblestone'), equipAndUse('sword')]);

    // Each use must observe the item its OWN critical section equipped.
    assert.deepEqual(events, [
        'equip:bread', 'use:bread',
        'equip:cobblestone', 'use:cobblestone',
        'equip:sword', 'use:sword'
    ]);
});

test('mutex returns each callers own resolved value', async () => {
    const lock = createMutex();
    const results = await Promise.all([lock(async () => 'a'), lock(async () => 'b')]);
    assert.deepEqual(results, ['a', 'b']);
});

// A throwing critical section must not wedge the queue. bot.equip() rejects
// routinely (slot occupied, item consumed by another subsystem mid-flight); if
// that poisoned the lock, the first failed eat would freeze the hand forever.
test('a rejected critical section does not wedge the queue', async () => {
    const lock = createMutex();
    const order = [];

    const failing = lock(async () => { order.push('failing'); throw new Error('equip failed'); });
    await assert.rejects(failing, /equip failed/);

    await lock(async () => { order.push('after'); });
    assert.deepEqual(order, ['failing', 'after']);
});

// Ordering must survive a synchronous throw too, not just an async rejection.
test('a synchronously throwing critical section still releases the lock', async () => {
    const lock = createMutex();
    await assert.rejects(lock(() => { throw new Error('sync boom'); }), /sync boom/);
    assert.equal(await lock(async () => 'recovered'), 'recovered');
});
