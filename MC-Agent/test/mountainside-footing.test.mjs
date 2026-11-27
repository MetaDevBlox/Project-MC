import { test } from 'node:test';
import assert from 'node:assert/strict';
import vec3Pkg from 'vec3';
const { Vec3 } = vec3Pkg;

import { classifyPosition, POSITION_KIND } from '../lib/perception.js';

// THE MOUNTAINSIDE MAROONING. Live, pinned at (271,110,-73) with 68 of 71 actions
// "explore | failed_no_progress" and the body reporting "Still enclosed after carving"
// on an open hillside:
//
//    118 118 118 111 111 118 119 119 120
//    119 118 118 116 [112] 112 118 118 118    feet y=110
//
// estimateLocalSurfaceY takes the MEDIAN walkable surface of the neighbouring columns,
// searching up to 96 blocks above the body. On a slope every neighbour is higher, so
// the median came out ~118 against feet at 110, depth >= 4 fired, and the body was
// classified OPEN_SHAFT. Surface recovery's success condition then became "be level
// with the median of your neighbours" — unreachable without scaling a cliff, so it
// carved, failed, and repeated forever. The same defect, on gentler ground, produced
// the earlier stall at y=73 that reported "no verified dry terrain" while standing on
// dry land.
//
// Height relative to neighbours cannot distinguish a shaft from a hillside. Whether
// the body can simply WALK OUT can: a shaft has walls on every side, a ledge does not.

const air = pos => ({ name: 'air', boundingBox: 'empty', position: pos, shapes: [] });
const rock = pos => ({
    name: 'stone', boundingBox: 'block', position: pos, shapes: [[0, 0, 0, 1, 1, 1]]
});

// A hillside: the body stands on a ledge at y=110 with walkable ground one block up
// beside it, while the surrounding mountain rises to ~119.
function hillsideBot() {
    return {
        entity: { position: new Vec3(271.4, 110, -73.5) },
        game: { minY: -64, height: 384 },
        blockAt(pos) {
            const x = Math.floor(pos.x), y = Math.floor(pos.y), z = Math.floor(pos.z);
            const p = new Vec3(x, y, z);
            // The ledge the body occupies, and one adjacent step up onto the slope.
            const onLedge = x === 271 && z === -74;
            if (onLedge) return y <= 109 ? rock(p) : air(p);
            const neighbourOfLedge = Math.abs(x - 271) <= 1 && Math.abs(z + 74) <= 1;
            if (neighbourOfLedge) return y <= 110 ? rock(p) : air(p);  // walkable at y=111
            return y <= 118 ? rock(p) : air(p);                         // the mountain
        }
    };
}

// A genuine 1x1 shaft dug straight down: solid rock on every side, sky far above.
function shaftBot() {
    return {
        entity: { position: new Vec3(0.5, 60, 0.5) },
        game: { minY: -64, height: 384 },
        blockAt(pos) {
            const x = Math.floor(pos.x), y = Math.floor(pos.y), z = Math.floor(pos.z);
            const p = new Vec3(x, y, z);
            const inShaft = x === 0 && z === 0;
            if (inShaft) return y <= 59 ? rock(p) : air(p);   // open column above
            return y <= 80 ? rock(p) : air(p);                // solid walls to the surface
        }
    };
}

test('a body on a hillside ledge is on the surface, not in a shaft', () => {
    assert.equal(classifyPosition(hillsideBot()), POSITION_KIND.SURFACE,
        'it can step straight onto the slope beside it — being lower than the '
        + 'surrounding mountain is not the same as being underground');
});

test('a body at the bottom of a real dug shaft is still an open shaft', () => {
    assert.equal(classifyPosition(shaftBot()), POSITION_KIND.OPEN_SHAFT,
        'walls on every side and sky far above is exactly what this verdict is for');
});
