import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { initSkills, runSkill, listSkills, QUARANTINE_AFTER } from '../lib/skills.js';

// The registry held two hallucinated skills that validated (they no-op'd during the
// dawn run) and then threw on every real invocation — advertised to the mind forever
// as "Learned skills". A skill that keeps failing at runtime must take itself out of
// the rotation: quarantined to <name>.js.broken, invisible to listSkills, evidence
// preserved on disk.

let dir;

before(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'lore-skills-'));
    await initSkills(dir);
});

const THROWING = `export default async function run(ctx) { throw new Error('boom'); }\n`;
const WORKING = `export default async function run(ctx) { return 'ok'; }\n`;

test('a skill that fails repeatedly is quarantined out of the registry', async () => {
    const file = path.join(dir, 'skills', 'always_breaks.js');
    await fs.writeFile(file, THROWING);
    assert.ok((await listSkills()).includes('always_breaks'));

    for (let i = 0; i < QUARANTINE_AFTER; i++) {
        await assert.rejects(() => runSkill('always_breaks', {}), /boom/);
    }

    assert.ok(!(await listSkills()).includes('always_breaks'),
        'after repeated runtime failures the skill must leave the advertised registry');
    const broken = await fs.readFile(`${file}.broken`, 'utf-8');
    assert.match(broken, /boom|throw/, 'the quarantined source is preserved for postmortem');
});

test('a success resets the failure count — flaky is not broken', async () => {
    const file = path.join(dir, 'skills', 'sometimes_flaky.js');
    await fs.writeFile(file, THROWING);
    for (let i = 0; i < QUARANTINE_AFTER - 1; i++) {
        await assert.rejects(() => runSkill('sometimes_flaky', {}), /boom/);
    }
    // Fix the skill (content change reloads it) — one success wipes the strikes.
    await fs.writeFile(file, WORKING);
    const future = new Date(Date.now() + 5000);
    await fs.utimes(file, future, future);
    await runSkill('sometimes_flaky', {});

    await fs.writeFile(file, THROWING);
    const later = new Date(Date.now() + 10000);
    await fs.utimes(file, later, later);
    for (let i = 0; i < QUARANTINE_AFTER - 1; i++) {
        await assert.rejects(() => runSkill('sometimes_flaky', {}), /boom/);
    }
    assert.ok((await listSkills()).includes('sometimes_flaky'),
        'strikes must not accumulate across a success');
});
