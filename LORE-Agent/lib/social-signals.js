// The chat -> memory bridge: turn what players SAY into facts LORE can act on.
//
// Live incident this fixes: TeckRader offered his house with coordinates, LORE agreed
// in chat — and the agreement evaporated with the sentence. chat.js had no path to
// memory at all, so six conversations left behind a chat COUNT and not one word.
//
// Two disciplines keep this honest on a 3B:
//   1. TRIGGER-GATED — extraction is a second LLM call on a shared serial queue, so
//      small talk must never pay for it.
//   2. CONSTRAINED DECODING — the schema makes malformed records physically
//      impossible. A missed extraction degrades to plain conversation; nothing
//      corrupts.
//
// Everything here RECORDS. Nothing here decides: no code in this module may set a
// home, choose an action, or steer the body. That line is what keeps an offer a
// piece of evidence rather than an instruction.

import * as llm from './llm.js';
import { recordEvent, recordCommitment } from './people.js';
import { recordPlace } from './places.js';

const TRIGGERS = [
    /-?\d+[,\s]+-?\d+[,\s]+-?\d+/,                          // coordinates
    /\byou can (use|have|take|keep|live|stay)\b/i,           // offers
    /\b(take|have|gave|give|giving|here'?s|for you)\b/i,     // gifts
    /\b(house|home|base|shelter)\b/i,
    /\bsorry\b|\bapolog/i,                                   // apologies
    /\b(kill|hurt|destroy|grief)\b/i                         // threats
];

export function needsExtraction(message) {
    const text = String(message ?? '');
    return TRIGGERS.some(trigger => trigger.test(text));
}

// Coordinates are STRUCTURED DATA, and a 3B is the wrong tool for reading them.
// Live evidence: asked to extract them, it returned zeros for every message —
// "chest is at -91, 63. -29" became an offer at (0, 0, 0), so LORE accepted a house
// pointing at world origin and never had anywhere real to walk. A regex reads these
// perfectly; the model is left to judge INTENT, which is what it is actually good at.
//
// Separators are deliberately loose (comma, space, period — players type
// "-91, 63. -29"), and the Y is sanity-checked against the world's real height range
// so "500 900 400 of those" is not mistaken for a location.
const COORD_RE = /(-?\d{1,7})\s*[,.\s]\s*(-?\d{1,3})\s*[,.\s]\s*(-?\d{1,7})/;
// "my bad, I meant -98, 63, -29" — a correction, not a second place.
const CORRECTION_RE = /\b(my bad|i meant|meant to say|correction|sorry,? i|actually,? it)\b/i;
const WORLD_MIN_Y = -64;
const WORLD_MAX_Y = 320;

export function parseCoordinates(message) {
    const match = COORD_RE.exec(String(message ?? ''));
    if (!match) return null;
    const [x, y, z] = [match[1], match[2], match[3]].map(Number);
    if (![x, y, z].every(Number.isFinite)) return null;
    if (y < WORLD_MIN_Y || y > WORLD_MAX_Y) return null;
    return { x, y, z };
}

export const SOCIAL_SCHEMA = {
    type: 'object',
    properties: {
        intent: { type: 'string', enum: ['friendly', 'hostile', 'neutral'] },
        offer: {
            type: ['object', 'null'],
            properties: {
                what: { type: 'string' },
                x: { type: 'number' }, y: { type: 'number' }, z: { type: 'number' }
            },
            required: ['what', 'x', 'y', 'z']
        },
        apology: { type: 'boolean' }
    },
    required: ['intent', 'apology']
};

export async function extractSocialSignals(username, message, { chatFn = llm.chat } = {}) {
    try {
        const raw = await chatFn({
            system: 'You extract social facts from one Minecraft chat message. Reply ONLY with the JSON object.',
            user: `${username} said to you: "${String(message).slice(0, 200)}"\n\n`
                + 'Extract: intent (friendly/hostile/neutral), offer (a place or thing offered TO you, '
                + 'with coordinates if stated, else null), apology (true/false).',
            maxTokens: 120,
            format: SOCIAL_SCHEMA
        });
        const parsed = JSON.parse(raw);
        // Defence in depth: schema-constrained decoding should make this impossible,
        // but a proxy or a partial body can still deliver something off-contract.
        if (!['friendly', 'hostile', 'neutral'].includes(parsed?.intent)) return null;
        return parsed;
    } catch {
        // A lost extraction is a missed note, never a corrupted record.
        return null;
    }
}

// Deterministic application: signals become events and commitments through code
// alone, so nothing the model composed can rewrite what the record says happened.
export function applySignals(username, signals, day, { message = '' } = {}) {
    const notes = [];
    if (!signals) return notes;

    if (signals.intent === 'hostile') {
        recordEvent(username, 'hostile', day);
        notes.push('hostile intent noted');
    } else if (signals.intent === 'friendly') {
        recordEvent(username, 'helpful', day);
        notes.push('friendly intent noted');
    }
    if (signals.apology) {
        recordEvent(username, 'apology', day);
        notes.push('apology noted');
    }

    const offer = signals.offer;
    // Coordinates are the whole point of a commitment: adopt_home has to be able to
    // WALK there. The message text is the authority — the model's numbers are only a
    // fallback, and in practice it emits zeros. An offer nobody can locate stays
    // conversation; the friendliness above is still recorded either way.
    if (offer) {
        const fromText = parseCoordinates(message);
        const fromModel = [offer.x, offer.y, offer.z].every(Number.isFinite)
            && !(offer.x === 0 && offer.y === 0 && offer.z === 0)
            ? { x: Math.round(offer.x), y: Math.round(offer.y), z: Math.round(offer.z) }
            : null;
        const at = fromText ?? fromModel;
        if (at) {
            // "my bad, I meant..." rewrites the fact it corrects rather than adding a
            // rival to it — the corrected place is rarely near the wrong one, so
            // proximity alone would miss it.
            const correction = CORRECTION_RE.test(String(message)) || signals.apology === true;
            recordCommitment(username, { kind: 'home', ...at, what: offer.what, day, correction });
            recordPlace('player_home', at, day, `${username}: ${offer.what}`);
            notes.push(`offer recorded: ${offer.what} at (${at.x}, ${at.y}, ${at.z})`);
        } else {
            notes.push(`offer heard but not located: ${offer.what} — no coordinates given`);
        }
    }
    return notes;
}

// Gift attribution: an item entity that APPEARS beside a player is theirs; if the bot
// later collects it, that is a gift from them. Detected, never claimed — a player
// saying "take this" is corroboration, not evidence.
export const GIFT_TAG_TTL_MS = 30000;
export const GIFT_TAG_RADIUS = 3;

export function createGiftTagger({
    now = () => Date.now(), ttlMs = GIFT_TAG_TTL_MS, radius = GIFT_TAG_RADIUS
} = {}) {
    const tags = new Map(); // entityId -> { username, at }
    return {
        noteItemSpawn(itemEntity, players) {
            if (!itemEntity?.position || itemEntity.id == null) return;
            for (const player of players ?? []) {
                if (!player?.username || !player.position) continue;
                const distance = Math.hypot(
                    player.position.x - itemEntity.position.x,
                    player.position.y - itemEntity.position.y,
                    player.position.z - itemEntity.position.z
                );
                if (distance <= radius) {
                    tags.set(itemEntity.id, { username: player.username, at: now() });
                    return;
                }
            }
        },
        ownerOf(entityId) {
            const tag = tags.get(entityId);
            if (!tag) return null;
            // A stale attribution is worse than none: an item that drifted near a
            // player minutes ago is not a gift.
            if (now() - tag.at > ttlMs) { tags.delete(entityId); return null; }
            return tag.username;
        },
        prune() {
            for (const [id, tag] of tags) if (now() - tag.at > ttlMs) tags.delete(id);
        }
    };
}
