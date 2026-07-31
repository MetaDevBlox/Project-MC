import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';

import {
    initStats, setHome, getHome,
    recordBlockMined, getBlocksMined
} from '../lib/stats.js';

function statsBot() {
    return { entity: { position: { x: 0, y: 64, z: 0 } }, time: { age: 0 },
        on: () => {}, once: () => {}, removeListener: () => {} };
}

// THE MEMORY FENCE, enforced in code rather than by remembering.
//
// stats.js resolved its file ONCE at import time, from process.cwd() — so every test
// that called setHome wrote into the LIVE agent's memory/.stats.json. It was known:
// adopt-home.test.mjs carries the line `setHome({x:0,y:64,z:0}) // leave no live-state
// residue`, a workaround that still writes to live state and still leaves a home set.
//
// Cost, 2026-07-24: while a live run was being observed, `npm test` repeatedly gave the
// running agent a HOME at (12,65,12) it had never built — the coordinates of
// upgrade-home.test.mjs's fixture. Time was then spent diagnosing that phantom home as
// an agent bug. Every other module here already takes a base directory; this one now
// does too.
test('stats writes go to the directory it was initialised with, not the cwd', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'lore-stats-'));
    await initStats(statsBot(), dir);
    await setHome({ x: 12, y: 65, z: 12 });

    const written = JSON.parse(await fs.readFile(path.join(dir, 'memory', '.stats.json'), 'utf-8'));
    assert.deepEqual(written.home, { x: 12, y: 65, z: 12 }, 'the temp directory got the write');
});

// Asserts the INVARIANT, not a byte-for-byte snapshot: a live agent legitimately
// rewrites this file while the suite runs, so comparing the whole file would fail for
// the wrong reason. What must never happen is a fixture coordinate appearing in it.
test('a test home never lands in the live agent memory directory', async () => {
    const live = path.join(process.cwd(), 'memory', '.stats.json');
    const sentinel = { x: 987654, y: 99, z: 987654 };

    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'lore-stats-'));
    await initStats(statsBot(), dir);
    await setHome(sentinel);
    await new Promise(r => setTimeout(r, 60));   // let the atomic write land

    const scratch = JSON.parse(await fs.readFile(path.join(dir, 'memory', '.stats.json'), 'utf-8'));
    assert.deepEqual(scratch.home, sentinel, 'the write went to the temp directory');

    const liveText = await fs.readFile(live, 'utf-8').catch(() => '');
    assert.ok(!liveText.includes('987654'),
        'a fixture coordinate must never appear in the running agent\'s state');
});

test('state is isolated between runs, so one test cannot seed another', async () => {
    const a = await fs.mkdtemp(path.join(os.tmpdir(), 'lore-stats-'));
    await initStats(statsBot(), a);
    await setHome({ x: 1, y: 2, z: 3 });
    assert.deepEqual(getHome(), { x: 1, y: 2, z: 3 });

    const b = await fs.mkdtemp(path.join(os.tmpdir(), 'lore-stats-'));
    await initStats(statsBot(), b);
    assert.equal(getHome(), null, 'a fresh directory starts with no home');
});

test('completed digs persist as a monotonic lifetime counter', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'lore-stats-'));
    await initStats(statsBot(), dir);
    await recordBlockMined();
    await recordBlockMined(2);
    assert.equal(getBlocksMined(), 3);

    const written = JSON.parse(await fs.readFile(path.join(dir, 'memory', '.stats.json'), 'utf-8'));
    assert.equal(written.blocksMined, 3);

    await initStats(statsBot(), dir);
    assert.equal(getBlocksMined(), 3, 'the total survives a restart');
});
