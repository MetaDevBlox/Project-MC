import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import vec3Pkg from 'vec3';
const { Vec3 } = vec3Pkg;

import { executeAction, VALID_ACTIONS } from '../lib/actions.js';
import { actionAffordance } from '../lib/affordances.js';
import {
    initPeople, recordCommitment, setCommitmentStatus, commitmentsOf
} from '../lib/people.js';
import { getHome, setHome, initStats } from '../lib/stats.js';

// stats.js used to resolve its file once at import, from process.cwd(), so any test
// touching setHome wrote into the LIVE agent's state — this wrapper snapshotted that
// file and put it back. initStats now takes a base directory, so the writes can simply
// go somewhere else instead of being undone afterwards. The snapshot is kept as a
// backstop: restoring on `finally` never ran if the process died mid-test.
const STATS_FILE = path.join(process.cwd(), 'memory', '.stats.json');
async function withPreservedStats(body) {
    let saved = null;
    try { saved = await fs.readFile(STATS_FILE, 'utf8'); } catch { /* not created yet */ }
    const scratch = await fs.mkdtemp(path.join(os.tmpdir(), 'lore-adopt-stats-'));
    await initStats({ on: () => {}, once: () => {}, removeListener: () => {} }, scratch);
    try {
        return await body();
    } finally {
        if (saved !== null) await fs.writeFile(STATS_FILE, saved).catch(() => {});
    }
}

function surfaceBot(at = new Vec3(0.5, 64, 0.5)) {
    const air = pos => ({ name: 'air', boundingBox: 'empty', position: pos, shapes: [] });
    const stone = pos => ({ name: 'stone', boundingBox: 'block', position: pos, shapes: [[0, 0, 0, 1, 1, 1]] });
    return {
        entity: { position: at, yaw: 0, height: 1.62 },
        game: { minY: -64, height: 384 },
        health: 20, food: 20, entities: {},
        inventory: { items: () => [], slots: [] },
        blockAt: pos => (Math.floor(pos.y) <= 63 ? stone(pos) : air(pos)),
        findBlocks: () => [], findBlock: () => null,
        canDigBlock: () => true, world: { raycast: () => null },
        equip: () => Promise.resolve(), dig: () => Promise.resolve(),
        setControlState: () => {}, on: () => {}, removeListener: () => {},
        pathfinder: {
            movements: { canDig: false, liquidCost: 80, allow1by1towers: false, allowParkour: false },
            goto(goal) {
                if (Number.isFinite(goal.x)) {
                    at.set(goal.x, Number.isFinite(goal.y) ? goal.y : at.y, goal.z);
                }
                return Promise.resolve();
            },
            setGoal: () => {}
        }
    };
}

const scratchPeople = () => fs.mkdtemp(path.join(os.tmpdir(), 'lore-adopt-')).then(initPeople);

test('adopt_home is a real action the agent may choose', () => {
    assert.ok(VALID_ACTIONS.includes('adopt_home'));
});

test('the affordance is blocked until an offer has been VERIFIED by visiting', () => {
    const blocked = actionAffordance({ hasVerifiedHomeOffer: false }, 'adopt_home');
    assert.equal(blocked.ready, false);
    assert.match(blocked.blockedBy, /verified|visit/i);
    assert.equal(actionAffordance({ hasVerifiedHomeOffer: true }, 'adopt_home').ready, true);
});

test('with no verified offer, adopt_home refuses rather than inventing a home', async () => {
    await scratchPeople();
    const result = await executeAction(surfaceBot(), 'adopt_home', {}, {});
    assert.equal(result.status, 'precondition_failed');
});

test('an accepted-but-unseen offer is still not adoptable — seeing it is the gate', async () => {
    await scratchPeople();
    recordCommitment('TeckRader', { kind: 'home', x: -98, y: 63, z: -36, what: 'their house', day: 13 });
    setCommitmentStatus('TeckRader', 0, 'accepted');
    const result = await executeAction(surfaceBot(), 'adopt_home', {}, {});
    assert.equal(result.status, 'precondition_failed',
        'words alone never make a home — the body has to have stood there');
});

test('choosing adopt_home walks to the verified offer and claims it as home', async () => {
    await withPreservedStats(async () => {
        await scratchPeople();
        recordCommitment('TeckRader', { kind: 'home', x: -98, y: 63, z: -36, what: 'their house', day: 13 });
        setCommitmentStatus('TeckRader', 0, 'accepted');
        setCommitmentStatus('TeckRader', 0, 'verified');
        const result = await executeAction(surfaceBot(), 'adopt_home', {}, {});
        assert.notEqual(result.status, 'precondition_failed');
        assert.deepEqual(getHome(), { x: -98, y: 63, z: -36 },
            'home is set — because the AGENT chose the action');
        assert.equal(commitmentsOf('TeckRader')[0].status, 'adopted');
        await setHome({ x: 0, y: 64, z: 0 }); // leave no live-state residue
    });
});

// THE FREE-WILL INVARIANT. Verification proves the offer is REAL; it must never
// decide anything. This is the test the spec forbids inverting.
test('verification alone never sets a home — only the chosen action does', async () => {
    await withPreservedStats(async () => {
        await scratchPeople();
        const { verifyCommitmentsNear } = await import('../lib/people.js');
        recordCommitment('Someone', { kind: 'home', x: 500, y: 70, z: 500, what: 'a cabin', day: 3 });
        setCommitmentStatus('Someone', 0, 'accepted');
        const before = getHome();
        verifyCommitmentsNear({ x: 500, y: 70, z: 500 });
        assert.equal(commitmentsOf('Someone')[0].status, 'verified', 'standing there verifies it');
        assert.deepEqual(getHome(), before,
            'a verified offer is evidence and an option — claiming it is the agent\'s decision alone');
    });
});

test('the social modules are structurally incapable of setting a home', async () => {
    for (const file of ['trust.js', 'people.js', 'player-memory.js', 'social-signals.js']) {
        const src = await fs.readFile(new URL(`../lib/${file}`, import.meta.url), 'utf8');
        assert.doesNotMatch(src, /from '\.\/stats\.js'/,
            `${file} must not import stats.js — the free-will invariant is enforced by the import graph`);
    }
});
