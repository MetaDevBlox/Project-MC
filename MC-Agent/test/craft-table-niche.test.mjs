import test from 'node:test';
import assert from 'node:assert/strict';
import vec3Pkg from 'vec3';
const { Vec3 } = vec3Pkg;

import { ensureCraftingTable } from '../lib/actions.js';

// THE LIVE FAILURE, three times in a row in the same session:
//   🔨 Could not place a crafting table — no open ground within reach.
// ensureCraftingTable only ever checked 8 flat neighbour cells at the bot's current
// feet level for a spot that was ALREADY open (isReplaceable(space) with a solid
// block underneath). A freshly-dug 1x1 mining pocket — exactly what mine_tunnel
// produces, and exactly where the agent stood when this fired — has solid rock on
// every side by definition. The bot already held a pickaxe; digging one niche into
// a wall it was standing inside was always physically possible and was never tried.
function minedPocketBot({ withPickaxe = true } = {}) {
    const origin = new Vec3(0, 60, 0);
    const dug = new Set();
    let placedAt = null;
    const key = p => `${Math.floor(p.x)},${Math.floor(p.y)},${Math.floor(p.z)}`;
    // The bot occupies a 1x1 pocket it mined straight down into: only its own two
    // body cells are open; every lateral and diagonal neighbour is untouched stone.
    const own = new Set([key(origin), key(origin.offset(0, 1, 0))]);

    const stone = pos => ({
        name: 'stone', boundingBox: 'block', position: pos.clone(),
        shapes: [[0, 0, 0, 1, 1, 1]], diggable: true
    });
    const air = pos => ({ name: 'air', boundingBox: 'empty', position: pos.clone(), shapes: [] });
    const table = pos => ({ name: 'crafting_table', boundingBox: 'block', position: pos.clone() });

    const bot = {
        entity: { position: origin.offset(0.5, 0, 0.5), height: 1.62 },
        time: { age: 6000, timeOfDay: 1000 },
        entities: {},
        inventory: {
            items: () => [
                { name: 'crafting_table', count: 1 },
                ...(withPickaxe ? [{ name: 'stone_pickaxe', count: 1 }] : [])
            ],
            slots: []
        },
        findBlocks: () => [],
        blockAt(pos) {
            const k = key(pos);
            if (placedAt && k === key(placedAt)) return table(pos);
            if (own.has(k) || dug.has(k)) return air(pos);
            return stone(pos);
        },
        canDigBlock: () => true,
        equip: async () => {},
        dig: async block => { dug.add(key(block.position)); },
        placeBlock: async (refBlock, faceVec) => {
            placedAt = refBlock.position.offset(faceVec.x, faceVec.y, faceVec.z);
        }
    };
    return { bot, dug, get placedAt() { return placedAt; } };
}

test('a mined-out 1x1 pocket has no pre-open neighbour cell for a crafting table', () => {
    // Sanity check on the fixture itself: confirms the old 8-neighbour scan really
    // does find nothing here, so the test is exercising the real gap.
    const { bot } = minedPocketBot();
    const feet = bot.entity.position.floored();
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1], [2, 0], [-2, 0], [0, 2], [0, -2]]) {
        const space = bot.blockAt(feet.offset(dx, 0, dz));
        assert.equal(space.boundingBox, 'block', `[${dx},${dz}] must start solid for this fixture to be meaningful`);
    }
});

test('a crafting table is carved into the wall when no open ground exists nearby', async () => {
    const { bot, dug } = minedPocketBot();
    const placed = await ensureCraftingTable(bot);
    assert.ok(placed, 'a pickaxe-holding agent standing in solid rock must be able to seat a table');
    assert.equal(placed.name, 'crafting_table');
    assert.ok(dug.size > 0, 'a niche must actually be carved, not merely searched for');
});

test('the carved niche is adjacent to the body, not an arbitrary distant cell', async () => {
    const { bot } = minedPocketBot();
    const origin = bot.entity.position.floored();
    const placed = await ensureCraftingTable(bot);
    const d = Math.max(
        Math.abs(placed.position.x - origin.x),
        Math.abs(placed.position.z - origin.z)
    );
    assert.ok(d <= 2, `table placed ${d} blocks away laterally — should be an immediate neighbour`);
});
