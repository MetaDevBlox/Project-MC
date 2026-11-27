import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';

const actions = await fs.readFile(new URL('../lib/actions.js', import.meta.url), 'utf8');

const buildHouse = actions.slice(
    actions.indexOf('async function buildHouse'),
    actions.indexOf('async function furnishAndVerifyHome'));
const supplyGate = buildHouse.slice(buildHouse.indexOf('    } else {'));

test('buildHouse measures initial stock through the material policy', () => {
    assert.ok(buildHouse.includes('buildableStock('),
        'the pre-design gate must count anything buildable, dirt included');
});

test('the supply gate measures the exact remaining blueprint palette', () => {
    assert.match(supplyGate,
        /constructionSupply\(bot\.inventory\.items\(\), layout, physical\.pendingCells\)/,
        'floor, wall, accent and roof stock must all come from the saved design');
});

test('the supply gate supports role-specific materials instead of one pinned wall block', () => {
    assert.doesNotMatch(supplyGate, /buildableStock\([^)]*,\s*active\.material/,
        'a stone floor, brick wall and wooden roof cannot be reduced to active.material');
    assert.match(supplyGate, /supply\.shortfall/,
        'replenishment should name only exact materials still missing');
});

// A furnace recipe is not a wall. A mixed-material house still needs real
// cobblestone for this fixture.
//
// The guard moved out of buildHouse into the pure furnishingDependency() so its ORDER
// could be tested — a torch check that ran before the furnace existed was a circular
// dependency that starved the door, the chest and setHome behind it. The invariant is
// unchanged and is asserted behaviourally in furnishing-order.test.mjs; this keeps the
// structural check pointed at wherever the decision actually lives.
const furnishingDependency = actions.slice(
    actions.indexOf('export function furnishingDependency'),
    actions.indexOf('async function processMaterials'));

test('the furnishing branch still requires real cobblestone for a furnace', () => {
    assert.match(furnishingDependency, /missingFixtures\.includes\('furnace'\)[\s\S]{0,120}cobblestone/,
        'a dirt house still needs eight cobblestone to smelt anything');
});
