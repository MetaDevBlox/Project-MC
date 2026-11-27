// Evidence-based first-night trial gate. It intentionally reads deterministic
// files rather than prose journals: milestones, vitals, inventory, and outcomes
// must be machine-verifiable before a run is called successful.

import fs from 'node:fs/promises';
import path from 'node:path';
import { EDIBLE } from './actions.js';
import { validateMatrix } from './telemetry-matrix.js';

const safeFood = new Set(EDIBLE);

function property(text, key, fallback = '') {
    for (const raw of String(text).split(/\r?\n/)) {
        const line = raw.trim();
        if (!line || line.startsWith('#')) continue;
        const split = line.indexOf('=');
        if (split >= 0 && line.slice(0, split) === key) return line.slice(split + 1);
    }
    return fallback;
}

function breakthrough(files, slug) {
    return files.some(name => name.startsWith('breakthrough_') && name.endsWith(`_${slug}.md`));
}

function completedBuildsite(buildsite) {
    return (buildsite?.completions ?? []).some(completion =>
        completion?.lifecycle === 'complete'
        && Number(completion.placed) > 0
        && Number(completion.placed) >= Number(completion.total));
}

function hasHomeProof({ stats, memoryFiles, buildsite }) {
    if (!stats?.home) return false;
    // Keep the original breakthrough slug for old runs, but accept the structured
    // physical completion record written by the current construction executor.
    return breakthrough(memoryFiles, 'first-house')
        || breakthrough(memoryFiles, 'first-verified-shelter-lifetime')
        || breakthrough(memoryFiles, 'first-verified-shelter-world')
        || completedBuildsite(buildsite);
}

function hasBasicTool(inventory, files) {
    if (Object.entries(inventory).some(([name, count]) => count > 0
        && /_(?:pickaxe|axe|sword|shovel)$/.test(name))) return true;
    return files.some(name => /^breakthrough_.*_crafted-(?:wooden|stone|iron|golden|diamond)_(?:pickaxe|axe|sword|shovel)\.md$/.test(name));
}

function decisionReliability(decisions) {
    const judged = decisions.filter(row => row?.resolution === 'resolved' || row?.resolution === 'unresolved');
    const unresolved = judged.filter(row => row.resolution === 'unresolved').length;
    return {
        total: judged.length,
        unresolved,
        rate: judged.length ? unresolved / judged.length : null
    };
}

export function evaluateFirstNightTrial({ difficulty, matrix, stats, memoryFiles, buildsite = null, decisions = [] }) {
    const validMatrix = validateMatrix(matrix);
    const inventory = validMatrix?.actual_inventory ?? {};
    const foodReserve = Object.entries(inventory)
        .filter(([name]) => safeFood.has(name))
        .reduce((sum, [, count]) => sum + count, 0);
    const deathFiles = memoryFiles.filter(name => name.startsWith('failure_')).length;
    const deaths = Math.max(deathFiles, Number(stats?.deathCount) || 0,
        stats?.lastDeathDay == null ? 0 : 1);
    const reliability = decisionReliability(decisions);
    const checks = {
        benchmarkDifficulty: {
            pass: difficulty === 'normal' || difficulty === 'hard',
            value: difficulty || 'unknown', requirement: 'Normal or Hard difficulty'
        },
        survivedFirstNight: {
            pass: !!validMatrix && validMatrix.day >= 1 && deaths === 0,
            value: { day: validMatrix?.day ?? null, deaths }, requirement: 'reach day 1 with zero deaths'
        },
        verifiedHome: {
            pass: hasHomeProof({ stats, memoryFiles, buildsite }),
            value: stats?.home ?? null, requirement: 'physical HOME verifier and persisted home location'
        },
        basicTools: {
            pass: hasBasicTool(inventory, memoryFiles),
            value: Object.keys(inventory).filter(name => /_(?:pickaxe|axe|sword|shovel)$/.test(name)),
            requirement: 'at least one basic tool at the day-one checkpoint'
        },
        foodReserve: {
            pass: !!validMatrix && validMatrix.vitals.food >= 14 && foodReserve >= 3,
            value: { hunger: validMatrix?.vitals.food ?? null, edibleItems: foodReserve },
            requirement: 'hunger at least 14 and three edible items in reserve'
        }
    };
    return {
        gate: 'first-night-survival-v1',
        pass: Object.values(checks).every(check => check.pass),
        checks,
        decisionReliability: {
            ...reliability,
            phase1TargetMet: reliability.total >= 20 && reliability.rate < 0.05,
            requirement: 'at least 20 measured LLM decisions and under 5% unresolved'
        }
    };
}

async function readJson(file, fallback) {
    try { return JSON.parse(await fs.readFile(file, 'utf8')); } catch { return fallback; }
}

async function readDecisions(memoryDir, names) {
    const rows = [];
    for (const name of names.filter(name => /^decisions-.*\.jsonl$/.test(name))) {
        const text = await fs.readFile(path.join(memoryDir, name), 'utf8').catch(() => '');
        for (const line of text.split(/\r?\n/).filter(Boolean)) {
            try { rows.push(JSON.parse(line)); } catch { rows.push({ resolution: 'unresolved', parseError: true }); }
        }
    }
    return rows;
}

export async function evaluateCurrentTrial(agentDir, serverDir) {
    const memoryDir = path.join(agentDir, 'memory');
    const memoryFiles = await fs.readdir(memoryDir).catch(() => []);
    const serverProperties = await fs.readFile(path.join(serverDir, 'server.properties'), 'utf8').catch(() => '');
    return evaluateFirstNightTrial({
        difficulty: property(serverProperties, 'difficulty', 'unknown'),
        matrix: await readJson(path.join(memoryDir, '.telemetry-matrix.json'), null),
        stats: await readJson(path.join(memoryDir, '.stats.json'), {}),
        buildsite: await readJson(path.join(memoryDir, '.buildsite.json'), null),
        memoryFiles,
        decisions: await readDecisions(memoryDir, memoryFiles)
    });
}
