import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';

import {
    initPeople, getPerson, noteChat, noteKilledBy,
    recordEvent, recordGift, recordCommitment, setCommitmentStatus,
    commitmentsOf, verifiedHomeOffer, verifyCommitmentsNear, formatStandingOffers,
    describePerson, formatPeopleLine
} from '../lib/people.js';

async function freshDir() {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'lore-people-'));
    await initPeople(dir);
    return dir;
}

test('a betrayal event snapshots the counters, giving goodwill a timeline', async () => {
    await freshDir();
    noteChat('Griefer', 1); noteChat('Griefer', 1);
    noteKilledBy('Griefer', 2);
    const p = getPerson('Griefer');
    const kill = p.events.find(e => e.type === 'kill');
    assert.ok(kill, 'noteKilledBy must record a kill event, not only bump the counter');
    assert.equal(kill.chatsAt, 2, 'the snapshot is what makes post-betrayal goodwill computable');
    assert.equal(kill.presenceAt, 0,
        'BOTH counters snapshot — a missing presenceAt silently over-credits post-betrayal goodwill');
});

test('gifts are stored and counted as trust events', async () => {
    await freshDir();
    recordGift('TeckRader', 'stone_pickaxe', 1, 13);
    const p = getPerson('TeckRader');
    assert.deepEqual(p.gifts[0], { item: 'stone_pickaxe', count: 1, day: 13 });
    assert.equal(p.events.filter(e => e.type === 'gift').length, 1);
});

test('commitments move offered -> accepted -> verified, never backwards silently', async () => {
    await freshDir();
    recordCommitment('TeckRader', { kind: 'home', x: -98, y: 63, z: -36, what: 'their house', day: 13 });
    assert.equal(commitmentsOf('TeckRader')[0].status, 'offered');
    setCommitmentStatus('TeckRader', 0, 'accepted');
    assert.equal(commitmentsOf('TeckRader')[0].status, 'accepted');
    assert.equal(verifiedHomeOffer(), null, 'an unverified offer must never surface as adoptable');
});

test('arrival within the radius verifies an accepted commitment', async () => {
    await freshDir();
    recordCommitment('TeckRader', { kind: 'home', x: -98, y: 63, z: -36, what: 'their house', day: 13 });
    setCommitmentStatus('TeckRader', 0, 'accepted');
    const before = verifyCommitmentsNear({ x: 0, y: 64, z: 0 });
    assert.equal(before.length, 0, 'far away proves nothing');
    const near = verifyCommitmentsNear({ x: -96, y: 63, z: -34 });
    assert.equal(near.length, 1, 'standing at the offer IS the verification');
    const offer = verifiedHomeOffer();
    assert.equal(offer.username, 'TeckRader');
    assert.equal(offer.x, -98);
});

test('an offered-but-never-accepted commitment does not verify by proximity', async () => {
    await freshDir();
    recordCommitment('Rando', { kind: 'home', x: 0, y: 64, z: 0, what: 'a hole', day: 1 });
    assert.equal(verifyCommitmentsNear({ x: 0, y: 64, z: 0 }).length, 0,
        'walking past an ignored offer must not create obligations');
});

test('the untrusted band injects a keep-distance instruction into chat', async () => {
    await freshDir();
    noteKilledBy('Griefer', 1);
    const line = describePerson('Griefer', 2);
    // The instruction is about MANNER. Naming the kill here got it read aloud in game
    // chat; the wariness has to show in how LORE speaks, not in an accusation.
    assert.doesNotMatch(line, /KILLED you/, 'not an accusation the model can recite');
    assert.match(line, /distance|do not act|guard|wary|careful/i,
        'the chat brain must still be told how to treat someone it does not trust');
});

test('the planner people line carries open commitments and stays under budget', async () => {
    await freshDir();
    noteChat('TeckRader', 13);
    recordCommitment('TeckRader', { kind: 'home', x: -98, y: 63, z: -36, what: 'their house', day: 13 });
    setCommitmentStatus('TeckRader', 0, 'accepted');
    const line = formatPeopleLine(['TeckRader'], 13);
    assert.match(line, /-98/, 'the offer must reach the planner');
    assert.ok(line.length <= 300, `people line budget: ${line.length} chars`);
});

test('legacy records without event arrays load without crashing', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'lore-people-'));
    await fs.mkdir(path.join(dir, 'memory'), { recursive: true });
    await fs.writeFile(path.join(dir, 'memory', '.people.json'), JSON.stringify({
        people: { Old: { firstSeenDay: 1, lastSeenDay: 1, lastSeenAt: 0, presenceTicks: 5, chats: 3, kills: 0 } }
    }));
    await initPeople(dir);
    recordEvent('Old', 'helpful', 2);
    assert.equal(getPerson('Old').events.length, 1, 'migration must add the arrays in place');
});

// LIVE: LORE walked to TeckRader's house, verified it was real — and then dug a hole
// beside it and slept underground. The offer was only ever rendered as part of the
// "People nearby" line, so the moment TeckRader logged off the verified house
// vanished from the prompt entirely. The agent had somewhere to go and nothing
// telling it so. A house does not stop existing when its owner walks away.
test('a standing offer is visible even when the player who made it is gone', async () => {
    await freshDir();
    recordCommitment('TeckRader', { kind: 'home', x: -90, y: 63, z: -30, what: 'their house', day: 15 });
    setCommitmentStatus('TeckRader', 0, 'accepted');
    setCommitmentStatus('TeckRader', 0, 'verified');
    const line = formatStandingOffers();           // note: NOT given a nearby-player list
    assert.match(line, /-90/, 'the coordinates must reach the planner');
    assert.match(line, /TeckRader/);
    assert.match(line, /seen it|real|verified/i, 'and the fact that it is confirmed');
});

test('an unseen offer is offered honestly, as unverified', async () => {
    await freshDir();
    recordCommitment('TeckRader', { kind: 'home', x: -90, y: 63, z: -30, what: 'their house', day: 15 });
    setCommitmentStatus('TeckRader', 0, 'accepted');
    const line = formatStandingOffers();
    assert.match(line, /not been|unseen|have not/i,
        'it must not be told a rumour is confirmed');
});

test('an adopted home is not still advertised as an offer to consider', async () => {
    await freshDir();
    recordCommitment('TeckRader', { kind: 'home', x: -90, y: 63, z: -30, what: 'their house', day: 15 });
    setCommitmentStatus('TeckRader', 0, 'adopted');
    assert.equal(formatStandingOffers(), '', 'a decision already made is not an open question');
});

test('no offers means no line at all', async () => {
    await freshDir();
    assert.equal(formatStandingOffers(), '');
});

test('the standing-offers line stays inside its prompt budget', async () => {
    await freshDir();
    for (let i = 0; i < 8; i++) {
        recordCommitment(`Player${i}`, {
            kind: 'home', x: -900 - i, y: 63, z: -300 - i,
            what: 'a very generously described dwelling with many rooms', day: 15
        });
        setCommitmentStatus(`Player${i}`, 0, 'verified');
    }
    assert.ok(formatStandingOffers().length <= 300, 'this rides a 4096-context model');
});
