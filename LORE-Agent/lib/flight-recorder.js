// The flight recorder: the training-data engine for the fine-tuning flywheel.
// Every LLM planning decision — full system prompt, state prompt, and raw reply —
// is joined with its MEASURED outcome and appended to memory/decisions-<day>.jsonl.
// scripts/export-training.mjs turns these into SFT / DPO datasets, so the agent's
// lived experience can become weights, not just files.
//
// Design notes:
// - Decisions are held pending in memory and written ONCE, at resolution, as a
//   single joined line (two-phase writes would complicate every consumer).
// - Pending is capped: superseded/never-executed plans are evicted to disk marked
//   'unresolved' so nothing silently vanishes but labels stay honest.
// - Consecutive identical system prompts are stored once and referenced by id
//   (the persona is cached across cycles in the planner; ~60% of the bytes).
// - Habit-driven cycles are NOT recorded — there is no prompt→completion pair to
//   train on; only genuine LLM decisions belong in the dataset.

import fs from 'node:fs/promises';
import path from 'node:path';
import { DATA_DIR, BASE_DIR } from './runtime-paths.js';

let memoryDir = DATA_DIR;
let nextId = 1;
let pending = new Map(); // id -> record
let lastSystem = null;   // { id, text } for systemRef dedupe

export const PENDING_CAP = 8;

export async function initFlightRecorder(baseDir = BASE_DIR) {
    memoryDir = path.join(baseDir, 'memory');
    // Session-unique ids: day files accumulate across restarts, and a systemRef
    // from one session must never resolve against an id from an earlier one.
    nextId = Date.now();
    pending = new Map();
    lastSystem = null;
    await fs.mkdir(memoryDir, { recursive: true }).catch(() => {});
}

function dayFile(day) {
    return path.join(memoryDir, `decisions-${day}.jsonl`);
}

async function writeRecord(rec, resolution, outcome) {
    const line = JSON.stringify({ ...rec, resolution, ...(outcome ? { outcome } : {}) });
    try { await fs.appendFile(dayFile(rec.day), line + '\n'); } catch { /* telemetry, not truth */ }
}

// Returns the decision id the planner stamps onto the intent so the body loop can
// attribute the measured outcome to exactly this prompt/reply pair.
export function recordDecision({ day, sig, system, state, raw, action, goal }) {
    const id = nextId++;
    const rec = { id, t: Date.now(), day, sig: sig ?? null, action, goal: goal ?? '' , state, raw };
    if (lastSystem && lastSystem.text === system) {
        rec.systemRef = lastSystem.id;
    } else {
        rec.system = system;
        lastSystem = { id, text: system };
    }
    pending.set(id, rec);
    // Evict oldest when over cap — a plan that never got an outcome (superseded,
    // dwell-held, death mid-action) still lands on disk, labeled honestly.
    while (pending.size > PENDING_CAP) {
        const [oldId, oldRec] = pending.entries().next().value;
        pending.delete(oldId);
        writeRecord(oldRec, 'unresolved', null);
    }
    return id;
}

export async function resolveDecision(id, outcome) {
    if (id == null) return;
    const rec = pending.get(id);
    if (!rec) return; // already resolved, evicted, or unknown — safe no-op
    pending.delete(id);
    await writeRecord(rec, 'resolved', {
        productive: !!outcome.productive,
        ms: outcome.ms ?? 0,
        yield: outcome.yield ?? 0,
        damage: outcome.damage ?? 0,
        noop: !!outcome.noop,
        requestedAction: outcome.requestedAction ?? rec.action,
        actualAction: outcome.actualAction ?? rec.action,
        status: outcome.status ?? 'completed',
        reason: outcome.reason ?? null,
        itemDeltas: outcome.itemDeltas ?? {},
        positionDelta: outcome.positionDelta ?? null,
        vitalDeltas: outcome.vitalDeltas ?? {},
        entityDeltas: outcome.entityDeltas ?? { appeared: [], disappeared: [] },
        blockChanges: Array.isArray(outcome.blockChanges) ? outcome.blockChanges : [],
        trace: Array.isArray(outcome.trace) ? outcome.trace : []
    });
}

// A superseded command did not receive a fair trial. Close it explicitly rather
// than leaving it pending, but do not label it as a behavioral failure suitable
// for SFT/DPO training.
export async function cancelDecision(id, reason = 'superseded') {
    if (id == null) return;
    const rec = pending.get(id);
    if (!rec) return;
    pending.delete(id);
    await writeRecord(rec, 'cancelled', {
        productive: false,
        requestedAction: rec.action,
        actualAction: rec.action,
        status: 'cancelled',
        reason: String(reason)
    });
}

export function pendingCount() { return pending.size; }
