import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';

import {
    initArchitecture, materialiseLayout, lockSite, siteState, clearSite, completeSite,
    updateSite, compileLayout, BUILTIN_BLUEPRINTS, preferredMaterialForRole
} from '../lib/architecture.js';

const scratch = () => fs.mkdtemp(path.join(os.tmpdir(), 'lore-site-')).then(initArchitecture);

test('materialising a layout sets every role to one material', () => {
    const built = materialiseLayout(BUILTIN_BLUEPRINTS.starter_cabin, 'dirt');
    for (const role of ['foundation', 'walls', 'accents', 'roof']) {
        assert.equal(preferredMaterialForRole(built, role), 'dirt',
            `${role} must use the chosen material — mixing is what produced the patchwork shell`);
    }
});

test('materialising does not mutate the original blueprint', () => {
    materialiseLayout(BUILTIN_BLUEPRINTS.starter_cabin, 'dirt');
    assert.equal(BUILTIN_BLUEPRINTS.starter_cabin.wall_material, 'cobblestone',
        'the library design is a template, not a scratchpad');
});

test('materialising preserves the shape exactly', () => {
    const before = compileLayout(BUILTIN_BLUEPRINTS.starter_cabin).cells.length;
    const after = compileLayout(materialiseLayout(BUILTIN_BLUEPRINTS.starter_cabin, 'dirt')).cells.length;
    assert.equal(after, before, 'a dirt cabin is the same 5x5x3 cabin');
});

test('materialising with no material leaves the design alone', () => {
    assert.equal(materialiseLayout(BUILTIN_BLUEPRINTS.starter_cabin, null),
        BUILTIN_BLUEPRINTS.starter_cabin);
});

test('a site built of dirt reports itself provisional', async () => {
    await scratch();
    lockSite({ blueprint: 'starter_cabin', anchor: { x: 0, y: 64, z: 0 }, total: 80, day: 1, material: 'dirt' });
    assert.equal(siteState().material, 'dirt');
    assert.equal(siteState().provisional, true, 'a dirt house is a home in progress');
});

test('a site built of stone is not provisional', async () => {
    await scratch();
    lockSite({ blueprint: 'starter_cabin', anchor: { x: 0, y: 64, z: 0 }, total: 80, day: 1, material: 'cobblestone' });
    assert.equal(siteState().provisional, false);
});

test('a site with no recorded material is not called provisional', async () => {
    await scratch();
    lockSite({ blueprint: 'starter_cabin', anchor: { x: 0, y: 64, z: 0 }, total: 80, day: 1 });
    assert.equal(siteState().provisional, false,
        'unknown is not the same as dirt — never invent an upgrade job');
});

test('clearing the site clears the material with it', async () => {
    await scratch();
    lockSite({ blueprint: 'starter_cabin', anchor: { x: 0, y: 64, z: 0 }, total: 80, day: 1, material: 'dirt' });
    clearSite();
    assert.equal(siteState().material, null);
    assert.equal(siteState().provisional, false);
});

// A finished build hands the site back empty for the NEXT structure. Leaving the old
// material behind would label a fresh, unstarted site as a dirt shell.
test('completing the site clears the material with it', async () => {
    await scratch();
    lockSite({ blueprint: 'starter_cabin', anchor: { x: 0, y: 64, z: 0 }, total: 80, day: 1, material: 'dirt' });
    completeSite({ day: 2 });
    assert.equal(siteState().material, null);
    assert.equal(siteState().provisional, false);
});

// THE CONTRACT, stated so nobody relies on the opposite again. siteState() used to
// hand back the LIVE object, so a snapshot silently mutated under later updateSite
// calls and code could read a value it never re-read. It is a copy now — which is
// only safe while every caller re-reads after writing.
test('a snapshot does not change under a later updateSite', async () => {
    await scratch();
    lockSite({ blueprint: 'starter_cabin', anchor: { x: 0, y: 64, z: 0 }, total: 80, day: 1, material: 'dirt' });
    const snapshot = siteState();
    updateSite({ phase: 'furnishing' });
    assert.equal(snapshot.phase, 'building', 'the snapshot is a photograph, not a window');
    assert.equal(siteState().phase, 'furnishing', 'and a fresh read sees the write');
});

test('the material survives a restart', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'lore-site-'));
    await initArchitecture(dir);
    lockSite({ blueprint: 'starter_cabin', anchor: { x: 0, y: 64, z: 0 }, total: 80, day: 1, material: 'dirt' });
    await new Promise(r => setTimeout(r, 60));   // let the atomic write land
    await initArchitecture(dir);
    assert.equal(siteState().material, 'dirt',
        'an upgrade job outlives the process that started it');
    assert.equal(siteState().provisional, true);
});
