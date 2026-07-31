import { test } from 'node:test';
import assert from 'node:assert/strict';
import vec3Pkg from 'vec3';

import {
    bedRecipeFor, doorIsOpen, doorwayCrossingPlan, hasFurnaceFuel,
    isInsideShelterRoom, selectProcessableMaterial
} from '../lib/actions.js';

const Vec3 = vec3Pkg.Vec3;
const air = position => ({ name: 'air', boundingBox: 'empty', position });
const stone = position => ({ name: 'cobblestone', boundingBox: 'block', position });

function roomBot(position = new Vec3(0, 1, 0)) {
    const blocks = new Map();
    const put = (x, y, z, block = stone) => {
        const pos = new Vec3(x, y, z);
        blocks.set(`${x},${y},${z}`, block(pos));
    };
    // Three-by-three interior, with the body in the centre.
    for (let x = -1; x <= 1; x++) {
        for (let z = -1; z <= 1; z++) {
            put(x, 0, z);
            put(x, 3, z);
        }
    }
    for (let y = 1; y <= 2; y++) {
        for (let n = -1; n <= 1; n++) {
            put(-1, y, n);
            put(1, y, n);
            put(n, y, -1);
            put(n, y, 1);
        }
    }
    return {
        entity: { position },
        blockAt(pos) {
            return blocks.get(`${pos.x},${pos.y},${pos.z}`) ?? air(pos);
        }
    };
}

test('a roof, floor, and four enclosing boundaries prove physical room occupancy', () => {
    assert.equal(isInsideShelterRoom(roomBot()), true);
});

test('standing just outside a wall is not treated as being inside the home', () => {
    assert.equal(isInsideShelterRoom(roomBot(new Vec3(0, 1, 2))), false);
});

test('door safety distinguishes an open wooden door from a closed one', () => {
    assert.equal(doorIsOpen({
        name: 'oak_door', getProperties: () => ({ open: true })
    }), true);
    assert.equal(doorIsOpen({
        name: 'oak_door', getProperties: () => ({ open: false })
    }), false);
    assert.equal(doorIsOpen({ name: 'cobblestone' }), false);
});

test('box doorway plan approaches outside, crosses the door, and stops inside', () => {
    const plan = doorwayCrossingPlan({
        shape: 'hollow_box', width: 5, depth: 5, height: 3, doorway: true
    }, new Vec3(-45, 76, 32));
    assert.deepEqual(plan.door, new Vec3(-43, 77, 32));
    assert.deepEqual(plan.exterior, new Vec3(-43, 77, 31));
    assert.deepEqual(plan.interior, new Vec3(-43, 77, 33));
});

test('cylinder doorway plan enters from the positive-X face', () => {
    const plan = doorwayCrossingPlan({
        shape: 'hollow_cylinder', radius: 3, height: 4, doorway: true
    }, new Vec3(10, 64, 20));
    assert.deepEqual(plan.door, new Vec3(16, 65, 23));
    assert.deepEqual(plan.exterior, new Vec3(17, 65, 23));
    assert.deepEqual(plan.interior, new Vec3(15, 65, 23));
});

test('three matching wool of any natural color can become a bed', () => {
    assert.equal(bedRecipeFor([{ name: 'black_wool', count: 3 }]), 'black_bed');
    assert.equal(bedRecipeFor([
        { name: 'white_wool', count: 2 }, { name: 'black_wool', count: 1 }
    ]), null);
});

test('night processing prefers food before decorative building refinement', () => {
    assert.equal(selectProcessableMaterial([
        { name: 'cobblestone', count: 64 },
        { name: 'mutton', count: 2 }
    ])?.name, 'mutton');
});

test('coal, charcoal, planks, and logs are all valid furnace fuel reserves', () => {
    for (const name of ['coal', 'charcoal', 'oak_planks', 'spruce_log']) {
        assert.equal(hasFurnaceFuel([{ name, count: 1 }]), true, name);
    }
    assert.equal(hasFurnaceFuel([{ name: 'stick', count: 8 }]), false);
});
