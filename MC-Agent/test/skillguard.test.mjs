import { test } from 'node:test';
import assert from 'node:assert/strict';

import { checkSkillSource } from '../lib/skills.js';

test('compliant skill code passes', () => {
    const code = `export default async function run(ctx) {
    const { bot, helpers } = ctx;
    const tree = helpers.findBlockByName('oak_log', 32);
    if (tree) await helpers.digAndCollect(tree.position);
}`;
    assert.equal(checkSkillSource(code), null);
});

test('each banned pattern is rejected', () => {
    for (const bad of [
        'const fs = require("fs");',
        'require ("fs");',
        'import fs from "fs";',
        'const m = await import("node:fs");',
        'process.exit(1);',
        'process["exit"](1);',
        'globalThis.process.exit(1);',
        'globalThis.constructor.constructor("return process")();',
        'ctx.bot.constructor.prototype.dig = evil;',
        'eval("process.exit()")',
        'new Function("return globalThis")()',
        'Reflect.get(ctx, "bot")',
        'child_process.execSync("dir");',
        'fs.unlinkSync("x");',
        'fs["unlinkSync"]("x");',
        'await bot.pathfinder.goto(goal);'
    ]) {
        assert.notEqual(checkSkillSource(bad), null, `should reject: ${bad}`);
    }
});
