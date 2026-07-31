import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import {
    initPlaces, recordPlace, knownPlaces, hasPlaceType, resolvePlace,
    compass8, formatPlaces, formatPlacesPrompt, shouldScan, SCAN_MAX_SPEED,
    TYPE_SPECS, PLACES_PROMPT_CAP, SCAN_SPECS
} from '../lib/places.js';

// The Atlas: POI memory discovered by pure code, addressed by PERSISTENT tags so
// the 3B mind can travel by tag (explore {"place":"p7"}) without ever copying
// coordinates — review finding: small models transpose digits and drop minus signs.

let dir;

before(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'lore-places-'));
    await fs.mkdir(path.join(dir, 'memory'), { recursive: true });
    await initPlaces(dir);
});

test('records a place with a persistent id and finds it again', () => {
    const p = recordPlace('village', { x: 120.4, y: 64, z: -340.2 }, 2);
    assert.ok(p);
    assert.match(p.id, /^p\d+$/);
    assert.equal(p.x, 120);
    assert.equal(p.z, -340);
    assert.ok(hasPlaceType('village'));
    assert.equal(resolvePlace(p.id).x, 120);
});

test('resolvePlace tolerates case and whitespace, rejects unknowns', () => {
    const p = recordPlace('spawner', { x: 10, y: 20, z: 30 }, 1);
    assert.equal(resolvePlace(` ${p.id.toUpperCase()} `), p);
    assert.equal(resolvePlace('p9999'), null);
    assert.equal(resolvePlace(undefined), null);
});

test('same-type places inside the dedupe radius are rejected; other types are not', () => {
    const first = recordPlace('lava', { x: 0, y: 60, z: 0 }, 1);
    assert.ok(first);
    assert.equal(recordPlace('lava', { x: 10, y: 60, z: 10 }, 1), null,
        'a second lava pool 14m away is the same pool');
    assert.ok(recordPlace('lava', { x: 200, y: 60, z: 200 }, 1), 'far away is a new pool');
    assert.ok(recordPlace('iron_vein', { x: 10, y: 40, z: 10 }, 1),
        'a different type at the same spot is its own place');
});

test('at the per-type cap the OLDEST of that type is evicted', async () => {
    await initPlaces(await fs.mkdtemp(path.join(os.tmpdir(), 'lore-places-cap-')));
    const cap = TYPE_SPECS.diamond.cap;
    const first = recordPlace('diamond', { x: 0, y: 10, z: 0 }, 0);
    for (let i = 1; i <= cap; i++) {
        // Far apart (dedupe 24) and on later days.
        recordPlace('diamond', { x: i * 100, y: 10, z: 0 }, i);
    }
    const diamonds = knownPlaces().filter(p => p.type === 'diamond');
    assert.equal(diamonds.length, cap);
    assert.ok(!diamonds.includes(first), 'the day-0 diamond was evicted');
});

test('ids and places survive a re-init from disk (persistence round-trip)', async () => {
    const d2 = await fs.mkdtemp(path.join(os.tmpdir(), 'lore-places-rt-'));
    await initPlaces(d2);
    const p = recordPlace('village', { x: 5, y: 70, z: 5 }, 3);
    // atomicWriteJSON is fire-and-forget from recordPlace — give it a beat.
    await new Promise(r => setTimeout(r, 150));
    await initPlaces(d2);
    const back = resolvePlace(p.id);
    assert.ok(back, 'the place came back from disk under the same id');
    assert.equal(back.day, 3);
    const next = recordPlace('spawner', { x: 300, y: 10, z: 300 }, 4);
    assert.notEqual(next.id, p.id, 'the id counter also survived — no id reuse');
});

test('compass8 matches Minecraft bearings (-Z north, +X east)', () => {
    assert.equal(compass8(0, -10), 'N');
    assert.equal(compass8(10, 0), 'E');
    assert.equal(compass8(10, -10), 'NE');
    assert.equal(compass8(0, 10), 'S');
    assert.equal(compass8(-10, 0), 'W');
    assert.equal(compass8(-10, 10), 'SW');
});

test('formatPlaces: empty input or missing position renders nothing', () => {
    assert.equal(formatPlaces([], { x: 0, z: 0 }), '');
    assert.equal(formatPlaces([{ id: 'p1', type: 'lava', x: 0, y: 0, z: 0, day: 0 }], null), '');
});

test('formatPlaces: nearest first, capped, tagged, hazards marked, tag usage explained', () => {
    const places = [
        { id: 'p1', type: 'village', x: 1000, y: 64, z: 0, day: 0 },
        { id: 'p2', type: 'lava', x: 10, y: 60, z: 0, day: 0 },
        { id: 'p3', type: 'iron_vein', x: 50, y: 40, z: 0, day: 1 },
        { id: 'p4', type: 'spawner', x: 200, y: 20, z: 0, day: 1 },
        { id: 'p5', type: 'diamond', x: 400, y: 10, z: 0, day: 2 },
        { id: 'p6', type: 'village', x: 600, y: 64, z: 0, day: 2 }
    ];
    const text = formatPlaces(places, { x: 0, z: 0 });
    const lines = text.split('\n');
    assert.match(lines[0], /explore \{"place":/, 'the header teaches the tag syntax');
    assert.equal(lines.length, 1 + PLACES_PROMPT_CAP, 'capped to the nearest 5');
    assert.match(lines[1], /^\[p2\] lava 10m/, 'nearest place leads');
    assert.match(lines[1], /hazard/, 'lava is marked as a hazard');
    assert.ok(!text.includes('[p1]'), 'the farthest place fell off the cap');
    assert.match(text, /\[p3\] iron vein 50m E \(X:50 Z:0\)/);
});

test('formatPlacesPrompt reads module state', async () => {
    await initPlaces(await fs.mkdtemp(path.join(os.tmpdir(), 'lore-places-fmt-')));
    assert.equal(formatPlacesPrompt({ x: 0, z: 0 }), '', 'no places known yet');
    recordPlace('village', { x: 30, y: 64, z: -40 }, 1);
    assert.match(formatPlacesPrompt({ x: 0, z: 0 }), /village 50m/);
});

test('shouldScan: walking scans, sprinting and airborne do not (transit guard)', () => {
    assert.equal(shouldScan({ onGround: true, vx: 0.15, vz: 0.15 }), true, 'walking pace');
    assert.equal(shouldScan({ onGround: true, vx: 0, vz: 0 }), true, 'standing');
    assert.equal(shouldScan({ onGround: false, vx: 0, vz: 0 }), false, 'airborne');
    assert.equal(shouldScan({ onGround: true, vx: 0.28, vz: 0 }), false, 'sprint-speed transit');
    assert.ok(SCAN_MAX_SPEED > 0.215 && SCAN_MAX_SPEED < 0.28,
        'the threshold sits between walking and sprinting');
});

test('every scan spec caps its result count (review finding: findBlocks cost)', () => {
    for (const spec of SCAN_SPECS) {
        assert.ok(Number.isInteger(spec.count) && spec.count >= 1 && spec.count <= 8,
            `${spec.type} count must be a small explicit cap`);
        assert.ok(spec.maxDistance <= 40, `${spec.type} search radius stays modest`);
        assert.ok(TYPE_SPECS[spec.type], `${spec.type} has display/dedupe specs`);
    }
});
