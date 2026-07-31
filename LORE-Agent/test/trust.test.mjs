import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
    trustOf, trustLabel, isBetrayed, postBetrayalGoodwill,
    TRUST_WEIGHTS, BETRAYAL_DISCOUNT, FORGIVENESS_THRESHOLD
} from '../lib/trust.js';

// A person record as people.js stores it. Betrayal events carry counter snapshots
// (chatsAt/presenceAt) so "goodwill AFTER the betrayal" is computable from counters
// that otherwise have no timeline.
const fresh = (over = {}) => ({
    firstSeenDay: 1, lastSeenDay: 1, lastSeenAt: 0,
    presenceTicks: 0, chats: 0, kills: 0,
    events: [], commitments: [], gifts: [], ...over
});

test('a stranger scores zero and labels as a stranger', () => {
    assert.equal(trustOf(fresh()), 0);
    assert.equal(trustLabel(fresh()), 'a stranger');
    assert.equal(trustLabel(null), 'a stranger');
});

test('goodwill from a clean history walks straight up the meter', () => {
    const p = fresh({ chats: 6, events: [
        { day: 2, type: 'gift' }, { day: 2, type: 'gift' }, { day: 3, type: 'helpful' }
    ] });
    // 6*2 + 6 + 6 + 3 = 27
    assert.equal(trustOf(p), 27);
    assert.equal(trustLabel(p), 'a trusted friend');
});

test('a kill freezes the meter hard', () => {
    const p = fresh({ chats: 6, kills: 1, events: [
        { day: 2, type: 'kill', chatsAt: 6, presenceAt: 0 }
    ] });
    // 12 - 25 = -13
    assert.equal(trustOf(p), -13);
    assert.equal(trustLabel(p), 'someone I do not trust');
});

// THE ASYMMETRY THE FEATURE EXISTS FOR. The same +18 of goodwill that would lift a
// stranger to trusted-friend territory is worth only +6 to a betrayer still under
// the mark — trust must be re-EARNED, at a third of the rate.
test('post-betrayal goodwill earns at one-third weight while the mark stands', () => {
    const clean = fresh({ events: [
        { day: 3, type: 'gift' }, { day: 3, type: 'gift' }, { day: 3, type: 'gift' }
    ] });
    assert.equal(trustOf(clean), 18, 'three gifts from a stranger: full value');

    const betrayer = fresh({ kills: 1, events: [
        { day: 2, type: 'kill', chatsAt: 0, presenceAt: 0 },
        { day: 3, type: 'gift' }, { day: 3, type: 'gift' }
    ] });
    // -25 + (6+6)=12 full-value goodwill < 15 threshold -> still betrayed -> 12/3 = 4
    assert.equal(isBetrayed(betrayer), true);
    assert.equal(trustOf(betrayer), -21);
});

test('enough post-betrayal goodwill clears the mark and restores full earning', () => {
    const p = fresh({ kills: 1, events: [
        { day: 2, type: 'kill', chatsAt: 0, presenceAt: 0 },
        { day: 3, type: 'gift' }, { day: 3, type: 'gift' }, { day: 4, type: 'helpful' }
    ] });
    // post-betrayal full-value: 6+6+3 = 15 >= threshold -> mark cleared -> full value
    assert.equal(postBetrayalGoodwill(p), 15);
    assert.equal(isBetrayed(p), false);
    assert.equal(trustOf(p), -25 + 15);
});

test('an apology counts once per betrayal, and only after it', () => {
    const p = fresh({ kills: 1, events: [
        { day: 1, type: 'apology' },                              // before: worth nothing
        { day: 2, type: 'kill', chatsAt: 0, presenceAt: 0 },
        { day: 3, type: 'apology' }, { day: 3, type: 'apology' }  // after: worth +3 ONCE
    ] });
    assert.equal(postBetrayalGoodwill(p), 3, 'two post-betrayal apologies are worth one');
    // And the total score must agree: the pre-betrayal apology contributes NOTHING
    // anywhere — not to goodwill, and not to the pre-betrayal positives either.
    assert.equal(trustOf(p), -25 + 3 * (1 / 3),
        'a pre-betrayal apology must not leak into the pre-branch of trustOf');
});

test('chats and presence AFTER the betrayal are discounted too', () => {
    // The snapshot is the whole point: counters have no timeline without it.
    const p = fresh({ chats: 10, kills: 1, events: [
        { day: 2, type: 'kill', chatsAt: 4, presenceAt: 0 }
    ] });
    // pre: 4*2=8 full. post: 6*2=12 < 15 -> betrayed -> 12/3=4. kills: -25.
    assert.equal(trustOf(p), 8 + 4 - 25);
});

test('a second betrayal resets the goodwill clock', () => {
    const p = fresh({ kills: 2, events: [
        { day: 2, type: 'kill', chatsAt: 0, presenceAt: 0 },
        { day: 3, type: 'gift' }, { day: 3, type: 'gift' }, { day: 3, type: 'helpful' }, // cleared once
        { day: 5, type: 'kill', chatsAt: 0, presenceAt: 0 },
        { day: 6, type: 'gift' }
    ] });
    // Only goodwill after the LAST betrayal counts toward forgiveness: 6 < 15.
    assert.equal(isBetrayed(p), true);
});

test('hostile chat and suspected attacks subtract at their exact weights', () => {
    const p = fresh({ events: [
        { day: 1, type: 'hostile' },
        { day: 1, type: 'suspected_attack', chatsAt: 0, presenceAt: 0 }
    ] });
    assert.equal(trustOf(p), TRUST_WEIGHTS.hostile + TRUST_WEIGHTS.suspectedAttack);
});

test('the score clamps at the same rails the old sentiment used', () => {
    assert.equal(trustOf(fresh({ kills: 10, events: [] })), -50);
    assert.equal(trustOf(fresh({ chats: 100, events: [] })), 50);
});

test('the constants are the spec values, pinned as literals', () => {
    assert.equal(BETRAYAL_DISCOUNT, 1 / 3);
    assert.equal(FORGIVENESS_THRESHOLD, 15);
    assert.deepEqual(TRUST_WEIGHTS, {
        chat: 2, presencePer30: 1, gift: 6, helpful: 3,
        apology: 3, hostile: -4, suspectedAttack: -8, kill: -25
    });
});
