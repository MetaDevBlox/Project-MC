// The per-player relationship file: memory/players/<name>.md.
//
// One file per human, readable by the user, appendable forever. The HEADER (trust,
// standing, commitments, gifts) is code-owned and regenerated from structured facts;
// the DAY LOG below it is append-only conversation. That split is the
// anti-confabulation line: conversation is free text, but nothing the LLM composes
// can ever change what the record says happened.
//
// The memory vault reads memory/ flat (verified), so this subdirectory is invisible
// to journal/breakthrough recall — player logs can never be mistaken for the agent's
// own memories.

import fs from 'node:fs/promises';
import path from 'node:path';
import { getPerson, commitmentsOf } from './people.js';
import { trustOf, trustLabel, isBetrayed } from './trust.js';
import { BASE_DIR, DATA_DIR } from './runtime-paths.js';

export const CHAT_CONTEXT_BUDGET = 700;   // load-bearing: the 3B runs a 4096 context

const LOG_MARKER = '## Day ';
let playersDir = path.join(DATA_DIR, 'players');

export async function initPlayerMemory(baseDir = BASE_DIR) {
    playersDir = path.join(baseDir, 'memory', 'players');
    await fs.mkdir(playersDir, { recursive: true }).catch(() => {});
}

// Minecraft's own username charset. Anything else is an attack, not a player.
//
// This gate is load-bearing rather than decorative: the server runs online-mode=false,
// so usernames are whatever the connecting client claims — Mojang never validates
// them. A name like "../../etc/passwd" would otherwise steer every write in this
// module to an arbitrary path.
const VALID_USERNAME = /^[A-Za-z0-9_]{1,16}$/;

function fileFor(username) {
    if (!VALID_USERNAME.test(String(username))) {
        throw new Error(`invalid username for player memory: ${String(username).slice(0, 32)}`);
    }
    return path.join(playersDir, `${username}.md`);
}

function renderHeader(username) {
    const p = getPerson(username);
    const trust = trustOf(p);
    const lines = [
        `# ${username}`,
        '<!-- header is code-owned; regenerated on every change. The log below is append-only. -->',
        `Trust: ${trust} — ${trustLabel(p)}        Standing: ${isBetrayed(p) ? 'BETRAYED — trust must be re-earned' : 'good'}`,
        `First met: day ${p?.firstSeenDay ?? '?'} · Chats: ${p?.chats ?? 0} · Gifts received: ${p?.gifts?.length ?? 0} · Has killed me: ${p?.kills ?? 0} time${(p?.kills ?? 0) === 1 ? '' : 's'}`
    ];
    const commitments = commitmentsOf(username);
    if (commitments.length) {
        lines.push('', '## Commitments');
        for (const c of commitments) {
            lines.push(`- day ${c.day} — ${c.kind}: ${c.what} at (${c.x}, ${c.y}, ${c.z}) — ${c.status.toUpperCase()}`);
        }
    }
    if (p?.gifts?.length) {
        lines.push('', '## Gifts');
        for (const g of p.gifts) lines.push(`- day ${g.day} — ${g.item} ×${g.count}`);
    }
    return lines.join('\n') + '\n';
}

async function readFileOrEmpty(file) {
    try { return await fs.readFile(file, 'utf8'); } catch { return ''; }
}

// Everything from the first day heading onward is the log; the header is whatever
// precedes it. Regeneration replaces only the header.
function splitLog(content) {
    const at = content.indexOf(LOG_MARKER);
    return at === -1 ? '' : content.slice(at);
}

export async function rebuildHeader(username) {
    const file = fileFor(username);
    const log = splitLog(await readFileOrEmpty(file));
    await fs.writeFile(file, renderHeader(username) + log);
}

export async function appendConversation(username, speaker, text, day) {
    const file = fileFor(username);
    const clean = String(text).replace(/\s+/g, ' ').trim().slice(0, 200);
    if (!clean) return;

    const content = await readFileOrEmpty(file);
    const dayHeading = `${LOG_MARKER}${day}`;
    const alreadyOpen = content.includes(`${dayHeading}\n`);

    const piece = alreadyOpen
        ? `${speaker}: ${clean}\n`
        : `\n${dayHeading}\n${speaker}: ${clean}\n`;

    if (content) {
        await fs.appendFile(file, piece);
    } else {
        // First write for this player: the header has never been rendered onto disk.
        await fs.writeFile(file, renderHeader(username) + piece);
    }
}

// What to tell the MODEL about this relationship: the things that happened, and
// nothing about the machinery that scores them.
//
// The header is written for a human to audit — trust numbers, chat counts, standing.
// Feeding that to a 3B got it recited back verbatim in conversation. So the model
// gets facts about the WORLD (what they gave, what they offered, what was said) and
// never facts about the LEDGER.
export async function loadConversationContext(username, { maxChars = CHAT_CONTEXT_BUDGET } = {}) {
    let content;
    try { content = await fs.readFile(fileFor(username), 'utf8'); } catch { return ''; }

    const lines = [];
    const person = getPerson(username);
    for (const gift of (person?.gifts ?? []).slice(-3)) {
        lines.push(`They gave you ${gift.item} ×${gift.count}.`);
    }
    for (const c of commitmentsOf(username)) {
        if (c.status === 'adopted') lines.push(`Their ${c.what} at (${c.x}, ${c.y}, ${c.z}) is your home now.`);
        else if (c.status === 'verified') lines.push(`They offered you ${c.what} at (${c.x}, ${c.y}, ${c.z}); you have seen it and it is real.`);
        else lines.push(`They offered you ${c.what} at (${c.x}, ${c.y}, ${c.z}); you have not been there yet.`);
    }
    const facts = lines.length ? `${lines.join(' ')}\n` : '';

    // Conversation only — drop the day headings, they read as form-filling.
    const log = splitLog(content)
        .split('\n')
        .filter(line => line.trim() && !line.startsWith('## '))
        .join('\n');
    const room = Math.max(0, maxChars - facts.length);
    const tail = log.length > room ? log.slice(log.length - room) : log;
    return (facts + tail).slice(-maxChars);
}

// Header + the newest conversation lines that fit the budget. The tail matters more
// than the head: picking up where you left off means remembering LAST time first.
export async function loadPlayerContext(username, { maxChars = CHAT_CONTEXT_BUDGET } = {}) {
    const file = fileFor(username);
    const content = await readFileOrEmpty(file);
    if (!content) return '';

    const log = splitLog(content);
    const header = content.slice(0, content.length - log.length).trimEnd();

    const headerBudget = Math.min(header.length, maxChars);
    const logRoom = Math.max(0, maxChars - headerBudget - 1); // 1 char for the joining newline
    const tail = log.length > logRoom ? log.slice(log.length - logRoom) : log;

    return tail ? `${header.slice(0, maxChars)}\n${tail}`.slice(0, maxChars) : header.slice(0, maxChars);
}
