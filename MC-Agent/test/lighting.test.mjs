import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
    TORCH_LIGHT_LEVEL, HOSTILE_SPAWN_MAX_LIGHT, TORCH_SAFE_SPACING,
    lightFromTorchAt, torchSuppressesSpawnAt, torchesNeededForRun,
    cellsNeedingTorch, TORCH_RECIPE
} from '../lib/lighting.js';

// Basic survival physics LORE had no representation of at all: it could not craft a
// torch, place one, or know why it would want to. A mine it digs is dark, and dark
// is the one condition hostile mobs need — so it was excavating its own spawners.
//
// Minecraft Java 1.20.1: hostile mobs require block light 0 to spawn. A torch emits
// light level 14, falling by 1 per block. So a torch suppresses spawning out to 13
// blocks, and torches spaced 12 apart leave no dark cell between them.
//
// Knowing this is survival. Choosing to spend coal on it is LORE's own call.

test('the light facts match the game the agent is playing', () => {
    assert.equal(TORCH_LIGHT_LEVEL, 14);
    assert.equal(HOSTILE_SPAWN_MAX_LIGHT, 0,
        'since 1.18 hostiles need block light 0, not 7 — the old rule would waste coal');
});

test('torch light falls off one level per block', () => {
    assert.equal(lightFromTorchAt(0), 14);
    assert.equal(lightFromTorchAt(1), 13);
    assert.equal(lightFromTorchAt(13), 1);
    assert.equal(lightFromTorchAt(14), 0, 'beyond thirteen blocks a torch does nothing');
    assert.equal(lightFromTorchAt(50), 0);
});

test('a cell is protected while any light at all reaches it', () => {
    assert.equal(torchSuppressesSpawnAt(13), true, 'light 1 is enough — mobs need 0');
    assert.equal(torchSuppressesSpawnAt(14), false);
    assert.equal(torchSuppressesSpawnAt(0), true);
});

test('safe spacing leaves no dark cell between two torches', () => {
    assert.ok(TORCH_SAFE_SPACING <= 13,
        'spacing beyond a torch reach leaves a spawnable gap');
    for (let step = 0; step <= TORCH_SAFE_SPACING; step++) {
        const nearest = Math.min(step, TORCH_SAFE_SPACING - step);
        assert.equal(torchSuppressesSpawnAt(nearest), true,
            `a cell ${step} blocks along the run would be spawnable`);
    }
});

test('a mine run reports how many torches it will cost', () => {
    assert.equal(torchesNeededForRun(0), 0);
    assert.equal(torchesNeededForRun(TORCH_SAFE_SPACING), 1);
    assert.ok(torchesNeededForRun(60) >= 5, 'a sixty-block tunnel is not lit by one torch');
});

test('only cells beyond the reach of an existing torch need a new one', () => {
    const existing = [{ x: 0, y: 64, z: 0 }];
    const candidates = [
        { x: 3, y: 64, z: 0 },      // well inside the light
        { x: 20, y: 64, z: 0 },     // dark
        { x: 0, y: 64, z: 30 }      // dark
    ];

    const needed = cellsNeedingTorch(candidates, existing);
    assert.equal(needed.length, 2, 'a lit cell must not be re-lit — coal is not free');
    assert.ok(!needed.some(cell => cell.x === 3));
});

test('with no torches placed yet, every candidate needs one', () => {
    const candidates = [{ x: 0, y: 64, z: 0 }, { x: 40, y: 64, z: 0 }];
    assert.equal(cellsNeedingTorch(candidates, []).length, 2);
});

test('the recipe is stated so the agent can plan for it', () => {
    assert.equal(TORCH_RECIPE.yield, 4);
    assert.ok(TORCH_RECIPE.fuel.includes('coal'));
    assert.ok(TORCH_RECIPE.fuel.includes('charcoal'),
        'charcoal is the renewable route when no coal has been found');
    assert.equal(TORCH_RECIPE.stick, 1);
});
