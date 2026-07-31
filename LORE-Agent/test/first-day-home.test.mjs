import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import vec3Pkg from 'vec3';
const { Vec3 } = vec3Pkg;

import { bestAvailableMaterial, buildableStock } from '../lib/materials.js';
import {
    initArchitecture, designBlueprint, compileLayout, siteState, completeSite,
    isProvisionalHome, BUILTIN_BLUEPRINTS, preferredMaterialForRole, loadBlueprint
} from '../lib/architecture.js';
import { homeCompletionState, openHomeUpgrade, CONSTRUCTION_BATCH_BLOCKS } from '../lib/actions.js';
import { setHome, getHome, initStats } from '../lib/stats.js';

const CABIN_CELLS = compileLayout(BUILTIN_BLUEPRINTS.starter_cabin).cells.length;

function flatBot(inventory) {
    return {
        entity: { position: new Vec3(0.5, 64, 0.5) },
        time: { age: 6000 },
        inventory: {
            items: () => Object.entries(inventory).map(([name, count]) => ({ name, count }))
        },
        blockAt: pos => (pos.y < 64
            ? { name: 'grass_block', boundingBox: 'block' }
            : { name: 'air', boundingBox: 'empty' }),
        on: () => {}, once: () => {}, removeListener: () => {}
    };
}

async function freshWorld() {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'lore-day1-'));
    await initArchitecture(dir);
    await initStats(flatBot({}), dir);
    return dir;
}

// THE WHOLE POINT OF THIS FEATURE, end to end and without a live server.
//
// Day one: no pickaxe, no stone, a stack of hand-dug dirt. The agent must get a real
// home out of that — walls, roof, somewhere to sleep — and must know it still owes
// itself a proper one. Before this work it had built ONE house in its entire recorded
// history (138 build_shelter attempts to 1 build_house), because starter_cabin
// demanded eighty cobblestone it had no way to gather.
test('a day-one agent with only dirt gets a home, honestly labelled', async () => {
    await freshWorld();
    const inventory = { dirt: 96 };                    // hand-dug, no pickaxe needed
    const bot = flatBot(inventory);

    // 1. The gate that used to read zero.
    assert.ok(buildableStock(bot.inventory.items()) >= CONSTRUCTION_BATCH_BLOCKS,
        'dirt must register as building stock or nothing downstream ever runs');

    // 2. The cabin is designed in what it actually holds.
    const design = await designBlueprint(bot, { name: 'starter_cabin' });
    assert.equal(design.material, 'dirt');
    assert.equal(design.total, CABIN_CELLS, 'same cabin, cheaper walls');
    assert.equal(siteState().provisional, true);

    // 3. build_blueprint reads the design off disk — it must be the dirt one.
    assert.equal(preferredMaterialForRole(await loadBlueprint('starter_cabin'), 'walls'), 'dirt');

    // 4. The shell encloses. It is a home, and it is not finished.
    const provisionalAtCompletion = siteState().provisional;
    completeSite({ day: 1 });
    const enclosed = homeCompletionState({
        usable: true,
        missingFixtures: ['bed', 'crafting_table', 'furnace'],
        provisional: provisionalAtCompletion
    });
    assert.equal(enclosed.isHome, true, 'it can sleep here tonight');
    assert.equal(enclosed.finished, false);
    assert.ok(enclosed.outstanding.length >= 3, 'and it is told exactly what is left');

    // 5. The home knows what it is made of, even after the site is cleared.
    await setHome({ x: 2, y: 65, z: 2 });
    assert.ok(getHome(), 'a dirt house is a real home, not a draft');
    assert.equal(isProvisionalHome(getHome()), true);
});

// Day three: it has a pickaxe and a stack of cobblestone. The upgrade is available,
// and taking it re-opens its OWN house rather than starting a second one.
test('the same house is later upgraded in place, not replaced', async () => {
    await freshWorld();
    await designBlueprint(flatBot({ dirt: 96 }), { name: 'starter_cabin' });
    const anchor = siteState().anchor;
    completeSite({ day: 1 });
    await setHome({ x: anchor.x + 2, y: anchor.y + 1, z: anchor.z + 2 });

    const upgrade = await openHomeUpgrade(flatBot({ cobblestone: 96 }));
    assert.equal(upgrade.ok, true);
    assert.equal(upgrade.material, 'cobblestone');
    assert.deepEqual(siteState().anchor, anchor, 'the house it lives in, not a new one');
    assert.equal(siteState().provisional, false);
    assert.equal(preferredMaterialForRole(await loadBlueprint('starter_cabin'), 'walls'), 'cobblestone',
        'every dirt cell now reads as WRONG material, which is what makes the engine replace it');
});

test('an agent that already has stone never settles for dirt', async () => {
    await freshWorld();
    const design = await designBlueprint(flatBot({ cobblestone: CABIN_CELLS + 4, dirt: 300 }),
        { name: 'starter_cabin' });
    assert.equal(design.material, 'cobblestone');
    assert.equal(siteState().provisional, false);
    const done = homeCompletionState({ usable: true, missingFixtures: [], provisional: false });
    assert.equal(done.finished, true, 'stone walls plus fixtures is a finished house');
});

test('an agent with nothing but sand and gravel still cannot build a house', async () => {
    await freshWorld();
    const bot = flatBot({ sand: 200, gravel: 200 });
    assert.equal(buildableStock(bot.inventory.items()), 0,
        'a wall that falls on you is not a wall');
    assert.equal(bestAvailableMaterial({ sand: 200, gravel: 200 }, CABIN_CELLS), null);
});
