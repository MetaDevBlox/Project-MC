// Persistent memory for placed workstations and other scarce infrastructure.
// A human does not forget a crafting table because it is 17 blocks away. This
// registry lets actions reuse known assets, while revalidating the physical block
// before trusting memory.

import fs from 'node:fs/promises';
import path from 'node:path';
import pathfinderPkg from 'mineflayer-pathfinder';
import vec3Pkg from 'vec3';
import { atomicWriteJSON } from './util.js';
import { visibleBlockCandidates } from './perception.js';
import { navigate, NAV_PRIORITY } from './navigation.js';
import { BASE_DIR } from './runtime-paths.js';

const { goals } = pathfinderPkg;
const { Vec3 } = vec3Pkg;
const SUPPORTED = new Set(['crafting_table', 'furnace', 'chest', 'bed']);
// Selected only by initInfrastructure. Action-level tests may place mock
// workstations without booting persistent memory, and must remain in-memory.
let infrastructureFile = null;
let state = { assets: [] };

function distance(a, b) {
    return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
}

function normalizeType(type) {
    return type?.endsWith?.('_bed') ? 'bed' : type;
}

function matchesType(type, blockName) {
    return type === 'bed' ? blockName?.endsWith('_bed') : blockName === type;
}

function save() {
    if (!infrastructureFile) return Promise.resolve();
    return atomicWriteJSON(infrastructureFile, state).catch(() => {});
}

export async function initInfrastructure(baseDir = BASE_DIR) {
    infrastructureFile = path.join(baseDir, 'memory', '.infrastructure.json');
    state = { assets: [] };
    await fs.mkdir(path.dirname(infrastructureFile), { recursive: true }).catch(() => {});
    try {
        const loaded = JSON.parse(await fs.readFile(infrastructureFile, 'utf8'));
        if (Array.isArray(loaded.assets)) state.assets = loaded.assets;
    } catch { /* first run */ }
}

export function knownInfrastructure(type = null) {
    return state.assets.filter(asset => !type || asset.type === type).map(asset => ({ ...asset }));
}

export function registerInfrastructure(type, pos, day = 0) {
    type = normalizeType(type);
    if (!SUPPORTED.has(type) || !pos) return null;
    const existing = state.assets.find(asset => asset.type === type && distance(asset, pos) < 2);
    if (existing) {
        existing.lastSeen = Date.now();
        existing.missing = false;
        save();
        return { ...existing };
    }
    const asset = {
        type, x: Math.round(pos.x), y: Math.round(pos.y), z: Math.round(pos.z),
        day, lastSeen: Date.now(), missing: false
    };
    state.assets.push(asset);
    save();
    return { ...asset };
}

export function markInfrastructureMissing(type, pos) {
    type = normalizeType(type);
    const asset = state.assets.find(candidate => candidate.type === type && distance(candidate, pos) < 2);
    if (!asset) return false;
    asset.missing = true;
    asset.lastChecked = Date.now();
    save();
    return true;
}

export function shouldReuseInfrastructure({
    distance: meters, safe = true, daylight = true, scarce = true, maxDistance = 96
}) {
    if (!safe || meters > maxDistance) return false;
    if (meters <= 16) return true;
    if (!daylight) return false;
    // Scarce resources justify a longer walk; abundant late-game supplies do not.
    return meters <= (scarce ? 64 : 32);
}

function blockAtAsset(bot, asset) {
    return bot.blockAt(new Vec3(asset.x, asset.y, asset.z));
}

export function discoverVisibleInfrastructure(bot, type, maxDistance = 48) {
    type = normalizeType(type);
    const blocks = visibleBlockCandidates(bot, {
        matching: block => matchesType(type, block?.name),
        maxDistance,
        count: 16
    });
    const day = Math.floor((bot.time?.age ?? 0) / 24000);
    for (const block of blocks) registerInfrastructure(type, block.position, day);
    return blocks;
}

export function startInfrastructureScanner(bot, { intervalMs = 15000 } = {}) {
    const types = [...SUPPORTED];
    let index = 0;
    return setInterval(() => {
        try {
            if (!bot.entity?.onGround) return;
            discoverVisibleInfrastructure(bot, types[index++ % types.length], 48);
        } catch { /* chunk transition: retry on the next bounded scan */ }
    }, intervalMs);
}

export async function findReusableInfrastructure(bot, type, {
    safe = true,
    daylight = true,
    scarce = true,
    maxDistance = 96,
    timeoutMs = 30000
} = {}) {
    type = normalizeType(type);
    if (!SUPPORTED.has(type) || !bot.entity) return null;
    discoverVisibleInfrastructure(bot, type, Math.min(maxDistance, 48));
    const origin = bot.entity.position;
    const candidates = state.assets
        .filter(asset => asset.type === type && !asset.missing)
        .map(asset => ({ asset, distance: distance(asset, origin) }))
        .filter(entry => shouldReuseInfrastructure({ ...entry, safe, daylight, scarce, maxDistance }))
        .sort((a, b) => a.distance - b.distance);

    for (const { asset } of candidates) {
        const loaded = blockAtAsset(bot, asset);
        if (loaded && !matchesType(type, loaded.name)) {
            markInfrastructureMissing(type, asset);
            continue;
        }
        try {
            await navigate(bot, new goals.GoalGetToBlock(asset.x, asset.y, asset.z), {
                owner: `infrastructure:${type}`,
                priority: NAV_PRIORITY.BODY,
                timeoutMs,
                label: `reuse ${type}`
            });
        } catch { continue; }
        const verified = blockAtAsset(bot, asset);
        if (matchesType(type, verified?.name)) {
            registerInfrastructure(type, asset, Math.floor((bot.time?.age ?? 0) / 24000));
            console.log(`♻️ Reusing known ${type.replaceAll('_', ' ')} instead of crafting another.`);
            return verified;
        }
        markInfrastructureMissing(type, asset);
    }
    return null;
}

export function formatInfrastructurePrompt(position) {
    if (!position) return '';
    const nearby = state.assets
        .filter(asset => !asset.missing)
        .map(asset => ({ ...asset, distance: distance(asset, position) }))
        .filter(asset => asset.distance <= 96)
        .sort((a, b) => a.distance - b.distance)
        .slice(0, 8);
    if (!nearby.length) return 'Known infrastructure nearby: none.';
    return `Known infrastructure: ${nearby.map(asset =>
        `${asset.type.replaceAll('_', ' ')} ${Math.round(asset.distance)}m away at X:${asset.x} Y:${asset.y} Z:${asset.z}`
    ).join('; ')}. Reuse it before spending resources on a duplicate.`;
}
