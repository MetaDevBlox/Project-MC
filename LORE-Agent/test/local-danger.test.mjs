import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
    DANGER, localDangerLevel, duskWindowStart, safeDaylightNow,
    assessLocalDanger, CANOPY_SCAN_HEIGHT, maxSafeDisplacement
} from '../lib/local-danger.js';
import { exploreTarget } from '../lib/actions.js';

// World daytime is not a safety guarantee. Under a dark-forest canopy the block
// light stays low enough for hostiles all day, which is why the agent kept being
// caught "in daylight" by creepers and skeletons standing in the trees. Every
// timing decision that used to read the clock alone now reads the ground.

test('open ground in daylight is clear', () => {
    const danger = localDangerLevel({
        night: false, canopyCover: 0, hostilesNearby: 0, escapeSectors: 4
    });
    assert.equal(danger.level, DANGER.CLEAR);
    assert.deepEqual(danger.reasons, []);
});

test('a closed canopy is elevated danger even at noon', () => {
    const danger = localDangerLevel({
        night: false, canopyCover: 0.9, hostilesNearby: 0, escapeSectors: 4
    });
    assert.equal(danger.level, DANGER.ELEVATED);
    assert.ok(danger.reasons.includes('closed_canopy'),
        'the canopy itself is the hazard: mobs persist under it through the day');
});

test('a closed canopy after dark is outright dangerous', () => {
    const danger = localDangerLevel({
        night: true, canopyCover: 0.9, hostilesNearby: 0, escapeSectors: 4
    });
    assert.equal(danger.level, DANGER.DANGEROUS);
});

test('several hostiles nearby is dangerous whatever the light', () => {
    const danger = localDangerLevel({
        night: false, canopyCover: 0, hostilesNearby: 3, escapeSectors: 4
    });
    assert.equal(danger.level, DANGER.DANGEROUS);
    assert.ok(danger.reasons.includes('hostile_density'));
});

test('one hostile and nowhere to run is dangerous', () => {
    // The creeper case: a single mob is survivable in the open and lethal in a
    // pocket with one exit.
    const danger = localDangerLevel({
        night: false, canopyCover: 0.2, hostilesNearby: 1, escapeSectors: 1
    });
    assert.equal(danger.level, DANGER.DANGEROUS);
    assert.ok(danger.reasons.includes('no_escape_route'));
});

test('dusk starts earlier the more dangerous the ground is', () => {
    const open = duskWindowStart({ level: DANGER.CLEAR });
    const canopy = duskWindowStart({ level: DANGER.ELEVATED });
    const hostile = duskWindowStart({ level: DANGER.DANGEROUS });

    assert.ok(canopy < open, 'a dark canopy must buy the agent more preparation time');
    assert.ok(hostile < canopy, 'and an actively hostile pocket more still');
    assert.ok(hostile > 0 && open < 12500, 'the window still lands inside the day');
});

test('safe daylight requires the ground to agree with the clock', () => {
    assert.equal(safeDaylightNow({ night: false, danger: { level: DANGER.CLEAR } }), true);
    assert.equal(safeDaylightNow({ night: false, danger: { level: DANGER.DANGEROUS } }), false,
        'construction readiness must not call a hostile forest pocket a safe window');
    assert.equal(safeDaylightNow({ night: true, danger: { level: DANGER.CLEAR } }), false);
});

test('canopy cover is measured from the blocks actually overhead', () => {
    // 3x3 of columns, every one roofed by leaves eight blocks up: a dark oak canopy.
    const bot = {
        entity: { position: { floored: () => ({ x: 0, y: 70, z: 0, offset(dx, dy, dz) {
            return { x: this.x + dx, y: this.y + dy, z: this.z + dz, offset: this.offset };
        } }) }, id: 1 },
        entities: {},
        blockAt: pos => (pos.y === 78
            ? { name: 'dark_oak_leaves', boundingBox: 'block', position: pos }
            : { name: 'air', boundingBox: 'empty', position: pos })
    };

    const danger = assessLocalDanger(bot, { night: false });
    assert.equal(danger.canopyCover, 1, 'every sampled column is roofed');
    assert.equal(danger.level, DANGER.ELEVATED);
    assert.ok(CANOPY_SCAN_HEIGHT >= 8, 'a dark oak canopy sits well above head height');
});

test('open sky overhead reports no canopy', () => {
    const bot = {
        entity: { position: { floored: () => ({ x: 0, y: 70, z: 0, offset(dx, dy, dz) {
            return { x: this.x + dx, y: this.y + dy, z: this.z + dz, offset: this.offset };
        } }) }, id: 1 },
        entities: {},
        blockAt: pos => ({ name: 'air', boundingBox: 'empty', position: pos })
    };

    const danger = assessLocalDanger(bot, { night: false });
    assert.equal(danger.canopyCover, 0);
    assert.equal(danger.level, DANGER.CLEAR);
});

test('the travel leg shortens as the day runs out and the ground worsens', () => {
    const earlyOpen = maxSafeDisplacement({
        timeOfDay: 1000, danger: { level: DANGER.CLEAR }
    });
    const lateOpen = maxSafeDisplacement({
        timeOfDay: 8000, danger: { level: DANGER.CLEAR }
    });
    const lateHostile = maxSafeDisplacement({
        timeOfDay: 8000, danger: { level: DANGER.DANGEROUS }
    });

    assert.ok(earlyOpen > lateOpen, 'an expedition begun at dusk ends in the dark');
    assert.equal(lateHostile, 0, 'past the dusk window in a hostile pocket, nowhere is the answer');
    assert.ok(lateOpen > 0);
});

test('exploration legs are clamped to what the remaining day allows', () => {
    const pos = { x: 0, z: 0 };
    const far = { x: 200, z: 0 };

    const unclamped = exploreTarget(far, pos);
    assert.equal(unclamped.x, 200, 'with no limit the requested target stands');

    const clamped = exploreTarget(far, pos, { maxDistance: 40 });
    assert.ok(Math.hypot(clamped.x - pos.x, clamped.z - pos.z) <= 40.001,
        'a 200-block leg begun under a dark canopy at dusk is how the body gets stranded');
    assert.ok(clamped.x > 0, 'the bearing is preserved — only the leg is shortened');
});
