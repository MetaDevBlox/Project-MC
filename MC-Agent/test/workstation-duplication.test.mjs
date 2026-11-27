import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';

// LIVE, 2026-08-01 (memory/.infrastructure.json): 12 crafting tables registered,
// 5 of them already gone. Two CURRENT ones sat four blocks apart:
//   crafting_table (6,70,229)
//   crafting_table (10,69,230)
// Visible on camera as tables stuck in a tree and a dirt column.
//
// findReusableInfrastructure should have caught that — four metres is well inside
// its 16m "always reuse" band. But its walk uses navigate() at NAV_PRIORITY.BODY,
// the lowest priority there is, so any other navigation owner makes it throw
// NavigationBusyError; the loop treats that as "candidate unusable", runs out of
// candidates, and falls through to placing another one.
//
// Rather than depend on winning that race, refuse to place a table when one is
// already within arm's reach. A table four blocks away is a table.

test('a workstation already within reach is used instead of duplicated', async () => {
    const src = await fs.readFile(new URL('../lib/actions.js', import.meta.url), 'utf8');
    const fn = src.slice(src.indexOf('export async function ensureCraftingTable'),
        src.indexOf('export async function ensureCraftingTable') + 2200);

    assert.match(fn, /WORKSTATION_REUSE_RADIUS|findBlock\(/,
        'before placing, a local scan must look for a table already standing here');
    const placeAt = fn.indexOf('placeBlock');
    const scanAt = fn.search(/WORKSTATION_REUSE_RADIUS|findBlock\(/);
    assert.ok(scanAt > 0 && scanAt < placeAt,
        'the scan has to happen BEFORE the placement, or it changes nothing');
});

test('the reuse radius is small enough to mean "right here"', async () => {
    const { WORKSTATION_REUSE_RADIUS } = await import('../lib/actions.js');
    assert.ok(WORKSTATION_REUSE_RADIUS >= 4 && WORKSTATION_REUSE_RADIUS <= 16,
        `a sane "already here" radius, got ${WORKSTATION_REUSE_RADIUS}`);
});
