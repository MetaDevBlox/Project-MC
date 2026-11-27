// The Telemetry Matrix: the deterministic state firewall between the creative
// Chronicle (prose journal) and the execution wrapper. The wrapper reads ONLY the
// validated JSON produced here — never the prose — so narrative can never corrupt
// the bot's actual physical state.

import fs from 'node:fs/promises';
import path from 'node:path';

const MATRIX_FILE = memDir => path.join(memDir, '.telemetry-matrix.json');

// Snapshot live physical telemetry into the schema block.
export function buildMatrix(bot, activeObjective) {
    const p = bot.entity?.position;
    const inv = {};
    for (const i of bot.inventory.items()) inv[i.name] = (inv[i.name] || 0) + i.count;
    // Threat sweep: hostiles inside 16 blocks. 'hostile' is the modern minecraft-data
    // type, 'mob' covers older mappings (same convention as lib/telemetry.js). Entities
    // still streaming in may lack a position — skip them rather than crash distanceTo.
    let threats = 'clear';
    if (p) {
        const found = [];
        for (const e of Object.values(bot.entities ?? {})) {
            if (e === bot.entity || !e.position) continue;
            if (e.type !== 'mob' && e.type !== 'hostile') continue;
            const d = p.distanceTo(e.position);
            if (d < 16) found.push({ type: e.name, range: parseFloat(d.toFixed(1)) });
        }
        if (found.length) threats = found;
    }
    return {
        day: Math.floor((bot.time?.age ?? 0) / 24000),
        last_known_gps: p ? [Math.round(p.x), Math.round(p.y), Math.round(p.z)] : [0, 0, 0],
        // Defaults (20/20/0) cover the pre-spawn window where mineflayer hasn't
        // populated health packets yet; floor/1-dp keeps the block token-cheap.
        vitals: {
            hp: Math.floor(bot.health ?? 20),
            food: Math.floor(bot.food ?? 20),
            sat: parseFloat((bot.foodSaturation ?? 0).toFixed(1))
        },
        threats,
        actual_inventory: inv,
        active_objective: String(activeObjective || 'survive').slice(0, 200)
    };
}

// Strict schema gate. Returns a normalized copy, or null on ANY violation — a
// malformed block must never be trusted as state.
export function validateMatrix(m) {
    if (!m || typeof m !== 'object' || Array.isArray(m)) return null;
    if (!Number.isInteger(m.day)) return null;
    if (!Array.isArray(m.last_known_gps) || m.last_known_gps.length !== 3
        || !m.last_known_gps.every(n => typeof n === 'number' && Number.isFinite(n))) return null;
    if (!m.actual_inventory || typeof m.actual_inventory !== 'object' || Array.isArray(m.actual_inventory)) return null;
    for (const [k, v] of Object.entries(m.actual_inventory)) {
        if (typeof k !== 'string' || !Number.isInteger(v) || v < 0) return null;
    }
    // Vitals are mandatory: a block without them is either pre-upgrade legacy state or
    // a forgery — both untrusted. (Legacy mirrors/journals age out on the next
    // appendMatrix, which always writes the full schema.)
    if (!m.vitals || typeof m.vitals !== 'object' || Array.isArray(m.vitals)) return null;
    if (!Number.isInteger(m.vitals.hp) || !Number.isInteger(m.vitals.food)) return null;
    if (typeof m.vitals.sat !== 'number' || !Number.isFinite(m.vitals.sat)) return null;
    // Threats: exactly the 'clear' sentinel, or a flat array of {type, range}.
    if (m.threats !== 'clear') {
        if (!Array.isArray(m.threats)) return null;
        for (const t of m.threats) {
            if (!t || typeof t !== 'object' || typeof t.type !== 'string'
                || typeof t.range !== 'number' || !Number.isFinite(t.range)) return null;
        }
    }
    if (typeof m.active_objective !== 'string') return null;
    return {
        day: m.day,
        last_known_gps: m.last_known_gps.map(n => Math.round(n)),
        // Rebuilt field-by-field so unknown keys smuggled into a block are dropped, not
        // laundered through the normalized copy.
        vitals: { hp: m.vitals.hp, food: m.vitals.food, sat: m.vitals.sat },
        threats: m.threats === 'clear' ? 'clear' : m.threats.map(t => ({ type: t.type, range: t.range })),
        actual_inventory: { ...m.actual_inventory },
        // Same cap buildMatrix applies on write — validateMatrix is the trust boundary
        // for data coming back IN (mirror file, journal scan), so enforce it on read too.
        active_objective: m.active_objective.slice(0, 200)
    };
}

// Append the JSON block to the Chronicle (human-readable audit) AND mirror it to the
// standalone authoritative file the wrapper reads. Refuses to persist invalid state.
export async function appendMatrix(journalPath, memDir, matrix) {
    const valid = validateMatrix(matrix);
    if (!valid) throw new Error('invalid telemetry matrix — refusing to persist');
    const block = `\n\n<!-- TELEMETRY MATRIX (deterministic; the execution wrapper reads only this) -->\n`
        + '```json\n' + JSON.stringify(valid, null, 2) + '\n```\n';
    await fs.appendFile(journalPath, block);
    await fs.writeFile(MATRIX_FILE(memDir), JSON.stringify(valid));
    return valid;
}

// Numeric (not lexicographic) journal ordering: filenames like `journal_2.md` ...
// `journal_10.md` must sort with 10 after 2, but string '.sort()' puts 'journal_10'
// before 'journal_2'. Extract the first integer run after the `journal_` prefix —
// covers `journal_<n>.md`, `journal_<13-digit-ms>.md`, and `journal_<ms>_day0.md`.
export function journalSeq(filename) {
    const m = filename.match(/^journal_(\d+)/);
    return m ? parseInt(m[1], 10) : -1;
}

// Firewalled read: prefer the standalone file; else scan journals newest-first for the
// LAST fenced ```json block. Prose is never parsed as state: only a block immediately
// preceded by appendMatrix's own `<!-- TELEMETRY MATRIX ... -->` marker is trusted, so
// a hallucinated or quoted example block sitting in the prose (e.g. the LLM re-reading
// its own past journals as context) can never be mistaken for real state.
export async function readLatestMatrix(memDir) {
    try {
        const v = validateMatrix(JSON.parse(await fs.readFile(MATRIX_FILE(memDir), 'utf-8')));
        if (v) return v;
    } catch { /* fall through to journal scan */ }
    try {
        const files = (await fs.readdir(memDir))
            .filter(f => f.startsWith('journal_') && f.endsWith('.md'))
            .sort((a, b) => journalSeq(a) - journalSeq(b));
        for (let i = files.length - 1; i >= 0; i--) {
            const text = await fs.readFile(path.join(memDir, files[i]), 'utf-8');
            // Anchored to the marker appendMatrix actually writes: `<!-- TELEMETRY MATRIX`
            // ... `-->` immediately (only whitespace between) followed by the ```json fence.
            const blocks = [...text.matchAll(/<!-- TELEMETRY MATRIX[^>]*-->\s*```json\s*([\s\S]*?)```/g)];
            for (let b = blocks.length - 1; b >= 0; b--) {
                try {
                    const v = validateMatrix(JSON.parse(blocks[b][1]));
                    if (v) return v;
                } catch { /* try an earlier block/journal */ }
            }
        }
    } catch { /* no journals */ }
    return null;
}
