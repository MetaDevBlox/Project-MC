import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';

import { constructionSupply, openHomeUpgrade, VALID_ACTIONS } from '../lib/actions.js';
import { actionAffordance } from '../lib/affordances.js';
import { setHome, initStats } from '../lib/stats.js';
import {
    initArchitecture, lockSite, completeSite, siteState, saveBlueprint,
    materialiseLayout, preferredMaterialForRole, loadBlueprint,
    BUILTIN_BLUEPRINTS, compileLayout
} from '../lib/architecture.js';

const CABIN_CELLS = compileLayout(BUILTIN_BLUEPRINTS.starter_cabin).cells.length;
const ANCHOR = { x: 10, y: 64, z: 10 };

// initStats subscribes to world events; it only needs them to exist.
function statsBot() {
    return {
        entity: { position: { x: 0, y: 64, z: 0 } },
        on: () => {}, once: () => {}, removeListener: () => {}
    };
}

function packBot(inventory) {
    return {
        time: { age: 48000 },
        inventory: { items: () => Object.entries(inventory).map(([name, count]) => ({ name, count })) }
    };
}

// A finished house of dirt, exactly as the world would leave it: the site cleared,
// the material surviving only in the completion record.
async function livedInHouse(material) {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'lore-upgrade-'));
    await initArchitecture(dir);
    await initStats(statsBot(), dir);
    await saveBlueprint(materialiseLayout(BUILTIN_BLUEPRINTS.starter_cabin, material));
    lockSite({ blueprint: 'starter_cabin', anchor: ANCHOR, total: CABIN_CELLS, day: 1, material });
    completeSite({ day: 1 });
    await setHome({ x: ANCHOR.x + 2, y: ANCHOR.y + 1, z: ANCHOR.z + 2 });
    return dir;
}

test('upgrade_home is a real action the agent may choose', () => {
    assert.ok(VALID_ACTIONS.includes('upgrade_home'));
});

test('mixed construction supply counts every pending role, not only wall blocks', () => {
    const layout = {
        ...BUILTIN_BLUEPRINTS.starter_cabin,
        foundation_material: 'stone',
        wall_material: 'bricks',
        roof_material: 'oak_planks'
    };
    const pending = [
        { role: 'foundation' },
        { role: 'walls' },
        { role: 'roof' },
        { role: 'roof' }
    ];
    const supply = constructionSupply([
        { name: 'stone', count: 1 },
        { name: 'bricks', count: 1 },
        { name: 'oak_planks', count: 1 }
    ], layout, pending);
    assert.equal(supply.available, 3);
    assert.deepEqual(supply.shortfall, { oak_planks: 1 });
});

test('the affordance needs both a built home and proper material', () => {
    assert.equal(actionAffordance({ hasHome: false, hasProperMaterial: true }, 'upgrade_home').ready, false);
    assert.equal(actionAffordance({ hasHome: true, hasProperMaterial: false }, 'upgrade_home').ready, false);
    assert.equal(actionAffordance({ hasHome: true, hasProperMaterial: true }, 'upgrade_home').ready, true);
    assert.match(actionAffordance({ hasHome: true, hasProperMaterial: false }, 'upgrade_home').blockedBy,
        /material/i);
});

// The site record is wiped the moment a build completes, so the ONLY surviving answer
// to "what is my house made of" is the completion record. Without it every finished
// house looks proper and no upgrade is ever scheduled.
test('a finished dirt house is still known to be dirt afterwards', async () => {
    await livedInHouse('dirt');
    assert.equal(siteState().material, null, 'the site itself is cleared, as before');
    const result = await openHomeUpgrade(packBot({ cobblestone: 96 }));
    assert.equal(result.ok, true, 'and the house is still recognised as a dirt one');
});

test('upgrading re-opens the house as a build site in the new material', async () => {
    await livedInHouse('dirt');
    const result = await openHomeUpgrade(packBot({ cobblestone: 96 }));
    assert.equal(result.material, 'cobblestone');
    const site = siteState();
    assert.equal(site.blueprint, 'starter_cabin');
    assert.deepEqual(site.anchor, ANCHOR, 'the same house, not a new one somewhere else');
    assert.equal(site.material, 'cobblestone');
    assert.equal(site.provisional, false, 'the job now in progress is a proper one');
});

// build_blueprint reads the blueprint off disk and replaces any cell whose material
// disagrees with it — one cell dug and refilled at a time. Rewriting this file IS the
// upgrade; if it still says dirt, every cell verifies and nothing happens.
test('the blueprint on disk is rewritten to the new material', async () => {
    await livedInHouse('dirt');
    await openHomeUpgrade(packBot({ cobblestone: 96 }));
    const saved = await loadBlueprint('starter_cabin');
    for (const role of ['foundation', 'walls', 'roof']) {
        assert.equal(preferredMaterialForRole(saved, role), 'cobblestone');
    }
});

test('a house already of proper material refuses the upgrade', async () => {
    await livedInHouse('cobblestone');
    const result = await openHomeUpgrade(packBot({ cobblestone: 96 }));
    assert.equal(result.ok, false);
    assert.match(result.reason, /already/i);
    assert.equal(siteState().blueprint, null, 'a stone house is not re-opened to be rebuilt in stone');
});

test('a proper home can be restyled role by role when LORE names the materials', async () => {
    await livedInHouse('cobblestone');
    const result = await openHomeUpgrade(packBot({
        stone: 25,
        bricks: 40,
        oak_planks: 25
    }), {
        floor_material: 'stone',
        wall_material: 'bricks',
        roof_material: 'oak_planks'
    });
    assert.equal(result.ok, true);
    assert.deepEqual(result.materials, {
        foundation: 'stone',
        walls: 'bricks',
        roof: 'oak_planks'
    });
    const saved = await loadBlueprint('starter_cabin');
    assert.equal(preferredMaterialForRole(saved, 'foundation'), 'stone');
    assert.equal(preferredMaterialForRole(saved, 'walls'), 'bricks');
    assert.equal(preferredMaterialForRole(saved, 'roof'), 'oak_planks');
    assert.deepEqual(siteState().palette, {
        foundation: 'stone',
        walls: 'bricks',
        accents: 'cobblestone',
        roof: 'oak_planks'
    });
});

test('an identical role choice does not reopen a finished home', async () => {
    await livedInHouse('cobblestone');
    const result = await openHomeUpgrade(packBot({ cobblestone: 64 }), {
        wall_material: 'cobblestone'
    });
    assert.equal(result.ok, false);
    assert.match(result.reason, /already match/i);
    assert.equal(siteState().blueprint, null);
});

// NEVER OPEN A WALL YOU CANNOT CLOSE. Re-siting with no material would send
// build_blueprint out to break dirt it has nothing to replace with.
test('without proper material it refuses rather than opening the house', async () => {
    await livedInHouse('dirt');
    const result = await openHomeUpgrade(packBot({ dirt: 300 }));
    assert.equal(result.ok, false);
    assert.match(result.reason, /material/i);
    assert.equal(siteState().blueprint, null, 'the house is left closed');
});

test('a trivial scrap of stone is not enough to open the walls', async () => {
    await livedInHouse('dirt');
    const result = await openHomeUpgrade(packBot({ cobblestone: 3 }));
    assert.equal(result.ok, false);
    assert.equal(siteState().blueprint, null);
});

test('one full batch is enough to start, since the site resumes', async () => {
    await livedInHouse('dirt');
    const result = await openHomeUpgrade(packBot({ cobblestone: 24 }));
    assert.equal(result.ok, true, 'an upgrade is resumable — waiting for all eighty is the old mistake');
});

test('with no home at all there is nothing to upgrade', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'lore-upgrade-'));
    await initArchitecture(dir);
    await initStats(statsBot(), dir);
    const result = await openHomeUpgrade(packBot({ cobblestone: 96 }));
    assert.equal(result.ok, false);
});

test('planks upgrade a dirt house just as well as stone', async () => {
    await livedInHouse('dirt');
    const result = await openHomeUpgrade(packBot({ oak_planks: 96 }));
    assert.equal(result.ok, true);
    assert.equal(result.material, 'oak_planks');
});
