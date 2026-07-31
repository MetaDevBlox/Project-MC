import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { initSkills, runSkill, listSkills, MAX_SKILL_DEPTH } from '../lib/skills.js';

// Skill composition — Voyager's compounding trick: a learned skill becomes a
// building block inside bigger ones. ctx.helpers.useSkill(name, args) invokes
// another skill, depth-capped so cycles terminate; skills receive an args object
// as a second parameter (old arg-less skills keep working).

let dir;

async function writeSkillFile(name, source) {
    await fs.writeFile(path.join(dir, 'skills', `${name}.js`), source);
}

before(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'lore-compose-'));
    await initSkills(dir);
});

test('a skill can invoke another skill through ctx.helpers.useSkill', async () => {
    globalThis.__composeTrace = [];
    await writeSkillFile('inner_step', `export default async function run(ctx, args) {
        globalThis.__composeTrace.push('inner:' + (args?.tag ?? 'none'));
    }`);
    await writeSkillFile('outer_plan', `export default async function run(ctx, args) {
        globalThis.__composeTrace.push('outer');
        await ctx.helpers.useSkill('inner_step', { tag: 'from-outer' });
    }`);
    await runSkill('outer_plan', { helpers: {} });
    assert.deepEqual(globalThis.__composeTrace, ['outer', 'inner:from-outer']);
    delete globalThis.__composeTrace;
});

test('args reach a skill as its second parameter', async () => {
    await writeSkillFile('echo_args', `export default async function run(ctx, args) {
        globalThis.__echo = args;
    }`);
    await runSkill('echo_args', { helpers: {} }, { args: { depth: 12, ore: 'iron' } });
    assert.deepEqual(globalThis.__echo, { depth: 12, ore: 'iron' });
    delete globalThis.__echo;
});

test('recursion is depth-capped so a cycle terminates instead of spinning', async () => {
    await writeSkillFile('ouroboros', `export default async function run(ctx) {
        await ctx.helpers.useSkill('ouroboros');
    }`);
    await assert.rejects(() => runSkill('ouroboros', { helpers: {} }), /depth|recursion/i,
        'a self-calling skill must hit the cap, not hang the agent');
    assert.ok(MAX_SKILL_DEPTH >= 2 && MAX_SKILL_DEPTH <= 4, 'cap is small and sane');
});

test('quarantine blames the skill that actually broke, not its healthy caller', async () => {
    await writeSkillFile('fragile_part', `export default async function run(ctx) {
        throw new Error('inner boom');
    }`);
    await writeSkillFile('sturdy_composite', `export default async function run(ctx) {
        await ctx.helpers.useSkill('fragile_part');
    }`);
    for (let i = 0; i < 3; i++) {
        await assert.rejects(() => runSkill('sturdy_composite', { helpers: {} }), /inner boom/);
    }
    const skills = await listSkills();
    assert.ok(!skills.includes('fragile_part'), 'the broken inner skill is quarantined');
    assert.ok(skills.includes('sturdy_composite'),
        'the composite only failed because its dependency broke — it keeps its place');
});

test('use_skill forwards extra plan args to the skill (wiring)', async () => {
    const src = await fs.readFile(new URL('../lib/actions.js', import.meta.url), 'utf-8');
    assert.match(src, /runSkill\(name,\s*buildSkillContext\(bot\),\s*\{\s*args:/,
        'the mind can parameterize its learned skills');
});

test('the skill-authoring docs teach composition and args (wiring)', async () => {
    const src = await fs.readFile(new URL('../lib/skills.js', import.meta.url), 'utf-8');
    assert.match(src, /run\(ctx, args\)/, 'API docs show the two-parameter signature');
    assert.match(src, /useSkill\(name/, 'API docs document the composition helper');
});
