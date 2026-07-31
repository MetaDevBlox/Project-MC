import { test } from 'node:test';
import assert from 'node:assert/strict';

import { shouldSpeakPlan, CHAT_MIN_GAP_MS } from '../lib/planner.js';
import { formatChatLine, canReply, dropRecycledText, MAX_MSG_CHARS, REPLY_COOLDOWN_MS } from '../lib/chat.js';

// --- #12: planner chat spam --------------------------------------------------
// bot.chat() fired the inner monologue on EVERY mind cycle. Paper/Spigot rate-limit
// chat and kick for spam, and this project already has a kick in its history
// ("floating too long"). The monologue is on the console and the HUD regardless.

test('the first plan is always spoken', () => {
    assert.equal(shouldSpeakPlan('gather_wood', null, 100000, 0), true);
});

test('repeating the same action does not re-announce it', () => {
    const now = 100000;
    assert.equal(shouldSpeakPlan('gather_wood', 'gather_wood', now, now - 1000), false);
});

test('a changed action still waits out the minimum gap', () => {
    const now = 100000;
    assert.equal(shouldSpeakPlan('mine_stone', 'gather_wood', now, now - 1000), false,
        'a rapid action flip-flop must not become a chat flood');
});

test('a changed action speaks once the gap has elapsed', () => {
    const now = 100000;
    assert.equal(shouldSpeakPlan('mine_stone', 'gather_wood', now, now - CHAT_MIN_GAP_MS - 1), true);
});

// --- #7: chat companion ------------------------------------------------------
// The `replying` flag prevented overlap but imposed no cooldown, so a player could
// start a fresh inference the instant the previous finished — permanently occupying
// roughly half the shared serial LLM queue and halving the planner's think rate.

test('a reply is allowed when idle and past the cooldown', () => {
    assert.equal(canReply({ replying: false, now: 100000, lastReplyAt: 0 }), true);
});

test('no reply while one is already in flight', () => {
    assert.equal(canReply({ replying: true, now: 100000, lastReplyAt: 0 }), false);
});

test('no reply inside the cooldown window — spam cannot monopolise the LLM queue', () => {
    const now = 100000;
    assert.equal(canReply({ replying: false, now, lastReplyAt: now - 100 }), false);
    assert.equal(canReply({ replying: false, now, lastReplyAt: now - REPLY_COOLDOWN_MS - 1 }), true);
});

// Untrusted player text goes straight into the prompt. Vanilla caps chat at 256
// chars but a modified client is not bound by that, and history holds 10 lines.
test('chat lines are truncated before entering the prompt', () => {
    const line = formatChatLine('Steve', 'x'.repeat(5000));
    assert.ok(line.length < 5000, 'untruncated player text reached the prompt');
    assert.ok(line.length <= MAX_MSG_CHARS + 32, `line overshot the cap: ${line.length}`);
});

test('chat lines keep the speaker and the message', () => {
    assert.equal(formatChatLine('Steve', 'hello there'), 'Steve: hello there');
});

test('an overlong username cannot pad out the prompt either', () => {
    const line = formatChatLine('N'.repeat(500), 'hi');
    assert.ok(line.length < 200, `username was not capped: ${line.length}`);
});

// LIVE SPLICING. Its own past replies sit in the context, and a 3B copies what it
// sees. Asked "how are you today?" then told about a house, it answered:
//   "I'm doing all right, thanks. I saw the sheep from here and I'll take what I
//    need and keep the conversation clear."
// — its fresh sentence welded to a canned one from the previous day. The instruction
// not to repeat itself did not hold, so the tail is removed deterministically.
test('a reply that welds on a previously-sent sentence is trimmed back', () => {
    const past = ['Thanks for the supplies. I will take what I need and keep the conversation clear.'];
    const spliced = 'I am doing all right, thanks. I saw the sheep from here and I will take what I need and keep the conversation clear.';
    const clean = dropRecycledText(spliced, past);
    assert.match(clean, /I saw the sheep from here/, 'the new, relevant part survives');
    assert.doesNotMatch(clean, /keep the conversation clear/, 'the recycled tail does not');
});

test('an original reply passes through untouched', () => {
    const past = ['Thanks for the supplies.'];
    const fresh = 'I am heading up to find sheep before dark.';
    assert.equal(dropRecycledText(fresh, past), fresh);
});

test('short shared phrases are left alone — only real recycling is cut', () => {
    const past = ['Thanks for that.'];
    const reply = 'Thanks for that. I am going up to look for food now.';
    assert.match(dropRecycledText(reply, past), /look for food/);
});

test('a reply that is ENTIRELY recycled falls back to something, never empty', () => {
    const past = ['I will take what I need and keep the conversation clear.'];
    const clean = dropRecycledText('I will take what I need and keep the conversation clear.', past);
    assert.ok(clean.length > 0, 'saying nothing at all is worse than repeating');
});

test('no history means nothing to recycle', () => {
    assert.equal(dropRecycledText('Hello there.', []), 'Hello there.');
});
