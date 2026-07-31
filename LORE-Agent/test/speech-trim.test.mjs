import { test } from 'node:test';
import assert from 'node:assert/strict';

import { trimForChat, CHAT_CHAR_LIMIT } from '../lib/planner.js';

// Live output was being cut mid-word at 250 chars, which reads as broken to anyone
// watching:
//   "...if I can get stone down here before dawn, I can finally put up somethin"
//   "...A shelter is not the same as a home - a shelter c"
// Minecraft's chat limit is 256, so the cap has to stay — but it should land on a
// sentence, or failing that a word, never mid-syllable.

test('short narration passes through untouched', () => {
    const s = 'I am heading up to the surface to find sheep.';
    assert.equal(trimForChat(s), s);
});

test('never exceeds the Minecraft chat limit', () => {
    const out = trimForChat('word '.repeat(200));
    assert.ok(out.length <= CHAT_CHAR_LIMIT, `${out.length} chars exceeds ${CHAT_CHAR_LIMIT}`);
});

test('prefers to end on a complete sentence', () => {
    const s = 'I am digging a tunnel from inside my shelter because it is night. '
        + 'Then I will head to the surface at dawn and look for sheep to eat, because my hunger is getting low and I cannot fight anything on an empty stomach at all.';
    const out = trimForChat(s);
    assert.ok(out.endsWith('.'), `should end on a sentence, got: ...${out.slice(-40)}`);
    assert.match(out, /^I am digging a tunnel/);
});

test('falls back to a word boundary when there is no sentence break', () => {
    const s = 'I am going to mine a great many blocks of stone and cobblestone and andesite and granite and diorite and gravel and dirt and more stone besides because I want an enormous pile of building material before the sun comes up tomorrow morning over the hills';
    const out = trimForChat(s);
    assert.ok(out.length <= CHAT_CHAR_LIMIT);
    assert.ok(!/\s\S{1,2}$/.test(out.replace(/\.\.\.$/, '')) || out.endsWith('...'),
        'should not end on a severed fragment');
    // The decisive check: the last word must be a whole word from the input.
    const trimmed = out.replace(/\.\.\.$/, '').trim();
    const lastWord = trimmed.split(/\s+/).pop();
    assert.ok(s.split(/\s+/).includes(lastWord), `"${lastWord}" is not a whole word from the source`);
});

test('a single unbroken monster token is still hard-capped', () => {
    const out = trimForChat('x'.repeat(500));
    assert.ok(out.length <= CHAT_CHAR_LIMIT);
});

test('collapses newlines and runs of whitespace', () => {
    assert.equal(trimForChat('I am\n\n  digging   a tunnel.'), 'I am digging a tunnel.');
});

test('empty or missing input yields an empty string, never a crash', () => {
    assert.equal(trimForChat(''), '');
    assert.equal(trimForChat(undefined), '');
    assert.equal(trimForChat(null), '');
});
