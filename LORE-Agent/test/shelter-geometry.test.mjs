import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
    placementReference, placementReferences, NEIGHBOUR_OFFSETS
} from '../lib/shelter-geometry.js';

// LIVE, 2026-07-31. 56 emergency-shelter failures. 51 of them happened while the
// agent carried nine or more placeable blocks, and 50 changed no inventory at all:
// not one block was placed or dug. Material was never the blocker — every cell was
// attempted against ONE hard-coded reference block, and when that single neighbour
// was not solid the cell was abandoned, taking the wall (and then the roof that
// depends on it) with it. On flat grass the hard-coded reference happens to be the
// ground and everything works; in forest terrain — a trunk beside the body, a
// one-block step, a root hollow — it is air, and the whole cocoon yields nothing.
//
// A block may be placed against ANY solid neighbour. Choosing among the six is the
// difference between "no support face" and a sealed shelter.

const worldOf = (solidKeys) => pos => solidKeys.has(`${pos.x},${pos.y},${pos.z}`);
const key = pos => `${pos.x},${pos.y},${pos.z}`;

test('the six neighbours of a cell are all candidate support faces', () => {
    assert.equal(NEIGHBOUR_OFFSETS.length, 6);
    const sums = NEIGHBOUR_OFFSETS.map(([x, y, z]) => Math.abs(x) + Math.abs(y) + Math.abs(z));
    assert.ok(sums.every(sum => sum === 1), 'only face-adjacent cells can support a placement');
});

test('the block below a target is the preferred support face', () => {
    const target = { x: 5, y: 70, z: 5 };
    const solid = worldOf(new Set(['5,69,5', '6,70,5']));

    const choice = placementReference(target, { solidAt: solid });
    assert.deepEqual(choice.reference, { x: 5, y: 69, z: 5 });
    assert.deepEqual(choice.face, { x: 0, y: 1, z: 0 },
        'the face vector must carry the reference to the target');
});

test('a wall cell over a root hollow still places against the trunk beside it', () => {
    // Dark forest floor: nothing under the wall cell (the ground drops away), but a
    // dark oak trunk stands in the next column. The old single-reference attempt
    // reported no_support_face here and abandoned the whole wall.
    const target = { x: 5, y: 70, z: 5 };
    const solid = worldOf(new Set(['6,70,5']));

    const choice = placementReference(target, { solidAt: solid });
    assert.ok(choice, 'a solid neighbour exists, so the cell is placeable');
    assert.deepEqual(choice.reference, { x: 6, y: 70, z: 5 });
    assert.deepEqual(choice.face, { x: -1, y: 0, z: 0 });
});

test('a cell with no solid neighbour at all reports no support face', () => {
    const target = { x: 5, y: 70, z: 5 };
    assert.equal(placementReference(target, { solidAt: worldOf(new Set()) }), null);
});

test('a caller hint is honoured when it is genuinely solid', () => {
    const target = { x: 5, y: 70, z: 5 };
    const solid = worldOf(new Set(['5,69,5', '5,70,4']));

    const choice = placementReference(target, {
        solidAt: solid, preferred: { x: 5, y: 70, z: 4 }
    });
    assert.deepEqual(choice.reference, { x: 5, y: 70, z: 4 },
        'an explicit reference that works is not second-guessed');
});

test('an unusable caller hint falls back instead of failing the cell', () => {
    const target = { x: 5, y: 70, z: 5 };
    const solid = worldOf(new Set(['5,69,5']));

    const choice = placementReference(target, {
        solidAt: solid, preferred: { x: 5, y: 70, z: 4 }   // air
    });
    assert.deepEqual(choice.reference, { x: 5, y: 69, z: 5 },
        'the hard-coded reference being air is exactly the live failure — fall back');
});

test('every candidate reference is face-adjacent to the target', () => {
    const target = { x: 0, y: 64, z: 0 };
    for (const [dx, dy, dz] of NEIGHBOUR_OFFSETS) {
        const neighbour = { x: dx, y: 64 + dy, z: dz };
        const choice = placementReference(target, {
            solidAt: worldOf(new Set([key(neighbour)]))
        });
        assert.deepEqual(choice.reference, neighbour);
        assert.deepEqual(
            { x: choice.reference.x + choice.face.x,
                y: choice.reference.y + choice.face.y,
                z: choice.reference.z + choice.face.z },
            target,
            'reference + face must land exactly on the target cell');
        assert.ok(Object.values(choice.face).every(value => !Object.is(value, -0)),
            'face vectors stay plain integers so they survive logs and deepEqual');
    }
});

test('every usable support face is offered, best first', () => {
    const target = { x: 5, y: 70, z: 5 };
    const solid = worldOf(new Set(['5,69,5', '6,70,5', '5,71,5']));

    const choices = placementReferences(target, { solidAt: solid });
    assert.equal(choices.length, 3, 'all three solid neighbours are usable');
    assert.deepEqual(choices[0].reference, { x: 5, y: 69, z: 5 }, 'ground first');
    assert.deepEqual(choices.at(-1).reference, { x: 5, y: 71, z: 5 }, 'ceiling last');
    for (const choice of choices) {
        assert.deepEqual({
            x: choice.reference.x + choice.face.x,
            y: choice.reference.y + choice.face.y,
            z: choice.reference.z + choice.face.z
        }, target);
    }
});

test('a caller hint is tried first but never removes the alternatives', () => {
    const target = { x: 5, y: 70, z: 5 };
    const solid = worldOf(new Set(['5,69,5', '6,70,5']));

    const choices = placementReferences(target, {
        solidAt: solid, preferred: { x: 6, y: 70, z: 5 }
    });
    assert.deepEqual(choices[0].reference, { x: 6, y: 70, z: 5 });
    assert.equal(choices.length, 2, 'the hint is a reordering, not a filter');
});
