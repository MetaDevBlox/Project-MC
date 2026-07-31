import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs/promises';
import os from 'os';
import path from 'path';
import { planReset, performReset, planPurge, performPurge } from '../scripts/reset-world.mjs';

async function seed() {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'lore-reset-'));
    const memDir = path.join(root, 'memory');
    const skillsDir = path.join(root, 'skills');
    await fs.mkdir(memDir, { recursive: true });
    await fs.mkdir(skillsDir, { recursive: true });
    await fs.writeFile(path.join(memDir, 'journal_1.md'), 'old lore');
    await fs.writeFile(path.join(memDir, '.embeddings.json'), '{"journal_1.md":[0.1]}');
    await fs.writeFile(path.join(memDir, '.stats.json'), '{"home":{"x":1}}');
    await fs.writeFile(path.join(memDir, 'ledger-5.jsonl'), '{"action":"x"}\n');
    await fs.writeFile(path.join(memDir, 'decisions-5.jsonl'), '{"id":1}\n');
    await fs.writeFile(path.join(skillsDir, 'night_moat.js'), 'export default () => {};');
    return { root, memDir, skillsDir };
}

test('planReset lists live indexes to archive and the fresh templates to write', async () => {
    const { memDir, skillsDir } = await seed();
    const plan = await planReset(memDir, skillsDir);
    assert.ok(plan.archiveTargets.some(f => f.endsWith('journal_1.md')));
    assert.ok(plan.archiveTargets.some(f => f.endsWith('.embeddings.json')));
    assert.ok(plan.archiveTargets.some(f => f.endsWith('night_moat.js')));
    assert.equal(plan.reseed['.stats.json'].home, null);
    assert.equal(plan.reseed['.stats.json'].homeSecured, false);
    assert.equal(plan.reseed['.stats.json'].temporaryShelter, null);
    assert.equal(plan.reseed['.stats.json'].deathCount, 0);
    assert.equal(plan.reseed['.stats.json'].blocksMined, 0);
    assert.equal(plan.reseed['.telemetry-matrix.json'].day, 0);
});

test('planReset never archives an existing archive or the Historical Memory folder', async () => {
    const { memDir, skillsDir } = await seed();
    await fs.mkdir(path.join(memDir, '_archive_earlier'), { recursive: true });
    await fs.mkdir(path.join(memDir, 'Historical Memory'), { recursive: true });
    const plan = await planReset(memDir, skillsDir);
    assert.ok(!plan.archiveTargets.some(f => f.includes('_archive_earlier')), 'must not re-archive an archive');
    assert.ok(!plan.archiveTargets.some(f => f.includes('Historical Memory')), 'must not touch Historical Memory');
});

test('performReset moves live state into a timestamped archive and reseeds Day 0', async () => {
    const { memDir, skillsDir } = await seed();
    await performReset(memDir, skillsDir);

    // Live journal/ledger/embeddings are gone from the top level.
    const live = await fs.readdir(memDir);
    assert.ok(!live.includes('journal_1.md'));
    assert.ok(!live.includes('.embeddings.json'));
    assert.ok(!live.includes('ledger-5.jsonl'));
    assert.ok(!live.includes('decisions-5.jsonl'), 'flight-recorder data is archived with the world');

    // An archive folder exists and contains the old files.
    const archive = live.find(f => f.startsWith('_archive_'));
    assert.ok(archive, 'archive folder created');
    const archived = await fs.readdir(path.join(memDir, archive));
    assert.ok(archived.includes('journal_1.md'));

    // Fresh templates written: empty stats, empty embeddings, Day-0 telemetry matrix.
    const stats = JSON.parse(await fs.readFile(path.join(memDir, '.stats.json'), 'utf-8'));
    assert.equal(stats.home, null);
    assert.equal(stats.homeSecured, false);
    assert.equal(stats.temporaryShelter, null);
    assert.equal(stats.deathCount, 0);
    assert.equal(stats.blocksMined, 0);
    const matrix = JSON.parse(await fs.readFile(path.join(memDir, '.telemetry-matrix.json'), 'utf-8'));
    assert.equal(matrix.day, 0);
    assert.deepEqual(matrix.actual_inventory, {});

    // skills/*.js is routed through the skills-archiving branch (inSkills), not the memory one.
    const liveSkills = await fs.readdir(skillsDir);
    assert.ok(!liveSkills.includes('night_moat.js'), 'skill file removed from top-level skills dir');
    const archivedSkills = await fs.readdir(path.join(memDir, archive, 'skills'));
    assert.ok(archivedSkills.includes('night_moat.js'), 'skill file archived under archive/skills');

    // Remaining reseed keys land with their blank templates.
    const habits = JSON.parse(await fs.readFile(path.join(memDir, '.habits.json'), 'utf-8'));
    assert.deepEqual(habits, {});
    const ledgerSummary = JSON.parse(await fs.readFile(path.join(memDir, '.ledger-summary.json'), 'utf-8'));
    assert.deepEqual(ledgerSummary, {});
    const lab = JSON.parse(await fs.readFile(path.join(memDir, '.lab.json'), 'utf-8'));
    assert.deepEqual(lab, { phase: 'idle' });

    // Ambitions & Atlas state resets with the world: no project, no places, ids restart.
    const projects = JSON.parse(await fs.readFile(path.join(memDir, '.projects.json'), 'utf-8'));
    assert.deepEqual(projects, { active: null, completed: [], abandoned: [] });
    const places = JSON.parse(await fs.readFile(path.join(memDir, '.places.json'), 'utf-8'));
    assert.deepEqual(places, { nextId: 1, places: [] });
    const infrastructure = JSON.parse(await fs.readFile(path.join(memDir, '.infrastructure.json'), 'utf-8'));
    assert.deepEqual(infrastructure, { assets: [] });
    const people = JSON.parse(await fs.readFile(path.join(memDir, '.people.json'), 'utf-8'));
    assert.deepEqual(people, { people: {} });
    const buildsite = JSON.parse(await fs.readFile(path.join(memDir, '.buildsite.json'), 'utf-8'));
    assert.equal(buildsite.blueprint, null, 'the build site resets with the world');
    assert.deepEqual(buildsite.completions, []);
});

test('performReset leaves the blueprints SUBDIRECTORY alone — designs persist across lives', async () => {
    const { memDir, skillsDir } = await seed();
    const bpDir = path.join(memDir, 'blueprints');
    await fs.mkdir(bpDir, { recursive: true });
    await fs.writeFile(path.join(bpDir, 'river_house.json'), '{"name":"river_house"}');
    await performReset(memDir, skillsDir);
    const kept = await fs.readFile(path.join(bpDir, 'river_house.json'), 'utf-8');
    assert.match(kept, /river_house/, 'architectural knowledge survives the wipe');
});

test('purge mode removes archives, historical imports, designs, live state, and generated skills', async () => {
    const { memDir, skillsDir } = await seed();
    const archive = path.join(memDir, '_archive_failed_run');
    const history = path.join(memDir, 'Historical Memory');
    const blueprints = path.join(memDir, 'blueprints');
    await fs.mkdir(archive, { recursive: true });
    await fs.mkdir(history, { recursive: true });
    await fs.mkdir(blueprints, { recursive: true });
    await fs.writeFile(path.join(archive, 'failure_reflection_1.md'), 'bad lesson');
    await fs.writeFile(path.join(history, 'legacy.txt'), 'old imported memory');
    await fs.writeFile(path.join(blueprints, 'false_home.json'), '{}');
    await fs.writeFile(path.join(skillsDir, 'bad_skill.js.broken'), 'broken');
    await fs.writeFile(path.join(memDir, '.future-memory-index'), 'stale unknown format');
    await fs.mkdir(path.join(skillsDir, '.backups'), { recursive: true });
    await fs.writeFile(path.join(skillsDir, '.backups', 'night_moat.js'), 'old generated skill');

    const plan = await planPurge(memDir, skillsDir);
    assert.ok(plan.purgeTargets.includes(archive));
    assert.ok(plan.purgeTargets.includes(history));
    assert.ok(plan.purgeTargets.includes(blueprints));
    assert.ok(plan.purgeTargets.some(target => target.endsWith('night_moat.js')));
    assert.ok(plan.purgeTargets.some(target => target.endsWith('bad_skill.js.broken')));
    assert.ok(plan.purgeTargets.some(target => target.endsWith('.future-memory-index')),
        'unknown memory formats cannot survive a full purge');
    assert.ok(plan.purgeTargets.some(target => target.endsWith('.backups')),
        'quarantined generated-skill backups cannot survive a full purge');

    const removed = await performPurge(memDir, skillsDir);
    assert.equal(removed.length, plan.purgeTargets.length);
    await assert.rejects(fs.access(archive));
    await assert.rejects(fs.access(history));
    assert.deepEqual(await fs.readdir(blueprints), [], 'learned blueprints restart empty');
    assert.deepEqual(await fs.readdir(skillsDir), [], 'generated and quarantined skills are gone');

    const live = await fs.readdir(memDir);
    assert.ok(live.some(name => /^journal_\d+_day0\.md$/.test(name)));
    assert.ok(!live.some(name => name.startsWith('_archive_')));
    assert.ok(!live.includes('.future-memory-index'));
    const journalName = live.find(name => /^journal_\d+_day0\.md$/.test(name));
    const journal = await fs.readFile(path.join(memDir, journalName), 'utf8');
    assert.match(journal, /no lived memories yet/i);
    assert.match(journal, /inherited knowledge/i);
});
