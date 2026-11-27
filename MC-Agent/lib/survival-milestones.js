// Physically-derived acceptance milestones for the early survival mission.
// These are telemetry, never authority: callers must pass measured evidence from
// inventory, vitals, or world verification. An action label alone cannot mark one.

import fs from 'node:fs/promises';
import path from 'node:path';
import { atomicWriteJSON } from './util.js';
import { DATA_DIR, BASE_DIR } from './runtime-paths.js';

let memoryDir = DATA_DIR;
let state = { milestones: {}, events: [] };
let nightEpisode = null;
let shelteredAtDusk = false;

const file = () => path.join(memoryDir, '.survival-milestones.json');

export async function initSurvivalMilestones(baseDir = BASE_DIR) {
    memoryDir = path.join(baseDir, 'memory');
    state = { milestones: {}, events: [] };
    nightEpisode = null;
    shelteredAtDusk = false;
    try {
        const loaded = JSON.parse(await fs.readFile(file(), 'utf8'));
        if (loaded && typeof loaded === 'object') {
            state = {
                milestones: loaded.milestones ?? {},
                events: Array.isArray(loaded.events) ? loaded.events : []
            };
            const regeneration = state.milestones.regeneration_started;
            const evidence = regeneration?.evidence;
            const trustedRegeneration = Number(evidence?.healthGained) > 0
                && Number(evidence?.food) >= 18
                && Number.isFinite(evidence?.deathsBefore)
                && evidence.deathsAfter === evidence.deathsBefore;
            if (regeneration && !trustedRegeneration) {
                delete state.milestones.regeneration_started;
                state.events = state.events.filter(event =>
                    event.name !== 'regeneration_started');
            }
            const fullNight = state.milestones.night_survived_in_verified_shelter;
            if (fullNight && fullNight.evidence?.fullNight !== true) {
                delete state.milestones.night_survived_in_verified_shelter;
                state.events = state.events.filter(event =>
                    event.name !== 'night_survived_in_verified_shelter');
            }
            await atomicWriteJSON(file(), state).catch(() => {});
        }
    } catch { /* first run */ }
}

export function milestoneState() {
    return {
        milestones: { ...state.milestones },
        events: state.events.map(event => ({ ...event }))
    };
}

export async function recordPhysicalMilestone(name, evidence = {}) {
    if (!name || evidence?.verified !== true) return false;
    if (state.milestones[name]) return false;
    const event = { name, at: Date.now(), evidence: { ...evidence } };
    state.milestones[name] = event;
    state.events.push(event);
    while (state.events.length > 80) state.events.shift();
    await atomicWriteJSON(file(), state).catch(() => {});
    return true;
}

export async function recordCabinProgress(verifiedCells, total, evidence = {}) {
    const count = Math.max(0, Number(verifiedCells) || 0);
    const marks = [
        [24, 'cabin_24_verified'],
        [48, 'cabin_48_verified'],
        [72, 'cabin_72_verified']
    ];
    for (const [threshold, name] of marks) {
        if (count >= threshold) {
            await recordPhysicalMilestone(name, {
                verified: true, verifiedCells: count, total, ...evidence
            });
        }
    }
    if (Number.isFinite(total) && total > 0 && count >= total) {
        await recordPhysicalMilestone('cabin_80_verified', {
            verified: true, verifiedCells: count, total, ...evidence
        });
    }
}

export async function observeNightShelter({
    night,
    sheltered,
    site = null,
    timeOfDay = null
} = {}) {
    if (night) {
        if (!sheltered) {
            nightEpisode = null;
            shelteredAtDusk = false;
            return false;
        }
        if (!nightEpisode) {
            nightEpisode = {
                startedAt: Date.now(),
                startedTimeOfDay: Number.isFinite(timeOfDay) ? timeOfDay : null,
                site,
                fullNight: shelteredAtDusk
            };
        }
        return false;
    }
    let recorded = false;
    if (nightEpisode) {
        const completed = nightEpisode;
        nightEpisode = null;
        if (completed.fullNight) {
            recorded = await recordPhysicalMilestone(
                'night_survived_in_verified_shelter',
                {
                    verified: true,
                    fullNight: true,
                    startedAt: completed.startedAt,
                    startedTimeOfDay: completed.startedTimeOfDay,
                    endedAt: Date.now(),
                    site: completed.site
                }
            );
        }
    }
    const duskWindow = Number.isFinite(timeOfDay)
        && timeOfDay >= 9000 && timeOfDay < 12500;
    shelteredAtDusk = duskWindow && sheltered;
    return recorded;
}
