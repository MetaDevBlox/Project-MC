import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';

const chat = await fs.readFile(new URL('../lib/chat.js', import.meta.url), 'utf8');
const boot = await fs.readFile(new URL('../bot.js', import.meta.url), 'utf8');
const planner = await fs.readFile(new URL('../lib/planner.js', import.meta.url), 'utf8');

test('every chat line is logged to the player file, replies included', () => {
    const first = chat.indexOf('appendConversation(');
    const second = chat.indexOf('appendConversation(', first + 1);
    assert.ok(first > -1 && second > -1,
        'both sides of the conversation must be logged — a one-sided record is not a conversation');
});

test('the chat prompt carries the player context', () => {
    assert.match(chat, /loadConversationContext\(/,
        'the CLEAN context — world facts only, with no trust mechanics for the model to parrot');
    assert.doesNotMatch(chat, /loadPlayerContext\(/,
        'the human-auditable header must never be fed to the model again');
});

test('extraction is trigger-gated in the chat handler', () => {
    assert.match(chat, /needsExtraction\(/);
    assert.match(chat, /extractSocialSignals\(/);
    assert.match(chat, /applySignals\(/);
});

test('the boot wires player memory, gift tagging, and attack attribution', () => {
    assert.match(boot, /initPlayerMemory\(\)/);
    assert.match(boot, /createGiftTagger\(/);
    assert.match(boot, /playerCollect/);
    assert.match(boot, /recordGift\(/);
    assert.match(boot, /entityHurt/);
    assert.match(boot, /suspected_attack/);
});

test('the planner verifies commitments by arrival and exposes the adopt affordance', () => {
    assert.match(planner, /verifyCommitmentsNear\(/);
    assert.match(planner, /hasVerifiedHomeOffer/);
});

// THE FREE-WILL INVARIANT, end to end. Recording layers observe; only the chosen
// action decides. If any of these ever calls setHome, an offer has become an order.
test('no wiring layer adopts a home on its own', () => {
    assert.doesNotMatch(chat, /setHome\(/);
    assert.doesNotMatch(boot, /setHome\(/);
    assert.doesNotMatch(planner, /setHome\(/);
});

// A verified house must be visible in the prompt whether or not its owner is online.
// Live: LORE verified TeckRader's house, he logged off, the offer disappeared from
// the prompt with him, and it slept in a hole beside a real building with beds in it.
test('standing offers reach the planner independently of who is nearby', () => {
    assert.match(planner, /formatStandingOffers\(\)/);
    assert.match(planner, /offersLine \?/, 'and are actually rendered into the prompt');
});
