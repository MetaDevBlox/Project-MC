// The Atlas: persistent place memory. Pure code discovers, records, and serves
// points of interest — no LLM anywhere in this module. Every place carries a
// PERSISTENT tag (p7 names that village forever, assigned at record time from a
// monotonic counter) so the mind travels by tag: explore {"place":"p7"}. Review
// finding behind that choice: a 3B model transposes digits and drops minus signs
// when re-emitting coordinates, and per-prompt positional indices would rebind as
// the nearest-N ordering changes with movement — stable ids make tag→coordinate
// resolution deterministic across any delay between reading and acting.

import fs from 'node:fs/promises';
import path from 'node:path';
import { atomicWriteJSON } from './util.js';
import { canSeeBlock } from './perception.js';

let placesFile = path.join(process.cwd(), 'memory', '.places.json');
let state = { nextId: 1, places: [] };

// dedupe: a same-type place closer than this to an existing one IS that one.
// cap: per-type ceiling; the oldest of the type is evicted (features near current
// operations beat stale early-game ones).
export const TYPE_SPECS = {
    village: { label: 'village', dedupe: 120, cap: 8, hazard: false },
    spawner: { label: 'monster spawner', dedupe: 32, cap: 8, hazard: true },
    lava: { label: 'lava', dedupe: 64, cap: 10, hazard: true },
    iron_vein: { label: 'iron vein', dedupe: 48, cap: 12, hazard: false },
    diamond: { label: 'diamond', dedupe: 24, cap: 8, hazard: false },
    // LORE's own finished constructions — a city is a cluster of these.
    building: { label: 'building', dedupe: 12, cap: 16, hazard: false },
    // A structure a real player offered to LORE. Recorded from chat extraction;
    // verified only by the body standing there.
    player_home: { label: 'player-offered home', dedupe: 24, cap: 8, hazard: false }
};

export async function initPlaces(baseDir = process.cwd()) {
    placesFile = path.join(baseDir, 'memory', '.places.json');
    state = { nextId: 1, places: [] };
    // Self-sufficient like initSkills: a missing memory dir must not silently
    // swallow every save (atomicWriteJSON failures are deliberately quiet).
    await fs.mkdir(path.dirname(placesFile), { recursive: true }).catch(() => {});
    try {
        const loaded = JSON.parse(await fs.readFile(placesFile, 'utf-8'));
        if (Array.isArray(loaded.places)) {
            state = { nextId: Number.isInteger(loaded.nextId) ? loaded.nextId : loaded.places.length + 1, places: loaded.places };
        }
    } catch { /* first run */ }
}

function save() { return atomicWriteJSON(placesFile, state).catch(() => { /* telemetry, not truth */ }); }

function dist2d(a, b) {
    const dx = a.x - b.x, dz = a.z - b.z;
    return Math.sqrt(dx * dx + dz * dz);
}

export function knownPlaces() { return state.places; }

export function hasPlaceType(type) { return state.places.some(p => p.type === type); }

export function nearestPlace(type, pos) {
    let best = null, bestD = Infinity;
    for (const p of state.places) {
        if (type && p.type !== type) continue;
        const d = dist2d(p, pos);
        if (d < bestD) { bestD = d; best = p; }
    }
    return best;
}

// Tag lookup for explore {"place":"p7"} — tolerant of the model's case/spacing.
export function resolvePlace(tag) {
    if (tag == null) return null;
    const t = String(tag).trim().toLowerCase();
    return state.places.find(p => p.id === t) ?? null;
}

export function recordPlace(type, pos, day, note) {
    const spec = TYPE_SPECS[type];
    if (!spec || !pos) return null;
    for (const p of state.places) {
        if (p.type === type && dist2d(p, pos) < spec.dedupe) return null; // already known
    }
    const ofType = state.places.filter(p => p.type === type);
    if (ofType.length >= spec.cap) {
        const oldest = ofType.reduce((a, b) => (a.day <= b.day ? a : b));
        state.places = state.places.filter(p => p !== oldest);
    }
    const place = {
        id: `p${state.nextId++}`,
        type,
        x: Math.round(pos.x), y: Math.round(pos.y), z: Math.round(pos.z),
        day,
        ...(note ? { note } : {})
    };
    state.places.push(place);
    save();
    console.log(`📍 New place: [${place.id}] ${spec.label} at X:${place.x} Z:${place.z}`);
    return place;
}

// Minecraft bearings: -Z is north, +X is east.
export function compass8(dx, dz) {
    const deg = (Math.atan2(dx, -dz) * 180 / Math.PI + 360) % 360;
    return ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'][Math.round(deg / 45) % 8];
}

export const PLACES_PROMPT_CAP = 5;

// Pure renderer: nearest first, capped, tagged, hazards flagged.
export function formatPlaces(places, pos) {
    if (!places?.length || !pos) return '';
    const rows = places
        .map(p => ({ p, d: dist2d(p, pos) }))
        .sort((a, b) => a.d - b.d)
        .slice(0, PLACES_PROMPT_CAP);
    const lines = rows.map(({ p, d }) => {
        const spec = TYPE_SPECS[p.type];
        const dir = compass8(p.x - pos.x, p.z - pos.z);
        return `[${p.id}] ${spec?.label ?? p.type} ${Math.round(d)}m ${dir} (X:${p.x} Z:${p.z})${spec?.hazard ? ' — hazard' : ''}`;
    });
    return `--- PLACES I KNOW (go with explore {"place":"<tag>"}) ---\n${lines.join('\n')}`;
}

export function formatPlacesPrompt(pos) { return formatPlaces(state.places, pos); }

// Transit guard (review finding): probing while airborne or in fast transit hits
// freshly-loading chunks — the expensive case for findBlocks. Walking is ≈0.215
// blocks/tick and sprinting ≈0.28, so 0.25 keeps discovery alive during normal
// pathfinder travel while skipping sprint-speed transit and falls.
export const SCAN_MAX_SPEED = 0.25;

export function shouldScan({ onGround, vx, vz }) {
    if (!onGround) return false;
    return Math.sqrt(vx * vx + vz * vz) <= SCAN_MAX_SPEED;
}

// One probe per tick, round-robin — full cycle ~100s at the default interval.
// Every count is a small explicit cap (review finding: findBlocks cost).
export const SCAN_SPECS = [
    { type: 'village', names: ['bell'], maxDistance: 40, count: 1 },
    { type: 'spawner', names: ['spawner', 'mob_spawner'], maxDistance: 32, count: 1 },
    { type: 'lava', names: ['lava'], maxDistance: 24, count: 1 },
    { type: 'iron_vein', names: ['iron_ore', 'deepslate_iron_ore'], maxDistance: 24, count: 8, minCluster: 3 },
    { type: 'diamond', names: ['diamond_ore', 'deepslate_diamond_ore'], maxDistance: 16, count: 4 }
];

export function startPlacesScanner(bot, { intervalMs = 20000 } = {}) {
    let i = 0;
    return setInterval(() => {
        try {
            if (!bot.entity) return;
            const v = bot.entity.velocity ?? { x: 0, z: 0 };
            if (!shouldScan({ onGround: !!bot.entity.onGround, vx: v.x ?? 0, vz: v.z ?? 0 })) return;
            const spec = SCAN_SPECS[i++ % SCAN_SPECS.length];
            const found = bot.findBlocks({
                matching: b => b && spec.names.includes(b.name),
                maxDistance: spec.maxDistance,
                count: spec.count
            }).filter(pos => canSeeBlock(bot, bot.blockAt(pos)));
            if (!found.length) return;
            if (spec.minCluster && found.length < spec.minCluster) return; // scattered singles are not a vein
            const cx = found.reduce((n, p) => n + p.x, 0) / found.length;
            const cy = found.reduce((n, p) => n + p.y, 0) / found.length;
            const cz = found.reduce((n, p) => n + p.z, 0) / found.length;
            recordPlace(spec.type, { x: cx, y: cy, z: cz }, Math.floor((bot.time?.age ?? 0) / 24000));
        } catch { /* world probe mid-load — skip this tick */ }
    }, intervalMs);
}
