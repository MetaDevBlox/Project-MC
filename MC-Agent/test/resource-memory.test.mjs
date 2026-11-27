import { test } from 'node:test';
import assert from 'node:assert/strict';

import { createResourceMemory, RESOURCE_TTL_MS } from '../lib/resource-memory.js';

const origin = { x: 0, y: 64, z: 0 };

test('a resource seen once can be recalled after it leaves line of sight', () => {
    let now = 1000;
    const memory = createResourceMemory({ now: () => now });
    memory.remember('log', [{ x: 10, y: 64, z: 0 }]);
    now += 30000; // walked into a hut; the trunk is no longer visible
    const recalled = memory.recall('log', origin);
    assert.equal(recalled.length, 1);
    assert.deepEqual(recalled[0].position, { x: 10, y: 64, z: 0 });
});

test('recall reports how stale each sighting is, so the mind can weigh it', () => {
    let now = 1000;
    const memory = createResourceMemory({ now: () => now });
    memory.remember('log', [{ x: 10, y: 64, z: 0 }]);
    now += 45000;
    assert.equal(memory.recall('log', origin)[0].ageMs, 45000);
});

test('a sighting older than its TTL is forgotten rather than reported as fact', () => {
    let now = 1000;
    const memory = createResourceMemory({ now: () => now });
    memory.remember('log', [{ x: 10, y: 64, z: 0 }]);
    now += RESOURCE_TTL_MS + 1;
    assert.deepEqual(memory.recall('log', origin), []);
});

test('recall returns the nearest sighting first', () => {
    const memory = createResourceMemory({ now: () => 1000 });
    memory.remember('log', [{ x: 40, y: 64, z: 0 }, { x: 8, y: 64, z: 0 }]);
    assert.equal(memory.recall('log', origin)[0].position.x, 8);
});

test('re-seeing a resource refreshes it instead of duplicating it', () => {
    let now = 1000;
    const memory = createResourceMemory({ now: () => now });
    memory.remember('log', [{ x: 10, y: 64, z: 0 }]);
    now += 20000;
    memory.remember('log', [{ x: 10, y: 64, z: 0 }]);
    const recalled = memory.recall('log', origin);
    assert.equal(recalled.length, 1);
    assert.equal(recalled[0].ageMs, 0);
});

// Going there and finding nothing is strictly better evidence than the sighting.
test('a resource proven gone is dropped from memory', () => {
    const memory = createResourceMemory({ now: () => 1000 });
    memory.remember('log', [{ x: 10, y: 64, z: 0 }]);
    memory.forget('log', { x: 10, y: 64, z: 0 });
    assert.deepEqual(memory.recall('log', origin), []);
});

test('recall is bounded by radius so a distant sighting cannot masquerade as local', () => {
    const memory = createResourceMemory({ now: () => 1000 });
    memory.remember('log', [{ x: 400, y: 64, z: 0 }]);
    assert.deepEqual(memory.recall('log', origin, { radius: 128 }), []);
});

test('memory is capped per resource kind, keeping the freshest sightings', () => {
    let now = 1000;
    const memory = createResourceMemory({ now: () => now, capPerKind: 3 });
    for (let i = 0; i < 10; i++) {
        now += 1000;
        memory.remember('log', [{ x: i, y: 64, z: 0 }]);
    }
    const recalled = memory.recall('log', origin);
    assert.equal(recalled.length, 3);
    assert.deepEqual(recalled.map(r => r.position.x).sort((a, b) => a - b), [7, 8, 9]);
});

test('kinds are independent — recalling logs never returns ore', () => {
    const memory = createResourceMemory({ now: () => 1000 });
    memory.remember('log', [{ x: 5, y: 64, z: 0 }]);
    memory.remember('iron_ore', [{ x: 6, y: 64, z: 0 }]);
    assert.equal(memory.recall('log', origin).length, 1);
    assert.equal(memory.recall('iron_ore', origin)[0].position.x, 6);
});

test('an unseen kind recalls nothing rather than throwing', () => {
    const memory = createResourceMemory({ now: () => 1000 });
    assert.deepEqual(memory.recall('diamond_ore', origin), []);
});
