import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { Vec3 } from 'vec3';

import { huntFoodPlan, findSurfaceStairStep } from '../lib/actions.js';
import { suffocatingBlock } from '../lib/brainstem.js';
import { survivalDirective } from '../lib/drives.js';

function collisionProbe(block) {
    return {
        entity: { position: new Vec3(0, 10, 0) },
        blockAt(pos) { return pos.y === 10 ? block : { name: 'air', boundingBox: 'empty', shapes: [] }; }
    };
}

test('partial collision blocks such as lily pads never trigger wall escape', () => {
    const lilyPad = {
        name: 'lily_pad', boundingBox: 'block',
        shapes: [[0, 0, 0, 1, 0.09375, 1]]
    };
    assert.equal(suffocatingBlock(collisionProbe(lilyPad)), null);
});

test('bad injury plus insufficient regeneration hunger deliberately exits daylight shelter for food', () => {
    assert.equal(huntFoodPlan({
        hasPrey: false, underground: true, night: false, sealed: true,
        starving: false, recoveryUrgent: true
    }), 'surface');
    assert.equal(survivalDirective({
        hasHome: false, placeableBlocks: 40, health: 7.3, food: 13, hasEdible: false
    }).action, 'hunt_food');
});

test('repeated local mining failures become advisory evidence, not a forced regional relocation', () => {
    const directive = survivalDirective({
        hasHome: false, placeableBlocks: 4, health: 20, food: 20, hasEdible: true,
        mineCoolingDown: true, mineRecoveryTarget: { x: 48, z: -32 }
    });
    assert.equal(directive.action, 'explore');
    assert.equal(directive.advisory, true);
    assert.equal(directive.args, undefined);
    assert.match(directive.reason, /current.*targets|local approach/i);
});

test('surface escape plans one walkable stair rise and never a vertical tower cell', () => {
    const origin = new Vec3(0, 10, 0);
    const blocks = new Map();
    const put = (x, y, z, name = 'stone') => blocks.set(`${x},${y},${z}`, {
        name, boundingBox: 'block', shapes: [[0, 0, 0, 1, 1, 1]], position: new Vec3(x, y, z)
    });
    put(1, 10, 0); // retained stair tread
    put(1, 11, 0); // cleared feet cell
    put(1, 12, 0); // cleared head cell
    const bot = {
        entity: { position: origin },
        canDigBlock: () => true,
        blockAt(pos) {
            return blocks.get(`${pos.x},${pos.y},${pos.z}`) ?? {
                name: 'air', boundingBox: 'empty', shapes: [], position: pos
            };
        }
    };
    const step = findSurfaceStairStep(bot, origin);
    assert.deepEqual(step.direction, [1, 0]);
    assert.deepEqual(step.feet, new Vec3(1, 11, 0));
    assert.notDeepEqual(step.feet, new Vec3(0, 11, 0), 'must not jump-stack directly beneath itself');
});

test('motor recall is lazy, journal-free, and physical progress survives supersession (wiring)', async () => {
    const planner = await fs.readFile(new URL('../lib/planner.js', import.meta.url), 'utf8');
    const memory = await fs.readFile(new URL('../lib/memory.js', import.meta.url), 'utf8');
    const directive = planner.indexOf('const directive = survivalDirective({');
    const deliberation = planner.lastIndexOf('const systemPrompt = await systemPromptForDeliberation();');
    assert.ok(directive >= 0 && deliberation > directive,
        'deterministic survival should run before motor-memory embeddings are requested');
    assert.match(planner, /includeJournals:\s*false/);
    assert.match(memory, /includeJournals\s*=\s*true/,
        'chat/reflection callers retain journal access by default');
    assert.match(planner, /if \(outcomeStillCurrent \|\| executionProductive\)/,
        'measured work is ledgered even if a newer plan supersedes it');
});
