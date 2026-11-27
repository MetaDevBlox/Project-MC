import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';

import { terraformBlockedReason } from '../lib/actions.js';
import { DANGER } from '../lib/local-danger.js';

// LIVE, 2026-08-01 12:03-13:21 (66 minutes, 281 actions):
//
//   28x build_house / failed_verification
//       {"sitePrepared":false,"terraforming":true,"earthworkBlocks":0,
//        "preparationComplete":false}
//   telemetry matrix at the time: threats [zombie 14.1m, creeper 8.5m]
//
// prepareBuildSite breaks out of BOTH terraform loops on nearestHostile(bot, 10).
// The creeper reflex fires at CREEPER_RANGE = 7. So a creeper parked between 7 and
// 10 blocks halts every earthworks pass while nothing engages it — construction
// stops indefinitely, the result reports zero blocks moved, and the reason for the
// zero is nowhere in the record. The cabin sat at 0/80 through all of it.
//
// "A hostile exists within ten blocks" is the wrong question. The danger model
// already answers the right one, and it is the same model the dusk window and the
// shelter-exit gate use.

test('a single distant mob in the open does not halt earthworks', () => {
    assert.equal(terraformBlockedReason({ level: DANGER.ELEVATED }), null,
        'a creeper at 8.5m in daylight is exactly what stalled the cabin for an hour');
    assert.equal(terraformBlockedReason({ level: DANGER.CLEAR }), null);
});

test('genuine danger still stops the work', () => {
    assert.equal(terraformBlockedReason({ level: DANGER.DANGEROUS }), 'local_conditions_dangerous',
        'cornered, swarmed, or night-under-canopy is not the time to be levelling ground');
});

test('the blockage is reported, not silently returned as zero work', async () => {
    const src = await fs.readFile(new URL('../lib/actions.js', import.meta.url), 'utf8');
    const prep = src.slice(src.indexOf('export async function prepareBuildSite'),
        src.indexOf('export async function prepareBuildSite') + 2600);

    assert.match(prep, /terraformBlockedReason\(/,
        'the danger model decides, not a bare hostile-in-radius check');
    assert.match(prep, /blockedBy/,
        'a pass that moved nothing must say why it moved nothing');
    assert.doesNotMatch(prep, /nearestHostile\(bot, 10\)/,
        'the 7-10m dead zone between this radius and the creeper reflex is the bug');
});

test('build_house surfaces the blockage as a typed outcome', async () => {
    const src = await fs.readFile(new URL('../lib/actions.js', import.meta.url), 'utf8');
    const build = src.slice(src.indexOf('async function buildHouse'),
        src.indexOf('async function buildHouse') + 7000);
    assert.match(build, /prepared\.blockedBy/,
        'the executor must pass the reason on rather than reporting a bare zero');
});
