import { test } from 'node:test';
import assert from 'node:assert/strict';
import vec3Pkg from 'vec3';
const Vec3 = vec3Pkg.Vec3;

import {
    constructionBounds, insideConstructionFootprint, placementThreatensBuilder,
    emergencyRoofPlan, isConstructionMaterial, isSealedIn, isProtectedConstructionCell
} from '../lib/actions.js';

test('construction staging treats the whole footprint as unsafe workspace', () => {
    const anchor = new Vec3(110, 68, -58);
    const cells = [
        { dx: 0, dy: 0, dz: 0 },
        { dx: 4, dy: 3, dz: 4 }
    ];
    const bounds = constructionBounds(cells, anchor);
    assert.deepEqual(bounds, { minX: 110, maxX: 114, minZ: -58, maxZ: -54 });
    assert.equal(insideConstructionFootprint(new Vec3(113, 67, -56), bounds), true,
        'the live-test trapped position is inside the active site');
    assert.equal(insideConstructionFootprint(new Vec3(109, 68, -56), bounds), false);
});

test('the builder rejects placements in its body column', () => {
    const feet = new Vec3(5, 64, 5);
    assert.equal(placementThreatensBuilder(new Vec3(5, 64, 5), feet), true);
    assert.equal(placementThreatensBuilder(new Vec3(5, 66, 5), feet), true,
        'an overhead cap is unsafe too');
    assert.equal(placementThreatensBuilder(new Vec3(6, 65, 5), feet), false);
});

test('an emergency roof builds a support first, then places the cap against it', () => {
    const feet = new Vec3(8, 70, -3);
    const plan = emergencyRoofPlan(feet, 1, 0);
    assert.deepEqual(plan.supportTarget, new Vec3(9, 72, -3));
    assert.deepEqual(plan.supportReference, new Vec3(9, 71, -3));
    assert.deepEqual(plan.capTarget, new Vec3(8, 72, -3));
    assert.deepEqual(plan.capReference, plan.supportTarget,
        'the cap references a block that the plan actually creates');
});

test('dirt remains usable for emergencies but does not fund a permanent cabin', () => {
    assert.equal(isConstructionMaterial('cobblestone'), true);
    assert.equal(isConstructionMaterial('oak_planks'), true);
    assert.equal(isConstructionMaterial('sandstone'), true,
        'the live desert run carried ample sound sandstone that must count');
    assert.equal(isConstructionMaterial('packed_mud'), true);
    assert.equal(isConstructionMaterial('mud'), false);
    assert.equal(isConstructionMaterial('dirt'), false);
});

test('thin snow is not mistaken for a mob-proof shelter wall', () => {
    const feet = new Vec3(0, 64, 0);
    const full = { name: 'dirt', boundingBox: 'block', shapes: [[0, 0, 0, 1, 1, 1]] };
    const snow = { name: 'snow', boundingBox: 'block', shapes: [[0, 0, 0, 1, 0.125, 1]] };
    const bot = {
        entity: { position: feet },
        blockAt(pos) {
            if (pos.x === 1 && pos.y === 64 && pos.z === 0) return snow;
            return full;
        }
    };
    assert.equal(isSealedIn(bot), false);
});

test('resource gathering cannot mine the active cabin or an established home', () => {
    const activeArea = { cellKeys: new Set(['112,68,-56']) };
    assert.equal(isProtectedConstructionCell(new Vec3(112, 68, -56), activeArea), true);
    assert.equal(isProtectedConstructionCell(new Vec3(120, 64, -40), activeArea), false);
    const home = new Vec3(112, 69, -56);
    assert.equal(isProtectedConstructionCell(new Vec3(114, 71, -54), null, home), true);
    assert.equal(isProtectedConstructionCell(new Vec3(116, 69, -56), null, home), false);
});
