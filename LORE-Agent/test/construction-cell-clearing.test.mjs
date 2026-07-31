import { test } from 'node:test';
import assert from 'node:assert/strict';
import vec3Pkg from 'vec3';
const Vec3 = vec3Pkg.Vec3;

import { clearConstructionCell } from '../lib/actions.js';

const target = new Vec3(4, 70, -2);
const block = (name, boundingBox) => ({ name, boundingBox });

test('construction clears an empty-collision mushroom before placement', async () => {
    let current = block('brown_mushroom', 'empty');
    let dug = null;
    const bot = {
        blockAt: () => current,
        canDigBlock: candidate => candidate === current,
        async dig(candidate) {
            dug = candidate;
            current = block('air', 'empty');
        }
    };

    assert.equal(await clearConstructionCell(bot, target), true);
    assert.equal(dug.name, 'brown_mushroom');
});

test('construction leaves air alone', async () => {
    let digs = 0;
    const bot = {
        blockAt: () => block('air', 'empty'),
        canDigBlock: () => true,
        async dig() { digs++; }
    };

    assert.equal(await clearConstructionCell(bot, target), true);
    assert.equal(digs, 0);
});

test('construction refuses to clear fluids', async () => {
    let digs = 0;
    const bot = {
        blockAt: () => block('water', 'empty'),
        canDigBlock: () => true,
        async dig() { digs++; }
    };

    assert.equal(await clearConstructionCell(bot, target), false);
    assert.equal(digs, 0);
});

test('construction preserves a solid block that is holding back fluid', async () => {
    let digs = 0;
    const stone = block('stone', 'block');
    const water = block('water', 'empty');
    const bot = {
        blockAt(pos) {
            return pos.equals(target) ? stone : water;
        },
        canDigBlock: () => true,
        async dig() { digs++; }
    };

    assert.equal(await clearConstructionCell(bot, target), false);
    assert.equal(digs, 0);
});
