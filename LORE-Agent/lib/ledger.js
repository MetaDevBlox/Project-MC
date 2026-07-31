// The Outcome Ledger: persistent per-action performance metrics. Pure code, no LLM.
// This is the baseline that makes "novel AND better" a measurable claim for the Lab.

import fs from 'node:fs/promises';
import path from 'node:path';
import { atomicWriteJSON } from './util.js';

let memoryDir = path.join(process.cwd(), 'memory');
const summaryFile = () => path.join(memoryDir, '.ledger-summary.json');

let summary = {};      // action -> { tries, productive, totalMs, totalYield, totalDamage, deaths }
let lastAction = null; // most recent recorded action, for death attribution
let currentDay = 0;

export async function initLedger(baseDir = process.cwd()) {
    memoryDir = path.join(baseDir, 'memory');
    summary = {};
    lastAction = null;
    try { summary = JSON.parse(await fs.readFile(summaryFile(), 'utf-8')); } catch { /* first run */ }
}

export function setDay(day) { currentDay = day; }

function agg(action) {
    return summary[action] ?? (summary[action] = { tries: 0, productive: 0, totalMs: 0, totalYield: 0, totalDamage: 0, deaths: 0 });
}

// record() fires un-awaited from the body loop on every action while recordDeath()
// fires from the death handler — unserialized, those writes land out of order and a
// stale summary overwrites a newer one.
async function persist() {
    try { await atomicWriteJSON(summaryFile(), summary); } catch { /* telemetry, not truth */ }
}

export async function record(entry) {
    const line = JSON.stringify({ t: Date.now(), day: currentDay, ...entry });
    try { await fs.appendFile(path.join(memoryDir, `ledger-${currentDay}.jsonl`), line + '\n'); } catch { /* best effort */ }
    // A no-op never executed (0ms precondition bail) — it stays in the day file as
    // diagnostic evidence but is NOT an attempt: aggregating them is what turned
    // reflex-driven flee into a fake "worst performer" (57 tries, 3 productive)
    // that the Lab then spent real experiment budget trying to beat. It is also
    // not a death-attribution target: a death seconds after an instant no-op
    // belongs to the last action that actually ran.
    if (entry.noop) return;
    lastAction = entry.action;
    const a = agg(entry.action);
    a.tries++;
    if (entry.productive) a.productive++;
    a.totalMs += entry.ms;
    a.totalYield += entry.yield;
    a.totalDamage += entry.damage;
    await persist();
}

export async function recordDeath() {
    if (!lastAction) return;
    agg(lastAction).deaths++;
    // Windowed marker: without it statsSince reported deaths as 0 forever, so a
    // Lab experiment that killed the agent during its own trial window could still
    // clear the adopt floors on yield alone.
    const line = JSON.stringify({ t: Date.now(), day: currentDay, action: lastAction, death: true });
    try { await fs.appendFile(path.join(memoryDir, `ledger-${currentDay}.jsonl`), line + '\n'); } catch { /* best effort */ }
    await persist();
}

export function getSummary() { return summary; }

export function statsFor(action) {
    const a = summary[action];
    if (!a || a.tries === 0) return null;
    return {
        tries: a.tries,
        productiveRate: a.productive / a.tries,
        yieldPerMin: a.totalMs > 0 ? a.totalYield / (a.totalMs / 60000) : 0,
        damagePerTry: a.totalDamage / a.tries,
        deaths: a.deaths
    };
}

export function formatStats(s) {
    if (!s) return 'no data';
    return `${Math.round(s.productiveRate * 100)}% productive over ${s.tries} tries, `
        + `${s.yieldPerMin.toFixed(1)} items/min, ${s.damagePerTry.toFixed(1)} dmg/try, ${s.deaths} deaths`;
}

// Compact text of the n worst performers (min 3 tries) for Lab prompts.
export function formatForPrompt(n = 3) {
    const rows = Object.keys(summary)
        .map(action => ({ action, ...statsFor(action) }))
        .filter(r => r.tries >= 3)
        .sort((x, y) => (x.productiveRate - y.productiveRate) || (y.damagePerTry - x.damagePerTry))
        .slice(0, n);
    if (!rows.length) return 'No actions with enough data yet.';
    return rows.map(r => `${r.action}: ${formatStats(r)}`).join('\n');
}

// Windowed aggregate from the per-day files — the Lab judges experiments on
// records from the experiment window ONLY, never lifetime history (a rewrite
// must not pass the adopt floors on its old version's record). No-ops are
// diagnostics, not attempts; death markers count into deaths but not tries.
export async function statsSince(action, sinceDay) {
    const a = { tries: 0, productive: 0, totalMs: 0, totalYield: 0, totalDamage: 0, deaths: 0 };
    for (let d = sinceDay; d <= currentDay; d++) {
        try {
            const text = await fs.readFile(path.join(memoryDir, `ledger-${d}.jsonl`), 'utf-8');
            for (const line of text.split('\n')) {
                if (!line.trim()) continue;
                let e;
                try { e = JSON.parse(line); } catch { continue; }
                if (e.action !== action || e.noop) continue;
                if (e.death) { a.deaths++; continue; }
                a.tries++;
                if (e.productive) a.productive++;
                a.totalMs += e.ms;
                a.totalYield += e.yield;
                a.totalDamage += e.damage;
            }
        } catch { /* no file for that day */ }
    }
    if (a.tries === 0) return null;
    return {
        tries: a.tries,
        productiveRate: a.productive / a.tries,
        yieldPerMin: a.totalMs > 0 ? a.totalYield / (a.totalMs / 60000) : 0,
        damagePerTry: a.totalDamage / a.tries,
        deaths: a.deaths
    };
}

// Trials for the Lab: how many ledger records show the action actually RAN since a
// given day — no-op bails and death markers are not trials.
export async function countTrials(action, sinceDay) {
    let count = 0;
    for (let d = sinceDay; d <= currentDay; d++) {
        try {
            const text = await fs.readFile(path.join(memoryDir, `ledger-${d}.jsonl`), 'utf-8');
            for (const line of text.split('\n')) {
                if (!line.trim()) continue;
                try {
                    const e = JSON.parse(line);
                    if (e.action === action && !e.noop && !e.death) count++;
                } catch { /* skip bad line */ }
            }
        } catch { /* no file for that day */ }
    }
    return count;
}
