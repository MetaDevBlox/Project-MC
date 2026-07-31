// Survival statistics: in-game day counters, persisted across bot restarts.
// Days derive from world age (24000 ticks/day), so wall-clock restarts don't distort them.

import fs from 'node:fs/promises';
import path from 'node:path';
import { atomicWriteJSON } from './util.js';

// Resolved at init, not at import. As a module constant this always pointed at the
// live agent's memory, so any test calling setHome wrote into the running agent's
// state — which is exactly what happened: a live run was handed a HOME at (12,65,12)
// it had never built, straight out of a test fixture. Every sibling module
// (initArchitecture, initPeople, initPlaces, initLedger...) already takes a base
// directory; this one was the outlier.
// No persistence target exists until initStats explicitly selects one. Unit
// executors legitimately exercise shelter/home helpers without booting the full
// bot; defaulting this to process.cwd() let those fixtures overwrite live state.
let statsFile = null;

const FRESH_STATS = {
    firstSeenDay: null,
    lastDeathDay: null,
    deathCount: 0,
    blocksMined: 0,
    lastDeath: null,
    home: null,
    homeSecured: false,
    temporaryShelter: null
};
let stats = { ...FRESH_STATS };
export const RECOVERABLE_DEATH_MS = 10 * 60 * 1000;

function currentDay(bot) {
    return Math.floor((bot.time?.age ?? 0) / 24000);
}

// noteLastDeath/clearLastDeath/setHome/recordDeath can all be in flight at once
// around a death — serialize so the last caller's state is the one that persists.
async function save() {
    if (!statsFile) return;
    await atomicWriteJSON(statsFile, stats);
}

export async function initStats(bot, baseDir = process.cwd()) {
    statsFile = path.join(baseDir, 'memory', '.stats.json');
    stats = { ...FRESH_STATS };
    await fs.mkdir(path.dirname(statsFile), { recursive: true }).catch(() => {});
    try {
        stats = { ...FRESH_STATS, ...JSON.parse(await fs.readFile(statsFile, 'utf-8')) };
    } catch { /* first run */ }
    bot.once('spawn', async () => {
        if (stats.firstSeenDay === null) {
            stats.firstSeenDay = currentDay(bot);
            await save().catch(() => {});
        }
    });
}

export async function recordDeath(bot) {
    stats.lastDeathDay = currentDay(bot);
    stats.deathCount = (stats.deathCount ?? 0) + 1;
    await save().catch(() => {});
}

export function getDayStats(bot) {
    const today = currentDay(bot);
    const streakBase = stats.lastDeathDay ?? stats.firstSeenDay ?? today;
    return {
        totalDays: today,
        daysSurvived: Math.max(0, today - streakBase)
    };
}

export function getDeathCount() {
    return Math.max(0, Number(stats.deathCount) || 0);
}

// Mineflayer emits `diggingCompleted` only when this bot finishes breaking a
// block. Persist that direct physical evidence rather than inferring mining from
// inventory, which misses no-drop blocks and full-inventory digs.
export async function recordBlockMined(count = 1) {
    const increment = Math.max(0, Math.floor(Number(count) || 0));
    if (increment === 0) return getBlocksMined();
    stats.blocksMined = getBlocksMined() + increment;
    await save().catch(() => {});
    return stats.blocksMined;
}

export function getBlocksMined() {
    return Math.max(0, Math.floor(Number(stats.blocksMined) || 0));
}

// Arming that event is not a one-line `bot.on(...)`, because Mineflayer takes the
// listener away. Its digging plugin does this inside its OWN death handler
// (node_modules/mineflayer/lib/plugins/digging.js):
//
//     bot.on('death', () => { ... bot.removeAllListeners('diggingCompleted') ... })
//
// So a listener registered once at boot survives exactly until the first death, and
// the HUD counter then freezes forever while the agent goes on mining. Live evidence:
// blocksMined sat at 66 across five deaths and thirteen days while the ledger recorded
// the digs that produced it. Re-arm on every spawn (the first spawn included), and
// dedupe so a reconnect or chunk reload cannot make one dig count twice.
export function installBlockMinedCounter(bot, record = recordBlockMined) {
    const onDiggingCompleted = () => { record().catch(() => {}); };
    const arm = () => {
        if (bot.listeners('diggingCompleted').includes(onDiggingCompleted)) return false;
        bot.on('diggingCompleted', onDiggingCompleted);
        return true;
    };
    arm();
    bot.on('spawn', arm);
    return arm;
}

// A spawn-camp death with an empty inventory must not erase the coordinates of
// the original corpse that still contains the agent's tools and supplies.
export function shouldReplaceLastDeath(existing, incoming) {
    if (!existing) return true;
    const incomingHasItems = Array.isArray(incoming?.items) && incoming.items.length > 0;
    const existingHasItems = Array.isArray(existing?.items) && existing.items.length > 0;
    if (incomingHasItems || !existingHasItems) return true;
    const age = Math.max(0, Number(incoming?.atMs ?? Date.now()) - Number(existing.atMs ?? 0));
    return age > RECOVERABLE_DEATH_MS;
}

// Where and how it last died, so it can judge whether a corpse run is worth it.
export async function noteLastDeath(death) {
    if (!shouldReplaceLastDeath(stats.lastDeath, death)) {
        stats.lastDeath = {
            ...stats.lastDeath,
            repeatSpawnDeaths: (stats.lastDeath.repeatSpawnDeaths ?? 0) + 1
        };
        await save().catch(() => {});
        return;
    }
    stats.lastDeath = death; // { x, y, z, cause, items, atMs }
    await save().catch(() => {});
}

export function getLastDeath() {
    return stats.lastDeath;
}

export async function clearLastDeath() {
    stats.lastDeath = null;
    await save().catch(() => {});
}

// Permanent settlement location, once one exists.
export async function setHome(pos) {
    const next = { x: Math.round(pos.x), y: Math.round(pos.y), z: Math.round(pos.z) };
    const changed = !stats.home
        || stats.home.x !== next.x || stats.home.y !== next.y || stats.home.z !== next.z;
    stats.home = next;
    if (changed) stats.homeSecured = false;
    await save().catch(() => {});
}

export function getHome() {
    return stats.home;
}

// Door state is durable knowledge once physically observed. A far-away caller
// cannot inspect an unloaded home chunk, so absence of an observation must not be
// interpreted as an absent door.
export async function setHomeSecured(secured) {
    stats.homeSecured = !!secured;
    await save().catch(() => {});
}

export function getHomeSecured() {
    return !!stats.homeSecured;
}

// A temporary bunker is survival infrastructure, not a permanent settlement.
// Persisting its entrance lets a restarted mind deliberately reuse yesterday's
// safe workspace without turning that location into a hard-coded home choice.
export async function setTemporaryShelter(pos, kind = 'underground_bunker') {
    stats.temporaryShelter = {
        x: Math.round(pos.x), y: Math.round(pos.y), z: Math.round(pos.z), kind
    };
    await save().catch(() => {});
}

export function getTemporaryShelter() {
    return stats.temporaryShelter;
}
