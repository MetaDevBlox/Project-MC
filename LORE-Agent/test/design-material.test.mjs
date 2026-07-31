import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import vec3Pkg from 'vec3';
const { Vec3 } = vec3Pkg;

import {
    initArchitecture, designBlueprint, siteState, loadBlueprint,
    preferredMaterialForRole, compileLayout, BUILTIN_BLUEPRINTS
} from '../lib/architecture.js';

const CABIN_CELLS = compileLayout(BUILTIN_BLUEPRINTS.starter_cabin).cells.length;

// Flat, open ground: solid below y=64, air above. Exactly what findBuildSite wants.
function flatBot(inventory) {
    return {
        entity: { position: new Vec3(0.5, 64, 0.5) },
        time: { age: 1000 },
        inventory: {
            items: () => Object.entries(inventory).map(([name, count]) => ({ name, count }))
        },
        blockAt: pos => (pos.y < 64
            ? { name: 'grass_block', boundingBox: 'block' }
            : { name: 'air', boundingBox: 'empty' })
    };
}

async function scratch() {
    await initArchitecture(await fs.mkdtemp(path.join(os.tmpdir(), 'lore-design-')));
}

test('a full stack of dirt sites a dirt cabin', async () => {
    await scratch();
    const result = await designBlueprint(flatBot({ dirt: 96 }), { name: 'starter_cabin' });
    assert.equal(result.material, 'dirt');
    assert.equal(siteState().provisional, true);
});

// THE FALLBACK THAT MAKES DAY ONE POSSIBLE. buildHouse sites a cabin as soon as it
// holds one batch (24), not a full 80 — so requiring enough for the WHOLE build would
// leave the material unchosen and the cabin silently back on cobblestone it cannot get.
test('one batch of dirt is enough to commit the cabin to dirt', async () => {
    await scratch();
    const result = await designBlueprint(flatBot({ dirt: 30 }), { name: 'starter_cabin' });
    assert.equal(result.material, 'dirt',
        'thirty dirt starts a house tonight; waiting for eighty cobblestone never did');
    assert.equal(siteState().material, 'dirt');
});

test('the sited blueprint on disk is the dirt one, not the cobblestone template', async () => {
    await scratch();
    await designBlueprint(flatBot({ dirt: 30 }), { name: 'starter_cabin' });
    const saved = await loadBlueprint('starter_cabin');
    for (const role of ['foundation', 'walls', 'roof']) {
        assert.equal(preferredMaterialForRole(saved, role), 'dirt',
            'build_blueprint reads this file — if it still says cobblestone, nothing was gained');
    }
});

test('enough cobblestone for the whole build keeps the cabin stone', async () => {
    await scratch();
    const result = await designBlueprint(flatBot({ cobblestone: CABIN_CELLS + 5, dirt: 300 }),
        { name: 'starter_cabin' });
    assert.equal(result.material, 'cobblestone', 'dirt is the floor of the choice, never the default');
    assert.equal(siteState().provisional, false);
});

// Covering the WHOLE build beats covering one batch. Committing eighty cells to a
// material it holds twenty-five of is the original failure: four supply runs for
// stone it could not reliably mine, restarted every night.
test('a material that covers the whole build beats a scarcer better one', async () => {
    await scratch();
    const result = await designBlueprint(flatBot({ cobblestone: 25, dirt: 96 }),
        { name: 'starter_cabin' });
    assert.equal(result.material, 'dirt');
});

test('the cabin keeps its shape whatever it is built from', async () => {
    await scratch();
    const result = await designBlueprint(flatBot({ dirt: 96 }), { name: 'starter_cabin' });
    assert.equal(result.total, CABIN_CELLS);
});
