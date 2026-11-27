// Clean-slate world reset. The default mode ARCHIVES live memory + skills into
// memory/_archive_<ts>/. An explicit --purge mode permanently removes live memory,
// archives, historical imports, learned blueprints, and generated skills before
// reseeding blank Day-0 templates.
//
// Archive: node scripts/reset-world.mjs --confirm
// Purge:   node scripts/reset-world.mjs --confirm --purge

import fs from 'fs/promises';
import path from 'path';
import { fileURLToPath } from 'url';

// Live-state file patterns to archive out of the top level. The "Historical Memory"
// subfolder and any existing _archive_* are left alone (already archives).
const ARCHIVE_PREFIXES = ['journal_', 'failure_', 'breakthrough_', 'experiment_', 'ledger-', 'decisions-'];
// NOTE: memory/blueprints/ is a SUBDIRECTORY and is deliberately untouched here —
// LORE's architectural designs are knowledge and persist across world resets.
// Every file that encodes a belief about THIS world. Missing entries here do not
// fail loudly — they simply survive the reset, so the new world starts holding the
// old one's convictions. That is what happened to five of them: .survival-control
// carried a knownShelter and a build-site anchor at coordinates that no longer
// existed, .trail carried breadcrumbs to a vanished surface, .survival-milestones
// claimed physical achievements the new world never earned, and the world id (with
// its breakthrough index) meant per-world firsts were already spent.
// test/reset-world.test.mjs derives this set from the source so the next subsystem
// to persist state cannot quietly skip it.
const ARCHIVE_EXACT = ['.embeddings.json', '.habits.json', '.ledger-summary.json',
    '.stats.json', '.lab.json', '.telemetry-matrix.json', '.projects.json', '.places.json', '.people.json',
    '.infrastructure.json',
    '.buildsite.json',
    '.survival-control.json', '.survival-milestones.json', '.trail.json',
    // A new world deserves a new identity: breakthroughKey scopes "first shelter"
    // and friends by world id, so carrying the old one forward suppresses them.
    '.world-id', '.breakthrough-keys.json'];

const FRESH_STATS = {
    firstSeenDay: null,
    lastDeathDay: null,
    deathCount: 0,
    blocksMined: 0,
    lastDeath: null,
    home: null,
    homeSecured: false,
    temporaryShelter: null
};
// Must satisfy validateMatrix's full schema (incl. vitals/threats) or the Day-0 mirror
// would be rejected as untrusted on the first boot after a reset.
const FRESH_MATRIX = { day: 0, last_known_gps: [0, 0, 0], vitals: { hp: 20, food: 20, sat: 0 }, threats: 'clear', actual_inventory: {}, active_objective: 'survive' };

function isArchivable(name) {
    if (name.startsWith('_archive_') || name === 'Historical Memory') return false;
    return ARCHIVE_EXACT.includes(name) || ARCHIVE_PREFIXES.some(p => name.startsWith(p));
}

function assertSafeChild(target, roots) {
    const resolved = path.resolve(target);
    const safe = roots.some(root => {
        const relative = path.relative(path.resolve(root), resolved);
        return relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative);
    });
    if (!safe) throw new Error(`Refusing to remove path outside reset roots: ${resolved}`);
}

async function writeFreshBaseline(memDir, reseed) {
    await fs.mkdir(memDir, { recursive: true });
    for (const [name, contents] of Object.entries(reseed)) {
        await fs.writeFile(path.join(memDir, name), JSON.stringify(contents, null, 2));
    }
    await fs.mkdir(path.join(memDir, 'blueprints'), { recursive: true });
    await fs.writeFile(path.join(memDir, `journal_${Date.now()}_day0.md`),
        '## 📓 Journal — day 0\nA new life. I have no lived memories yet, but I retain my inherited knowledge and the ability to learn.\n');
}

export async function planReset(memDir, skillsDir) {
    const memEntries = await fs.readdir(memDir, { withFileTypes: true }).catch(() => []);
    const skillEntries = await fs.readdir(skillsDir, { withFileTypes: true }).catch(() => []);
    const archiveTargets = [
        ...memEntries.filter(d => d.isFile() && isArchivable(d.name)).map(d => path.join(memDir, d.name)),
        ...skillEntries.filter(d => d.isFile() && d.name.endsWith('.js')).map(d => path.join(skillsDir, d.name))
    ];
    return {
        archiveTargets,
        // NOTE: .embeddings.json is intentionally archived (above, via ARCHIVE_EXACT) but has
        // no entry here — lib/memory.js treats a missing embeddings file as {} on read, so it
        // does not need a reseed template. Do not "fix" this as a missing case.
        reseed: {
            '.stats.json': FRESH_STATS,
            '.telemetry-matrix.json': FRESH_MATRIX,
            '.habits.json': {},
            '.ledger-summary.json': {},
            '.lab.json': { phase: 'idle' },
            '.projects.json': { active: null, completed: [], abandoned: [] },
            '.places.json': { nextId: 1, places: [] },
            '.infrastructure.json': { assets: [] },
            '.people.json': { people: {} },
            '.buildsite.json': { blueprint: null, anchor: null, phase: null, cursor: 0, placed: 0, total: 0, attempts: {}, startedDay: null, completions: [] }
        }
    };
}

export async function planPurge(memDir, skillsDir) {
    const memEntries = await fs.readdir(memDir, { withFileTypes: true }).catch(() => []);
    const skillEntries = await fs.readdir(skillsDir, { withFileTypes: true }).catch(() => []);
    const purgeTargets = [
        // Purge means a genuinely new lived experience, not merely the known
        // filenames from today's schema. Removing every child prevents an older
        // or future index/lesson format from silently surviving the reset.
        ...memEntries.map(entry => path.join(memDir, entry.name)),
        // This directory is LORE's runtime-generated skill library. Quarantined
        // backups and any future generated formats are lived data too.
        ...skillEntries.map(entry => path.join(skillsDir, entry.name))
    ];
    return {
        purgeTargets,
        reseed: (await planReset(memDir, skillsDir)).reseed
    };
}

export async function performReset(memDir, skillsDir) {
    const plan = await planReset(memDir, skillsDir);
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const archiveDir = path.join(memDir, `_archive_${stamp}`);
    const skillsArchive = path.join(archiveDir, 'skills');
    await fs.mkdir(skillsArchive, { recursive: true });

    // Each move is isolated so one locked/permission/disk-full file can't abort the whole
    // archive pass and leave the world in a broken half-moved state. Failures are tracked by
    // basename so the reseed step below knows which originals are still sitting at the top
    // level (and must NOT be clobbered by a fresh template).
    const failedMoves = new Set();
    for (const src of plan.archiveTargets) {
        const inSkills = src.startsWith(skillsDir);
        const dest = path.join(inSkills ? skillsArchive : archiveDir, path.basename(src));
        try {
            await fs.rename(src, dest).catch(async () => {
                // rename across devices can fail — fall back to copy+unlink.
                await fs.copyFile(src, dest); await fs.rm(src);
            });
        } catch (err) {
            failedMoves.add(path.basename(src));
            console.warn(`Warning: failed to archive ${src}: ${err.message}`);
        }
    }
    if (failedMoves.size > 0) {
        console.warn(`Warning: ${failedMoves.size} file(s) could not be archived and were left in place: ${[...failedMoves].join(', ')}`);
    }

    for (const [name, contents] of Object.entries(plan.reseed)) {
        if (failedMoves.has(name)) {
            // The original at this path failed to archive — it's still live at the top level.
            // Skip reseeding so we don't overwrite/lose the un-archived original.
            console.warn(`Warning: skipping reseed of ${name} — original failed to archive.`);
            continue;
        }
        await fs.writeFile(path.join(memDir, name), JSON.stringify(contents, null, 2));
    }
    // A blank Day-0 Chronicle so the first journal read has a home.
    await fs.writeFile(path.join(memDir, `journal_${Date.now()}_day0.md`),
        '## 📓 Journal — day 0\nA new life. I have no lived memories yet, but I retain my inherited knowledge and the ability to learn.\n');
    return archiveDir;
}

export async function performPurge(memDir, skillsDir) {
    const plan = await planPurge(memDir, skillsDir);
    const roots = [memDir, skillsDir];
    for (const target of plan.purgeTargets) {
        assertSafeChild(target, roots);
        await fs.rm(target, { recursive: true, force: true });
    }
    await writeFreshBaseline(memDir, plan.reseed);
    return plan.purgeTargets;
}

// CLI guard: destructive-looking, so require an explicit --confirm.
const invokedDirectly = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) {
    if (!process.argv.includes('--confirm')) {
        console.error('Refusing to reset without --confirm. Usage: node scripts/reset-world.mjs --confirm');
        process.exit(1);
    }
    const memDir = path.join(process.cwd(), 'memory');
    const skillsDir = path.join(process.cwd(), 'skills');
    const purge = process.argv.includes('--purge');
    const operation = purge ? performPurge(memDir, skillsDir) : performReset(memDir, skillsDir);
    operation
        .then(result => console.log(purge
            ? `✅ Memory purge complete. Removed ${result.length} legacy target(s); fresh Day 0 seeded.`
            : `✅ World reset complete. Prior state archived to ${result}`))
        .catch(err => { console.error('Reset failed:', err.message); process.exit(1); });
}
