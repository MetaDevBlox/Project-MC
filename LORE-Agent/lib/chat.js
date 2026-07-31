// Companionship layer: real-time, persona-driven conversation with players.

import * as llm from './llm.js';
import { compileMemory } from './memory.js';
import { buildPersona } from './persona.js';
import { createTTLCache } from './util.js';
import { pushMonologue } from './status.js';
import { describePerson, noteChat, commitmentsOf, setCommitmentStatus } from './people.js';
import { appendConversation, loadConversationContext, rebuildHeader } from './player-memory.js';
import { needsExtraction, extractSocialSignals, applySignals } from './social-signals.js';
import { formatInheritedKnowledge } from './inherited-knowledge.js';

const HISTORY_LIMIT = 10;

// Rebuilding the persona per message meant a readdir plus up to six file reads AND
// a different system prompt every turn — which evicts Ollama's KV cache. Because
// chat and the planner alternate on one serial queue with different prompts, they
// were continuously evicting each other's cache. planner.js caches its prompt for
// exactly this reason (see MEMORY_REFRESH_CYCLES); chat now does the same.
const PERSONA_TTL_MS = 120000;

// The `replying` flag prevents overlap but imposes no rate limit: a player could
// start a fresh inference the instant the previous one finished, permanently
// occupying roughly half the shared serial LLM queue and halving the think rate.
export const REPLY_COOLDOWN_MS = 4000;

// Untrusted player text goes straight into the prompt. Vanilla caps chat at 256
// chars, but a modified client is not bound by that and history holds 10 lines.
export const MAX_MSG_CHARS = 200;
const MAX_NAME_CHARS = 16; // Minecraft's own username limit

export function formatChatLine(username, message) {
    const who = String(username).slice(0, MAX_NAME_CHARS);
    const what = String(message).replace(/\s+/g, ' ').slice(0, MAX_MSG_CHARS);
    return `${who}: ${what}`;
}

// A 3B copies what it can see, and its own past replies are right there in the
// context. Live result: asked how it was, then told about a house, it welded a fresh
// sentence onto a canned one from the previous day —
//   "I'm doing all right, thanks. I saw the sheep from here AND I'LL TAKE WHAT I NEED
//    AND KEEP THE CONVERSATION CLEAR."
// Instructing it not to repeat itself did not hold, so the recycled tail is cut.
// Sentence-granular: a shared opener like "Thanks for that" is normal speech, a whole
// borrowed clause is not.
export const RECYCLED_MIN_CHARS = 25;

export function dropRecycledText(reply, pastReplies = []) {
    const text = String(reply ?? '');
    if (!text || !pastReplies.length) return text;
    const seen = pastReplies.join(' ').toLowerCase();
    const lower = text.toLowerCase();

    // Longest run of this reply that already appeared in an earlier one. Sentence
    // matching missed the real case, because the borrowed clause was welded into the
    // MIDDLE of a new sentence ("...from here AND I'LL TAKE WHAT I NEED...").
    let bestStart = -1, bestLength = 0;
    for (let start = 0; start < lower.length; start++) {
        let length = bestLength;
        while (start + length < lower.length
            && seen.includes(lower.slice(start, start + length + 1))) length++;
        if (length > bestLength) { bestLength = length; bestStart = start; }
    }
    if (bestLength < RECYCLED_MIN_CHARS) return text;

    const trimmed = (text.slice(0, bestStart) + text.slice(bestStart + bestLength))
        // Tidy the seam the excision leaves behind.
        .replace(/\s+/g, ' ')
        .replace(/\s+(and|but|so|then)\s*([.!?]|$)/i, '$2')
        .replace(/\s+([.,!?])/g, '$1')
        .replace(/[,;]\s*$/, '')
        .trim();
    const salvaged = /[a-z]/i.test(trimmed) ? trimmed : '';
    if (!salvaged) return text;   // never answer with silence — a repeat beats nothing
    return /[.!?]$/.test(salvaged) ? salvaged : `${salvaged}.`;
}

export function canReply({ replying, now, lastReplyAt }) {
    if (replying) return false;
    return now - lastReplyAt >= REPLY_COOLDOWN_MS;
}

const personaCache = createTTLCache(PERSONA_TTL_MS, async () =>
    buildPersona({
        ...await compileMemory({ maxTragedies: 3, maxBreakthroughs: 3 }),
        inheritedKnowledge: formatInheritedKnowledge('players conversation survival social world', { limit: 3 })
    }));

// Resettable hook: initChat() below rebinds this to clear the live history array it
// closes over, so a stagnation flush can wipe conversational context from outside.
let _resetHistory = () => {};
export function flushChatHistory() {
    _resetHistory();
    // A stagnation flush means the vault's framing is stale too — drop the cached
    // persona so the next reply is rebuilt from current memory.
    personaCache.invalidate();
}

export function initChat(bot) {
    const history = [];
    let replying = false;
    let lastReplyAt = 0;
    _resetHistory = () => { history.length = 0; };

    bot.on('chat', async (username, message) => {
        if (username === bot.username) return;
        history.push(formatChatLine(username, message));
        while (history.length > HISTORY_LIMIT) history.shift();
        // Every conversation deepens the relationship — even rate-limited ones.
        const who = String(username).slice(0, MAX_NAME_CHARS);
        const day = Math.floor((bot.time?.age ?? 0) / 24000);
        noteChat(who, day);
        // Every line lands in the relationship file, including the ones the cooldown
        // declines to answer. What a player SAID is worth remembering whether or not
        // LORE had the budget to reply.
        appendConversation(who, who, message, day).catch(() => {});

        // History still accumulates while gated, so context is never lost —
        // only the inference is rate-limited.
        if (!canReply({ replying, now: Date.now(), lastReplyAt })) return;
        replying = true;
        try {
            const systemPrompt = await personaCache.get();
            const pos = bot.entity?.position;
            const statusLine = pos
                ? `You are at X:${Math.round(pos.x)} Y:${Math.round(pos.y)} Z:${Math.round(pos.z)}, health ${bot.health}/20, food ${bot.food}/20.`
                : 'You are respawning.';

            // What this relationship actually contains: trust, gifts, commitments, and
            // the tail of every previous conversation. This is what lets LORE pick up
            // where it left off instead of meeting the same person forever.
            // Facts about the WORLD (what they gave, what they offered, what was
            // said) — never facts about the trust ledger. See loadConversationContext.
            const playerContext = await loadConversationContext(who).catch(() => '');

            const reply = await llm.chat({
                system: systemPrompt,
                user: `${statusLine}\n\nHOW TO SPEAK TO ${who}: ${describePerson(who, day)}`
                    + `${playerContext ? `\n\nWhat you remember about ${who}:\n${playerContext}` : ''}`
                    + `\n\nRecent game chat:\n${history.join('\n')}`
                    + `\n\n${who} just spoke to you. Reply as LORE in ONE short, natural chat message`
                    + ' (under 200 characters, plain text). Talk like a person, not a status report.'
                    // Every clause below is a live failure. The agent answered a
                    // player who was giving it a house with "We've only talked once,
                    // so keep your answers straight, please", narrated its own
                    // internals ("I am going to mine_stone"), and repeated one canned
                    // sentence to three different messages.
                    + ' Never mention trust, how many times you have spoken, or how well you know them —'
                    + ' let that show in your manner instead.'
                    + ' Never use internal action names like mine_stone or gather_wood; say it plainly.'
                    + ' Answer what they actually just said, and do not reuse a sentence you have already sent.',
                maxTokens: 80
            });

            // Its own past replies are in the context and it copies them; strip any
            // clause it has already sent before the words reach a player.
            const priorReplies = history
                .filter(line => line.startsWith(`${bot.username}: `))
                .map(line => line.slice(bot.username.length + 2));
            const clean = dropRecycledText(
                reply.replace(/\n/g, ' ').replace(/```/g, '').trim(), priorReplies
            ).slice(0, 250);
            if (clean) {
                bot.chat(clean);
                pushMonologue(`💬 (to ${String(username).slice(0, MAX_NAME_CHARS)}) ${clean}`);
                history.push(`${bot.username}: ${clean}`);
                while (history.length > HISTORY_LIMIT) history.shift();
                console.log(`💬 ${username}: ${message}`);
                console.log(`💬 LORE: ${clean}`);
                appendConversation(who, bot.username, clean, day).catch(() => {});
                // Acceptance is read from LORE's OWN words: if it answered an open
                // offer warmly, that offer now stands accepted. Deterministic and
                // free — no second inference — and it still only marks the offer as
                // accepted. Whether to ever ACT on it remains adopt_home's business,
                // which is to say, the agent's.
                if (/\b(thank|thanks|yes|sure|i'?ll|appreciate|deal|great)\b/i.test(clean)) {
                    const open = commitmentsOf(who).findIndex(c => c.status === 'offered');
                    if (open !== -1) {
                        setCommitmentStatus(who, open, 'accepted');
                        console.log(`🤝 Accepted ${who}'s offer — it still has to be seen before it can be adopted.`);
                        rebuildHeader(who).catch(() => {});
                    }
                }
            }

            // Trigger-gated: extraction is a second call on the shared serial LLM
            // queue, so small talk must never pay for it.
            if (needsExtraction(message)) {
                const signals = await extractSocialSignals(who, message);
                const notes = applySignals(who, signals, day);
                if (notes.length) {
                    console.log(`🧑 Social memory (${who}): ${notes.join('; ')}`);
                    rebuildHeader(who).catch(() => {});
                }
            }
        } catch (err) {
            console.error('Chat engine error:', err.message);
        } finally {
            replying = false;
            lastReplyAt = Date.now(); // cooldown runs from the END of a reply
        }
    });
}
