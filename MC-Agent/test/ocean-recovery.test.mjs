import test from 'node:test';
import assert from 'node:assert/strict';
import { Vec3 } from 'vec3';

import { findNearestDrySurfaceSite } from '../lib/actions.js';

const air = position => ({
    name: 'air', boundingBox: 'empty', position: position.clone(), shapes: []
});
const water = position => ({
    name: 'water', boundingBox: 'empty', position: position.clone(), shapes: []
});
const stone = position => ({
    name: 'stone', boundingBox: 'block', position: position.clone(),
    shapes: [[0, 0, 0, 1, 1, 1]]
});
const sand = position => ({
    name: 'sand', boundingBox: 'block', position: position.clone(),
    shapes: [[0, 0, 0, 1, 1, 1]]
});

function oceanBot(position = new Vec3(0, 62, 0)) {
    return {
        entity: { position },
        game: { minY: -64, height: 384 },
        blockAt(pos) {
            const x = Math.floor(pos.x), y = Math.floor(pos.y), z = Math.floor(pos.z);
            const island = x >= 8 && x <= 14 && z >= -3 && z <= 3;
            if (island) return y <= 63 ? sand(pos) : air(pos);
            if (y <= 58) return stone(pos);
            if (y <= 63) return water(pos);
            return air(pos);
        }
    };
}

test('a swimmer selects the nearest stable island surface, not an abstract sector coordinate', () => {
    const site = findNearestDrySurfaceSite(oceanBot(), { maxDistance: 32 });
    assert.ok(site, 'the visible island must be detected');
    assert.equal(site.y, 64);
    assert.ok(site.x >= 8 && site.x <= 14);
    assert.ok(site.z >= -3 && site.z <= 3);
});

test('safe-ground relocation refuses an ocean bearing with no verified dry continuation', () => {
    const bot = oceanBot(new Vec3(10, 64, 0));
    const site = findNearestDrySurfaceSite(bot, {
        maxDistance: 12,
        minDistance: 8,
        preferred: { x: 40, z: 0 }
    });
    assert.equal(site, null,
        'a blind coordinate across open water must not become a travel target');
});
