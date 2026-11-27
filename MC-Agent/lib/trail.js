// The escape trail: where the body has actually been, so it can walk back out.
//
// The agent mined for hours, ended at Y~37, broke its only pickaxe, and could not
// get out. It held 375 cobblestone while health fell to 1/20 and food to 0/20. The
// route out existed and was walkable — a staircase it had dug itself — and it had no
// idea the staircase was there.
//
// Its spatial memory records POINTS (places.js: village, lava, iron_vein) and OBJECTS
// (infrastructure.js: crafting_table, furnace). Neither records a SEQUENCE, and a path
// out is inherently ordered.
//
// THE INVARIANT THIS RESTS ON: anywhere the body has stood is walkable, because it was
// standing there. No block scanning, no traversability model, no guessing. The only
// way a crumb goes bad is if the world changed under it — which is exactly when the
// caller falls through to digging.

import path from 'node:path';
import fs from 'node:fs/promises';
import { isDrySurfacePosition } from './perception.js';
import { atomicWriteJSON } from './util.js';
import { BASE_DIR, DATA_DIR } from './runtime-paths.js';

export const CRUMB_SPACING = 3;   // blocks of travel before a new crumb is worth keeping
export const LOOP_RADIUS = 4;     // returning within this of an old crumb closes a loop
export const TRAIL_CAP = 512;     // hard backstop; pruning is the real bound
export const PERSIST_DEBOUNCE_MS = 5000;

let trailFile = path.join(DATA_DIR, '.trail.json');
let trail = [];
let persistTimer = null;

function distance(a, b) {
    return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
}

// Walking back to somewhere you have already been means the stretch in between was a
// round trip, so it cannot lie on the shortest way out. Cutting it is what keeps the
// trail short across hours of mining, and it is what collapses a tangle of tunnels
// down to the few crumbs that made real progress.
export function pruneLoop(existing, crumb, radius = LOOP_RADIUS) {
    // The immediately-preceding crumb is EXCLUDED from the search. A loop means
    // returning somewhere you were a while ago — not the place you just stepped off.
    // Without this exclusion the two tuning constants collide: crumbs are recorded
    // CRUMB_SPACING (3) apart, which is inside LOOP_RADIUS (4), so every ordinary
    // forward step looked like a loop closing on its own predecessor and was thrown
    // away. Measured: a straight 3-block-per-step descent kept 4 crumbs out of 8.
    const searchable = existing.slice(0, -1);
    // Oldest match wins: cutting back to the EARLIEST crumb we are near yields the
    // shortest remaining route, not merely the most recent one.
    const closed = searchable.findIndex(c => distance(c, crumb) <= radius);
    if (closed === -1) return [...existing, crumb];
    return existing.slice(0, closed + 1);
}

// Dropping the oldest crumbs is exactly wrong here: the oldest are nearest the
// surface, and they are the ones that matter. Preserve the newest surface anchor and
// the whole descent after it; trim only the history from before that.
export function capTrail(existing, cap = TRAIL_CAP) {
    if (existing.length <= cap) return existing;
    let anchor = -1;
    for (let i = existing.length - 1; i >= 0; i--) {
        if (existing[i].surface) { anchor = i; break; }
    }
    // No surface anchor at all: nothing to protect, so keep the newest crumbs.
    if (anchor === -1) return existing.slice(existing.length - cap);
    // The anchor is the exit. It is kept UNCONDITIONALLY — losing it means losing the
    // only crumb that says "open sky is here", which is the entire point of the trail.
    // A very long descent therefore keeps the anchor plus the newest cap-1 crumbs; the
    // gap that leaves in the middle is acceptable because a failed hop while retracing
    // falls through to digging, so a sparse trail degrades to today's behaviour rather
    // than to a trap.
    const descent = existing.slice(anchor + 1);
    return [existing[anchor], ...descent.slice(Math.max(0, descent.length - (cap - 1)))];
}

export function recordCrumb(bot) {
    const position = bot?.entity?.position;
    if (!position) return null;   // dead or mid-teleport — never record
    const last = trail[trail.length - 1];
    const here = { x: Math.floor(position.x), y: Math.floor(position.y), z: Math.floor(position.z) };
    if (last && distance(last, here) < CRUMB_SPACING) return null;
    let surface = false;
    try { surface = isDrySurfacePosition(bot); } catch { /* world mid-load */ }
    const crumb = { ...here, at: Date.now(), surface };
    trail = capTrail(pruneLoop(trail, crumb));
    schedulePersist();
    return crumb;
}

export function trailCrumbs() { return trail; }

// A swimmer may be too far from the ordered trail for routeToSurface() to make a
// walkability promise, but a previously occupied dry crumb is still hard evidence
// that land exists there. It is a fallback bearing only; local shoreline perception
// is always preferred.
export function nearestSurfaceCrumb(position, maxDistance = 192) {
    if (!position) return null;
    let nearest = null;
    let best = Infinity;
    for (const crumb of trail) {
        if (!crumb.surface) continue;
        const d = distance(crumb, position);
        if (d < best && d <= maxDistance) {
            best = d;
            nearest = crumb;
        }
    }
    return nearest ? { ...nearest, distance: best } : null;
}

export function clearTrail() {
    trail = [];
    schedulePersist();
}

// The ordered hops from the body back to open sky, nearest hop first, or null.
export function routeToSurface(position) {
    if (!position || !trail.length) return null;
    let nearest = -1;
    let best = Infinity;
    for (let i = 0; i < trail.length; i++) {
        const d = distance(trail[i], position);
        if (d < best) { best = d; nearest = i; }
    }
    // Standing somewhere this trail never went: it promises nothing useful.
    if (nearest === -1 || best > LOOP_RADIUS * 2) return null;
    // Scan back to the entrance of the descent the body is currently inside — not an
    // older surface visit from a previous trip.
    let anchor = -1;
    for (let i = nearest; i >= 0; i--) {
        if (trail[i].surface) { anchor = i; break; }
    }
    if (anchor === -1) {
        // COLD-START FALLBACK. The sampler can begin (or the agent restart) with the
        // body already underground — the first live run did exactly that: a descent
        // recorded 38 -> 13 with not one crumb on open ground, so this function
        // returned null and the whole subsystem sat inert while the agent starved at
        // 1 HP. An anchorless trail still knows which way is up: the highest ground
        // the body ever stood on. Climbing there beats digging blind from the
        // bottom, and the ordinary dig rungs take over from that higher, older point.
        let highest = nearest;
        for (let i = 0; i < nearest; i++) {
            if (trail[i].y > trail[highest].y) highest = i;
        }
        // Less than one crumb-spacing of height to gain is not worth the walk.
        if (trail[highest].y < trail[nearest].y + CRUMB_SPACING) return null;
        return trail.slice(highest, nearest + 1).reverse();
    }
    return trail.slice(anchor, nearest + 1).reverse();
}

export function formatTrailPrompt(position) {
    const route = routeToSurface(position);
    if (!route?.length) return '';
    const exit = route[route.length - 1];
    // An anchorless route ends at remembered high ground, not proven open sky — the
    // prompt must not promise more than the trail actually knows.
    if (!exit.surface) {
        return `You know a path toward higher ground: your own trail climbs to Y:${exit.y}, ${route.length} hops from here. The surface is somewhere above that.`;
    }
    return `You know the way out: a recorded route back to open sky, ${route.length} hops from here, surfacing at Y:${exit.y}.`;
}

export async function initTrail(baseDir = BASE_DIR) {
    trailFile = path.join(baseDir, 'memory', '.trail.json');
    trail = [];
    await fs.mkdir(path.dirname(trailFile), { recursive: true }).catch(() => {});
    try {
        const loaded = JSON.parse(await fs.readFile(trailFile, 'utf-8'));
        if (Array.isArray(loaded.trail)) trail = loaded.trail;
    } catch { /* first run */ }
}

// A 1s sampler must not thrash the disk, and OneDrive sync makes that worse. Debounce
// and write atomically; a lost crumb costs nothing, a torn file costs the trail.
function schedulePersist() {
    if (persistTimer) return;
    persistTimer = setTimeout(() => {
        persistTimer = null;
        atomicWriteJSON(trailFile, { trail }).catch(() => {});
    }, PERSIST_DEBOUNCE_MS);
    persistTimer.unref?.();
}
