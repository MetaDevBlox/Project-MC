// A whole run, compressed to something a person (or a debugging session) can read.
//
//   node scripts/digest.mjs            # the last 60 minutes
//   node scripts/digest.mjs 480        # the last 8 hours
//   node scripts/digest.mjs all        # everything on disk
//
// Eight hours of raw console output is millions of characters and nobody — human or
// otherwise — is going to read it. Nearly every diagnosis in this project came from a
// handful of the same questions: what did it DO, did it move, did anything change in
// the world, and what did it keep failing at. This answers those directly from the
// ledger and the console mirror, and nothing else.
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(path.join(import.meta.dirname, '..'));
const MEM = path.join(ROOT, 'memory');
const arg = process.argv[2] ?? '60';
const WINDOW_MS = arg === 'all' ? Infinity : Number(arg) * 60_000;
const since = WINDOW_MS === Infinity ? 0 : Date.now() - WINDOW_MS;

const read = file => { try { return fs.readFileSync(file, 'utf8'); } catch { return ''; } };
const json = file => { try { return JSON.parse(read(file) || '{}'); } catch { return {}; } };
const pad = (v, n) => String(v).padStart(n);

// --- ledger: what it actually did -------------------------------------------------
const rows = [];
for (const name of fs.readdirSync(MEM).filter(n => /^ledger-\d+\.jsonl$/.test(n))) {
    for (const line of read(path.join(MEM, name)).split('\n')) {
        if (!line.trim()) continue;
        try {
            const row = JSON.parse(line);
            if (row.t >= since) rows.push(row);
        } catch { /* a partially written final line is normal */ }
    }
}
rows.sort((a, b) => a.t - b.t);

const label = arg === 'all' ? 'entire history' : `last ${arg} min`;
console.log(`=== LORE digest — ${label} ===`);
if (!rows.length) {
    console.log('no ledger activity in this window');
} else {
    const first = rows[0], last = rows[rows.length - 1];
    const mins = Math.max(1, Math.round((last.t - first.t) / 60000));
    console.log(`${rows.length} actions over ${mins} min  (${new Date(first.t).toISOString()} -> ${new Date(last.t).toISOString()})`);

    const moved = rows.filter(r => r.moved).length;
    const productive = rows.filter(r => r.productive).length;
    console.log(`moved ${moved}/${rows.length}   productive ${productive}/${rows.length}`
        + `   (${Math.round(100 * productive / rows.length)}% productive)`);

    const by = new Map();
    for (const r of rows) {
        const key = `${r.action} | ${r.status}`;
        by.set(key, (by.get(key) ?? 0) + 1);
    }
    console.log('\n--- actions ---');
    [...by.entries()].sort((a, b) => b[1] - a[1]).slice(0, 12)
        .forEach(([k, v]) => console.log(`${pad(v, 6)}  ${k}`));

    const reasons = new Map();
    for (const r of rows) {
        if (!r.reason || r.productive) continue;
        const key = r.reason.slice(0, 100);
        reasons.set(key, (reasons.get(key) ?? 0) + 1);
    }
    if (reasons.size) {
        console.log('\n--- what it kept failing at ---');
        [...reasons.entries()].sort((a, b) => b[1] - a[1]).slice(0, 6)
            .forEach(([k, v]) => console.log(`${pad(v, 6)}  ${k}`));
    }

    // The signature of every long stall here: same action, no displacement, forever.
    let worst = { action: null, run: 0 }, cur = { action: null, run: 0 };
    for (const r of rows) {
        if (r.action === cur.action && !r.moved) cur.run++;
        else cur = { action: r.action, run: 1 };
        if (cur.run > worst.run) worst = { ...cur };
    }
    if (worst.run >= 20) {
        console.log(`\n!! STALL: ${worst.run} consecutive "${worst.action}" with no movement`);
    }

    const a = first.physicalStart?.position, b = last.physicalEnd?.position;
    if (a && b) {
        console.log(`\nposition ${JSON.stringify(a)} -> ${JSON.stringify(b)}`
            + `   (net ${Math.round(Math.hypot(b.x - a.x, b.z - a.z))} blocks)`);
    }

    // Inventory movement says more about progress than any status field.
    const start = first.physicalStart?.inventory ?? {}, end = last.physicalEnd?.inventory ?? {};
    const deltas = [];
    for (const key of new Set([...Object.keys(start), ...Object.keys(end)])) {
        const d = (end[key] ?? 0) - (start[key] ?? 0);
        if (d !== 0) deltas.push([key, d]);
    }
    if (deltas.length) {
        console.log('\n--- inventory change ---');
        deltas.sort((x, y) => Math.abs(y[1]) - Math.abs(x[1])).slice(0, 12)
            .forEach(([k, d]) => console.log(`${pad(d > 0 ? `+${d}` : d, 6)}  ${k}`));
    }
}

// --- world state ------------------------------------------------------------------
const stats = json(path.join(MEM, '.stats.json'));
const site = json(path.join(MEM, '.buildsite.json'));
console.log('\n--- world ---');
console.log(`home ${stats.home ? JSON.stringify(stats.home) : 'none'}`
    + `   secured ${!!stats.homeSecured}   deaths ${stats.deathCount ?? 0}`
    + `   blocksMined ${stats.blocksMined ?? 0}`);
if (site.blueprint) {
    console.log(`site ${site.blueprint} ${site.placed}/${site.total} `
        + `phase=${site.phase} lifecycle=${site.lifecycle}`);
}

// --- console mirror: the lines worth surfacing ------------------------------------
const LOG = path.join(ROOT, 'logs', 'agent.log');
const NOTABLE = /PROGRESSION|BUILD_STATUS|Breakthrough|CONSTRUCTION VERIFIED|Installed |Emergency |secured|Ollama unreachable|LLM unavailable|Error|error:|Stepped down|Quarried through/;
const lines = read(LOG).split('\n').filter(Boolean);
if (!lines.length) {
    console.log('\n(no logs/agent.log yet — it appears once the agent is restarted)');
} else {
    const recent = lines.filter(line => {
        const stamp = Date.parse(line.slice(0, 24));
        return !Number.isFinite(stamp) || stamp >= since;
    });
    const notable = recent.filter(l => NOTABLE.test(l));
    // Collapse runs of an identical message; repetition is the point, not the detail.
    const collapsed = [];
    for (const line of notable) {
        const text = line.slice(25).trim();
        const prev = collapsed[collapsed.length - 1];
        if (prev && prev.text === text) prev.count++;
        else collapsed.push({ text, count: 1 });
    }
    console.log(`\n--- notable console lines (${recent.length} lines in window) ---`);
    for (const { text, count } of collapsed.slice(-25)) {
        console.log(count > 1 ? `  [x${count}] ${text}` : `  ${text}`);
    }
}
