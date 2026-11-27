import { test } from 'node:test';
import assert from 'node:assert/strict';

import { preferUnmarkedTarget } from '../lib/actions.js';

// Live, standing on a coal seam it could see and not reach:
//
//   ⛏️ Passing coal_ore 5 blocks away — taking it.
//   ⛏️ Prospecting stopped: Took to long to decide path to goal!
//   ⛏️ No reachable iron/coal within 40 blocks — mining stone instead.
//
// The prospector saw coal five blocks away; mine_iron reported none within forty. A
// pathfinder timeout had blacklisted the ore, and mine_iron filtered its candidates
// through that blacklist, so one failed route erased the entire seam.
//
// This is the third site of the same category error — the quarry's candidate filter
// and its stair cells were the first two. The blacklist records "I could not WALK
// there", which is a hint about routing, never proof the resource is absent.
const at = (x, y, z) => ({ position: { x, y, z } });
const marked = (...list) => pos => list.some(p => p.x === pos.x && p.y === pos.y && p.z === pos.z);

test('an unmarked target is preferred when one exists', () => {
    const chosen = preferUnmarkedTarget(
        [at(1, 2, 3), at(4, 5, 6)],
        marked({ x: 1, y: 2, z: 3 }));
    assert.deepEqual(chosen.position, { x: 4, y: 5, z: 6 });
});

test('a marked target is still returned rather than hiding the seam', () => {
    const chosen = preferUnmarkedTarget(
        [at(1, 2, 3)],
        marked({ x: 1, y: 2, z: 3 }));
    assert.deepEqual(chosen?.position, { x: 1, y: 2, z: 3 },
        'one failed route is not evidence the ore stopped existing');
});

test('genuinely empty ground still reports nothing', () => {
    assert.equal(preferUnmarkedTarget([], marked({ x: 0, y: 0, z: 0 })), null);
    assert.equal(preferUnmarkedTarget([null, undefined], () => false), null);
});
