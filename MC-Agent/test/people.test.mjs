import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import {
    initPeople, noteSeen, noteChat, noteKilledBy, getPerson,
    sentimentOf, relationshipLabel, describePerson, formatPeopleLine, parseKiller
} from '../lib/people.js';

// The people layer: persistent memory of REAL humans. Sid's agents socialized
// with each other; Voyager had no social axis at all. A solo agent living with
// human players needs to remember who fed it, who killed it, and who just
// stands around — and let that history shape both chat and behavior.

let dir;

before(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'lore-people-'));
    await fs.mkdir(path.join(dir, 'memory'), { recursive: true });
    await initPeople(dir);
});

test('meeting someone records first/last seen and builds presence over time', () => {
    noteSeen('Steve', 2);
    const p = getPerson('Steve');
    assert.equal(p.firstSeenDay, 2);
    noteSeen('Steve', 5);
    assert.equal(p.firstSeenDay, 2, 'first meeting is never rewritten');
    assert.equal(p.lastSeenDay, 5);
    assert.equal(p.presenceTicks, 2);
});

test('sentiment: chats and shared time warm it, being killed freezes it', () => {
    noteChat('Alex', 3);
    noteChat('Alex', 3);
    const warm = sentimentOf(getPerson('Alex'));
    assert.ok(warm > 0, 'talking builds warmth');
    noteKilledBy('Alex', 4);
    assert.ok(sentimentOf(getPerson('Alex')) <= warm - 20,
        'a kill outweighs small talk by an order of magnitude');
});

test('sentiment is clamped to a sane band', () => {
    for (let i = 0; i < 500; i++) noteChat('Chatterbox', 1);
    assert.ok(sentimentOf(getPerson('Chatterbox')) <= 50);
    for (let i = 0; i < 9; i++) noteKilledBy('Griefer', 1);
    assert.ok(sentimentOf(getPerson('Griefer')) >= -50);
});

test('relationship labels follow sentiment', () => {
    assert.equal(relationshipLabel({ chats: 0, presenceTicks: 0, kills: 0 }), 'a stranger');
    assert.equal(relationshipLabel({ chats: 10, presenceTicks: 60, kills: 0 }), 'a trusted friend');
    assert.equal(relationshipLabel({ chats: 2, presenceTicks: 6, kills: 0 }), 'a friendly face');
    assert.match(relationshipLabel({ chats: 5, presenceTicks: 10, kills: 1 }), /do not trust/,
        'no amount of small talk erases a killing');
});

// describePerson now yields a TONE DIRECTIVE, not a stat line. Handing the model
// "an acquaintance (1 chat, first met day 6)" got it read aloud in game chat
// ("We've only talked once, so keep your answers straight") — so the relationship
// must steer HOW it speaks without giving it anything quotable. The invariant that
// still matters: a killer is treated differently from a friend.
test('describePerson steers tone without handing the model anything to recite', () => {
    noteChat('Maya', 6);
    noteSeen('Maya', 6);
    const friendly = describePerson('Maya', 8);
    assert.doesNotMatch(friendly, /day 6|\d+ chat/i, 'no numbers to parrot');
    assert.match(describePerson('NeverMet', 8), /have not met|open|curious/i);

    noteKilledBy('Bruiser', 7);
    const wary = describePerson('Bruiser', 8);
    assert.match(wary, /guard|wary|short|careful|distance/i, 'a kill still changes the manner');
    assert.notEqual(wary, friendly, 'a killer and a friend are never spoken to the same way');
});

test('formatPeopleLine renders nearby players with relationships, or nothing', () => {
    assert.equal(formatPeopleLine([], 5), '');
    noteChat('Sam', 4);
    const line = formatPeopleLine(['Sam', 'NeverMet'], 5);
    assert.match(line, /People nearby:/);
    assert.match(line, /Sam \(/);
    assert.match(line, /NeverMet \(a stranger\)/);
});

test('parseKiller reads the server death broadcast, only for real known players', () => {
    assert.equal(parseKiller('LORE was slain by Steve', 'LORE', ['Steve', 'Alex']), 'Steve');
    assert.equal(parseKiller('LORE was slain by Zombie', 'LORE', ['Steve']), null, 'mobs are not people');
    assert.equal(parseKiller('LORE drowned', 'LORE', ['Steve']), null);
    assert.equal(parseKiller(null, 'LORE', ['Steve']), null);
});

test('relationships survive a re-init from disk', async () => {
    const d2 = await fs.mkdtemp(path.join(os.tmpdir(), 'lore-people-rt-'));
    await initPeople(d2);
    noteChat('OldFriend', 1);
    noteSeen('OldFriend', 1);
    await new Promise(r => setTimeout(r, 150));
    await initPeople(d2);
    assert.equal(getPerson('OldFriend').chats, 1, 'the friendship came back from disk');
});

test('people memory is wired into chat, planner, boot, and reset (wiring)', async () => {
    const chat = await fs.readFile(new URL('../lib/chat.js', import.meta.url), 'utf-8');
    assert.match(chat, /describePerson\(/, 'replies know who they are talking to');
    assert.match(chat, /noteChat\(/, 'conversations build the relationship');
    const planner = await fs.readFile(new URL('../lib/planner.js', import.meta.url), 'utf-8');
    assert.match(planner, /formatPeopleLine\(/, 'the mind sees who is around');
    const bot = await fs.readFile(new URL('../bot.js', import.meta.url), 'utf-8');
    assert.match(bot, /initPeople\(\)/);
    assert.match(bot, /startPeopleWatcher\(bot\)/);
    assert.match(bot, /parseKiller\(/, 'player kills are attributed from the death broadcast');
    const reset = await fs.readFile(new URL('../scripts/reset-world.mjs', import.meta.url), 'utf-8');
    assert.match(reset, /'\.people\.json'/);
});
