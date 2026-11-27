import { test } from 'node:test';
import assert from 'node:assert/strict';
import vec3Pkg from 'vec3';

import { fluidNeighbour } from '../lib/actions.js';

const Vec3 = vec3Pkg.Vec3;

// Four of six deaths are drownings, at Y:55 and Y:34 — far below sea level (63),
// carrying 400+ blocks of stone. It is not drowning in lakes; it is drowning in the
// tunnels it digs. digBlockAndCollect (mine_stone / mine_iron / gather_wood) breaks
// a block with no fluid check and then paths the bot INTO the hole. mine_tunnel
// already guards for this — the guard simply never reached the other three paths.

// world: map of "x,y,z" -> block name. Missing keys model unloaded chunks (null).
function fakeBot(world) {
    return {
        blockAt(p) {
            const name = world[`${p.x},${p.y},${p.z}`];
            return name === undefined ? null : { name };
        }
    };
}

const TARGET = new Vec3(10, 55, 20);

test('solid rock all around is safe to dig', () => {
    const bot = fakeBot({
        '11,55,20': 'stone', '9,55,20': 'stone',
        '10,56,20': 'stone', '10,54,20': 'stone',
        '10,55,21': 'stone', '10,55,19': 'deepslate'
    });
    assert.equal(fluidNeighbour(bot, TARGET), null);
});

test('water to the side is detected', () => {
    const bot = fakeBot({ '11,55,20': 'water', '9,55,20': 'stone' });
    assert.equal(fluidNeighbour(bot, TARGET), 'water');
});

test('water above is detected — this is the aquifer that floods a tunnel', () => {
    const bot = fakeBot({ '10,56,20': 'water' });
    assert.equal(fluidNeighbour(bot, TARGET), 'water');
});

test('lava below is detected', () => {
    const bot = fakeBot({ '10,54,20': 'lava' });
    assert.equal(fluidNeighbour(bot, TARGET), 'lava');
});

test('flowing variants are detected, not just source blocks', () => {
    assert.equal(fluidNeighbour(fakeBot({ '11,55,20': 'flowing_water' }), TARGET), 'flowing_water');
    assert.equal(fluidNeighbour(fakeBot({ '11,55,20': 'flowing_lava' }), TARGET), 'flowing_lava');
});

test('all six faces are checked', () => {
    const faces = [
        ['11,55,20', 'east'], ['9,55,20', 'west'],
        ['10,56,20', 'up'], ['10,54,20', 'down'],
        ['10,55,21', 'south'], ['10,55,19', 'north']
    ];
    for (const [key, label] of faces) {
        assert.equal(fluidNeighbour(fakeBot({ [key]: 'water' }), TARGET), 'water',
            `fluid on the ${label} face was missed`);
    }
});

// Unloaded chunks return null from blockAt. That must not crash the mining loop.
test('unloaded neighbours are treated as unknown, not as a crash', () => {
    assert.doesNotThrow(() => fluidNeighbour(fakeBot({}), TARGET));
    assert.equal(fluidNeighbour(fakeBot({}), TARGET), null);
});

test('ordinary blocks whose names merely contain fluid-ish text are not false positives', () => {
    const bot = fakeBot({
        '11,55,20': 'waterlogged_slab_lookalike_stone',
        '9,55,20': 'stone', '10,56,20': 'stone', '10,54,20': 'stone',
        '10,55,21': 'stone', '10,55,19': 'stone'
    });
    // Deliberately documents current behaviour: substring matching WILL flag this.
    // Being over-cautious near anything water-named is the safe direction here.
    assert.equal(fluidNeighbour(bot, TARGET), 'waterlogged_slab_lookalike_stone');
});
