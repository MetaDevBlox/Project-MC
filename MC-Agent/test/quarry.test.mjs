import { test } from 'node:test';
import assert from 'node:assert/strict';
import vec3Pkg from 'vec3';
const { Vec3 } = vec3Pkg;

import {
    executeAction, uncoverBuriedStone, digBlockAndCollect, isBlacklisted
} from '../lib/actions.js';

// THE PLAINS DEADLOCK. Post-respawn the agent rebuilt the whole wooden tier by
// itself, then burned 30 consecutive mine_stone attempts on open grassland — every
// one failing "no safe visible collectable stone" — while standing on top of
// infinite stone covered by three blocks of dirt. mine_stone (rightly) harvests only
// EXPOSED faces; what it lacked was the one move a human makes without thinking:
// dig a divot through the topsoil. Quarrying stays a divot, never a shaft, and
// nothing about the no-x-ray PERCEPTION rule changes — the prompt still reports only
// what is visible.
function plainsBot({
    pickaxe = true,
    stoneDepth = 4,      // feet at y=64, stone top at 64 - stoneDepth
    midLayer = 'dirt',   // the covering layers between grass and stone
    fluidLayerY = null,  // optional water sheet inside the covering column
    // Height of the stone layer per column. Default is flat — but a FLAT INFINITE
    // SLAB is exactly the terrain in which a blind staircase cannot fail, and that
    // is how a quarry that demanded stone under a fixed landing cell passed every
    // test here while the live agent read "no reachable stone" 1800 times.
    stoneTopAt = null
} = {}) {
    const position = new Vec3(0.5, 64, 0.5);
    const stoneY = 64 - stoneDepth;
    const topAt = (x, z) => (stoneTopAt ? stoneTopAt(x, z) : stoneY);
    const broken = new Set();
    const key = (x, y, z) => `${x},${y},${z}`;
    const make = (x, y, z) => {
        if (broken.has(key(x, y, z))) {
            return { name: 'air', boundingBox: 'empty', position: new Vec3(x, y, z), shapes: [] };
        }
        let name;
        if (fluidLayerY !== null && y === fluidLayerY) name = 'water';
        else if (y >= 64) name = 'air';
        else if (y === 63) name = 'grass_block';
        else if (y > topAt(x, z)) name = midLayer;
        else name = 'stone';
        const empty = name === 'air' || name === 'water';
        return {
            name, boundingBox: empty ? 'empty' : 'block',
            position: new Vec3(x, y, z),
            shapes: empty ? [] : [[0, 0, 0, 1, 1, 1]]
        };
    };
    const bot = {
        entity: { position, yaw: 0, height: 1.62 },
        game: { minY: -64, height: 384 },
        health: 20,
        food: 20,
        entities: {},
        inventory: {
            items: () => pickaxe ? [{ name: 'wooden_pickaxe', count: 1, type: 5 }] : [],
            slots: []
        },
        registry: { blocksByName: {} },
        digs: [],
        blockAt: pos => make(Math.floor(pos.x), Math.floor(pos.y), Math.floor(pos.z)),
        // Real findBlocks returns NEAREST-first and honours maxDistance. Returning
        // raw scan order instead made results depend on which corner of the scan the
        // exposed face happened to fall in, which is not a property the bot has.
        findBlocks({ matching, count = 48, maxDistance = 32 }) {
            const found = [];
            for (let x = -8; x <= 8; x++) {
                for (let z = -8; z <= 8; z++) {
                    const y = topAt(x, z);
                    const at = new Vec3(x, y, z);
                    if (matching(make(x, y, z)) && position.distanceTo(at) <= maxDistance) {
                        found.push(at);
                    }
                }
            }
            return found
                .sort((a, b) => position.distanceTo(a) - position.distanceTo(b))
                .slice(0, count);
        },
        findBlock: () => null,
        canDigBlock: () => true,
        world: { raycast: () => null },
        equip: () => Promise.resolve(),
        digPositions: [],
        dig(block) {
            broken.add(key(block.position.x, block.position.y, block.position.z));
            bot.digs.push(block.name);
            bot.digPositions.push({
                name: block.name,
                x: block.position.x, y: block.position.y, z: block.position.z
            });
            return Promise.resolve();
        },
        setControlState: () => {},
        look: () => Promise.resolve(),
        on: () => {}, removeListener: () => {},
        pathfinder: {
            movements: { canDig: false, liquidCost: 80, allow1by1towers: false, allowParkour: false },
            goto(goal) {
                if (Number.isFinite(goal.y)) {
                    position.x = goal.x - 1;
                    position.y = goal.y;
                    position.z = goal.z;
                } else {
                    position.x = goal.x ?? position.x;
                    position.z = goal.z ?? position.z;
                }
                return Promise.resolve();
            },
            setGoal: () => {}
        }
    };
    return bot;
}

test('standing on a plain with a pickaxe, mine_stone quarries down to the stone', async () => {
    const bot = plainsBot();
    const result = await executeAction(bot, 'mine_stone', {}, {});
    assert.ok(bot.digs.includes('stone'),
        `stone must actually be mined; dug: ${JSON.stringify(bot.digs)}`);
    const firstStone = bot.digs.indexOf('stone');
    assert.ok(bot.digs.slice(0, firstStone).every(n => n === 'grass_block' || n === 'dirt'),
        'the topsoil comes off first — top-down, nothing left hanging overhead');
    assert.notEqual(result.status, 'no_progress',
        'thirty consecutive no-progress reports on top of infinite stone was the bug');
});

test('without a pickaxe the quarry never fires — the tool gate still leads', async () => {
    const bot = plainsBot({ pickaxe: false });
    await executeAction(bot, 'mine_stone', {}, {});
    assert.ok(!bot.digs.includes('stone'),
        'breaking stone without a pickaxe destroys it for nothing');
});

test('a water sheet inside the covering column vetoes that quarry entirely', async () => {
    const bot = plainsBot({ fluidLayerY: 62 });
    await executeAction(bot, 'mine_stone', {}, {});
    assert.equal(bot.digs.length, 0,
        'digging through a covering column with water in it floods the divot — four of six recorded deaths were exactly this class of mistake');
});

test('gravity blocks in the covering column veto the quarry', async () => {
    const bot = plainsBot({ midLayer: 'gravel' });
    await executeAction(bot, 'mine_stone', {}, {});
    assert.equal(bot.digs.length, 0,
        'gravel falls into the divot — onto the digger');
});

test('stone deeper than a divot is left for mine_tunnel', async () => {
    const bot = plainsBot({ stoneDepth: 9 });
    await executeAction(bot, 'mine_stone', {}, {});
    assert.equal(bot.digs.length, 0,
        'a quarry is a stair, never a mineshaft — deep stone is deliberate-excavation territory');
});

// THE FIVE-BLOCK SOIL DEADLOCK. Measured from the live world by RCON: at the agent's
// own cabin site the column was dirt from y=77 down to y=73 and stone at y=72 — soil
// five blocks thick, stone at depth 6. The divot allowed depth 5 and three blocks of
// cover, so uncoverBuriedStone rejected every candidate and mine_stone dead-ended
// "No reachable stone within 32 blocks" while standing on an infinite stone layer.
// Nothing downstream can proceed without cobblestone, which is why the cabin read
// 0/80 forever. Four-block soil (the old default) was simply the deepest case the
// suite ever exercised.
test('ordinary five-block soil is quarried — stone at depth 6 is still reachable', async () => {
    const bot = plainsBot({ stoneDepth: 6 });
    const result = await executeAction(bot, 'mine_stone', {}, {});
    assert.ok(bot.digs.includes('stone'),
        `soil this thick is ordinary overworld terrain; dug: ${JSON.stringify(bot.digs)}`);
    assert.notEqual(result.status, 'no_progress',
        'dead-ending here is what left the cabin at 0/80 for the whole project');
});

// THE FLAT-SLAB ILLUSION. Live diagnostic, standing on the finished cabin:
//
//   feet 29,78,7 | findBlocks returned 32
//     after depth<=7 + protection filter: 23      <- 23 valid stone candidates
//     dir  1,0 rejected: landing floor gravel @32,74,7
//     dir -1,0 rejected: landing floor dirt   @26,74,7
//     dir  0,1 rejected: landing floor dirt   @29,74,10
//     dir  0,-1 rejected: landing floor dirt  @29,74,4
//
// Twenty-three targets and every direction refused. The stair walked depth-1 steps
// on a blind cardinal bearing and demanded stone EXACTLY under the landing cell,
// never looking at where the candidates actually were. A real stone layer is not
// level, so all four landings found dirt and gravel. Every test here used a flat
// infinite slab, in which any bearing lands on stone — so the bug could not appear.
// The stair must keep descending until it finds rock, not guess where rock will be.
test('an uneven stone layer is still reached — the stair descends until it finds rock', async () => {
    const bot = plainsBot({
        stoneDepth: 4,
        // Rock sits at y=60 right under the body but dips to y=57 further out, so
        // the fixed landing three steps away is dirt in every direction.
        stoneTopAt: (x, z) => (Math.abs(x) <= 1 && Math.abs(z) <= 1 ? 60 : 57)
    });
    await executeAction(bot, 'mine_stone', {}, {});
    assert.ok(bot.digs.includes('stone'),
        `twenty-three candidates in range is not "no reachable stone"; dug: ${JSON.stringify(bot.digs)}`);
});

// Live diagnostic, after the stair began descending properly:
//   dir -1,0 stops at step 3: notTopsoil stone @22,73,4
//   dir -1,0 found no rock within 6 steps
// It walked into the rock layer and called that "no rock". Reaching stone is the
// whole point of the descent; only fluid, gravity and foreign solids are obstacles.
test('a stone layer rising into the stair is rock found, not an obstruction', async () => {
    const bot = plainsBot({
        stoneDepth: 4,
        // Rock is at y=60 under the body (depth 4, so the stair runs) but rises to
        // y=61 further out, putting stone in the path of the third step.
        stoneTopAt: (x, z) => (Math.abs(x) >= 3 || Math.abs(z) >= 3 ? 61 : 60)
    });
    await executeAction(bot, 'mine_stone', {}, {});
    assert.ok(bot.digs.includes('stone'),
        `walking into the rock layer IS finding it; dug: ${JSON.stringify(bot.digs)}`);
});

// Same category error as the candidate filter, one level down: the stair cells were
// still consulted against the navigation blacklist. Live: "stops at step 1:
// blacklisted 25,75,3". The quarry digs these cells — it does not need a route to
// them to already exist.
test('a blacklisted stair cell does not veto the descent either', async () => {
    const bot = plainsBot();
    const firstSteps = [
        new Vec3(1, 63, 0), new Vec3(-1, 63, 0), new Vec3(0, 63, 1), new Vec3(0, 63, -1)
    ];
    const walkable = bot.pathfinder.goto;
    bot.pathfinder.goto = () => Promise.reject(new Error('goto block: pathfinder timed out'));
    for (const pos of firstSteps) await digBlockAndCollect(bot, pos);
    bot.pathfinder.goto = walkable;
    assert.ok(firstSteps.every(p => isBlacklisted(p)), 'precondition: every first step is marked');

    bot.digs.length = 0;
    assert.ok(await uncoverBuriedStone(bot, null, null),
        'a stair cell the body could not WALK to is still a cell it can dig');
});

// THE BLACKLIST STARVATION. Live, standing on its own finished cabin needing three
// more cobblestone for a furnace:
//
//   iter 1-3  destination (31,74,5) (31,73,6) (29,72,7)
//             -> "Took to long to decide path to goal!"   (each timeout blacklists)
//   iter 4-9  -> "No reachable stone within 32 blocks"     (neighbourhood now silent)
//
// Those targets were stone exposed to SEALED underground pockets dug in earlier runs —
// genuinely unwalkable, so the nav blacklist was right about them. But the quarry then
// consulted that same blacklist, and a rolling set of marks starved it of every
// candidate. The category error: the blacklist records "I could not WALK to that
// block". uncoverBuriedStone never walks to it — it digs down from the surface and
// makes the route. A navigation failure is no evidence at all against quarrying.
test('a navigation blacklist does not starve the quarry — it digs down, it does not walk in', async () => {
    const bot = plainsBot();                 // stone at depth 4
    const target = new Vec3(0, 60, 0);       // the one buried candidate in range
    bot.findBlocks = () => [target];

    // Blacklist it exactly the way the live agent did: a navigation timeout.
    const walkable = bot.pathfinder.goto;
    bot.pathfinder.goto = () => Promise.reject(new Error('goto block: pathfinder timed out'));
    await digBlockAndCollect(bot, target);
    bot.pathfinder.goto = walkable;
    assert.ok(isBlacklisted(target),
        'precondition: a navigation timeout must have marked this position');

    bot.digs.length = 0;
    assert.ok(await uncoverBuriedStone(bot, null, null),
        'the only candidate is reachable from above by digging; refusing it because a '
        + 'PATH to it failed is what left the agent silent beside three blocks of dirt');
    assert.ok(bot.digs.length > 0, 'and it must actually break the covering topsoil');
});

// The depth above is only safe because the opening is climbable. digBlockAndCollect
// navigates to each target, so the body physically enters what it digs: a 1x1 hole
// six deep is a trap it cannot jump out of, and starving at the bottom of its own
// shaft is a failure this agent has already had once.
test('a quarry deep enough to enter is dug as steps, never a vertical shaft', async () => {
    const bot = plainsBot({ stoneDepth: 6 });
    await executeAction(bot, 'mine_stone', {}, {});
    const perColumn = new Map();
    for (const dig of bot.digPositions) {
        if (dig.name === 'stone') continue; // the harvest itself, not the descent
        const column = `${dig.x},${dig.z}`;
        perColumn.set(column, (perColumn.get(column) ?? 0) + 1);
    }
    const deepest = Math.max(0, ...perColumn.values());
    assert.ok(deepest <= 2,
        `each step clears only feet and head; a column cleared ${deepest} deep is a shaft, not a stair `
        + `(${JSON.stringify([...perColumn.entries()])})`);
});
