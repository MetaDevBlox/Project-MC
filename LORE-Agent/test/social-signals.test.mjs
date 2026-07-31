import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';

import {
    needsExtraction, extractSocialSignals, applySignals, createGiftTagger, SOCIAL_SCHEMA,
    parseCoordinates
} from '../lib/social-signals.js';
import { initPeople, getPerson, commitmentsOf } from '../lib/people.js';
import { initPlaces, knownPlaces } from '../lib/places.js';

// Scratch only — never the live memory/ directory.
async function freshDir() {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'lore-sig-'));
    await initPeople(dir);
    await initPlaces(dir);
    return dir;
}

test('small talk never triggers an extraction call — the LLM queue is shared', () => {
    for (const msg of ['hello!', 'nice weather', 'lol', 'brb']) {
        assert.equal(needsExtraction(msg), false, `"${msg}" is not extraction-worthy`);
    }
});

test('offers, coordinates, gifts, apologies and threats all trigger', () => {
    for (const msg of [
        'you can use my house at -98 63 -36',
        'take this pickaxe',
        'i am sorry about yesterday',
        'i will kill you',
        'my base is at 100, 64, -200'
    ]) {
        assert.equal(needsExtraction(msg), true, `"${msg}" must trigger`);
    }
});

test('extraction runs through constrained decoding, not free text', async () => {
    let sawSchema = false;
    const signals = await extractSocialSignals('TeckRader', 'you can use my house at -98 63 -36', {
        chatFn: async ({ format }) => {
            sawSchema = !!format;
            return JSON.stringify({
                intent: 'friendly',
                offer: { what: 'their house', x: -98, y: 63, z: -36 },
                apology: false
            });
        }
    });
    assert.ok(sawSchema, 'a 3B free-texts without a schema — constrained decoding is mandatory');
    assert.equal(signals.intent, 'friendly');
    assert.equal(signals.offer.x, -98);
});

test('a broken model reply yields null, never a throw into the chat handler', async () => {
    assert.equal(await extractSocialSignals('X', 'take this', {
        chatFn: async () => 'not json at all'
    }), null);
});

test('an out-of-enum intent is rejected rather than stored', async () => {
    assert.equal(await extractSocialSignals('X', 'take this', {
        chatFn: async () => JSON.stringify({ intent: 'suspicious', apology: false })
    }), null);
});

test('applying an offer records a commitment and puts it on the map', async () => {
    await freshDir();
    const notes = applySignals('TeckRader', {
        intent: 'friendly',
        offer: { what: 'their house', x: -98, y: 63, z: -36 },
        apology: false
    }, 13);
    assert.equal(commitmentsOf('TeckRader')[0].status, 'offered');
    assert.equal(commitmentsOf('TeckRader')[0].x, -98);
    assert.ok(knownPlaces().some(p => p.type === 'player_home'),
        'the offer must be findable on the map, not only in the relationship');
    assert.ok(notes.length > 0, 'applySignals reports what it recorded');
});

test('an offer without usable coordinates is not turned into a commitment', async () => {
    await freshDir();
    applySignals('Vague', {
        intent: 'friendly',
        offer: { what: 'somewhere nice', x: null, y: undefined, z: NaN },
        apology: false
    }, 3);
    assert.equal(commitmentsOf('Vague').length, 0,
        'a commitment adopt_home could act on must have real coordinates');
});

test('hostile intent and apologies land as trust events', async () => {
    await freshDir();
    applySignals('Griefer', { intent: 'hostile', offer: null, apology: false }, 2);
    applySignals('Griefer', { intent: 'neutral', offer: null, apology: true }, 3);
    assert.deepEqual(getPerson('Griefer').events.map(e => e.type), ['hostile', 'apology']);
});

test('null signals are a no-op, not a crash', async () => {
    await freshDir();
    assert.deepEqual(applySignals('Nobody', null, 1), []);
});

// Gifts are DETECTED, never claimed: an item entity that appears beside a player and
// ends up in the bot's inventory is a gift from them. Chat saying "take this" is
// corroboration, not a source of record.
test('the gift tagger attributes drops to the player they appeared beside', () => {
    const tagger = createGiftTagger({ now: () => 1000 });
    tagger.noteItemSpawn(
        { id: 42, position: { x: 10, y: 64, z: 10 } },
        [{ username: 'TeckRader', position: { x: 11, y: 64, z: 10 } }]
    );
    assert.equal(tagger.ownerOf(42), 'TeckRader');
});

test('drops far from every player are unowned — mining spoil is not a gift', () => {
    const tagger = createGiftTagger({ now: () => 1000 });
    tagger.noteItemSpawn(
        { id: 7, position: { x: 10, y: 64, z: 10 } },
        [{ username: 'TeckRader', position: { x: 50, y: 64, z: 50 } }]
    );
    assert.equal(tagger.ownerOf(7), null);
});

test('tags expire — a stale attribution is worse than none', () => {
    let now = 1000;
    const tagger = createGiftTagger({ now: () => now });
    tagger.noteItemSpawn(
        { id: 42, position: { x: 10, y: 64, z: 10 } },
        [{ username: 'TeckRader', position: { x: 11, y: 64, z: 10 } }]
    );
    now += 31000;
    assert.equal(tagger.ownerOf(42), null);
});

test('the schema pins the shape the extractor may return', () => {
    assert.equal(SOCIAL_SCHEMA.type, 'object');
    assert.ok(SOCIAL_SCHEMA.required.includes('intent'));
    assert.deepEqual(SOCIAL_SCHEMA.properties.intent.enum, ['friendly', 'hostile', 'neutral']);
});

// THE LIVE FAILURE that stopped LORE ever visiting the house. Asked to extract
// coordinates, the 3B returned zeros for every message:
//   "chest is at -91, 63. -29"      -> offer recorded at (0, 0, 0)
//   "I made 2 beds in my house"     -> offer recorded at (0, 0, 0)
// So the agent accepted an offer pointing at world origin and had nothing real to
// walk to. Coordinates are STRUCTURED DATA — a regex reads them perfectly and a 3B
// does not. The model is left to judge intent; the numbers are parsed in code.
test('coordinates are parsed from the message text, not invented by the model', () => {
    assert.deepEqual(parseCoordinates('chest is at -91, 63. -29'), { x: -91, y: 63, z: -29 });
    assert.deepEqual(parseCoordinates('you can use my house at -98 63 -36'), { x: -98, y: 63, z: -36 });
    assert.deepEqual(parseCoordinates('base at 100,64,-200'), { x: 100, y: 64, z: -200 });
    assert.deepEqual(parseCoordinates('go to -90, 63, -30 for cover'), { x: -90, y: 63, z: -30 });
});

test('a message with no coordinates yields none', () => {
    assert.equal(parseCoordinates('I made 2 beds in my house'), null);
    assert.equal(parseCoordinates('there are sheep here by me'), null);
    assert.equal(parseCoordinates(''), null);
});

test('a Y outside the world is not a coordinate triple', () => {
    assert.equal(parseCoordinates('I have 500 900 400 of those'), null,
        'a plausible triple needs a plausible height');
});

test('the parsed coordinates beat whatever the model claimed', async () => {
    await freshDir();
    applySignals('TeckRader', {
        intent: 'friendly',
        offer: { what: 'the chest', x: 0, y: 0, z: 0 },   // what the 3B actually returns
        apology: false
    }, 14, { message: 'chest is at -91, 63. -29' });
    const c = commitmentsOf('TeckRader')[0];
    assert.deepEqual([c.x, c.y, c.z], [-91, 63, -29],
        'the message said where it is — believe the message, not the model');
});

// (0,0,0) is what a confused model emits, and it is a real place LORE would walk to.
test('an origin-shaped offer with no coordinates in the text is refused', async () => {
    await freshDir();
    applySignals('TeckRader', {
        intent: 'friendly',
        offer: { what: 'my house', x: 0, y: 0, z: 0 },
        apology: false
    }, 14, { message: 'you can use my house' });
    assert.equal(commitmentsOf('TeckRader').length, 0,
        'an offer nobody can locate is conversation, not a commitment');
    assert.equal(getPerson('TeckRader').events.filter(e => e.type === 'helpful').length, 1,
        'the friendliness still counts — only the phantom location is dropped');
});

// LIVE: one house, FIVE commitments. Every time TeckRader mentioned it, a new one was
// filed — and when he corrected himself ("my bad, I meant -98, 63, -29") that became a
// SIXTH entry rather than fixing the fifth. LORE then quoted the coordinates he had
// just corrected. A person hears a correction and updates one fact.
test('re-mentioning the same place updates the offer instead of stacking another', async () => {
    await freshDir();
    applySignals('TeckRader', { intent: 'friendly', offer: { what: 'my house' }, apology: false },
        15, { message: 'my house is at -98 63 -29' });
    applySignals('TeckRader', { intent: 'friendly', offer: { what: 'my house with a chest' }, apology: false },
        16, { message: 'the chest in my house at -97 63 -30' });
    assert.equal(commitmentsOf('TeckRader').length, 1,
        'two mentions of one house are one commitment');
    assert.equal(commitmentsOf('TeckRader')[0].what, 'my house with a chest',
        'the newer description wins');
});

test('a correction replaces the coordinates it corrects', async () => {
    await freshDir();
    applySignals('TeckRader', { intent: 'friendly', offer: { what: 'my house' }, apology: false },
        16, { message: 'my house is ar -93, 68, -29' });
    applySignals('TeckRader', { intent: 'neutral', offer: { what: 'my house' }, apology: true },
        16, { message: 'my bad, I meant at -98, 63, -29' });
    const commitments = commitmentsOf('TeckRader');
    assert.equal(commitments.length, 1, 'a correction fixes the fact, it does not add one');
    assert.deepEqual([commitments[0].x, commitments[0].y, commitments[0].z], [-98, 63, -29],
        'the corrected coordinates are the ones LORE keeps');
});

test('a genuinely different location is still a separate offer', async () => {
    await freshDir();
    applySignals('TeckRader', { intent: 'friendly', offer: { what: 'my house' }, apology: false },
        15, { message: 'house at -98 63 -29' });
    applySignals('TeckRader', { intent: 'friendly', offer: { what: 'my mine' }, apology: false },
        15, { message: 'my mine is at 400 30 500' });
    assert.equal(commitmentsOf('TeckRader').length, 2, 'two real places are two commitments');
});

test('an already-adopted commitment is never silently overwritten', async () => {
    await freshDir();
    const { setCommitmentStatus } = await import('../lib/people.js');
    applySignals('TeckRader', { intent: 'friendly', offer: { what: 'my house' }, apology: false },
        15, { message: 'house at -98 63 -29' });
    setCommitmentStatus('TeckRader', 0, 'adopted');
    applySignals('TeckRader', { intent: 'friendly', offer: { what: 'my house' }, apology: false },
        16, { message: 'house at -97 63 -29' });
    assert.equal(commitmentsOf('TeckRader')[0].status, 'adopted',
        'a home it chose to adopt is not re-opened by small talk');
});
