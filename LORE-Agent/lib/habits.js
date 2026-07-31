// The habit system ("Free Guy" layer): a learned decision tree that handles routine
// situations instantly, no LLM call needed. Every (situation → action) outcome is
// recorded; actions that reliably succeed in a situation become habits. Habits fire
// for 3 of every 4 cycles — the 4th always goes to the LLM, so free will can
// override, refine, or break a habit that stopped serving it.

import fs from 'node:fs/promises';
import path from 'node:path';
import { atomicWriteJSON } from './util.js';

const HABITS_FILE = path.join(process.cwd(), 'memory', '.habits.json');
const MIN_TRIES = 3;
const MIN_WIN_RATE = 0.7;

// Only routine, repeatable work can become habitual — never one-offs or judgment calls.
export const HABITABLE = ['gather_wood', 'mine_stone', 'mine_tunnel', 'mine_iron',
    'craft_tools', 'hunt_food', 'build_shelter'];

let habits = {}; // signature -> { action: { tries, wins } }

export async function initHabits() {
    try {
        const loaded = JSON.parse(await fs.readFile(HABITS_FILE, 'utf-8'));
        habits = migrateHabitSignatures(loaded);
    } catch { /* first run */ }
}

export function migrateHabitSignatures(data = {}) {
    const migrated = {};
    for (const [signature, outcomes] of Object.entries(data ?? {})) {
        const next = signature
            .replace('|rich|', '|materials_ready|')
            .replace('|poor|', '|materials_low|');
        const target = migrated[next] ?? (migrated[next] = {});
        for (const [action, record] of Object.entries(outcomes ?? {})) {
            const prior = target[action] ?? { tries: 0, wins: 0, deaths: 0 };
            target[action] = {
                ...record,
                tries: (prior.tries ?? 0) + (record.tries ?? 0),
                wins: (prior.wins ?? 0) + (record.wins ?? 0),
                ...(((prior.deaths ?? 0) + (record.deaths ?? 0)) > 0
                    ? { deaths: (prior.deaths ?? 0) + (record.deaths ?? 0) }
                    : {})
            };
        }
    }
    return migrated;
}

async function save() {
    await atomicWriteJSON(HABITS_FILE, habits);
}

// Coarse world-state buckets: similar situations share learned habits.
export function situationSignature(f) {
    return [
        f.night ? 'night' : 'day',
        f.sheltered ? 'sheltered' : 'exposed',
        f.hostiles ? 'threat' : 'clear',
        f.hasPickaxe ? 'pick' : 'nopick',
        // This bucket is inventory readiness, not ecological quality. Calling it
        // "rich/poor" leaked into reasoning as a false biome verdict.
        f.blocks >= 30 ? 'materials_ready' : 'materials_low',
        f.foodLow ? 'hungry' : 'fed',
        f.hasHome ? 'home' : 'homeless'
    ].join('|');
}

// Death attribution. ledger.recordDeath() already increments a per-action counter,
// but the habit tree never read it — so an action that got the agent killed scored
// exactly like one that succeeded. Recording the death as a loss against the
// (situation, action) pair that was live is what lets "this is how I die here"
// become a learned aversion rather than a rule we impose.
export async function recordDeathOutcome(sig, action) {
    if (!sig || !action || !HABITABLE.includes(action)) return;
    const s = habits[sig] ?? (habits[sig] = {});
    const a = s[action] ?? (s[action] = { tries: 0, wins: 0 });
    a.tries++;          // a death is a try that produced no win
    a.deaths = (a.deaths || 0) + 1;
    await save().catch(() => {});
}

export async function recordOutcome(sig, action, success) {
    const s = habits[sig] ?? (habits[sig] = {});
    const a = s[action] ?? (s[action] = { tries: 0, wins: 0 });
    a.tries++;
    if (success) a.wins++;
    await save().catch(() => {});
}

export function getHabit(sig) {
    const s = habits[sig];
    if (!s) return null;
    let best = null;
    for (const [action, st] of Object.entries(s)) {
        if (!HABITABLE.includes(action)) continue;
        const rate = st.wins / st.tries;
        if (st.tries >= MIN_TRIES && rate >= MIN_WIN_RATE && (!best || rate > best.rate)) {
            best = { action, rate, tries: st.tries };
        }
    }
    return best;
}

// The agent's own measured record FOR THE CURRENT SITUATION, rendered for the
// planning prompt.
//
// This data already existed and was read only by the silent habit layer, which
// either fires an action or does not. The deliberative layer never saw it — so the
// agent had no way to know that hunt_food had failed thirty times in this exact
// situation while build_shelter had worked every time. Showing it the evidence
// lets it reach its own conclusion instead of us hard-coding "don't hunt at night".
//
// Kept deliberately small: this goes into every prompt against a 4096-token window.
const TRACK_RECORD_ROWS = 6;

export function formatTrackRecord(sig, data = habits) {
    const s = data?.[sig];
    if (!s) return null;
    const rows = Object.entries(s)
        .filter(([, st]) => st && st.tries > 0)
        .map(([action, st]) => ({
            action,
            tries: st.tries,
            wins: st.wins,
            deaths: st.deaths || 0,
            rate: st.wins / st.tries
        }))
        // Best first: the useful signal should lead, not be buried under failures.
        .sort((a, b) => b.rate - a.rate || b.tries - a.tries)
        .slice(0, TRACK_RECORD_ROWS);
    if (!rows.length) return null;

    const lines = rows.map(r => {
        const died = r.deaths ? `  (${r.deaths} death${r.deaths > 1 ? 's' : ''} here)` : '';
        return `${r.action}: ${r.wins}/${r.tries} ${Math.round(r.rate * 100)}%${died}`;
    });
    return `--- WHAT HAS ACTUALLY WORKED FOR YOU IN THIS EXACT SITUATION ---\n${lines.join('\n')}`;
}

export function habitCount() {
    let n = 0;
    for (const s of Object.values(habits)) {
        for (const [action, st] of Object.entries(s)) {
            if (HABITABLE.includes(action) && st.tries >= MIN_TRIES && st.wins / st.tries >= MIN_WIN_RATE) n++;
        }
    }
    return n;
}
