// Dataset exporter: turns the flight recorder's decisions-<day>.jsonl files into
// fine-tuning datasets for the lore-agent model — the second half of the flywheel
// (experience → weights). Two formats:
//
//   sft  — chat-format records of the agent's PRODUCTIVE decisions only:
//          {messages:[{role:system},{role:user},{role:assistant}]}
//          "Train on your best days."
//   dpo  — preference pairs contrasting a productive plan against an unproductive
//          one made in the SAME situation signature:
//          {system, prompt, chosen, rejected, sig}
//          The chosen decision's own context frames the pair; the rejected reply
//          is a plan that measurably failed in an equivalent situation. This is a
//          standard trajectory-mining heuristic — labels carry some situational
//          noise, which the per-situation cap keeps bounded.
//
// Usage: node scripts/export-training.mjs [--format sft|dpo] [--out file.jsonl]
//        [--memory <dir>] [--include-archives]

import fs from 'fs/promises';
import path from 'path';
import { fileURLToPath } from 'url';

// Rehydrate systemRef dedupe (the recorder stores a repeated persona once) and
// drop records whose referenced persona is missing — exporting a training row
// with no system prompt would teach the model from a context it never saw.
export function resolveSystemRefs(records) {
    const systems = new Map();
    const out = [];
    for (const r of records) {
        if (r.system != null) {
            systems.set(r.id, r.system);
            out.push(r);
        } else if (r.systemRef != null && systems.has(r.systemRef)) {
            out.push({ ...r, system: systems.get(r.systemRef) });
        }
        // else: orphan ref — dropped
    }
    return out;
}

export function toSftRecord(rec) {
    if (rec.resolution !== 'resolved' || !rec.outcome) return null;
    if (!rec.outcome.productive || rec.outcome.noop) return null;
    if (!rec.system || !rec.state || !rec.raw) return null;
    return {
        messages: [
            { role: 'system', content: rec.system },
            { role: 'user', content: rec.state },
            { role: 'assistant', content: rec.raw }
        ]
    };
}

// A noop pick counts as a rejection: choosing an action whose precondition was
// unmet is exactly the mistake preference-tuning should train away.
export function buildDpoPairs(records, { cap = 20 } = {}) {
    const bySig = new Map();
    for (const r of records) {
        if (!r.sig || r.resolution !== 'resolved' || !r.outcome || !r.system) continue;
        const bucket = bySig.get(r.sig) ?? { chosen: [], rejected: [] };
        if (r.outcome.productive && !r.outcome.noop) bucket.chosen.push(r);
        else if (!r.outcome.productive) bucket.rejected.push(r);
        bySig.set(r.sig, bucket);
    }
    const pairs = [];
    for (const [sig, { chosen, rejected }] of bySig) {
        let n = 0;
        outer: for (const c of chosen) {
            for (const j of rejected) {
                if (n >= cap) break outer;
                pairs.push({ system: c.system, prompt: c.state, chosen: c.raw, rejected: j.raw, sig });
                n++;
            }
        }
    }
    return pairs;
}

async function readDecisionFiles(memoryDir, includeArchives) {
    const daySeq = f => {
        const m = f.match(/^decisions-(\d+)\.jsonl$/);
        return m ? parseInt(m[1], 10) : -1;
    };
    const dirs = [memoryDir];
    if (includeArchives) {
        const entries = await fs.readdir(memoryDir, { withFileTypes: true }).catch(() => []);
        // Archives first: they are chronologically earlier lives of the agent.
        dirs.unshift(...entries.filter(d => d.isDirectory() && d.name.startsWith('_archive_'))
            .map(d => path.join(memoryDir, d.name)));
    }
    const records = [];
    for (const dir of dirs) {
        const files = (await fs.readdir(dir).catch(() => []))
            .filter(f => daySeq(f) >= 0)
            .sort((a, b) => daySeq(a) - daySeq(b));
        for (const f of files) {
            const text = await fs.readFile(path.join(dir, f), 'utf-8').catch(() => '');
            for (const line of text.split('\n')) {
                if (!line.trim()) continue;
                try { records.push(JSON.parse(line)); } catch { /* skip torn line */ }
            }
        }
    }
    return records;
}

async function main() {
    const args = process.argv.slice(2);
    const opt = (name, dflt) => {
        const i = args.indexOf(`--${name}`);
        return i >= 0 && args[i + 1] ? args[i + 1] : dflt;
    };
    const format = opt('format', 'sft');
    const memoryDir = opt('memory', path.join(process.cwd(), 'memory'));
    const includeArchives = args.includes('--include-archives');
    const out = opt('out', `training-${format}-${new Date().toISOString().slice(0, 10)}.jsonl`);
    if (format !== 'sft' && format !== 'dpo') {
        console.error(`Unknown --format "${format}" — use sft or dpo.`);
        process.exit(1);
    }

    const raw = await readDecisionFiles(memoryDir, includeArchives);
    const records = resolveSystemRefs(raw);
    const resolved = records.filter(r => r.resolution === 'resolved');
    const productive = resolved.filter(r => r.outcome?.productive && !r.outcome?.noop);

    let rows;
    if (format === 'sft') {
        rows = records.map(toSftRecord).filter(Boolean);
    } else {
        rows = buildDpoPairs(records);
    }
    await fs.writeFile(out, rows.map(r => JSON.stringify(r)).join('\n') + (rows.length ? '\n' : ''));

    console.log(`Flight-recorder export (${format})`);
    console.log(`  decision records: ${raw.length} (${resolved.length} resolved, ${productive.length} productive)`);
    console.log(`  ${format === 'sft' ? 'training rows' : 'preference pairs'}: ${rows.length}`);
    console.log(`  written to: ${out}`);
    if (!rows.length) console.log('  (nothing exportable yet — let LORE live a few days first)');
}

const invokedDirectly = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) {
    main().catch(err => { console.error('Export failed:', err.message); process.exit(1); });
}
