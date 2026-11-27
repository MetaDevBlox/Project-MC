import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import {
    initProjects, getActive, completedTitles,
    ITEM_FAMILIES, parseProof, itemMatches, proofMet,
    clampProject, applyReview, formatProject
} from '../lib/projects.js';

// The Ledger of Ambitions: code owns structure, persistence, and PROOF; the LLM
// owns choice. Completion is a claim about the world and claims meet floors —
// the same doctrine as Lab adoption.

function fakeBot(items = []) {
    return { inventory: { items: () => items } };
}

// --- proof grammar ----------------------------------------------------------------

test('parseProof: the grammar and its rejections', () => {
    assert.deepEqual(parseProof('item:cobblestone:40'), { kind: 'item', name: 'cobblestone', count: 40 });
    assert.deepEqual(parseProof('blocks:16'), { kind: 'blocks', count: 16 });
    assert.deepEqual(parseProof('home'), { kind: 'home' });
    assert.deepEqual(parseProof('place:village'), { kind: 'place', type: 'village' });
    assert.deepEqual(parseProof('built:river_house'), { kind: 'built', name: 'river_house' });
    assert.equal(parseProof('none'), null);
    assert.equal(parseProof(''), null);
    assert.equal(parseProof(undefined), null);
    assert.equal(parseProof('item:cobblestone:0'), null, 'zero counts are meaningless');
    assert.equal(parseProof('teleport:home'), null, 'unknown kinds are LLM-judged, not trusted');
});

test('itemMatches: exact or reserved family — never a naked endsWith (review hole)', () => {
    assert.equal(itemMatches('cobblestone', 'cobblestone'), true);
    assert.equal(itemMatches('cobblestone', 'stone'), false,
        '"cobblestone".endsWith("stone") must NOT satisfy item:stone — the floor bypass from review');
    assert.equal(itemMatches('smooth_stone', 'stone'), false);
    assert.equal(itemMatches('oak_planks', 'planks'), true, 'planks is a reserved family');
    assert.equal(itemMatches('birch_log', 'log'), true);
    assert.equal(itemMatches('white_wool', 'wool'), true);
    assert.equal(itemMatches('red_bed', 'bed'), true);
    assert.equal(itemMatches('stone_sword', 'sword'), true);
    assert.equal(itemMatches('iron_pickaxe', 'pickaxe'), true);
    assert.ok(Object.keys(ITEM_FAMILIES).length >= 6);
});

test('proofMet: item counts sum across stacks and families', () => {
    const bot = fakeBot([
        { name: 'oak_planks', count: 10 }, { name: 'birch_planks', count: 10 },
        { name: 'cobblestone', count: 30 }, { name: 'dirt', count: 40 }
    ]);
    assert.equal(proofMet(parseProof('item:planks:20'), bot), true);
    assert.equal(proofMet(parseProof('item:planks:21'), bot), false);
    assert.equal(proofMet(parseProof('item:cobblestone:30'), bot), true);
    assert.equal(proofMet(parseProof('blocks:80'), bot), true, 'planks+cobble+dirt are all placeable');
    assert.equal(proofMet(parseProof('blocks:91'), bot), false);
    assert.equal(proofMet(null, bot), false, 'no proof, no code verdict');
});

// --- proposal sanitization --------------------------------------------------------

test('clampProject: caps lengths, drops junk, validates proofs, rejects thin proposals', () => {
    const raw = {
        title: 'B'.repeat(100),
        why: 'W'.repeat(200),
        milestones: [
            { step: 'gather 40 cobblestone', proof: 'item:cobblestone:40' },
            { step: '', proof: 'none' },                       // dropped: empty step
            { step: 'S'.repeat(100), proof: 'nonsense:tag' },  // proof falls back to none
            { step: 'find a village', proof: 'place:village' },
            { step: 'extra 1', proof: 'none' },
            { step: 'extra 2', proof: 'none' },
            { step: 'extra 3', proof: 'none' },
            { step: 'extra 4', proof: 'none' }
        ]
    };
    const p = clampProject(raw, 5);
    assert.equal(p.title.length, 60);
    assert.equal(p.why.length, 100);
    assert.equal(p.milestones.length, 6, 'clamped to 6 milestones');
    assert.equal(p.milestones[0].proof, 'item:cobblestone:40');
    assert.equal(p.milestones[1].proof, 'none', 'invalid proof tags degrade to LLM-judged');
    assert.equal(p.milestones[1].step.length, 70);
    assert.equal(p.startedDay, 5);
    assert.ok(p.milestones.every(m => m.done === false && m.doneDay === null));

    assert.equal(clampProject({ title: 'x', why: 'y', milestones: [{ step: 'only one', proof: 'none' }] }, 0), null,
        'fewer than 2 usable milestones is not a project');
    assert.equal(clampProject(null, 0), null);
});

// --- dawn review application ------------------------------------------------------

function sampleState() {
    return {
        active: {
            title: 'Stone house', why: 'safety',
            milestones: [
                { step: 'gather stone', proof: 'item:cobblestone:40', done: true, doneDay: 2 },
                { step: 'pick the site', proof: 'none', done: false, doneDay: null },
                { step: 'build it', proof: 'home', done: false, doneDay: null }
            ],
            startedDay: 1, updatedDay: 2
        },
        completed: [], abandoned: []
    };
}

test('applyReview marks only LLM-judged (proof-less) milestones', () => {
    const s = sampleState();
    const { outcome } = applyReview(s, { decision: 'continue', milestones_now_done: [0, 1, 2, 99], note: '' }, 3);
    assert.equal(outcome, 'continued');
    assert.equal(s.active.milestones[1].done, true, 'index 1 is proof-less — the model may mark it');
    assert.equal(s.active.milestones[1].doneDay, 3);
    assert.equal(s.active.milestones[2].done, false, 'index 2 carries a code proof — not the model\'s to mark');
});

test('complete is a claim, not a choice: downgraded while milestones remain', () => {
    const s = sampleState();
    const { outcome } = applyReview(s, { decision: 'complete', milestones_now_done: [], note: 'done I think' }, 3);
    assert.equal(outcome, 'continued', 'the completion floor held');
    assert.ok(s.active, 'project stays active');
});

test('complete with every milestone done moves the project to completed[]', () => {
    const s = sampleState();
    s.active.milestones[2].done = true; // code proof met earlier (autoMarkProofs)
    const { outcome } = applyReview(s, { decision: 'complete', milestones_now_done: [1], note: 'finished' }, 4);
    assert.equal(outcome, 'completed');
    assert.equal(s.active, null);
    assert.equal(s.completed.length, 1);
    assert.deepEqual(s.completed[0], { title: 'Stone house', startedDay: 1, completedDay: 4 });
});

test('abandon is always honored — that IS free will — and the reason is recorded', () => {
    const s = sampleState();
    const { outcome } = applyReview(s, { decision: 'abandon', milestones_now_done: [], note: 'R'.repeat(200) }, 3);
    assert.equal(outcome, 'abandoned');
    assert.equal(s.active, null);
    assert.equal(s.abandoned.length, 1);
    assert.equal(s.abandoned[0].reason.length, 80, 'reason capped');
});

test('completed and abandoned lists are capped, oldest dropped', () => {
    const s = sampleState();
    for (let i = 0; i < 15; i++) s.completed.push({ title: `old ${i}`, startedDay: 0, completedDay: i });
    s.active.milestones.forEach(m => { m.done = true; });
    applyReview(s, { decision: 'complete', milestones_now_done: [], note: '' }, 20);
    assert.ok(s.completed.length <= 12);
    assert.equal(s.completed.at(-1).title, 'Stone house');
    assert.ok(!s.completed.some(c => c.title === 'old 0'), 'oldest fell off');
});

// --- rendering --------------------------------------------------------------------

test('formatProject: nothing for no project; progress, NEXT and THEN otherwise', () => {
    assert.equal(formatProject(null, 5), '');
    const p = sampleState().active;
    const text = formatProject(p, 3);
    assert.match(text, /MY PROJECT: Stone house \(1\/3 done, day 3 on it\)/);
    assert.match(text, /NEXT: pick the site/);
    assert.match(text, /THEN: build it/);
});

test('formatProject: liveDone overlay shows unpersisted proof progress', () => {
    const p = sampleState().active;
    const text = formatProject(p, 3, [true, false, true]); // proof for #2 met right now
    assert.match(text, /2\/3 done/);
    assert.match(text, /NEXT: pick the site/);
    assert.ok(!text.includes('THEN:'), 'only one milestone remains pending');
});

test('formatProject: all done invites the dawn completion', () => {
    const p = sampleState().active;
    const text = formatProject(p, 3, [true, true, true]);
    assert.match(text, /complete/i);
});

// --- dawn ritual (LLM calls are live-only; wiring is source-asserted) -------------

test('dawn ritual wiring: schemas, guard, emergent ladder, earned breakthroughs', async () => {
    const src = await fs.readFile(new URL('../lib/projects.js', import.meta.url), 'utf-8');
    assert.match(src, /format:\s*REVIEW_SCHEMA/, 'review call uses constrained decoding');
    assert.match(src, /format:\s*PROPOSE_SCHEMA/, 'proposal call uses constrained decoding');
    assert.match(src, /reviewInFlight/, 're-entrancy guard like the Lab');
    assert.match(src, /aim a bit bigger/, 'the emergent ladder lives in the evidence line');
    assert.ok(!/bunker|city/i.test(src),
        'free-will invariant: the code never names a target — progression must be emergent');
    assert.match(src, /logBreakthrough\(`project-/, 'a COMPLETED project earns a breakthrough memory');
    assert.match(src, /export async function dawnProjectReview\(/, 'planner hook exists');
});

// --- persistence ------------------------------------------------------------------

test('state survives a re-init from disk', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'lore-projects-'));
    await initProjects(dir);
    assert.equal(getActive(), null);
    const raw = { title: 'First base', why: 'need one', milestones: [
        { step: 'a', proof: 'none' }, { step: 'b', proof: 'none' }
    ] };
    const { _setActiveForTest } = await import('../lib/projects.js');
    _setActiveForTest(clampProject(raw, 1));
    await new Promise(r => setTimeout(r, 150));
    await initProjects(dir);
    assert.equal(getActive()?.title, 'First base');
    assert.deepEqual(completedTitles(), []);
});
