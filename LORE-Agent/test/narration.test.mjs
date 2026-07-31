import { test } from 'node:test';
import assert from 'node:assert/strict';

import { parsePlan, shouldSpeakPlan, speakableNarration, CHAT_MIN_GAP_MS, NARRATION_MAX_GAP_MS } from '../lib/planner.js';

// The spoken monologue is what a viewer sees. Actual output was terse and cryptic:
//   "[hunt_food] Craft_lava_safe then smelt_iron - I do not need to be safe from fire, only from it"
//   "[mine_stone] Mine stone. One pickaxe, one ore, one mistake"
// The schema asked for "one sentence of natural inner monologue ... not a mission
// report", which produced aphorisms rather than an account of what it is doing.
// `narration` is a separate, audience-facing field: what I am doing and why.

test('narration is parsed out of a well-formed plan', () => {
    const raw = JSON.stringify({
        state_assessment: 'night, sheltered', lesson_applied: 'x', tactic: 'dig in',
        next_step: 'craft a furnace if the stone is enough',
        after_that: 'prepare food and supplies for daylight',
        narration: 'I am tunnelling east from inside my shelter because it is night and the surface is not safe. I want stone for a proper house at dawn.',
        goal: 'build a house', action: 'mine_tunnel', args: {}
    });
    const p = parsePlan(raw);
    assert.equal(p.action, 'mine_tunnel');
    assert.match(p.narration, /tunnelling east/);
    assert.match(p.next_step, /furnace/);
    assert.match(p.after_that, /daylight/);
});

test('a plan without narration still parses and falls back to tactic', () => {
    const raw = JSON.stringify({
        state_assessment: '', lesson_applied: '', tactic: 'heading out to hunt',
        goal: '', action: 'hunt_food', args: {}
    });
    const p = parsePlan(raw);
    assert.equal(p.narration, 'heading out to hunt',
        'viewers must never see an empty line when the model omits narration');
});

test('the unparseable fallback still yields something speakable', () => {
    const p = parsePlan('total garbage, no json here');
    assert.ok(p.narration && p.narration.length > 0);
});

// --- speaking cadence -----------------------------------------------------------
// Previously it spoke ONLY when the action changed. A viewer watching it mine for
// three minutes straight saw nothing at all.

test('a changed action still speaks once the min gap has passed', () => {
    assert.equal(shouldSpeakPlan('mine_stone', 'gather_wood', 100000, 100000 - CHAT_MIN_GAP_MS - 1), true);
});

test('the same action still narrates periodically so a viewer is not left in silence', () => {
    const now = 500000;
    // Same action, min gap passed but not the narration gap: stay quiet.
    assert.equal(shouldSpeakPlan('mine_stone', 'mine_stone', now, now - CHAT_MIN_GAP_MS - 1), false);
    // Same action, narration gap passed: say something about what it is doing.
    assert.equal(shouldSpeakPlan('mine_stone', 'mine_stone', now, now - NARRATION_MAX_GAP_MS - 1), true,
        'a long uninterrupted task must still be narrated for viewers');
});

test('rapid flip-flopping is still throttled — no spam kick', () => {
    const now = 100000;
    assert.equal(shouldSpeakPlan('mine_stone', 'gather_wood', now, now - 1000), false);
});

test('the narration gap is longer than the min gap but not so long viewers lose the thread', () => {
    assert.ok(NARRATION_MAX_GAP_MS > CHAT_MIN_GAP_MS);
    assert.ok(NARRATION_MAX_GAP_MS <= 45000, `${NARRATION_MAX_GAP_MS}ms of silence is too long for a viewer`);
});

// THE SPOKEN-VOICE FAILURES, straight from a live transcript. Narration goes to
// public chat, so internal vocabulary reads as a machine reading its own source:
//   "I am going to mine_stone while keeping the route home clear."
//   "I'm going to use the acacia_planks to craft the tools I need next."
//   "That will give me another capability batch."   <- jargon the model invented
// Speech is cleaned deterministically because a 3B cannot be reliably instructed
// out of a habit it has already formed.
test('internal action names never reach public chat', () => {
    assert.equal(speakableNarration('I am going to mine_stone while keeping the route clear.'),
        'I am going to mine stone while keeping the route clear.');
    assert.match(speakableNarration('I will gather_wood then craft_tools.'), /gather wood/);
    assert.doesNotMatch(speakableNarration('I will gather_wood then craft_tools.'), /_/);
});

test('item and block identifiers are spoken as words', () => {
    assert.equal(speakableNarration('I will use the acacia_planks and the crafting_table.'),
        'I will use the acacia planks and the crafting table.');
});

test('the invented jargon the model latched onto is removed', () => {
    const spoken = speakableNarration('That gives me another capability batch before dusk.');
    assert.doesNotMatch(spoken, /capability batch/i,
        '"capability batch" is not something a person says');
});

test('ordinary speech passes through untouched', () => {
    const plain = 'I am heading up to find some sheep before it gets dark.';
    assert.equal(speakableNarration(plain), plain);
});

test('empty or missing narration stays empty', () => {
    assert.equal(speakableNarration(''), '');
    assert.equal(speakableNarration(null), '');
});
