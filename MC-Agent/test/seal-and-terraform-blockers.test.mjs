import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';

import { shelterWallCandidates, terraformShortfall } from '../lib/actions.js';

// LIVE, day 32-33, after the structural/threat split landed. build_shelter still
// failed 21 times and build_house 10, with exactly two causes left:
//
//   21x  defensible_exit          walls verified, roof verified, no way back out
//   10x  build_house -> {"earthworkBlocks":0,"preparationComplete":false}
//
// BOTH trace to tools. tryPlace picks the FIRST placeable item in the pack, which
// was cobblestone — so the agent sealed itself behind a wall it needs a pickaxe to
// reopen. inspectEmergencyShelter then correctly reports no defensible exit, and
// the build counts as failed forever. The same missing pickaxe made every terraform
// pass move zero blocks, and the pass reported the zero without saying why.
//
// Sealing yourself in with something you cannot dig out of is a mistake a player
// makes once.

test('with no pickaxe, seal with what can be dug out by hand', () => {
    const items = [{ name: 'cobblestone', count: 26 }, { name: 'dirt', count: 48 }];
    const candidates = shelterWallCandidates(items, { hasPickaxe: false });

    assert.equal(candidates[0], 'dirt',
        'cobblestone walls plus no pickaxe is a cell, not a shelter');
    assert.ok(candidates.includes('cobblestone'),
        'still usable as a last resort — sealed beats exposed');
    assert.ok(candidates.indexOf('dirt') < candidates.indexOf('cobblestone'));
});

test('with a pickaxe, stone is fine and preferred against blasts', () => {
    const items = [{ name: 'dirt', count: 48 }, { name: 'cobblestone', count: 26 }];
    const candidates = shelterWallCandidates(items, { hasPickaxe: true });
    assert.ok(candidates.includes('cobblestone'));
    assert.ok(candidates.length >= 2, 'both remain available');
});

test('holding nothing diggable still yields a usable list', () => {
    const candidates = shelterWallCandidates([{ name: 'cobblestone', count: 4 }],
        { hasPickaxe: false });
    assert.deepEqual(candidates, ['cobblestone'],
        'being sealed in beats standing outside at night');
});

test('a terraform pass that moves nothing says which shortfall stopped it', () => {
    assert.equal(terraformShortfall({
        moved: 0, fillPlanned: 6, hasFill: false, cutPlanned: 0, canDig: true
    }), 'no_fill_material');

    assert.equal(terraformShortfall({
        moved: 0, fillPlanned: 0, hasFill: true, cutPlanned: 9, canDig: false
    }), 'no_tool_for_earthworks',
        'the missing pickaxe is exactly what made every pass report zero');

    assert.equal(terraformShortfall({
        moved: 4, fillPlanned: 6, hasFill: true, cutPlanned: 2, canDig: true
    }), null, 'work happened — nothing to report');

    assert.equal(terraformShortfall({
        moved: 0, fillPlanned: 0, hasFill: true, cutPlanned: 0, canDig: true
    }), null, 'nothing planned is not a shortfall');
});

test('site prep reports the shortfall and build_house acts on it (wiring)', async () => {
    const src = await fs.readFile(new URL('../lib/actions.js', import.meta.url), 'utf8');

    const prep = src.slice(src.indexOf('export async function prepareBuildSite'),
        src.indexOf('export async function prepareBuildSite') + 3200);
    assert.match(prep, /terraformShortfall\(/,
        'a zero-block pass must name its shortfall');

    const build = src.slice(src.indexOf('async function buildHouse'),
        src.indexOf('async function buildHouse') + 7000);
    assert.match(build, /no_tool_for_earthworks|craft_tools/,
        'a missing tool should send the agent to craft one, not loop the same pass');
});

test('the cocoon places through the tool-aware selector (wiring)', async () => {
    const src = await fs.readFile(new URL('../lib/actions.js', import.meta.url), 'utf8');
    // sealCurrentPocket places every cell through tryPlaceShelterBlock, so that is
    // where the material decision belongs — one place, not at each call site.
    const place = src.slice(src.indexOf('async function tryPlaceShelterBlock'),
        src.indexOf('async function tryPlaceShelterBlock') + 1400);
    assert.match(place, /shelterMaterialSelector\(bot\)/,
        'the walls must be chosen with getting back out in mind');
    assert.match(place, /tryPlace\(bot, target, ref, face, materialSelector\)/,
        'and the selector must actually reach tryPlace');
});
