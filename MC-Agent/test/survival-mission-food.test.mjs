import test from 'node:test';
import assert from 'node:assert/strict';
import { Vec3 } from 'vec3';

import {
    classifyShoreSafeCod, findReachableDryFrontier, shoreCodAbortReason,
    SHORE_COD_MAX_PURSUIT_MS
} from '../lib/actions.js';

const cell = (name, position, solid = true) => ({
    name,
    position: position.clone(),
    boundingBox: solid ? 'block' : 'empty',
    shapes: solid ? [[0, 0, 0, 1, 1, 1]] : []
});

function shoreBot({ deep = false, hostile = false } = {}) {
    const entities = {};
    if (hostile) {
        entities[7] = {
            id: 7, name: 'zombie', type: 'hostile', position: new Vec3(2, 64, 2)
        };
    }
    return {
        entity: { position: new Vec3(0, 64, 0) },
        entities,
        game: { minY: -64, height: 384 },
        blockAt(pos) {
            const x = Math.floor(pos.x);
            const y = Math.floor(pos.y);
            if (x <= 0) return y <= 63 ? cell('stone', pos) : cell('air', pos, false);
            if (deep) {
                if (y <= 55) return cell('stone', pos);
                if (y <= 63) return cell('water', pos, false);
            } else {
                if (y <= 62) return cell('stone', pos);
                if (y === 63) return cell('water', pos, false);
            }
            return cell('air', pos, false);
        }
    };
}

const cod = { id: 4, name: 'cod', type: 'water_creature', position: new Vec3(1, 63, 0) };

test('an injured hungry agent may target cod only beside a verified shallow dry exit', () => {
    const safe = classifyShoreSafeCod(shoreBot(), cod, { oxygen: 20 });
    assert.equal(safe.safe, true);
    assert.equal(safe.depth, 1);
    assert.ok(safe.exit);

    assert.equal(classifyShoreSafeCod(shoreBot({ deep: true }), cod, { oxygen: 20 }).safe, false);
    assert.equal(classifyShoreSafeCod(shoreBot(), cod, { oxygen: 5 }).reason, 'oxygen_reserve_low');
    assert.equal(classifyShoreSafeCod(shoreBot({ hostile: true }), cod, { oxygen: 20 }).reason,
        'hostile_nearby');
});

test('shore-fish pursuit has explicit time, oxygen, damage, hostile, and exit aborts', () => {
    assert.equal(shoreCodAbortReason({ elapsedMs: SHORE_COD_MAX_PURSUIT_MS + 1 }),
        'pursuit_timeout');
    assert.equal(shoreCodAbortReason({ oxygen: 3 }), 'oxygen_reserve');
    assert.equal(shoreCodAbortReason({ damageTaken: 3 }), 'damage_budget');
    assert.equal(shoreCodAbortReason({ hostileNearby: true }), 'hostile_arrival');
    assert.equal(shoreCodAbortReason({
        shoreSafety: { safe: false, reason: 'no_verified_dry_exit' }
    }), 'no_verified_dry_exit');
});

test('dry exploration returns only a frontier connected to the current landmass', () => {
    const bot = shoreBot();
    const target = findReachableDryFrontier(bot, {
        minDistance: 4,
        maxDistance: 8,
        preferred: { x: 20, z: 0 }
    });
    assert.ok(target);
    assert.ok(target.x <= 0, 'the frontier must not cross the water boundary at x=1');
});
