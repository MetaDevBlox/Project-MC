// The Skill Registry: procedural memory. LORE writes executable mineflayer skills,
// the executor runs them, runtime errors are piped back for debugging, and working
// skills are kept forever.

import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { withTimeout } from './util.js';
import * as llm from './llm.js';
import {
    transitionControlTransaction, TRANSACTION_MODE
} from './survival-control.js';
import { BASE_DIR } from './runtime-paths.js';

let SKILLS_DIR = path.join(BASE_DIR, 'skills');
const SKILL_TIMEOUT = 60000;
const MAX_DEBUG_ATTEMPTS = 3;

// A skill that keeps throwing at runtime takes itself out of the rotation. The
// registry held two hallucinated skills that validated (they silently no-op'd
// during the dawn run) and then failed every real invocation — advertised to the
// mind forever as "Learned skills". Quarantine renames to <name>.js.broken:
// invisible to listSkills, source preserved for postmortem.
export const QUARANTINE_AFTER = 3;
const _failStreaks = new Map(); // skill name -> consecutive runtime failures

// Composition: a skill may invoke another skill via ctx.helpers.useSkill — the
// compounding mechanism that turns a flat library into building blocks. The cap
// bounds cycles (a→b→a terminates) and runaway nesting alike.
export const MAX_SKILL_DEPTH = 3;

// Dawn skill validation drives the live bot, so it needs EXCLUSIVE control of the
// pathfinder. A bare flag is not enough: the body checks it once per iteration and
// then runs executeAction for up to 60s, so a flag raised mid-action leaves both
// drivers issuing goals — and mineflayer-pathfinder rejects any in-flight goto()
// with GoalChanged the moment a second setGoal lands. That surfaces as a phantom
// action failure which then poisons the ledger and the habit tree.
// Validation must therefore ACQUIRE control: raise the flag (stopping the body
// from starting anything new), then wait for the current action to actually end.
let validationInFlight = false;
let bodyBusy = false;

export function isValidating() { return validationInFlight; }

// Called by the body loop to bracket each executeAction call.
export function markBodyBusy(busy) { bodyBusy = busy; }

// Default ceiling exceeds the longest action timeout (corpse run, 60s) so a normal
// action is always given the chance to finish on its own.
export async function acquireBotControl(timeoutMs = 70000, {
    bodyAlreadyOwns = false
} = {}) {
    validationInFlight = true;              // stop the body taking a NEW action
    // write_skill is itself executed by the body loop. Waiting for bodyBusy to
    // become false from inside that action is a circular wait: the body cannot
    // finish until validation returns, and validation waits for the body to finish.
    // In that path the caller already owns the only body/navigation transaction.
    if (bodyAlreadyOwns) return;
    const deadline = Date.now() + timeoutMs;
    while (bodyBusy && Date.now() < deadline) {
        await new Promise(r => setTimeout(r, 200));
    }
    if (bodyBusy) {
        // Never leave the flag raised on failure — that would park the body forever.
        validationInFlight = false;
        throw new Error('body did not yield control within timeout — skipping validation');
    }
}

export function releaseBotControl() { validationInFlight = false; }

// baseDir override mirrors initLedger: tests point the registry at a temp dir so
// probe skills can never leak into the live registry the mind reads.
export async function initSkills(baseDir = BASE_DIR) {
    SKILLS_DIR = path.join(baseDir, 'skills');
    _failStreaks.clear();
    await fs.mkdir(SKILLS_DIR, { recursive: true });
}

export async function listSkills() {
    try {
        const files = await fs.readdir(SKILLS_DIR);
        return files.filter(f => f.endsWith('.js')).map(f => f.replace(/\.js$/, ''));
    } catch (err) {
        // An unreadable registry looks identical to an empty one from the prompt's
        // side — the mind would silently conclude it has no skills. Say so.
        if (err.code !== 'ENOENT') console.warn('🧠 Skill registry unreadable:', err.message);
        return [];
    }
}

function skillPath(name) {
    // Slug-sanitize: skill names come from the LLM
    const safe = name.toLowerCase().replace(/[^a-z0-9_-]/g, '_').slice(0, 40);
    return path.join(SKILLS_DIR, `${safe}.js`);
}

export async function runSkill(name, ctx, { depth = 0, args = {} } = {}) {
    if (depth >= MAX_SKILL_DEPTH) {
        throw new Error(`skill recursion depth cap (${MAX_SKILL_DEPTH}) hit at '${name}' — flatten the composition`);
    }
    const file = skillPath(name);
    try {
        await fs.access(file);
    } catch {
        console.log(`🧠 Skill '${name}' does not exist yet.`);
        return false;
    }
    console.log(`🧠 Running skill: ${name}${depth ? ` (nested, depth ${depth})` : ''}`);
    try {
        // Cache-bust on CONTENT change only. A Date.now() key mints a fresh module
        // record per invocation and Node's ESM registry has no unload API, so every
        // use_skill would leak a module plus its compiled code for the whole run.
        // mtime still reloads a rewritten skill, which is the only case that needs it.
        const { mtimeMs } = await fs.stat(file);
        const mod = await import(pathToFileURL(file).href + '?v=' + mtimeMs);
        if (typeof mod.default !== 'function') throw new Error(`skill ${name} has no default export function`);
        // Inject the composition helper over the caller's helpers: nested calls
        // re-enter runSkill with the ORIGINAL ctx and an incremented depth.
        const composed = {
            ...ctx,
            helpers: {
                ...(ctx?.helpers ?? {}),
                useSkill: (n, a) => runSkill(n, ctx, { depth: depth + 1, args: a ?? {} })
            }
        };
        await withTimeout(mod.default(composed, args ?? {}), SKILL_TIMEOUT, `skill ${name}`);
    } catch (err) {
        // Validation failures (writeSkill/rewriteSkill attempts) are the debug loop
        // doing its job — only real in-life invocations accumulate strikes. And in a
        // composition, blame sticks to the skill that actually threw: a healthy
        // composite must not be quarantined for its dependency's crime.
        if (!validationInFlight) {
            const alreadyBlamed = err && typeof err === 'object' && err.skillBlamed;
            if (!alreadyBlamed) {
                if (err && typeof err === 'object') err.skillBlamed = name;
                const strikes = (_failStreaks.get(name) ?? 0) + 1;
                _failStreaks.set(name, strikes);
                if (strikes >= QUARANTINE_AFTER) {
                    _failStreaks.delete(name);
                    await fs.rename(file, `${file}.broken`).catch(() => {});
                    console.warn(`🧠 Skill '${name}' failed ${strikes} runs in a row — QUARANTINED to ${path.basename(file)}.broken.`);
                }
            }
        }
        throw err;
    }
    _failStreaks.delete(name); // a success wipes the strikes — flaky is not broken
    console.log(`🧠 Skill '${name}' completed.`);
    return true;
}

const API_DOCS = `
The skill file must be an ES module with exactly this shape:

export default async function run(ctx, args) {
    const { bot, goals, Vec3, helpers } = ctx;
    // args: the plain object passed by use_skill or by a calling skill (may be {})
    // your code
}

Available in ctx:
- bot: the full mineflayer bot (bot.entity.position, bot.inventory.items(), bot.dig(block), bot.equip(item,'hand'), bot.placeBlock(ref,faceVec), bot.chat(msg), bot.findBlock({matching, maxDistance}), bot.blockAt(pos))
- goals: coordinate goal constructors for helper-compatible calculations; skills must not access bot.pathfinder directly
- Vec3: vector class, new Vec3(x, y, z)
- helpers.sleep(ms)
- helpers.log(message) — console logging
- helpers.chat(message) — say something in game chat
- await helpers.gotoXZ(x, z) — walk to coordinates
- await helpers.gotoBlock(pos) — walk adjacent to a block position
- await helpers.digAndCollect(pos) — walk to, dig, and collect a block
- helpers.findBlockByName(name, maxDistance) — nearest block, e.g. findBlockByName('oak_log', 32)
- await helpers.craftItem(name, count, useTable) — craft; useTable=true for 3x3 recipes
- helpers.invCount(name) — how many of an item we hold
- helpers.invItem(predicate) — find inventory item, e.g. invItem(i => i.name.endsWith('_sword'))
- await helpers.equipByName(name) — equip item to hand, returns false if not held
- await helpers.tryEat() — eat if hungry and food is held
- await helpers.useSkill(name, argsObj) — run another learned skill as a building
  block (depth-capped). Compose small proven skills into bigger routines.

Rules: keep it under 40 lines, use await on all async calls, never use require/import,
never use infinite loops, always cap loops (e.g. for up to 5 iterations).
`;

function extractCode(raw) {
    const fenced = raw.match(/```(?:javascript|js)?\s*([\s\S]*?)```/);
    const code = fenced ? fenced[1] : raw;
    return code.trim();
}

// Static guard: generated code may only use the ctx API — no module system,
// no process, no filesystem. Violations count as failed attempts.
const BANNED_PATTERNS = [
    [/\brequire\s*\(/, 'require()'],
    [/\bimport\b/, 'import'],             // static, dynamic import(), and import.meta
    [/\bprocess\s*[.[]/, 'process.*'],    // dot or bracket access
    [/\bglobalThis\b/, 'globalThis'],     // do not reach the host global object
    [/\bglobal\s*[.[]/, 'global.*'],
    [/\b(?:Function|eval)\s*(?:\.|\(|\[)/, 'dynamic code evaluation'],
    [/\b(?:WebAssembly|Reflect|Proxy|Buffer|module)\b/, 'host/runtime escape'],
    [/\b(?:constructor|prototype)\b/, 'prototype escape'],
    [/\b(?:fetch|setImmediate|setInterval|setTimeout)\s*\(/, 'host scheduling/network'],
    [/child_process/, 'child_process'],
    [/\bfs\s*[.[]/, 'fs.*'],              // dot or bracket access
    [/\.pathfinder\b/, 'direct pathfinder access'] // navigation executive owns all goals
];

export function checkSkillSource(code) {
    for (const [re, label] of BANNED_PATTERNS) {
        if (re.test(code)) return label;
    }
    return null;
}

export async function writeSkill(name, goal, ctx, {
    bodyAlreadyOwns: _bodyAlreadyOwns = false
} = {}) {
    console.log(`🧠 Writing new skill '${name}': ${goal}`);
    let lastCode = null;
    let lastError = null;
    let succeeded = false;

    try {
        for (let attempt = 1; attempt <= MAX_DEBUG_ATTEMPTS; attempt++) {
            const user = lastError
                ? `Your previous skill code failed. Fix it.\n\nPREVIOUS CODE:\n${lastCode}\n\nRUNTIME ERROR:\n${lastError}\n\nRewrite the complete corrected skill file. Reply with ONLY a javascript code block.`
                : `Write a Minecraft bot skill named "${name}".\nGoal of the skill: ${goal}\n\n${API_DOCS}\n\nReply with ONLY a javascript code block containing the complete skill file.`;

            const raw = await llm.chat({
                system: 'You are an expert mineflayer bot programmer. You write small, robust, self-contained skill modules.',
                user,
                maxTokens: 700
            });
            const code = extractCode(raw);
            if (!code.includes('export default')) {
                lastCode = code;
                lastError = 'Code must be an ES module with "export default async function run(ctx)"';
                continue;
            }

            const banned = checkSkillSource(code);
            if (banned) {
                lastCode = code;
                lastError = `Forbidden code (${banned}) — use ONLY the ctx API described in the instructions.`;
                continue;
            }

            const file = skillPath(name);
            await fs.writeFile(file, code);
            try {
                transitionControlTransaction(TRANSACTION_MODE.SKILL_VALIDATING);
                // Validation is a new exclusive phase. The authoring body releases
                // its busy flag before generated code is allowed to acquire the bot.
                markBodyBusy(false);
                // Exclusive control BEFORE running generated code — it drives the same
                // pathfinder the body loop is using.
                await acquireBotControl(70000);
            } catch (err) {
                // Not a code failure: never feed this back to the model as one, or it
                // will "fix" working code. Abandon; the finally-block unlink cleans up.
                console.log(`🧠 Skill '${name}': ${err.message}`);
                break;
            }
            try {
                await runSkill(name, ctx);
                // Deliberately NOT a Breakthrough yet: "ran without throwing" once
                // recorded a hallucinated mechanic as verified fact in the vault.
                // The body loop celebrates a skill only after a measurably
                // productive use_skill lands in the ledger.
                succeeded = true;
                console.log(`🧠 Skill '${name}' validated — saved to registry (attempt ${attempt}). It becomes a breakthrough once it measurably produces.`);
                return true;
            } catch (err) {
                lastCode = code;
                lastError = (err.stack || err.message || String(err)).split('\n').slice(0, 6).join('\n');
                console.log(`🧠 Skill '${name}' attempt ${attempt} failed: ${err.message}`);
            } finally {
                releaseBotControl();
            }
        }
    } finally {
        if (!succeeded) {
            await fs.unlink(skillPath(name)).catch(() => {});
            console.log(`🧠 Gave up on skill '${name}' — not saved.`);
        }
    }
    return false;
}

export async function deleteSkill(name) {
    await fs.unlink(skillPath(name)).catch(() => {});
}

// Function, not a const: SKILLS_DIR is switchable at init time (tests), so the
// backup location must follow it.
const backupDir = () => path.join(SKILLS_DIR, '.backups');

export async function restoreLatestBackup(name) {
    const base = path.basename(skillPath(name), '.js');
    try {
        const files = (await fs.readdir(backupDir())).filter(f => f.startsWith(`${base}-`)).sort();
        if (!files.length) return false;
        await fs.copyFile(path.join(backupDir(), files[files.length - 1]), skillPath(name));
        console.log(`🧠 Restored '${name}' from backup.`);
        return true;
    } catch { return false; }
}

// Rewrite ONE existing generated skill, informed by its measured performance.
// The current version is backed up first and restored if every attempt fails —
// a working skill can never be lost to a bad rewrite.
export async function rewriteSkill(name, improvementGoal, ctx, statsText) {
    const file = skillPath(name);
    let original;
    try { original = await fs.readFile(file, 'utf-8'); } catch {
        console.log(`🧠 Cannot rewrite '${name}' — no such skill.`);
        return false;
    }
    await fs.mkdir(backupDir(), { recursive: true });
    await fs.writeFile(path.join(backupDir(), `${path.basename(file, '.js')}-${Date.now()}.js`), original);

    let lastCode = original;
    let lastError = null;
    let succeeded = false;
    try {
        for (let attempt = 1; attempt <= MAX_DEBUG_ATTEMPTS; attempt++) {
            const user = `Improve an existing Minecraft bot skill named "${name}".
Improvement goal: ${improvementGoal}
Measured performance of the current version: ${statsText || 'no data yet'}

CURRENT CODE:
${lastCode}
${lastError ? `\nYOUR LAST REWRITE FAILED WITH:\n${lastError}\n` : ''}
${API_DOCS}

Reply with ONLY a javascript code block containing the complete improved skill file.`;

            const raw = await llm.chat({
                system: 'You are an expert mineflayer bot programmer. You write small, robust, self-contained skill modules.',
                user,
                maxTokens: 700
            });
            const code = extractCode(raw);
            if (!code.includes('export default')) {
                lastCode = code;
                lastError = 'Code must be an ES module with "export default async function run(ctx)"';
                continue;
            }
            const banned = checkSkillSource(code);
            if (banned) {
                lastCode = code;
                lastError = `Forbidden code (${banned}) — use ONLY the ctx API described in the instructions.`;
                continue;
            }
            await fs.writeFile(file, code);
            try {
                await acquireBotControl();
            } catch (err) {
                // Handover failure, not a code failure — abandon and let the finally
                // block restore the original working skill.
                console.log(`🧠 Rewrite of '${name}': ${err.message}`);
                break;
            }
            try {
                await runSkill(name, ctx);
                console.log(`🧠 Skill '${name}' rewrite verified (attempt ${attempt}).`);
                succeeded = true;
                return true;
            } catch (err) {
                lastCode = code;
                lastError = (err.stack || err.message || String(err)).split('\n').slice(0, 6).join('\n');
                console.log(`🧠 Rewrite of '${name}' attempt ${attempt} failed: ${err.message}`);
            } finally {
                releaseBotControl();
            }
        }
    } finally {
        if (!succeeded) {
            await fs.writeFile(file, original).catch(() => {});
            console.log(`🧠 Rewrite of '${name}' did not complete — original restored.`);
        }
    }
    return false;
}
