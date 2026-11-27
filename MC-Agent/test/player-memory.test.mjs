import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';

import { initPeople, noteChat, recordGift, recordCommitment } from '../lib/people.js';
import {
    initPlayerMemory, appendConversation, rebuildHeader, loadPlayerContext,
    CHAT_CONTEXT_BUDGET
} from '../lib/player-memory.js';

async function freshDir() {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'lore-pm-'));
    await initPeople(dir);
    await initPlayerMemory(dir);
    return dir;
}

const fileOf = (dir, name) => path.join(dir, 'memory', 'players', `${name}.md`);

test('conversation appends into day sections, in order, both speakers', async () => {
    const dir = await freshDir();
    await appendConversation('TeckRader', 'TeckRader', 'Hello, anyone there?', 11);
    await appendConversation('TeckRader', 'LORE', 'Hey TeckRader, I am here.', 11);
    await appendConversation('TeckRader', 'TeckRader', 'take that pickaxe', 13);
    const md = await fs.readFile(fileOf(dir, 'TeckRader'), 'utf8');
    const day11 = md.indexOf('## Day 11');
    const day13 = md.indexOf('## Day 13');
    assert.ok(day11 > -1 && day13 > day11, 'days appear once each, chronologically');
    assert.ok(md.indexOf('Hello, anyone there?') < md.indexOf('Hey TeckRader'),
        'lines keep their order');
});

test('the header regenerates from facts without touching the day log', async () => {
    const dir = await freshDir();
    noteChat('TeckRader', 11);
    await appendConversation('TeckRader', 'TeckRader', 'Hello!', 11);
    recordGift('TeckRader', 'bread', 4, 13);
    recordCommitment('TeckRader', { kind: 'home', x: -98, y: 63, z: -36, what: 'their house', day: 13 });
    await rebuildHeader('TeckRader');
    const md = await fs.readFile(fileOf(dir, 'TeckRader'), 'utf8');
    assert.match(md, /Trust: -?\d+/, 'the header states the derived trust score');
    assert.match(md, /bread ×4/, 'gifts render');
    assert.match(md, /-98, 63, -36/, 'commitments render with coordinates');
    assert.match(md, /Hello!/, 'the day log survives every header rebuild');
    assert.ok(md.indexOf('## Day 11') > md.indexOf('Trust:'), 'header precedes the log');
});

test('loadPlayerContext returns header plus recent lines, inside the budget', async () => {
    await freshDir();
    noteChat('TeckRader', 11);
    for (let i = 0; i < 200; i++) {
        await appendConversation('TeckRader', 'TeckRader', `message number ${i} with some padding text`, 11);
    }
    await rebuildHeader('TeckRader');
    const ctx = await loadPlayerContext('TeckRader');
    assert.ok(ctx.length <= CHAT_CONTEXT_BUDGET, `budget is load-bearing on 4096 ctx: ${ctx.length}`);
    assert.match(ctx, /message number 199/, 'the NEWEST lines are the ones kept');
    assert.match(ctx, /Trust:/, 'the header rides along');
});

test('an unknown player yields empty context, not a crash', async () => {
    await freshDir();
    assert.equal(await loadPlayerContext('NeverMet'), '');
});

test('hostile usernames cannot escape the players directory', async () => {
    await freshDir();
    await assert.rejects(appendConversation('../../etc/passwd', 'x', 'hi', 1),
        /username/, 'path traversal via username must be rejected outright');
});

// The classic failure mode for a code-owned header over an append-only log: each
// rebuild stacks another copy. splitLog must find the log boundary every time, not
// only the first time.
test('repeated header rebuilds neither duplicate the header nor the log', async () => {
    const dir = await freshDir();
    noteChat('TeckRader', 11);
    await appendConversation('TeckRader', 'TeckRader', 'Hello!', 11);
    await rebuildHeader('TeckRader');
    await rebuildHeader('TeckRader');
    await rebuildHeader('TeckRader');
    const md = await fs.readFile(fileOf(dir, 'TeckRader'), 'utf8');
    assert.equal(md.match(/^# TeckRader$/gm).length, 1, 'exactly one title survives');
    assert.equal(md.match(/Hello!/g).length, 1, 'and the log is never duplicated either');
});

// A commitment reaching VERIFIED must be visible in the file the human reads —
// that status is the difference between a rumour and something adopt_home may act on.
test('commitment status changes are reflected on the next rebuild', async () => {
    const dir = await freshDir();
    const { setCommitmentStatus } = await import('../lib/people.js');
    recordCommitment('TeckRader', { kind: 'home', x: -98, y: 63, z: -36, what: 'their house', day: 13 });
    await rebuildHeader('TeckRader');
    assert.match(await fs.readFile(fileOf(dir, 'TeckRader'), 'utf8'), /OFFERED/);
    setCommitmentStatus('TeckRader', 0, 'verified');
    await rebuildHeader('TeckRader');
    assert.match(await fs.readFile(fileOf(dir, 'TeckRader'), 'utf8'), /VERIFIED/);
});
