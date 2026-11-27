import { test } from 'node:test';
import assert from 'node:assert/strict';
import vec3Pkg from 'vec3';
const { Vec3 } = vec3Pkg;

import { selectPassingOre } from '../lib/prospecting.js';

// Anything not listed is solid stone, so listed blocks with an air neighbour are the
// only exposed candidates (selection reuses reachableBlockCandidates, which requires
// an open face — no x-ray through untouched rock).
function oreWorld(entries, { origin = new Vec3(0.5, 64, 0.5) } = {}) {
    const map = new Map();
    for (const [x, y, z, name] of entries) map.set(`${x},${y},${z}`, name);
    const block = (pos, name) => ({
        name, boundingBox: name === 'air' ? 'empty' : 'block',
        position: new Vec3(pos.x, pos.y, pos.z),
        shapes: name === 'air' ? [] : [[0, 0, 0, 1, 1, 1]]
    });
    return {
        entity: { position: origin, height: 1.62 },
        blockAt(pos) {
            const key = `${Math.floor(pos.x)},${Math.floor(pos.y)},${Math.floor(pos.z)}`;
            return block(
                { x: Math.floor(pos.x), y: Math.floor(pos.y), z: Math.floor(pos.z) },
                map.get(key) ?? 'stone'
            );
        },
        findBlocks({ matching, count = 48 }) {
            const found = [];
            for (const [key, name] of map) {
                const [x, y, z] = key.split(',').map(Number);
                if (matching(block({ x, y, z }, name))) found.push(new Vec3(x, y, z));
                if (found.length >= count) break;
            }
            return found;
        }
    };
}

test('an exposed lapis vein within budget is selected', () => {
    const bot = oreWorld([[3, 64, 0, 'lapis_ore'], [3, 65, 0, 'air']]);
    const pick = selectPassingOre(bot, { unmetNeeds: [] });
    assert.ok(pick, 'lapis inside the rare budget must be selected');
    assert.equal(pick.block.name, 'lapis_ore');
});

test('ore the held tool cannot harvest is never selected', () => {
    const bot = oreWorld([[3, 64, 0, 'lapis_ore'], [3, 65, 0, 'air']]);
    assert.equal(selectPassingOre(bot, { canHarvest: () => false }), null,
        'mining above tier destroys the ore — it must be skipped, not attempted');
});

test('ore with a fluid neighbour is never selected', () => {
    const bot = oreWorld([[3, 64, 0, 'lapis_ore'], [3, 65, 0, 'air']]);
    assert.equal(selectPassingOre(bot, { isSafe: () => false }), null);
});

test('ore sealed inside untouched rock is not a candidate', () => {
    const bot = oreWorld([[3, 64, 0, 'diamond_ore']]); // every face solid stone
    assert.equal(selectPassingOre(bot, {}), null, 'prospecting must not x-ray');
});

test('common ore beyond the adjacent-only budget is ignored', () => {
    const bot = oreWorld([[9, 64, 0, 'copper_ore'], [9, 65, 0, 'air']]);
    assert.equal(selectPassingOre(bot, { unmetNeeds: [] }), null);
});

test('the same common ore is taken once a need makes it worth the walk', () => {
    const bot = oreWorld([[9, 64, 0, 'iron_ore'], [9, 65, 0, 'air']]);
    assert.equal(selectPassingOre(bot, { unmetNeeds: [] }), null, 'no need: too far');
    const wanted = selectPassingOre(bot, { unmetNeeds: ['armor'] });
    assert.ok(wanted, 'an open armor need makes iron at 9 blocks worth it');
    assert.equal(wanted.block.name, 'iron_ore');
});

test('the nearest worthwhile ore wins', () => {
    const bot = oreWorld([
        [8, 64, 0, 'lapis_ore'], [8, 65, 0, 'air'],
        [2, 64, 0, 'lapis_ore'], [2, 65, 0, 'air']
    ]);
    assert.equal(selectPassingOre(bot, {}).block.position.x, 2);
});

test('plain stone is never a candidate', () => {
    const bot = oreWorld([[1, 64, 0, 'stone'], [1, 65, 0, 'air']]);
    assert.equal(selectPassingOre(bot, {}), null);
});

test('the reported distance is the straight-line distance actually used', () => {
    const bot = oreWorld([[3, 64, 0, 'lapis_ore'], [3, 65, 0, 'air']]);
    const pick = selectPassingOre(bot, {});
    assert.ok(Math.abs(pick.distance - bot.entity.position.distanceTo(pick.block.position)) < 1e-6);
});
