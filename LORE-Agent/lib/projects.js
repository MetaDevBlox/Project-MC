// The Ledger of Ambitions: the agent's own multi-day project, persisted as
// structured state so ambition survives restarts, deaths, and days. Code owns
// structure, persistence, and PROOF; the LLM owns choice — it proposes, reviews,
// completes, and abandons its own projects at dawn. Completion is a claim about
// the world, and claims meet floors (the Lab-adoption doctrine): a project is
// complete only when every milestone is actually done.
//
// The progression ladder is EMERGENT by design (user decision): nothing in this
// module — comments included, a test enforces it — names a target for the agent
// to build toward. The proposal evidence is its own completed history plus "aim a
// bit bigger than last time"; progression grows from memory, not a quest system.

import fs from 'node:fs/promises';
import path from 'node:path';
import * as llm from './llm.js';
import { atomicWriteJSON } from './util.js';
import { getHome } from './stats.js';
import { isPlaceable } from './actions.js';
import { hasPlaceType, knownPlaces } from './places.js';
import { hasBuilt } from './architecture.js';
import { logBreakthrough } from './memory.js';
import { BASE_DIR, DATA_DIR } from './runtime-paths.js';

let projectsFile = path.join(DATA_DIR, '.projects.json');
let state = { active: null, completed: [], abandoned: [] };

export const MILESTONES_MIN = 2;
export const MILESTONES_MAX = 6;
const COMPLETED_CAP = 12;
const ABANDONED_CAP = 8;
const TITLE_MAX = 60, WHY_MAX = 100, STEP_MAX = 70, REASON_MAX = 80;

export async function initProjects(baseDir = BASE_DIR) {
    projectsFile = path.join(baseDir, 'memory', '.projects.json');
    state = { active: null, completed: [], abandoned: [] };
    await fs.mkdir(path.dirname(projectsFile), { recursive: true }).catch(() => {});
    try {
        const loaded = JSON.parse(await fs.readFile(projectsFile, 'utf-8'));
        if (loaded && typeof loaded === 'object' && !Array.isArray(loaded)) {
            state = {
                active: loaded.active ?? null,
                completed: Array.isArray(loaded.completed) ? loaded.completed : [],
                abandoned: Array.isArray(loaded.abandoned) ? loaded.abandoned : []
            };
        }
    } catch { /* first run */ }
}

function save() { return atomicWriteJSON(projectsFile, state).catch(() => { /* best effort */ }); }

export function getActive() { return state.active; }
export function completedTitles() { return state.completed.map(c => c.title); }

// Test hook: install an active project directly (persistence round-trips).
export function _setActiveForTest(project) { state.active = project; save(); }

// --- Proof grammar ----------------------------------------------------------------
// item matching is EXACT unless the target is a reserved family keyword. A naked
// endsWith was rejected in review: "cobblestone".endsWith("stone") is true, so
// item:stone:40 would falsely pass on cobblestone — a completion-floor bypass.
export const ITEM_FAMILIES = {
    planks: '_planks', log: '_log', wool: '_wool',
    bed: '_bed', sword: '_sword', pickaxe: '_pickaxe'
};

export function parseProof(s) {
    const t = String(s ?? '').trim().toLowerCase();
    if (!t || t === 'none') return null;
    let m = t.match(/^item:([a-z0-9_]+):(\d+)$/);
    if (m && +m[2] >= 1) return { kind: 'item', name: m[1], count: +m[2] };
    m = t.match(/^blocks:(\d+)$/);
    if (m && +m[1] >= 1) return { kind: 'blocks', count: +m[1] };
    if (t === 'home') return { kind: 'home' };
    m = t.match(/^place:([a-z0-9_]+)$/);
    if (m) return { kind: 'place', type: m[1] };
    m = t.match(/^built:([a-z0-9_-]+)$/);
    if (m) return { kind: 'built', name: m[1] };
    return null; // unknown kinds are LLM-judged, never trusted
}

export function itemMatches(itemName, targetName) {
    if (itemName === targetName) return true;
    const suffix = ITEM_FAMILIES[targetName];
    return !!suffix && itemName.endsWith(suffix);
}

export function proofMet(proof, bot) {
    if (!proof) return false;
    try {
        switch (proof.kind) {
            case 'item':
                return bot.inventory.items()
                    .filter(i => itemMatches(i.name, proof.name))
                    .reduce((n, i) => n + i.count, 0) >= proof.count;
            case 'blocks':
                return bot.inventory.items()
                    .filter(i => isPlaceable(i.name))
                    .reduce((n, i) => n + i.count, 0) >= proof.count;
            case 'home':
                return !!getHome();
            case 'place':
                return hasPlaceType(proof.type);
            case 'built':
                return hasBuilt(proof.name);
            default:
                return false;
        }
    } catch { return false; }
}

// --- Proposal sanitization --------------------------------------------------------
export function clampProject(raw, day) {
    if (!raw || typeof raw !== 'object') return null;
    const title = String(raw.title ?? '').trim().slice(0, TITLE_MAX);
    const why = String(raw.why ?? '').trim().slice(0, WHY_MAX);
    const milestones = (Array.isArray(raw.milestones) ? raw.milestones : [])
        .map(m => ({
            step: String(m?.step ?? '').trim().slice(0, STEP_MAX),
            proof: parseProof(m?.proof) ? String(m.proof).trim().toLowerCase() : 'none',
            done: false,
            doneDay: null
        }))
        .filter(m => m.step)
        .slice(0, MILESTONES_MAX);
    if (!title || milestones.length < MILESTONES_MIN) return null;
    return { title, why, milestones, startedDay: day, updatedDay: day };
}

// --- Dawn review application (pure) -----------------------------------------------
export function applyReview(s, decision, day) {
    const project = s.active;
    if (!project) return { state: s, outcome: 'no-active' };
    const marks = Array.isArray(decision?.milestones_now_done) ? decision.milestones_now_done : [];
    for (const idx of marks) {
        const m = project.milestones[idx];
        // Only LLM-judged (proof-less) milestones are the model's to mark — code
        // proofs are code's alone (autoMarkProofs).
        if (m && !m.done && !parseProof(m.proof)) { m.done = true; m.doneDay = day; }
    }
    project.updatedDay = day;
    const allDone = project.milestones.every(m => m.done);
    let verdict = decision?.decision;
    if (verdict === 'complete' && !allDone) verdict = 'continue'; // completion floor
    if (verdict === 'complete') {
        s.completed.push({ title: project.title, startedDay: project.startedDay, completedDay: day });
        while (s.completed.length > COMPLETED_CAP) s.completed.shift();
        s.active = null;
        return { state: s, outcome: 'completed' };
    }
    if (verdict === 'abandon') {
        s.abandoned.push({ title: project.title, reason: String(decision?.note ?? '').slice(0, REASON_MAX), day });
        while (s.abandoned.length > ABANDONED_CAP) s.abandoned.shift();
        s.active = null;
        return { state: s, outcome: 'abandoned' };
    }
    return { state: s, outcome: 'continued' };
}

// Code-verified progress: mark every proof-met milestone done. Runs at dawn
// before the LLM review so the model reviews reality, not its own memory.
export function autoMarkProofs(bot, day) {
    const p = state.active;
    if (!p) return 0;
    let marked = 0;
    for (const m of p.milestones) {
        if (!m.done && proofMet(parseProof(m.proof), bot)) {
            m.done = true;
            m.doneDay = day;
            marked++;
        }
    }
    return marked;
}

// --- Rendering --------------------------------------------------------------------
// Pure core; liveDone overlays unpersisted proof progress for mid-day display.
export function formatProject(project, day, liveDone = null) {
    if (!project) return '';
    const done = project.milestones.map((m, i) => m.done || !!liveDone?.[i]);
    const doneCount = done.filter(Boolean).length;
    const total = project.milestones.length;
    const pending = project.milestones.filter((m, i) => !done[i]);
    const dayOn = Math.max(0, day - project.startedDay) + 1;
    const lines = [`--- MY PROJECT: ${project.title} (${doneCount}/${total} done, day ${dayOn} on it) ---`];
    if (pending[0]) lines.push(`NEXT: ${pending[0].step}`);
    if (pending[1]) lines.push(`THEN: ${pending[1].step}`);
    if (!pending.length) lines.push('Every milestone is met — declare it complete at dawn, then dream up the next one.');
    return lines.join('\n');
}

export function formatProjectPrompt(bot, day) {
    const p = state.active;
    if (!p) return '';
    const liveDone = p.milestones.map(m => m.done || proofMet(parseProof(m.proof), bot));
    return formatProject(p, day, liveDone);
}

// --- The dawn ritual --------------------------------------------------------------

const REVIEW_SCHEMA = {
    type: 'object',
    properties: {
        decision: { type: 'string', enum: ['continue', 'complete', 'abandon'] },
        milestones_now_done: { type: 'array', items: { type: 'integer' } },
        note: { type: 'string' }
    },
    required: ['decision', 'milestones_now_done', 'note']
};

const PROPOSE_SCHEMA = {
    type: 'object',
    properties: {
        title: { type: 'string' },
        why: { type: 'string' },
        milestones: {
            type: 'array',
            items: {
                type: 'object',
                properties: { step: { type: 'string' }, proof: { type: 'string' } },
                required: ['step', 'proof']
            }
        }
    },
    required: ['title', 'why', 'milestones']
};

// Shared evidence lines: what the agent can SEE about its situation, so both dawn
// calls judge against reality instead of memory.
function evidenceLines(bot) {
    const inv = {};
    for (const i of bot.inventory.items()) inv[i.name] = (inv[i.name] || 0) + i.count;
    const top = Object.entries(inv).sort((a, b) => b[1] - a[1]).slice(0, 12)
        .map(([n, c]) => `${c} ${n}`).join(', ') || 'nothing';
    const placeTypes = [...new Set(knownPlaces().map(p => p.type))].join(', ') || 'none yet';
    return `Inventory: ${top}\nHome: ${getHome() ? 'established' : 'none yet'}\nPlaces I know of: ${placeTypes}`;
}

let reviewInFlight = false;

export async function dawnProjectReview(bot, day) {
    if (reviewInFlight) return;
    reviewInFlight = true;
    try {
        if (state.active) {
            const marked = autoMarkProofs(bot, day);
            if (marked) console.log(`🏗️ Project: ${marked} milestone(s) verified complete by the evidence.`);
            const p = state.active;
            const rows = p.milestones.map((m, i) => {
                const proof = parseProof(m.proof);
                const status = m.done ? 'done' : 'not done';
                const tag = proof
                    ? ` (proof ${m.proof}: ${m.done || proofMet(proof, bot) ? 'met' : 'NOT met'})`
                    : ' (your honest judgment)';
                return `${i}. [${status}] ${m.step}${tag}`;
            }).join('\n');
            const raw = await llm.chat({
                system: 'You are LORE reviewing your own long-term project at dawn. Judge by evidence, not hope.',
                user: `MY PROJECT: ${p.title}\nWhy I chose it: ${p.why}\nToday is day ${day}; I started this on day ${p.startedDay}.\n\nMILESTONES:\n${rows}\n\n--- EVIDENCE ---\n${evidenceLines(bot)}\n\nDecide as JSON:\n- milestones_now_done: indices of "your honest judgment" milestones the evidence PROVES finished (empty list if none)\n- decision: "continue" (the default), "complete" (ONLY if every milestone is done), or "abandon" (explain in note)\n- note: one short sentence.`,
                maxTokens: 200,
                format: REVIEW_SCHEMA
            });
            let d;
            try { d = JSON.parse(raw); } catch { d = null; }
            if (d) {
                const { outcome } = applyReview(state, d, day);
                console.log(`🏗️ Project review: "${p.title}" → ${outcome}${d.note ? ` (${d.note})` : ''}`);
                if (outcome === 'completed') {
                    const slug = p.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
                    // Earned, not claimed: this fires only after the completion floor
                    // held (every milestone done, code proofs verified by code).
                    await logBreakthrough(`project-${slug}`,
                        `## 🏆 Breakthrough: project complete — "${p.title}"\n`
                        + `I set this ambition myself on day ${p.startedDay} and finished it on day ${day}: ${p.why}. `
                        + `Every milestone was verified done. I can take on bigger things.`).catch(() => {});
                }
            } else {
                console.log('🏗️ Project review reply unparseable — project unchanged until next dawn.');
            }
            await save();
        }
        if (!state.active) {
            const past = completedTitles();
            const history = past.length
                ? `PROJECTS I HAVE COMPLETED:\n${past.map(t => `- ${t}`).join('\n')}\n\nBuild on what you have done — aim a bit bigger than last time.`
                : 'I have not completed a long project yet. Time to start my first one.';
            const raw = await llm.chat({
                system: 'You are LORE choosing your own next multi-day project. It is YOUR ambition — pick what excites you.',
                user: `${history}\n\n--- MY SITUATION ---\n${evidenceLines(bot)}\n\nPropose ONE project as JSON:\n- title: a short name for the ambition\n- why: one sentence on why YOU want it\n- milestones: 2 to 6 concrete steps, in order, each achievable with my actions (gather, craft, build, explore, hunt).\n  Give each milestone a proof tag so my own records can verify it:\n  "item:<exact_item_name>:<count>" (or a family name: planks, log, wool, bed, sword, pickaxe),\n  "blocks:<count>" (placeable building blocks carried),\n  "home" (a permanent home exists),\n  "place:<type>" (a place of that type is known: village, iron_vein, diamond, lava, spawner, building),\n  "built:<design_name>" (that building of mine stands finished),\n  or "none" (I will judge it honestly at dawn).`,
                maxTokens: 300,
                format: PROPOSE_SCHEMA
            });
            let prop;
            try { prop = JSON.parse(raw); } catch { prop = null; }
            const project = clampProject(prop, day);
            if (project) {
                state.active = project;
                await save();
                console.log(`🏗️ NEW PROJECT: "${project.title}" — ${project.milestones.length} milestones. ${project.why}`);
            } else {
                console.log('🏗️ Project proposal unusable — trying again next dawn.');
            }
        }
    } finally {
        reviewInFlight = false;
    }
}
