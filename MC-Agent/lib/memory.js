// The Experience Vault: file-based episodic memory.
// Tragedies (deaths, near-deaths) and Breakthroughs (milestones, world knowledge)
// are markdown files injected back into the planner's context every cycle.

import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import ollama from 'ollama';
import { atomicWriteJSON } from './util.js';
import { DATA_DIR } from './runtime-paths.js';

const MEMORY_DIR = DATA_DIR;
const EMBED_MODEL = 'nomic-embed-text';
export const EMBED_CACHE = path.join(MEMORY_DIR, '.embeddings.json');
const WORLD_ID_FILE = path.join(MEMORY_DIR, '.world-id');
const BREAKTHROUGH_INDEX = path.join(MEMORY_DIR, '.breakthrough-keys.json');
let worldId = null;
let breakthroughWriteChain = Promise.resolve();

// Per-file ceiling on memory text injected into a prompt.
//
// The model runs at num_ctx 4096. Measured: persona ~1169 tokens, statePrompt
// ~600, telemetry matrix ~125 — leaving roughly 2200 tokens for memory. But
// retrieveRelevant injects 3 files each from 3 prefixes, and reflections are
// generated at maxTokens 400 with journals at 250, so the uncapped total runs
// past the window. Ollama then truncates from the front and silently drops the
// persona and the PHYSICAL STATE MATRIX the firewall depends on.
//
// The embedding path already capped its input at 2000 chars; this is the same
// discipline applied to the path that actually consumes context.
export const MAX_INJECT_CHARS = 900;

export function capMemoryText(text) {
    if (text.length <= MAX_INJECT_CHARS) return text;
    // Visible marker: the model should know it is reading an excerpt.
    return text.slice(0, MAX_INJECT_CHARS) + '\n…[memory truncated]';
}

export async function initMemory() {
    await fs.mkdir(MEMORY_DIR, { recursive: true });
    try {
        worldId = (await fs.readFile(WORLD_ID_FILE, 'utf8')).trim();
    } catch {
        worldId = randomUUID();
        await fs.writeFile(WORLD_ID_FILE, worldId);
    }
}

export async function logTragedy(markdown) {
    const filename = `failure_reflection_${Date.now()}.md`;
    await fs.writeFile(path.join(MEMORY_DIR, filename), markdown);
    console.log(`💾 Tragedy recorded: ${filename}`);
    return filename;
}

function deathFact(value, fallback = 'unknown') {
    const text = String(value ?? '').replace(/\s+/g, ' ').trim();
    return (text || fallback).slice(0, 300);
}

// Death memory is evidence, not model-authored doctrine. The first live trial's
// four supposedly constrained SLM reflections still invented false tactics (for
// example, treating a sapling or stick as a better defense than a sword). Persist
// only observations that came from server/telemetry state; outcome learning lives
// in the typed ledger and habits system.
export function formatGroundedDeathRecord({
    cause,
    timeOfDay,
    position,
    inventory = [],
    nearbyEntities = [],
    repeatDeaths = 0
} = {}) {
    const coords = position && [position.x, position.y, position.z].every(Number.isFinite)
        ? `X:${Math.round(position.x)} Y:${Math.round(position.y)} Z:${Math.round(position.z)}`
        : 'unknown';
    const tick = Number.isFinite(Number(timeOfDay)) ? String(Math.round(Number(timeOfDay))) : 'unknown';
    const items = inventory.length ? inventory.map(x => deathFact(x)).join(', ') : 'empty';
    const entities = nearbyEntities.length ? nearbyEntities.map(x => deathFact(x)).join(', ') : 'none observed';
    return `## Death incident — grounded record

- Server-reported cause: ${deathFact(cause, 'not captured')}
- World time tick: ${tick}
- Position: ${coords}
- Inventory lost: ${items}
- Nearby entity telemetry: ${entities}
- Additional deaths during capture: ${Math.max(0, Number(repeatDeaths) || 0)}

Evidence status: observations only. No mechanic, cause beyond the server message, or tactical rule is inferred here. Use inherited game knowledge and measured action outcomes when deciding what to do differently.`;
}

// Daily first-person journal entries: continuity of intent across days.
export async function logJournal(markdown) {
    const filename = `journal_${Date.now()}.md`;
    await fs.writeFile(path.join(MEMORY_DIR, filename), markdown);
    console.log(`📓 Journal written: ${filename}`);
    return filename;
}

// Deduplicated by slug so "crafted first pickaxe" is only celebrated once.
export function breakthroughKey(name, scope = 'lifetime', id = worldId) {
    return scope === 'world'
        ? `${name}:world:${id ?? 'unknown'}`
        : `${name}:lifetime`;
}

async function breakthroughKeys() {
    try {
        return JSON.parse(await fs.readFile(BREAKTHROUGH_INDEX, 'utf8'));
    } catch {
        return {};
    }
}

export function logBreakthrough(slug, markdown, {
    key = breakthroughKey(slug)
} = {}) {
    const operation = breakthroughWriteChain.then(async () => {
        const keys = await breakthroughKeys();
        if (keys[key]) return null;
        const files = await fs.readdir(MEMORY_DIR);
        if (files.some(f => f.startsWith('breakthrough_') && f.includes(`_${slug}.md`))) {
            keys[key] = { existing: true, at: Date.now() };
            await atomicWriteJSON(BREAKTHROUGH_INDEX, keys);
            return null;
        }
        const filename = `breakthrough_${Date.now()}_${slug}.md`;
        await fs.writeFile(path.join(MEMORY_DIR, filename), markdown);
        keys[key] = { filename, at: Date.now() };
        await atomicWriteJSON(BREAKTHROUGH_INDEX, keys);
        console.log(`🏆 Breakthrough recorded: ${filename}`);
        return filename;
    });
    breakthroughWriteChain = operation.catch(() => {});
    return operation;
}

async function readLatest(files, prefix, max) {
    const chosen = files
        .filter(f => f.startsWith(prefix) && f.endsWith('.md'))
        .sort()
        .slice(-max);
    const out = [];
    for (const f of chosen) {
        out.push(capMemoryText(await fs.readFile(path.join(MEMORY_DIR, f), 'utf-8')));
    }
    return out.join('\n---\n');
}

// Newest N of each kind — the vault grows forever but the context window doesn't.
export async function compileMemory({ maxTragedies = 8, maxBreakthroughs = 8 } = {}) {
    try {
        const files = await fs.readdir(MEMORY_DIR);
        return {
            tragedies: await readLatest(files, 'failure_', maxTragedies),
            breakthroughs: await readLatest(files, 'breakthrough_', maxBreakthroughs)
        };
    } catch (err) {
        console.error('Memory compile error:', err.message);
        return { tragedies: '', breakthroughs: '' };
    }
}

// --- SEMANTIC RETRIEVAL (RAG over the vault) ---

// Parsed once per process and held. Measured on this project's own archived cache:
// 126 files / 1.2 MB / 10.96 ms per JSON.parse — and that parse ran on EVERY
// retrieval while the vault grows by a journal a day plus a file per death and
// milestone. This module is the only writer, so the in-memory copy is authoritative.
let _embedCache = null;

export async function loadEmbedCache() {
    if (_embedCache) return _embedCache;
    try { _embedCache = JSON.parse(await fs.readFile(EMBED_CACHE, 'utf-8')); } catch { _embedCache = {}; }
    return _embedCache;
}

function cosine(a, b) {
    let dot = 0, na = 0, nb = 0;
    for (let i = 0; i < a.length; i++) { dot += a[i] * b[i]; na += a[i] * a[i]; nb += b[i] * b[i]; }
    return dot / (Math.sqrt(na) * Math.sqrt(nb) || 1);
}

// Retrieve the memories most RELEVANT to the current situation, not just the newest.
// Falls back to recency-based compileMemory if the embedding model is unavailable.
export async function retrieveRelevant(situation, { k = 5, includeJournals = true } = {}) {
    try {
        const files = (await fs.readdir(MEMORY_DIR)).filter(f => f.endsWith('.md'));
        if (!files.length) return { tragedies: '', breakthroughs: '', recalled: [] };

        const cache = await loadEmbedCache();
        let dirty = false;
        const liveFiles = new Set(files);
        for (const cached of Object.keys(cache)) {
            if (cached.endsWith('.md') && !liveFiles.has(cached)) {
                delete cache[cached];
                dirty = true;
            }
        }
        for (const f of files) {
            if (!cache[f]) {
                const text = await fs.readFile(path.join(MEMORY_DIR, f), 'utf-8');
                cache[f] = (await ollama.embed({ model: EMBED_MODEL, input: text.slice(0, 2000) })).embeddings[0];
                dirty = true;
            }
        }
        for (const key of Object.keys(cache)) {
            if (!files.includes(key)) { delete cache[key]; dirty = true; }
        }
        // cache IS the memoized object, so the mutations above are already live;
        // this only persists it. Atomic so a crash mid-write cannot leave a torn
        // cache that the next boot silently discards.
        if (dirty) await atomicWriteJSON(EMBED_CACHE, cache);

        const qv = (await ollama.embed({ model: EMBED_MODEL, input: situation })).embeddings[0];
        const ranked = files
            .map(f => ({ f, score: cosine(qv, cache[f]) }))
            .sort((a, b) => b.score - a.score);

        const pick = async (prefix) => {
            const chosen = ranked.filter(r => r.f.startsWith(prefix)).slice(0, k);
            const out = [];
            for (const { f } of chosen) {
                out.push(capMemoryText(await fs.readFile(path.join(MEMORY_DIR, f), 'utf-8')));
            }
            return { text: out.join('\n---\n'), names: chosen.map(c => c.f) };
        };

        const t = await pick('failure_');
        const b = await pick('breakthrough_');
        const j = includeJournals ? await pick('journal_') : { text: '', names: [] };
        return {
            tragedies: t.text, breakthroughs: b.text, journals: j.text,
            recalled: [...t.names, ...b.names, ...j.names]
        };
    } catch (err) {
        console.log(`📚 Semantic recall unavailable (${err.message}) — using recency.`);
        const fallback = await compileMemory({ maxTragedies: k, maxBreakthroughs: k });
        return { ...fallback, journals: '', recalled: [] };
    }
}
