import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { woodStarved } from '../lib/actions.js';

// The deadlock this guards against, measured over one overnight session:
// mine_stone with no pickaxe delegates to craft_tools; craft_tools with no wood
// can produce nothing and returns false; the planner picks mine_stone again.
// 1113 executions returned "precondition unmet", 545 logged "Nothing craftable",
// and gather_wood — the only exit — was chosen 4 times in 446 decisions and never
// once reached the ledger. Cobblestone alone cannot break it: every stone recipe
// needs sticks, sticks need planks, planks need logs.

test('woodStarved is true when the wood chain cannot reach a wooden pickaxe', () => {
    // The exact deadlock state: piles of cobblestone, zero wood anywhere.
    assert.equal(woodStarved({ logs: 0, planks: 0, sticks: 0 }), true);
    // A single log is 4 planks — still short of the 5 a pickaxe costs from scratch.
    assert.equal(woodStarved({ logs: 1, planks: 0, sticks: 0 }), true);
    // Sticks already in hand drop the requirement to the 3 planks of the head.
    assert.equal(woodStarved({ logs: 0, planks: 2, sticks: 4 }), true);
});

test('woodStarved is false once a wooden pickaxe is actually affordable', () => {
    assert.equal(woodStarved({ logs: 2, planks: 0, sticks: 0 }), false);  // 8 planks
    assert.equal(woodStarved({ logs: 0, planks: 5, sticks: 0 }), false);  // exactly the floor
    assert.equal(woodStarved({ logs: 0, planks: 3, sticks: 2 }), false);  // head + handle in hand
});

test('woodStarved defaults missing counts to zero rather than NaN', () => {
    assert.equal(woodStarved({}), true);
    assert.equal(woodStarved(), true);
});

// Wiring: the predicate is worthless unless craftTools actually acts on it. This
// is the link that was missing — craft_tools had no wood-acquisition path at all,
// so the delegation chain mine_stone -> craft_tools simply dead-ended.
test('craftTools delegates to gather_wood when starved and nothing progressed (wiring)', async () => {
    const src = await fs.readFile(new URL('../lib/actions.js', import.meta.url), 'utf-8');
    const body = src.slice(src.indexOf('async function craftTools'), src.indexOf('// --- EATING ---'));
    assert.match(body, /woodStarved\(/, 'craftTools must consult the starvation predicate');
    assert.match(body, /gather_wood/, 'craftTools must have a wood-acquisition exit');
    // Structure, not spelling: a productive round must return before control can ever
    // reach the wood exit, so crafting a furnace from cobblestone is never redirected
    // into the forest. Asserting the ORDER of these three landmarks survives rewording.
    const successReturn = body.search(/if \(progressed\)[\s\S]{0,120}?return true/);
    const starvedCheck = body.indexOf('woodStarved(');
    const woodExit = body.indexOf("'gather_wood'");
    assert.ok(successReturn !== -1, 'a progressed round must return early, before the wood exit');
    assert.ok(successReturn < starvedCheck && starvedCheck < woodExit,
        'order must be: return-on-success, then starvation check, then the wood exit');
});

// gather_wood already self-heals by exploring when no tree is in range, so the new
// chain mine_stone -> craft_tools -> gather_wood -> explore terminates. If gather_wood
// ever delegated back into crafting, that chain would become an infinite recursion.
test('gather_wood does not delegate back into crafting (recursion guard)', async () => {
    const src = await fs.readFile(new URL('../lib/actions.js', import.meta.url), 'utf-8');
    const start = src.indexOf("case 'gather_wood':");
    const body = src.slice(start, src.indexOf("case 'mine_stone':", start));
    assert.ok(!/craft_tools/.test(body),
        'gather_wood must never route into craft_tools — that closes the delegation cycle');
});
