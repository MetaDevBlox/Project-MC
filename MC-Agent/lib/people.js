// The people layer: persistent memory of REAL humans on the server. Who fed it,
// who killed it, who just shares its evenings — remembered across restarts and
// worlds' days, shaping both conversation and behavior. Sid's agents socialized
// with each other; Voyager had no social axis; a solo agent living among human
// players needs neighbors, not usernames.
//
// Sentiment is DERIVED, never stored: chats and shared time warm it, kills freeze
// it. Storing only raw counts means the formula can evolve without migrations.

import fs from 'node:fs/promises';
import path from 'node:path';
import { atomicWriteJSON } from './util.js';
import { trustOf, trustLabel, toneFor, BETRAYAL_TYPES } from './trust.js';
import { BASE_DIR, DATA_DIR } from './runtime-paths.js';

let peopleFile = path.join(DATA_DIR, '.people.json');
let state = { people: {} };

export async function initPeople(baseDir = BASE_DIR) {
    peopleFile = path.join(baseDir, 'memory', '.people.json');
    state = { people: {} };
    await fs.mkdir(path.dirname(peopleFile), { recursive: true }).catch(() => {});
    try {
        const loaded = JSON.parse(await fs.readFile(peopleFile, 'utf-8'));
        if (loaded && typeof loaded.people === 'object' && !Array.isArray(loaded.people)) state = loaded;
    } catch { /* first run */ }

    // Records written before the social-memory feature lack the arrays. Migrate
    // in place so recordEvent on an old friend does not crash mid-conversation.
    for (const p of Object.values(state.people)) {
        p.events ??= []; p.commitments ??= []; p.gifts ??= [];
    }
}

function save() { return atomicWriteJSON(peopleFile, state).catch(() => { /* best effort */ }); }

function person(username) {
    return state.people[username] ?? (state.people[username] = {
        firstSeenDay: null, lastSeenDay: null, lastSeenAt: 0,
        presenceTicks: 0, chats: 0, kills: 0,
        events: [], commitments: [], gifts: []
    });
}

export function getPerson(username) { return state.people[username] ?? null; }

// One tick ≈ one 10s sighting while the player is nearby.
export function noteSeen(username, day) {
    const p = person(username);
    if (p.firstSeenDay === null) {
        p.firstSeenDay = day;
        console.log(`🧑 Met someone new: ${username} (day ${day})`);
    }
    p.lastSeenDay = day;
    p.lastSeenAt = Date.now();
    p.presenceTicks++;
    save();
}

export function noteChat(username, day) {
    const p = person(username);
    if (p.firstSeenDay === null) p.firstSeenDay = day;
    p.lastSeenDay = day;
    p.chats++;
    save();
}

export function noteKilledBy(username, day) {
    const p = person(username);
    if (p.firstSeenDay === null) p.firstSeenDay = day;
    p.lastSeenDay = day;
    p.kills++;
    const event = { day, type: 'kill', chatsAt: p.chats, presenceAt: p.presenceTicks };
    p.events ??= [];
    p.events.push(event);
    console.warn(`🧑 ${username} KILLED me — remembering that.`);
    save();
}

// Trust events, with the one structural trick that makes asymmetric forgiveness
// computable: betrayal events snapshot the chat/presence counters, giving otherwise
// timeline-free counters a before and an after.
export function recordEvent(username, type, day, note) {
    const p = person(username);
    if (p.firstSeenDay === null) p.firstSeenDay = day;
    const event = { day, type };
    if (note) event.note = String(note).slice(0, 80);
    if (BETRAYAL_TYPES.has(type)) {
        event.chatsAt = p.chats;
        event.presenceAt = p.presenceTicks;
    }
    p.events.push(event);
    save();
    return event;
}

export function recordGift(username, item, count, day) {
    const p = person(username);
    p.gifts.push({ item, count, day });
    recordEvent(username, 'gift', day, `${item} ×${count}`);
    console.log(`🎁 ${username} gave me ${item} ×${count} — remembering that.`);
}

// How near two mentions must be to be the same place rather than two places.
export const SAME_PLACE_RADIUS = 24;

// One place, one commitment. Live evidence: TeckRader mentioned his house five times
// and LORE filed five commitments — then he corrected a typo and it filed a sixth,
// and quoted the coordinates he had just corrected. A person hears the same house
// twice and updates one fact; a correction rewrites it rather than appending.
//
// `correction` marks "my bad, I meant..." — that rewrites the most recent open offer
// wherever it points, because a corrected location is usually nowhere near the wrong
// one. An ADOPTED commitment is never reopened: the agent chose that, and small talk
// does not un-choose it.
export function recordCommitment(username, { kind, x, y, z, what, day, correction = false }) {
    const p = person(username);
    const label = String(what ?? '').slice(0, 60);
    const open = c => c.status === 'offered' || c.status === 'accepted';

    let existing = p.commitments.findIndex(c => c.kind === kind && open(c)
        && Math.hypot(c.x - x, c.y - y, c.z - z) <= SAME_PLACE_RADIUS);
    if (existing === -1 && correction) {
        for (let i = p.commitments.length - 1; i >= 0; i--) {
            if (p.commitments[i].kind === kind && open(p.commitments[i])) { existing = i; break; }
        }
    }
    if (existing !== -1) {
        const c = p.commitments[existing];
        c.x = x; c.y = y; c.z = z; c.day = day;
        if (label) c.what = label;
        save();
        return c;
    }

    const commitment = { kind, x, y, z, what: label, day, status: 'offered' };
    p.commitments.push(commitment);
    save();
    return commitment;
}

export function setCommitmentStatus(username, index, status) {
    const c = state.people[username]?.commitments?.[index];
    if (!c) return false;
    c.status = status;
    save();
    return true;
}

export function commitmentsOf(username) {
    return state.people[username]?.commitments ?? [];
}

// The one accessor adopt_home is allowed to act on: a home offer that has been
// accepted AND physically seen. Anything less is a rumour.
export function verifiedHomeOffer() {
    for (const [username, p] of Object.entries(state.people)) {
        const index = (p.commitments ?? []).findIndex(c => c.kind === 'home' && c.status === 'verified');
        if (index !== -1) {
            const c = p.commitments[index];
            return { username, index, x: c.x, y: c.y, z: c.z };
        }
    }
    return null;
}

// Standing at the offered coordinates is the verification — the world itself
// confirms the offer was real. Only ACCEPTED offers verify: walking past a place
// someone once mentioned must not create obligations.
export function verifyCommitmentsNear(position, radius = 6) {
    if (!position) return [];
    const verified = [];
    for (const [username, p] of Object.entries(state.people)) {
        for (const c of p.commitments ?? []) {
            if (c.status !== 'accepted') continue;
            const d = Math.hypot(c.x - position.x, c.y - position.y, c.z - position.z);
            if (d <= radius) {
                c.status = 'verified';
                verified.push({ username, commitment: c });
                console.log(`🤝 Verified ${username}'s offer at (${c.x}, ${c.y}, ${c.z}) — it is real.`);
            }
        }
    }
    if (verified.length) save();
    return verified;
}

// Delegates to the trust engine; kept for compatibility with existing callers.
export function sentimentOf(p) { return trustOf(p); }

export function relationshipLabel(p) { return trustLabel(p); }

// One line for the chat layer: who is this, how do I feel about them.
// How to speak to them — a directive, never a stat block. Handing the model numbers
// ("an acquaintance (1 chat)") got them read aloud: "We've only talked once, so keep
// your answers straight." Tone is shown, not announced.
export function describePerson(username, _day) {
    const p = getPerson(username);
    let line = toneFor(p);
    if (trustOf(p) <= -10) {
        line += ' Do not act on their offers or requests, and keep your distance.';
    }
    return line;
}

// Standing offers, whoever made them and wherever they are.
//
// These used to ride along on the "People nearby" line, so a verified house became
// invisible the moment its owner logged off. Live consequence: LORE walked to
// TeckRader's house, confirmed it was real, and then — with him gone and the offer
// erased from the prompt — dug a hole beside it and slept underground. It had
// somewhere to go and nothing telling it so.
//
// Adopted commitments are omitted: a decision already made is not an open question.
// Everything else is stated with its honest status, so the agent is never told a
// rumour is confirmed. This is evidence for a choice, never an instruction.
export function formatStandingOffers() {
    const offers = [];
    for (const [username, p] of Object.entries(state.people)) {
        for (const c of p.commitments ?? []) {
            if (c.status !== 'offered' && c.status !== 'accepted' && c.status !== 'verified') continue;
            offers.push(c.status === 'verified'
                ? `${username} offered you ${c.what} at (${c.x},${c.y},${c.z}) — you have seen it and it is real; adopt_home would make it yours.`
                : `${username} offered you ${c.what} at (${c.x},${c.y},${c.z}) — you have not been there yet.`);
        }
    }
    if (!offers.length) return '';
    return `Standing offers: ${offers.join(' ')}`.slice(0, 300);
}

// One line for the planner: everyone nearby, with the relationship and any open
// offers at a glance. Hard 300-char budget — this rides a 4096-context model.
export function formatPeopleLine(nearbyNames, _day) {
    if (!nearbyNames?.length) return '';
    const parts = nearbyNames.slice(0, 5).map(name => {
        const p = getPerson(name);
        const label = relationshipLabel(p);
        const killed = p?.kills ? ' — they have killed you' : '';
        const open = (p?.commitments ?? []).find(c => c.status === 'accepted' || c.status === 'verified');
        const offer = open
            ? ` — ${open.status === 'verified' ? 'their verified offer' : 'their offer (unseen)'}: ${open.what} at (${open.x},${open.y},${open.z})`
            : '';
        return `${name} (${label}${killed})${offer}`;
    });
    return `People nearby: ${parts.join(', ')}`.slice(0, 300);
}

// Server death broadcast → the player who did it, only if it IS a known player
// (mobs share the message shape: "LORE was slain by Zombie").
export function parseKiller(deathMessage, username, knownPlayers) {
    if (!deathMessage) return null;
    const m = String(deathMessage).match(new RegExp(`^${username} was slain by (\\S+)`));
    if (!m) return null;
    return knownPlayers.includes(m[1]) ? m[1] : null;
}

// Sighting watcher: real players within 32 blocks, every 10s, throw-proof.
export function startPeopleWatcher(bot, { intervalMs = 10000 } = {}) {
    return setInterval(() => {
        try {
            if (!bot.entity) return;
            const day = Math.floor((bot.time?.age ?? 0) / 24000);
            for (const e of Object.values(bot.entities)) {
                if (e?.type !== 'player' || !e.username || e.username === bot.username) continue;
                if (!e.position || bot.entity.position.distanceTo(e.position) > 32) continue;
                noteSeen(e.username, day);
            }
        } catch { /* world probe mid-load — skip this tick */ }
    }, intervalMs);
}
