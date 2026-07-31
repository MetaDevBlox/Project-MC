// The Lab: one deliberate experiment per in-game day. At dawn it reads the ledger,
// proposes a hypothesis (a NEW skill, or a rewrite of ONE existing generated skill),
// tracks trials, and adopts only what measurably beats the baseline. Adopted
// experiments become breakthrough memories — the emergent-novelty record.

import fs from 'node:fs/promises';
import path from 'node:path';
import * as llm from './llm.js';
import * as ledger from './ledger.js';
import { listSkills, writeSkill, rewriteSkill, deleteSkill, restoreLatestBackup } from './skills.js';
import { logBreakthrough } from './memory.js';
import { allGreen } from './drives.js';
import { isHostileTime } from './telemetry.js';
import { isSealedIn } from './actions.js';
import { getLastDeath } from './stats.js';

const LAB_FILE = path.join(process.cwd(), 'memory', '.lab.json');
const MAX_TRIALS = 3;
const MAX_AGE_DAYS = 2;

let lab = { phase: 'idle' };

export async function initLab() {
    try { lab = JSON.parse(await fs.readFile(LAB_FILE, 'utf-8')); } catch { lab = { phase: 'idle' }; }
}

async function save() {
    try { await fs.writeFile(LAB_FILE, JSON.stringify(lab)); } catch { /* best effort */ }
}

const HYPOTHESIS_SCHEMA = {
    type: 'object',
    properties: {
        hypothesis: { type: 'string' },
        kind: { type: 'string', enum: ['skill_new', 'skill_rewrite'] },
        name: { type: 'string' },
        goal: { type: 'string' },
        baselineAction: { type: 'string' }
    },
    required: ['hypothesis', 'kind', 'name', 'goal', 'baselineAction']
};

const VERDICT_SCHEMA = {
    type: 'object',
    properties: {
        verdict: { type: 'string', enum: ['adopt', 'reject'] },
        reason: { type: 'string' }
    },
    required: ['verdict', 'reason']
};

// Coded baseline comparison. The archived run ADOPTED a hallucinated lava-crouch
// mechanic whose trial "yield" was incidental digging — because the beat-the-
// baseline judgment was delegated to the 3B's opinion. Improvement is now decided
// in code: better on a primary metric, without buying it with the agent's health.
export function beatsBaseline(stats, baseline) {
    if (!baseline) return true; // nothing to beat — the floors and the LLM verdict stand alone
    const damageOk = stats.damagePerTry <= baseline.damagePerTry + 1;
    return damageOk && (stats.yieldPerMin > baseline.yieldPerMin
        || stats.productiveRate > baseline.productiveRate);
}

// Pure adopt/reject floors — exported for tests. The LLM may only adopt what
// actually ran, worked at least once, killed nobody, and measurably beats its
// baseline; everything else is rejected regardless of its opinion. The LLM keeps
// a veto (it can reject good numbers), never a pardon.
export function decideVerdict(stats, trials, llmVerdict, baseline = null) {
    if (!stats || trials < 1 || stats.productiveRate <= 0) return 'reject';
    if (stats.deaths > 0) return 'reject'; // windowed deaths are real now — lethal experiments never adopt
    if (!beatsBaseline(stats, baseline)) return 'reject';
    return llmVerdict === 'adopt' ? 'adopt' : 'reject';
}

// Pure kind normalization — exported for tests. A "rewrite" of a skill that doesn't
// exist is really a new skill; a "new" skill whose name already exists is really a
// rewrite (and MUST route through rewriteSkill's backup, or a failed generation
// would delete the existing working skill via writeSkill's cleanup unlink).
export function normalizeKind(kind, name, skills) {
    if (kind === 'skill_rewrite' && !skills.includes(name)) return 'skill_new';
    if (kind === 'skill_new' && skills.includes(name)) return 'skill_rewrite';
    return kind;
}

// The advertisement the mind sees — only when gear standards are green and it's safe.
export function experimentPromptLine(bot) {
    if (lab.phase !== 'active') return null;
    if (!allGreen()) return null;
    if (isHostileTime(bot) && !isSealedIn(bot)) return null;
    return `Experiment in progress: use_skill ${lab.name} when conditions feel safe — `
        + `hypothesis: ${lab.hypothesis} (trial ${lab.trials ?? 0}/${MAX_TRIALS})`;
}

let reviewInFlight = false;

export async function dawnReview(bot, ctx, today) {
    if (reviewInFlight) {
        console.log('🧪 Previous dawn review still running — skipping this dawn.');
        return;
    }
    reviewInFlight = true;
    try {
        if (lab.phase === 'active') await judge(today);
        else await propose(ctx, today);
    } catch (err) {
        if (lab.phase === 'active') {
            console.log(`🧪 Lab error during judging — experiment stays active for re-judging next dawn (never silently adopted): ${err.message}`);
        } else {
            console.log(`🧪 Lab error during proposal — back to idle: ${err.message}`);
            lab = { phase: 'idle' };
        }
        await save();
    } finally {
        reviewInFlight = false;
    }
}

async function propose(ctx, today) {
    const skills = await listSkills();
    const lastDeath = getLastDeath();
    const memDir = path.join(process.cwd(), 'memory');
    const pastExperiments = (await fs.readdir(memDir).catch(() => []))
        .filter(f => f.startsWith('experiment_') && f.endsWith('.md'))
        .map(f => f.slice('experiment_'.length, -'.md'.length));
    const user = `You are reviewing your own performance data to design ONE experiment for today.

--- WORST-PERFORMING ACTIONS (your ledger) ---
${ledger.formatForPrompt(3)}

--- YOUR EXISTING LEARNED SKILLS ---
${skills.length ? skills.join(', ') : 'none yet'}
--- PAST EXPERIMENTS (already tried — do NOT propose these names again) ---
${pastExperiments.slice(-5).join(', ') || 'none'}
${lastDeath ? `\n--- MOST RECENT DEATH ---\nAt X:${lastDeath.x} Y:${lastDeath.y} Z:${lastDeath.z}: ${lastDeath.cause || 'unknown'}` : ''}

Propose ONE experiment as JSON:
- kind "skill_new": invent a NEW tactic as a skill (snake_case name NOT in the skill list)
- kind "skill_rewrite": improve ONE existing skill from the list above (name must match exactly)
- hypothesis: one sentence — what you believe will improve, and why
- goal: one clear sentence describing exactly what the skill should do
- baselineAction: the exact ledger name of the action this should beat`;

    const raw = await llm.chat({
        system: 'You are an experimental survival strategist for an autonomous Minecraft agent.',
        user, maxTokens: 300, format: HYPOTHESIS_SCHEMA
    });
    let h;
    try { h = JSON.parse(raw); } catch {
        console.log('🧪 Unparseable hypothesis — skipping today.');
        return;
    }
    if (pastExperiments.includes(h.name)) {
        console.log(`🧪 '${h.name}' was already tried — skipping today's experiment.`);
        return;
    }
    const kind = normalizeKind(h.kind, h.name, skills);
    console.log(`🧪 Experiment hypothesis (${kind} "${h.name}"): ${h.hypothesis}`);
    const ok = kind === 'skill_rewrite'
        ? await rewriteSkill(h.name, h.goal, ctx, ledger.formatStats(ledger.statsFor(`skill:${h.name}`)))
        : await writeSkill(h.name, h.goal, ctx);
    if (!ok) {
        console.log('🧪 Skill generation failed — experiment abandoned for today.');
        await fs.writeFile(path.join(memDir, `experiment_${h.name}.md`),
            `## 🧪 Experiment: ${h.name} (generation_failed)\nHypothesis: ${h.hypothesis}\nSkill generation failed after all attempts — do not re-propose.`).catch(() => {});
        return;
    }
    lab = {
        phase: 'active', kind, name: h.name, hypothesis: h.hypothesis,
        baselineAction: h.baselineAction, baseline: ledger.statsFor(h.baselineAction),
        startedDay: today, trials: 0
    };
    await save();
    console.log(`🧪 Experiment ACTIVE: ${lab.name} vs baseline ${lab.baselineAction}.`);
}

async function judge(today) {
    const trials = await ledger.countTrials(`skill:${lab.name}`, lab.startedDay);
    lab.trials = trials;
    const age = today - lab.startedDay;
    if (trials < MAX_TRIALS && age < MAX_AGE_DAYS) {
        await save(); // still collecting data
        return;
    }
    const stats = await ledger.statsSince(`skill:${lab.name}`, lab.startedDay);
    let llmVerdict = 'reject';
    let reason = 'experiment never ran productively';
    if (stats && trials >= 1 && stats.productiveRate > 0) {
        const raw = await llm.chat({
            system: 'You judge experiments with numbers, not hope.',
            user: `Experiment "${lab.name}" — hypothesis: ${lab.hypothesis}
Baseline (${lab.baselineAction}): ${ledger.formatStats(lab.baseline)}
Experiment results over ${trials} trial(s): ${ledger.formatStats(stats)}
Adopt only if the experiment measurably beats the baseline. Reply as JSON.`,
            maxTokens: 150, format: VERDICT_SCHEMA
        });
        try { ({ verdict: llmVerdict, reason } = JSON.parse(raw)); } catch {
            llmVerdict = 'reject'; reason = 'unparseable verdict';
        }
    }
    const final = decideVerdict(stats, trials, llmVerdict, lab.baseline);
    if (final === 'adopt') {
        console.log(`🧪 EXPERIMENT ADOPTED: ${lab.name} — ${reason}`);
        await logBreakthrough(`experiment-${lab.name}`,
            `## 🏆 Breakthrough: experiment "${lab.name}" adopted\nHypothesis: ${lab.hypothesis}\n`
            + `Baseline (${lab.baselineAction}): ${ledger.formatStats(lab.baseline)}\n`
            + `Results: ${ledger.formatStats(stats)}\nVerdict: ${reason}`);
    } else {
        console.log(`🧪 Experiment rejected: ${lab.name} — ${reason}`);
        if (lab.kind === 'skill_rewrite') await restoreLatestBackup(lab.name);
        else await deleteSkill(lab.name);
    }
    await fs.writeFile(path.join(process.cwd(), 'memory', `experiment_${lab.name}.md`),
        `## 🧪 Experiment: ${lab.name} (${final})\nHypothesis: ${lab.hypothesis}\nTrials: ${trials}\n`
        + `Baseline (${lab.baselineAction}): ${ledger.formatStats(lab.baseline)}\n`
        + `Results: ${ledger.formatStats(stats)}\nWhy: ${reason}`).catch(() => {});
    lab = { phase: 'idle' };
    await save();
}
