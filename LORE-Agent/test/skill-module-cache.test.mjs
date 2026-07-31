import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { initSkills, runSkill } from '../lib/skills.js';

const NAME = 'audit_module_cache_probe';
let FILE;

// Top-level module code runs exactly once per module INSTANCE, so this counter
// tells us how many distinct records the import created in Node's ESM registry.
const skillSource = (tag) => `globalThis.__skillLoads = (globalThis.__skillLoads || 0) + 1;
export default async function run(ctx) { return '${tag}'; }
`;

before(async () => {
    // Temp registry: a crashed test run once left this probe in the LIVE skills
    // dir, where it was advertised to the mind as a learned skill.
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'lore-skillcache-'));
    await initSkills(dir);
    FILE = path.join(dir, 'skills', `${NAME}.js`);
    globalThis.__skillLoads = 0;
});

after(async () => {
    delete globalThis.__skillLoads;
});

// A `?v=${Date.now()}` cache-buster mints a NEW module record on every call, and
// Node's ESM registry has no unload API — those records are never collected. With
// use_skill advertised on every planning cycle, an overnight run leaks hundreds.
test('repeated runSkill on an unchanged file reuses one module record', async () => {
    await fs.writeFile(FILE, skillSource('v1'));

    await runSkill(NAME, {});
    await runSkill(NAME, {});
    await runSkill(NAME, {});

    assert.equal(globalThis.__skillLoads, 1,
        `expected 1 module instantiation, got ${globalThis.__skillLoads} — each one is a permanent registry leak`);
});

// The cache-buster exists for a real reason: a rewritten skill must reload.
// Keying on content-change instead of wall-clock keeps that property.
test('a rewritten skill file is still picked up on the next run', async () => {
    await fs.writeFile(FILE, skillSource('v2'));
    // Force an unambiguous mtime change (filesystem timestamp granularity varies).
    const future = new Date(Date.now() + 5000);
    await fs.utimes(FILE, future, future);

    await runSkill(NAME, {});

    assert.equal(globalThis.__skillLoads, 2,
        'a rewritten skill did not reload — the Lab could never verify a rewrite');
});
