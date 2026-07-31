import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';

import { computeNeeds, HOUSE_BLOCKS } from '../lib/drives.js';

// LIVE EVIDENCE, 2026-07-24, first run of the permanent-home feature.
// Ten and a half minutes, 519 blocks of travel, 196 blocks from spawn, and
// build_house attempted ZERO times. The prompt it was working from said:
//
//   SURVIVAL READINESS OPTION: gathering stone for a home (5/24)
//   Placeable Blocks Carried: 5
//   Need: NO PERMANENT HOME — build_house needs 24 placeable blocks and you carry 4.
//         Gather with mine_stone or gather_wood first.
//
// It was standing on infinite dirt. The EXECUTOR had been taught that dirt builds a
// house; the DECISION LAYER still counted with isConstructionMaterial, which excludes
// dirt by name. The agent could not see the material under its feet, so it went
// looking for stone — the exact treadmill this whole feature exists to end.

function bot(inventory) {
    return {
        inventory: { items: () => Object.entries(inventory).map(([name, count]) => ({ name, count })) },
        entity: { position: { x: 0, y: 64, z: 0 } }
    };
}

const homeLine = inv => computeNeeds(bot(inv)).needs.find(n => /PERMANENT HOME/.test(n)) ?? '';

test('a stack of dirt is counted as material for a home', () => {
    const line = homeLine({ dirt: 96 });
    assert.match(line, new RegExp(`you carry 96|96 placeable`),
        'ninety-six dirt is ninety-six blocks — reporting 0 is what sent it mining');
});

test('holding only dirt, the agent is told it HAS the materials right now', () => {
    const line = homeLine({ dirt: 96 });
    assert.match(line, /RIGHT NOW/,
        'it can build this minute; being told to go gather is simply false');
    assert.doesNotMatch(line, /Gather with mine_stone or gather_wood first/,
        'never send it mining for stone while it stands on enough dirt to build');
});

test('dirt below the threshold still reports the honest count', () => {
    const line = homeLine({ dirt: 5 });
    assert.match(line, /you carry 5/);
    assert.doesNotMatch(line, /RIGHT NOW/, 'five blocks is not a house');
});

test('the gathering advice names dirt as a real option', () => {
    const line = homeLine({ cobblestone: 4 });
    assert.match(line, /dirt/i,
        'digging dirt needs no pickaxe, no stone, and no journey — it must be offered');
});

test('dirt and stone both count toward the same threshold', () => {
    const line = homeLine({ dirt: 20, cobblestone: 10 });
    assert.match(line, /you carry 30|30 placeable/);
    assert.match(line, /RIGHT NOW/, `30 >= ${HOUSE_BLOCKS}`);
});

test('sand and gravel are still never counted as walls', () => {
    const line = homeLine({ sand: 200, gravel: 200 });
    assert.match(line, /you carry 0/,
        'a wall that falls on you is not a wall');
});

// The same blindness existed a third time, in the planner, where blockCount feeds
// BOTH the spine's placeableBlocks and the "Placeable Blocks Carried" display.
const planner = await fs.readFile(new URL('../lib/planner.js', import.meta.url), 'utf8');

test('the planner counts building stock through the material policy', () => {
    const decl = planner.slice(planner.indexOf('const blockCount ='), planner.indexOf('const recentDeath'));
    assert.match(decl, /buildableStock\(/,
        'the spine and the prompt must see the same dirt the executor accepts');
    assert.doesNotMatch(decl, /invCount\(bot, 'cobblestone'\)/,
        'a literal material here pins the agent to stone it may have no way to get');
});
