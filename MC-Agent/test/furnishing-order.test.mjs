import { test } from 'node:test';
import assert from 'node:assert/strict';

import { furnishingDependency, selectProcessableMaterial } from '../lib/actions.js';

// THE CIRCULAR TORCH. A cabin stood finished at 80/80 for hours and was never once
// entered. The reason was a single guard order inside the furnishing phase:
//
//   needs torch -> needs coal or charcoal -> has neither
//     -> mine_iron -> "No reachable iron/coal within 40 blocks" -> mine_stone -> loop
//
// Charcoal is the only renewable light in this world and it is made in a FURNACE, so
// demanding torch material before the furnace exists can never be satisfied. Worse,
// the guard RETURNED, so execution never reached build_blueprint -> the furnace, the
// chest, the door and setHome all live downstream of it. The agent was carrying 15
// cobblestone and 175 logs — everything needed — and spent every cycle hunting coal.
//
// Every stall in this project has had this shape: a dependency guard returning early
// in the wrong order. Inline guards cannot be tested; this ordering now can be.

test('a missing furnace with enough stone yields to construction, not a coal hunt', () => {
    assert.equal(furnishingDependency({
        missingFixtures: ['furnace', 'chest', 'torch'],
        cobblestone: 15,          // plenty for a furnace
        hasFurnaceItem: false,
        hasTorchMaterial: false   // and no coal anywhere
    }), null, 'nothing is owed first — go build the furnace that makes the charcoal');
});

test('a missing furnace with too little stone still mines stone', () => {
    assert.equal(furnishingDependency({
        missingFixtures: ['furnace', 'torch'],
        cobblestone: 3,
        hasFurnaceItem: false,
        hasTorchMaterial: false
    }), 'mine_stone');
});

test('once the furnace exists the torch may be chased', () => {
    assert.equal(furnishingDependency({
        missingFixtures: ['torch'],
        cobblestone: 15,
        hasFurnaceItem: true,
        hasTorchMaterial: false
    }), 'mine_iron');
});

// Live, with the furnace finally built: "Passing coal_ore 5 blocks away — taking it"
// followed by "Prospecting stopped: Took to long to decide path to goal!" and then
// "No reachable iron/coal within 40 blocks". The coal was five blocks DOWN inside
// solid rock — visible, but not walkable, so mine_iron declared there was none while
// standing on top of it. Charcoal was made reachable but nothing ever routed to it,
// so a body holding 175 logs and a furnace went ore-hunting instead.
test('with a furnace and logs, a missing torch is smelted, not hunted as ore', () => {
    assert.equal(furnishingDependency({
        missingFixtures: ['torch'],
        cobblestone: 15,
        hasFurnaceItem: false,     // already placed in the house, so not "missing"
        hasTorchMaterial: false,
        hasLogs: true
    }), 'process_materials', 'the renewable path in hand beats ore it cannot reach');
});

test('without logs a missing torch still falls back to ore', () => {
    assert.equal(furnishingDependency({
        missingFixtures: ['torch'],
        cobblestone: 15,
        hasTorchMaterial: false,
        hasLogs: false
    }), 'mine_iron');
});

test('a torch already covered by charcoal owes nothing', () => {
    assert.equal(furnishingDependency({
        missingFixtures: ['torch'],
        cobblestone: 15,
        hasFurnaceItem: true,
        hasTorchMaterial: true
    }), null);
});

test('wood for the crafting table and chest still comes first', () => {
    assert.equal(furnishingDependency({
        missingFixtures: ['crafting_table', 'chest', 'furnace', 'torch'],
        cobblestone: 0, woodSupply: 2, woodNeeded: 12
    }), 'gather_wood');
});

// Charcoal is the whole point of the furnace here, and it was not reachable: logs
// were listed only as FUEL, never as a smeltable INPUT. The agent could burn its 175
// logs to cook mutton but could never turn one into the light it was being asked for.
test('logs smelt into charcoal — the only renewable light this world offers', () => {
    assert.equal(selectProcessableMaterial([
        { name: 'birch_log', count: 175 }
    ])?.name, 'birch_log');
});

test('food still outranks logs, because eating outranks lighting', () => {
    assert.equal(selectProcessableMaterial([
        { name: 'birch_log', count: 175 },
        { name: 'mutton', count: 2 }
    ])?.name, 'mutton');
});

// The smelting own-goal: cobblestone was a valid furnace INPUT, so the agent turned
// 33 cobblestone into smooth stone — which builds nothing here and cannot make a
// furnace — while its own cabin palette and furnace recipe both called for
// cobblestone, and it sat three blocks short.
test('the construction palette is never smelted away', () => {
    assert.equal(selectProcessableMaterial([
        { name: 'cobblestone', count: 64 }
    ]), null, 'smelting the exact block the house and the furnace need is self-defeating');
});
