import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import vec3Pkg from 'vec3';

import {
    findReusableInfrastructure, initInfrastructure, knownInfrastructure,
    registerInfrastructure, shouldReuseInfrastructure
} from '../lib/infrastructure.js';

const { Vec3 } = vec3Pkg;

function navigationBot({ tablePresent = true } = {}) {
    const tablePos = new Vec3(-100, 63, -18);
    const bot = {
        entity: { position: new Vec3(-63, 70, -17) },
        time: { age: 6000 },
        findBlocks: () => [],
        blockAt(pos) {
            if (tablePresent && pos.x === tablePos.x && pos.y === tablePos.y && pos.z === tablePos.z) {
                return { name: 'crafting_table', boundingBox: 'block', position: tablePos.clone() };
            }
            return { name: 'air', boundingBox: 'empty', position: pos.clone?.() ?? new Vec3(pos.x, pos.y, pos.z) };
        }
    };
    let trips = 0;
    bot.pathfinder = {
        movements: { canDig: false, liquidCost: 80, allow1by1towers: false, allowParkour: false },
        setGoal() {},
        async goto(goal) {
            trips++;
            // Stand beside the remembered workstation, just as GoalGetToBlock requires.
            for (let dx = -2; dx <= 2; dx++) {
                for (let dz = -2; dz <= 2; dz++) {
                    const candidate = tablePos.offset(dx, 0, dz);
                    if (goal.isEnd(candidate)) {
                        bot.entity.position = candidate;
                        return;
                    }
                }
            }
            throw new Error('test could not satisfy workstation goal');
        }
    };
    return { bot, trips: () => trips, tablePos };
}

test('placed infrastructure survives a registry restart', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'lore-infra-'));
    await initInfrastructure(dir);
    registerInfrastructure('crafting_table', { x: -100, y: 63, z: -18 }, 0);
    await new Promise(resolve => setTimeout(resolve, 120));
    await initInfrastructure(dir);
    assert.deepEqual(knownInfrastructure('crafting_table').map(a => [a.x, a.y, a.z]),
        [[-100, 63, -18]]);
});

test('a scarce daylight agent reuses the observed 38m table instead of spending four planks', () => {
    assert.equal(shouldReuseInfrastructure({ distance: 38, safe: true, daylight: true, scarce: true }), true);
    assert.equal(shouldReuseInfrastructure({ distance: 38, safe: true, daylight: false, scarce: true }), false);
    assert.equal(shouldReuseInfrastructure({ distance: 100, safe: true, daylight: true, scarce: true }), false);
    assert.equal(shouldReuseInfrastructure({ distance: 12, safe: true, daylight: false, scarce: true }), true);
});

test('the 37m incident performs a return trip and physically verifies the remembered table', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'lore-infra-trip-'));
    await initInfrastructure(dir);
    const { bot, trips, tablePos } = navigationBot();
    registerInfrastructure('crafting_table', tablePos, 0);

    const table = await findReusableInfrastructure(bot, 'crafting_table', {
        safe: true, daylight: true, scarce: true, maxDistance: 96, timeoutMs: 1000
    });

    assert.equal(table?.name, 'crafting_table');
    assert.equal(trips(), 1, 'LORE walks back instead of spending four more planks');
    assert.ok(bot.entity.position.distanceTo(tablePos) <= 2);
});

test('a remembered workstation is retired only after its physical block is observed missing', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'lore-infra-missing-'));
    await initInfrastructure(dir);
    const { bot, trips, tablePos } = navigationBot({ tablePresent: false });
    registerInfrastructure('crafting_table', tablePos, 0);

    const table = await findReusableInfrastructure(bot, 'crafting_table', {
        safe: true, daylight: true, scarce: true, maxDistance: 96, timeoutMs: 1000
    });

    assert.equal(table, null);
    assert.equal(trips(), 0, 'an already loaded missing block is not chased');
    assert.equal(knownInfrastructure('crafting_table')[0]?.missing, true);
});

test('crafting-table action policy never treats one carried log as permission to duplicate', async () => {
    const source = await fs.readFile(new URL('../lib/actions.js', import.meta.url), 'utf8');
    const start = source.indexOf('export async function ensureCraftingTable');
    const end = source.indexOf('// Place an inventory item as a block', start);
    const body = source.slice(start, end);
    assert.match(body, /findReusableInfrastructure\(bot, 'crafting_table'/);
    assert.match(body, /scarce:\s*true/);
    assert.doesNotMatch(body, /!invItem\(bot, item => item\.name\.endsWith\('_log'\)\)/);
});
