import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';

import {
    initPeople, noteChat, noteKilledBy, recordGift, recordCommitment, describePerson
} from '../lib/people.js';
import {
    initPlayerMemory, appendConversation, rebuildHeader, loadConversationContext
} from '../lib/player-memory.js';
import { toneFor } from '../lib/trust.js';
import { getPerson } from '../lib/people.js';

async function freshDir() {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'lore-voice-'));
    await initPeople(dir);
    await initPlayerMemory(dir);
    return dir;
}

// THE LIVE FAILURE. Fed a stat block ("Trust: 2 — an acquaintance", "Chats: 1") and
// told to let it "colour your tone", a 3B recites the stats instead:
//   "Hello! We've only talked once, so let's start with questions."
//   "I'd appreciate straight answers; we're still getting to know each other."
//   "Thanks for the house tip. We've only talked once, so keep your answers straight."
// It interrogated a player who was giving it a house. The header is written for a
// HUMAN to audit; a model needs a tone DIRECTIVE, never the numbers behind it.
test('the conversation context carries no relationship mechanics at all', async () => {
    await freshDir();
    noteChat('TeckRader', 14);
    recordGift('TeckRader', 'bread', 2, 14);
    await appendConversation('TeckRader', 'TeckRader', 'Hello!', 14);
    await appendConversation('TeckRader', 'LORE', 'Hey there.', 14);
    await rebuildHeader('TeckRader');

    const ctx = await loadConversationContext('TeckRader');
    assert.doesNotMatch(ctx, /Trust:/i, 'a trust score is a number to reason with, not to say');
    assert.doesNotMatch(ctx, /Chats:\s*\d/i, 'chat counts are exactly what it parroted');
    assert.doesNotMatch(ctx, /Standing:/i);
    assert.doesNotMatch(ctx, /Has killed me:/i);
    assert.doesNotMatch(ctx, /<!--/, 'file-format comments are pure noise in a prompt');
    assert.doesNotMatch(ctx, /^# /m, 'markdown headings are for the file, not the model');
    assert.match(ctx, /Hello!/, 'but the actual conversation must survive');
    assert.match(ctx, /Hey there\./);
});

test('what a player gave or offered IS worth remembering — those are world facts', async () => {
    await freshDir();
    recordGift('TeckRader', 'stone_pickaxe', 1, 14);
    recordCommitment('TeckRader', { kind: 'home', x: -90, y: 63, z: -30, what: 'their house', day: 14 });
    await appendConversation('TeckRader', 'TeckRader', 'hi', 14);
    const ctx = await loadConversationContext('TeckRader');
    assert.match(ctx, /stone_pickaxe/, 'a gift is a thing that happened in the world');
    assert.match(ctx, /-90/, 'an offered house has a real location');
});

test('an unknown player yields nothing, not a crash', async () => {
    await freshDir();
    assert.equal(await loadConversationContext('NeverMet'), '');
});

test('tone is an instruction about HOW to speak, never a fact to repeat', () => {
    const tone = toneFor(null);
    assert.match(tone, /[a-z]/, 'a stranger still gets a tone');
    // The instruction must not hand the model any recitable metric.
    for (const band of [null, { chats: 1 }, { chats: 40 }, { chats: 2, kills: 1, events: [{ day: 1, type: 'kill', chatsAt: 2, presenceAt: 0 }] }]) {
        const t = toneFor(band);
        assert.doesNotMatch(t, /trust|\bscore\b|\d+ chat|acquaintance|friendly face/i,
            `tone leaked a mechanic the model can parrot: "${t}"`);
    }
});

test('a warm relationship gets a warm directive, a betrayal a wary one', () => {
    const friend = toneFor({ chats: 30, events: [], presenceTicks: 0, kills: 0 });
    assert.match(friend, /warm|friend|easy|glad/i);

    const betrayer = toneFor({ chats: 2, kills: 1, presenceTicks: 0,
        events: [{ day: 1, type: 'kill', chatsAt: 2, presenceAt: 0 }] });
    assert.match(betrayer, /guard|wary|short|careful|distance/i);
    assert.doesNotMatch(betrayer, /killed you \d/i, 'the wariness shows in HOW it speaks, not in an accusation it recites');
});

// A stranger must not be treated as a suspect. The live agent demanded "straight
// answers" from someone it had just met who was being friendly.
test('a stranger is met with curiosity, not suspicion', () => {
    const tone = toneFor(null);
    assert.doesNotMatch(tone, /suspicio|wary|guard|interrogat|straight answers/i);
});

test('describePerson gives the model no numbers to recite either', async () => {
    await freshDir();
    noteChat('TeckRader', 14);
    noteChat('TeckRader', 14);
    const line = describePerson('TeckRader', 14);
    assert.doesNotMatch(line, /\d+ chat/i, 'this exact phrasing became "we have only talked once"');
    assert.doesNotMatch(line, /first met day/i);
});

test('a player who has actually killed LORE is still flagged as dangerous to the planner', async () => {
    await freshDir();
    noteKilledBy('Griefer', 3);
    // The planner's people line is a decision input, not speech — facts belong there.
    const { formatPeopleLine } = await import('../lib/people.js');
    assert.match(formatPeopleLine(['Griefer'], 3), /killed/i);
    // But the chat tone still must not hand the model an accusation to read out.
    assert.doesNotMatch(toneFor(getPerson('Griefer')), /killed you \d+ time/i);
});
