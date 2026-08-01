import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';

import { localDangerLevel, duskWindowStart, DANGER } from '../lib/local-danger.js';

// LIVE, fresh world: position (31,64,29) unchanged for 2.5 real hours across SEVEN
// in-game days, cycling NIGHT_HOLD -> brief exit -> NIGHT_HOLD, executing nothing.
//
// assessLocalDanger measures canopy cover and escape sectors from wherever the body
// stands — including from inside the sealed cocoon it just built. Its own roof reads
// as closed canopy and its own walls read as zero escape routes, so a body in
// perfect cover scores ELEVATED permanently. duskWindowStart(ELEVATED) is 7500
// instead of 9000, which drags a quarter of every day into "dusk", and the dusk
// branch puts a sheltered agent straight back into a hold.
//
// The shelter is not a hazard. It is the thing that makes the hazards irrelevant.

test('a sealed shelter is not a dark forest', () => {
    const exposed = localDangerLevel({
        night: false, canopyCover: 1, escapeSectors: 0, hostilesNearby: 0
    });
    assert.equal(exposed.level, DANGER.ELEVATED,
        'in the open, a roof overhead and no way out IS elevated');

    const sheltered = localDangerLevel({
        night: false, canopyCover: 1, escapeSectors: 0, hostilesNearby: 0,
        insideShelter: true
    });
    assert.equal(sheltered.level, DANGER.CLEAR,
        'inside verified cover those same readings are the cover working');
});

test('being sheltered does not hide actual hostiles', () => {
    const swarmed = localDangerLevel({
        night: true, canopyCover: 1, escapeSectors: 0, hostilesNearby: 4,
        insideShelter: true
    });
    assert.equal(swarmed.level, DANGER.DANGEROUS,
        'four mobs outside the door is still four mobs');
});

test('the working day is not shortened by standing in your own shelter', () => {
    const fromInside = duskWindowStart(localDangerLevel({
        night: false, canopyCover: 1, escapeSectors: 0, insideShelter: true
    }));
    assert.equal(fromInside, duskWindowStart({ level: DANGER.CLEAR }),
        'a quarter of every day was being lost to a dusk window the walls created');
});

test('the caller tells the danger model whether the body is in cover (wiring)', async () => {
    const src = await fs.readFile(new URL('../lib/local-danger.js', import.meta.url), 'utf8');
    assert.match(src, /insideShelter/, 'assessLocalDanger must accept it');

    const planner = await fs.readFile(new URL('../lib/planner.js', import.meta.url), 'utf8');
    const call = planner.slice(planner.indexOf('assessLocalDanger(bot, {'),
        planner.indexOf('assessLocalDanger(bot, {') + 200);
    assert.match(call, /insideShelter/,
        'the planner knows it is sheltered and has to say so');
});
