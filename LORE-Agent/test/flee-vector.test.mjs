import { test } from 'node:test';
import assert from 'node:assert/strict';
import vec3Pkg from 'vec3';
const Vec3 = vec3Pkg.Vec3;

import { fleeVector, fleePoint, FLEE_BEARINGS } from '../lib/actions.js';

// LIVE, 2026-07-31 — both recent deaths, reconstructed from memory/ledger-*.jsonl.
//
//   20:31:55 flee  failed_verification  moved 21   (timed out)
//   20:32:02 flee  completed            moved 16
//   20:32:06 flee  completed            moved 16
//   20:32:21 flee  completed            moved 16
//   20:32:25 flee  completed            moved 16
//   20:32:34 DEAD — "blown up by Creeper", telemetry: creeper 3, creeper 6,
//                   skeleton 9, zombie 12, skeleton 14
//
// The second death is the same shape, and happened with night:false — creepers
// persist under a dark-forest canopy in daylight.
//
// Every one of those flees "succeeded": the body moved its full sixteen blocks
// away from the creeper it was told about. It ran into the next one. The escape
// bearing was computed from a single threat and knew nothing about the other four.

const at = (x, z) => ({ position: new Vec3(x, 70, z), name: 'creeper', type: 'hostile' });

test('a lone threat is still fled directly away from', () => {
    const escape = fleeVector({
        origin: new Vec3(0, 70, 0), threats: [at(0, -10)], distance: 12
    });
    assert.ok(escape.z > 8, 'running from a threat to the north means going south');
    assert.ok(Math.abs(escape.x) < 6);
});

test('the escape bearing accounts for every nearby threat, not just the closest', () => {
    // Closest creeper due north, two more due south — the direction the old
    // single-threat vector would have chosen.
    const escape = fleeVector({
        origin: new Vec3(0, 70, 0),
        threats: [at(0, -6), at(-2, 14), at(2, 14)],
        distance: 12
    });

    const distanceTo = threat => Math.hypot(
        escape.x - threat.position.x, escape.z - threat.position.z);
    const closest = Math.min(...[at(0, -6), at(-2, 14), at(2, 14)].map(distanceTo));
    assert.ok(closest > 6,
        `the chosen point must not be beside another creeper (closest ${closest.toFixed(1)})`);
    assert.ok(Math.abs(escape.x) > Math.abs(escape.z),
        'with threats north and south, the way out is east or west');
});

test('a body surrounded still picks the least bad bearing rather than freezing', () => {
    const ring = [at(10, 0), at(-10, 0), at(0, 10), at(0, -10)];
    const escape = fleeVector({ origin: new Vec3(0, 70, 0), threats: ring, distance: 12 });

    assert.ok(Number.isFinite(escape.x) && Number.isFinite(escape.z));
    const closest = Math.min(...ring.map(threat => Math.hypot(
        escape.x - threat.position.x, escape.z - threat.position.z)));
    assert.ok(closest > 4, 'the gaps between mobs are where the body goes');
});

test('no threats at all yields a usable bearing rather than NaN', () => {
    const escape = fleeVector({ origin: new Vec3(5, 70, 5), threats: [], distance: 12 });
    assert.ok(Number.isFinite(escape.x) && Number.isFinite(escape.z));
    assert.ok(Math.hypot(escape.x - 5, escape.z - 5) > 8);
});

test('enough bearings are considered to find a gap in a forest', () => {
    assert.ok(FLEE_BEARINGS >= 8, 'four compass directions cannot find a diagonal gap');
});

test('fleePoint uses every hostile the bot can see', () => {
    const bot = {
        entity: { position: new Vec3(0, 70, 0) },
        entities: {
            1: { id: 1, ...at(0, -6) },
            2: { id: 2, ...at(-2, 14) },
            3: { id: 3, ...at(2, 14) },
            4: { id: 4, name: 'cow', type: 'animal', position: new Vec3(0, 70, 12) }
        }
    };
    const escape = fleePoint(bot, bot.entities[1], 12);
    const nearCreeper = [bot.entities[2], bot.entities[3]].some(threat =>
        Math.hypot(escape.x - threat.position.x, escape.z - threat.position.z) < 6);
    assert.equal(nearCreeper, false,
        'escaping one creeper must not deliver the body to the next two');
});
