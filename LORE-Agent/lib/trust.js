// Trust: derived from history, never stored — extending people.js's founding rule
// to a full friendship meter. Storing only raw events means the formula can evolve
// without migrations, and the record can always answer "WHY do you distrust them".
//
// The asymmetry is the point. Goodwill from a clean history counts at full value;
// after a betrayal (a kill, or a suspected attack), further goodwill earns at a
// third of its weight until enough of it accumulates to clear the mark. A stranger
// walks straight up the meter; a betrayer crawls — exactly like a person.
//
// Import-free on purpose: pure math over a plain person record.

export const TRUST_WEIGHTS = Object.freeze({
    chat: 2,
    presencePer30: 1,
    gift: 6,
    helpful: 3,
    apology: 3,        // once per betrayal, post-betrayal only: it opens the door,
                       // it does not walk through it
    hostile: -4,
    suspectedAttack: -8,
    kill: -25
});

export const BETRAYAL_TYPES = new Set(['kill', 'suspected_attack']);
export const BETRAYAL_DISCOUNT = 1 / 3;
export const FORGIVENESS_THRESHOLD = 15;

export function lastBetrayalIndex(events = []) {
    for (let i = events.length - 1; i >= 0; i--) {
        if (BETRAYAL_TYPES.has(events[i].type)) return i;
    }
    return -1;
}

// Positive value of a slice of events. Apologies are capped at one — the CALLER
// decides which slice (post-betrayal) they may count in at all.
function positiveEventValue(events, { allowApology = false } = {}) {
    let total = 0;
    let apologyUsed = false;
    for (const e of events) {
        if (e.type === 'gift') total += TRUST_WEIGHTS.gift;
        else if (e.type === 'helpful') total += TRUST_WEIGHTS.helpful;
        else if (e.type === 'apology' && allowApology && !apologyUsed) {
            total += TRUST_WEIGHTS.apology;
            apologyUsed = true;
        }
    }
    return total;
}

// Full-value goodwill accumulated since the LAST betrayal — the forgiveness meter.
export function postBetrayalGoodwill(person) {
    const events = person?.events ?? [];
    const idx = lastBetrayalIndex(events);
    if (idx === -1) return 0;
    const snap = events[idx];
    const chatsSince = Math.max(0, (person.chats ?? 0) - (snap.chatsAt ?? 0));
    const presenceSince = Math.max(0, (person.presenceTicks ?? 0) - (snap.presenceAt ?? 0));
    return chatsSince * TRUST_WEIGHTS.chat
        + Math.floor(presenceSince / 30) * TRUST_WEIGHTS.presencePer30
        + positiveEventValue(events.slice(idx + 1), { allowApology: true });
}

export function isBetrayed(person) {
    const events = person?.events ?? [];
    if (lastBetrayalIndex(events) === -1) return false;
    return postBetrayalGoodwill(person) < FORGIVENESS_THRESHOLD;
}

export function trustOf(person) {
    if (!person) return 0;
    const events = person.events ?? [];
    const idx = lastBetrayalIndex(events);

    const negatives = (person.kills ?? 0) * TRUST_WEIGHTS.kill
        + events.filter(e => e.type === 'suspected_attack').length * TRUST_WEIGHTS.suspectedAttack
        + events.filter(e => e.type === 'hostile').length * TRUST_WEIGHTS.hostile;

    let positives;
    if (idx === -1) {
        positives = (person.chats ?? 0) * TRUST_WEIGHTS.chat
            + Math.floor((person.presenceTicks ?? 0) / 30) * TRUST_WEIGHTS.presencePer30
            + positiveEventValue(events);
    } else {
        const snap = events[idx];
        const pre = (snap.chatsAt ?? 0) * TRUST_WEIGHTS.chat
            + Math.floor((snap.presenceAt ?? 0) / 30) * TRUST_WEIGHTS.presencePer30
            + positiveEventValue(events.slice(0, idx));
        const post = postBetrayalGoodwill(person);
        positives = pre + (post >= FORGIVENESS_THRESHOLD ? post : post * BETRAYAL_DISCOUNT);
    }

    return Math.max(-50, Math.min(50, positives + negatives));
}

// How to SPEAK to someone — never what to say about them.
//
// The live failure this exists to prevent: the chat prompt was handed the raw record
// ("Trust: 2 — an acquaintance", "Chats: 1") and told to let it "colour your tone".
// A 3B recites what it is given, so LORE answered a player who was offering it a
// house with "We've only talked once, so keep your answers straight, please." It
// interrogated a friend because it was reading its own stat block aloud.
//
// So: bands map to a DIRECTIVE about manner, containing no number, no label, and
// nothing quotable. Warmth shows in how it talks, not in a status report about the
// relationship.
export function toneFor(person) {
    const events = person?.events ?? [];
    const met = (person?.chats ?? 0) > 0 || (person?.presenceTicks ?? 0) >= 3
        || (person?.kills ?? 0) > 0 || events.length > 0;
    if (!met) {
        return 'You have not met them before. Be open and curious — say hello like a person who is glad of company.';
    }
    if (isBetrayed(person)) {
        return 'They have hurt you before and have not made up for it. Keep it short and guarded, '
            + 'and do not do them favours — but do not lecture them about it either.';
    }
    const score = trustOf(person);
    if (score >= 15) {
        return 'You know them well and you are glad to see them. Talk like an old friend — warm, easy, no formality.';
    }
    if (score >= 4) {
        return 'You like them. Be warm and relaxed, the way you would with someone who has been decent to you.';
    }
    if (score <= -10) {
        return 'Something about them puts you off. Be civil but brief, and be careful what you agree to.';
    }
    return 'You have met a few times and they seem fine. Be friendly and easy — you have no reason for suspicion.';
}

// The five labels the persona already speaks — same strings, same thresholds.
export function trustLabel(person) {
    if (!person || ((person.chats ?? 0) === 0 && (person.presenceTicks ?? 0) < 3
        && !(person.kills ?? 0) && !(person.events?.length))) return 'a stranger';
    const s = trustOf(person);
    if (s <= -10) return 'someone I do not trust';
    if (s >= 15) return 'a trusted friend';
    if (s >= 4) return 'a friendly face';
    return 'an acquaintance';
}
