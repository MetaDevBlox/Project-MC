import { test } from 'node:test';
import assert from 'node:assert/strict';
import vec3Pkg from 'vec3';
const Vec3 = vec3Pkg.Vec3;

import { homeApronRepairPlan } from '../lib/actions.js';

const CABIN = {
    name: 'maintenance_cabin',
    shape: 'hollow_box',
    width: 5,
    depth: 5,
    height: 3,
    foundation_material: 'cobblestone',
    wall_material: 'cobblestone',
    accent_material: 'cobblestone',
    roof_material: 'cobblestone',
    doorway: true,
    roof: true
};

const key = pos => `${pos.x},${pos.y},${pos.z}`;
const solid = (name = 'dirt') => ({ name, boundingBox: 'block' });
const empty = (name = 'air') => ({ name, boundingBox: 'empty' });

test('home apron repair refills a bounded creeper crater to the established grade', () => {
    const anchor = new Vec3(20, 65, -10);
    const blocks = new Map();
    for (let dx = -2; dx < 7; dx++) {
        for (let dz = -2; dz < 7; dz++) {
            blocks.set(key(anchor.offset(dx, -1, dz)), solid());
        }
    }

    // Two-block-deep crater directly outside the doorway-side wall.
    blocks.delete(key(anchor.offset(2, -1, -1)));
    blocks.delete(key(anchor.offset(2, -2, -1)));
    blocks.set(key(anchor.offset(2, -3, -1)), solid('stone'));

    const bot = {
        blockAt(pos) {
            return blocks.get(key(pos)) ?? empty();
        }
    };
    const plan = homeApronRepairPlan(bot, CABIN, anchor);
    assert.deepEqual(plan.filter(p => p.x === 22 && p.z === -11), [
        { x: 22, y: 63, z: -11 },
        { x: 22, y: 64, z: -11 }
    ], 'repair is bottom-up and stops at the original ground height');
});

test('home apron repair ignores the house footprint, fluids, and deep natural drops', () => {
    const anchor = new Vec3(0, 65, 0);
    const bot = {
        blockAt(pos) {
            if (pos.x === -1 && pos.z === 2 && pos.y === 64) return empty('water');
            if (pos.x >= 0 && pos.x < 5 && pos.z >= 0 && pos.z < 5) return empty();
            return pos.y === 60 ? solid('stone') : empty();
        }
    };
    const plan = homeApronRepairPlan(bot, CABIN, anchor);
    assert.equal(plan.length, 0);
});
