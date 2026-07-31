import { test } from 'node:test';
import assert from 'node:assert/strict';
import vec3Pkg from 'vec3';

import { findEmergencyShelterSite } from '../lib/actions.js';

const { Vec3 } = vec3Pkg;

function block(position, name, boundingBox) {
    return {
        position, name, boundingBox,
        ...(name === 'stone' ? { harvestTools: { 101: true } } : {})
    };
}

function waterSpawnBot() {
    return {
        entity: { position: new Vec3(0, 64, 0) },
        inventory: { items: () => [{ name: 'wooden_pickaxe', type: 101, count: 1 }] },
        canDigBlock: b => b?.boundingBox === 'block',
        blockAt(pos) {
            const p = pos.floored();
            const onLand = p.x >= 8 && p.x <= 14 && Math.abs(p.z) <= 3;
            if (onLand) {
                return p.y <= 63
                    ? block(p, 'stone', 'block')
                    : block(p, 'air', 'empty');
            }
            if (p.y <= 59) return block(p, 'stone', 'block');
            if (p.y <= 64) return block(p, 'water', 'empty');
            return block(p, 'air', 'empty');
        }
    };
}

test('the wide shelter probe can acquire dry footing beyond the old six-block radius', () => {
    const bot = waterSpawnBot();
    assert.equal(findEmergencyShelterSite(bot, null, 6), null);
    const site = findEmergencyShelterSite(bot, null, 16);
    assert.ok(site, 'a supported dry site should be found beyond the immediate water spawn');
    assert.ok(Math.hypot(site.feet.x, site.feet.z) > 6);
});
