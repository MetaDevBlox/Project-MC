# Task 1 brief

## Global Constraints

- Spec: `docs/superpowers/specs/2026-07-23-escape-trail-design.md`
- Tuning constants, exact values: `CRUMB_SPACING = 3`, `LOOP_RADIUS = 4`, `TRAIL_CAP = 512`, `SAMPLE_INTERVAL_MS = 1000`, `PERSIST_DEBOUNCE_MS = 5000`. `routeToSurface` rejects a body further than `LOOP_RADIUS * 2` (8 blocks) from its nearest crumb.
- Crumb shape, exact: `{ x, y, z, at, surface }` — integers for x/y/z, `at` is `Date.now()`, `surface` is a boolean.
- Persistence file: `memory/.trail.json`, written with `atomicWriteJSON` from `lib/util.js` (never raw `fs.writeFile` — OneDrive sync makes partial writes real).
- **There is NO git repository in this project.** Skip every commit step; each task ends by running the tests shown and confirming they pass.
- `npm test` runs ESLint first, then the suite. Both must be clean. Baseline entering this plan: **695 tests passing, 0 lint errors.**
- ESLint has `no-unused-vars` and `no-undef` as errors.
- **No circular imports.** The repo has zero and must keep zero. `lib/trail.js` may import `./perception.js` and `./util.js` only. `lib/actions.js` may import `./trail.js` (trail does not import actions).
- **A human may be editing other files concurrently.** Touch only the files each task names. If a lint error or test failure appears in a file you did not touch, report it — do not fix it. Use `npm run test:only` to run tests when the lint gate blocks on someone else's file.
- Comments explain WHY, not what. Preserve the comments given in each step verbatim.
- **Mutation-check every guard you test.** Three tasks in the previous feature shipped tests that passed regardless of the implementation. For each safety guard, remove it, confirm a test fails, restore it exactly, confirm green.

---

### Task 1: The trail module — recording, pruning, and route lookup

**Files:**
- Create: `LORE-Agent/lib/trail.js`
- Test: `LORE-Agent/test/trail.test.mjs`

**Interfaces:**
- Consumes: `isDrySurfacePosition(bot)` from `./perception.js`; `atomicWriteJSON(file, value)` from `./util.js`
- Produces:
  - `CRUMB_SPACING: 3`, `LOOP_RADIUS: 4`, `TRAIL_CAP: 512`
  - `pruneLoop(trail, crumb, radius) -> Array` (pure)
  - `capTrail(trail, cap) -> Array` (pure)
  - `recordCrumb(bot) -> crumb | null`
  - `trailCrumbs() -> Array`
  - `routeToSurface(position) -> Array | null`
  - `formatTrailPrompt(position) -> string`
  - `clearTrail() -> void`
  - `initTrail(baseDir) -> Promise<void>`

- [ ] **Step 1: Write the failing test**

Create `LORE-Agent/test/trail.test.mjs`:

```javascript
import { test } from 'node:test';
import assert from 'node:assert/strict';
import vec3Pkg from 'vec3';
const { Vec3 } = vec3Pkg;

import {
    pruneLoop, capTrail, recordCrumb, trailCrumbs, routeToSurface,
    formatTrailPrompt, clearTrail,
    CRUMB_SPACING, LOOP_RADIUS, TRAIL_CAP
} from '../lib/trail.js';

const crumb = (x, y, z, surface = false) => ({ x, y, z, at: 1000, surface });

// A bot standing at a position, optionally on dry surface ground.
function bodyAt(x, y, z, { surface = false } = {}) {
    const air = pos => ({ name: 'air', boundingBox: 'empty', position: pos, shapes: [] });
    const stone = pos => ({ name: 'stone', boundingBox: 'block', position: pos, shapes: [[0, 0, 0, 1, 1, 1]] });
    return {
        entity: { position: new Vec3(x, y, z), height: 1.62 },
        game: { minY: -64, height: 384 },
        // Surface: solid floor, clear body cells, open sky. Otherwise: enclosed.
        blockAt(pos) {
            const py = Math.floor(pos.y);
            if (!surface) return py === Math.floor(y) || py === Math.floor(y) + 1 ? air(pos) : stone(pos);
            return py < Math.floor(y) ? stone(pos) : air(pos);
        }
    };
}

test('pruneLoop keeps a trail that never doubles back', () => {
    const trail = [crumb(0, 64, 0), crumb(4, 64, 0), crumb(8, 64, 0)];
    assert.equal(pruneLoop(trail, crumb(12, 64, 0), LOOP_RADIUS).length, 4);
});

// THE RULE THAT KEEPS IT SHORT. Walking back to where you already were means the
// stretch in between was a round trip and cannot be on the shortest way out.
test('pruneLoop discards the round trip when the body returns to a known crumb', () => {
    const trail = [
        crumb(0, 64, 0),    // A
        crumb(4, 64, 0),    // B
        crumb(8, 64, 0),    // C
        crumb(8, 64, 6),    // D
        crumb(8, 64, 12)    // E
    ];
    // Back beside C.
    const pruned = pruneLoop(trail, crumb(9, 64, 1), LOOP_RADIUS);
    assert.deepEqual(pruned.map(c => [c.x, c.z]), [[0, 0], [4, 0], [8, 0]],
        'the D-E detour must be dropped, the A-B-C spine kept');
});

test('pruneLoop returns the trail to the OLDEST matching crumb, not the newest', () => {
    const trail = [crumb(0, 64, 0), crumb(20, 64, 0), crumb(1, 64, 1)];
    // (1,64,1) is near (0,64,0); a new crumb there must cut back to index 0.
    const pruned = pruneLoop(trail, crumb(0, 64, 2), LOOP_RADIUS);
    assert.equal(pruned.length, 1);
    assert.equal(pruned[0].x, 0);
});

test('capTrail preserves the newest surface anchor and everything after it', () => {
    // The oldest crumbs are nearest the surface, so a naive drop-oldest would throw
    // away the only crumbs that matter. The descent must survive the cap.
    const trail = [
        ...Array.from({ length: 10 }, (_, i) => crumb(i, 64, 0)),  // ancient history
        crumb(100, 64, 0, true),                                    // the entrance
        ...Array.from({ length: 5 }, (_, i) => crumb(100, 60 - i, 0)) // the descent
    ];
    const capped = capTrail(trail, 8);
    assert.ok(capped.length <= 8);
    assert.ok(capped.some(c => c.surface), 'the surface anchor must survive');
    assert.equal(capped[capped.length - 1].y, 56, 'the newest descent crumb must survive');
});

test('capTrail leaves a short trail untouched', () => {
    const trail = [crumb(0, 64, 0), crumb(4, 64, 0)];
    assert.deepEqual(capTrail(trail, TRAIL_CAP), trail);
});

test('a first crumb is always recorded', () => {
    clearTrail();
    assert.ok(recordCrumb(bodyAt(0, 64, 0)));
    assert.equal(trailCrumbs().length, 1);
});

test('a body that has barely moved drops no new crumb', () => {
    clearTrail();
    recordCrumb(bodyAt(0, 64, 0));
    assert.equal(recordCrumb(bodyAt(CRUMB_SPACING - 1, 64, 0)), null);
    assert.equal(trailCrumbs().length, 1);
});

test('a body that has moved far enough drops a crumb', () => {
    clearTrail();
    recordCrumb(bodyAt(0, 64, 0));
    assert.ok(recordCrumb(bodyAt(CRUMB_SPACING + 1, 64, 0)));
    assert.equal(trailCrumbs().length, 2);
});

test('a crumb records whether the body was on dry surface at the time', () => {
    clearTrail();
    recordCrumb(bodyAt(0, 64, 0, { surface: true }));
    assert.equal(trailCrumbs()[0].surface, true);
    recordCrumb(bodyAt(0, 50, 0));
    assert.equal(trailCrumbs()[1].surface, false);
});

test('no entity means no crumb — never record mid-death or mid-teleport', () => {
    clearTrail();
    assert.equal(recordCrumb({}), null);
    assert.equal(recordCrumb(null), null);
    assert.equal(trailCrumbs().length, 0);
});

test('routeToSurface returns the slice from the body back to open sky, nearest first', () => {
    clearTrail();
    recordCrumb(bodyAt(0, 64, 0, { surface: true }));
    recordCrumb(bodyAt(0, 60, 0));
    recordCrumb(bodyAt(0, 56, 0));
    const route = routeToSurface(new Vec3(0, 56, 0));
    assert.ok(route);
    assert.equal(route[0].y, 56, 'the first hop is the crumb nearest the body');
    assert.equal(route[route.length - 1].y, 64, 'the last hop is the surface');
    assert.equal(route[route.length - 1].surface, true);
});

test('routeToSurface returns null with no trail at all', () => {
    clearTrail();
    assert.equal(routeToSurface(new Vec3(0, 56, 0)), null);
});

test('routeToSurface returns null when the trail never touched the surface', () => {
    clearTrail();
    recordCrumb(bodyAt(0, 50, 0));
    recordCrumb(bodyAt(0, 46, 0));
    assert.equal(routeToSurface(new Vec3(0, 46, 0)), null,
        'a trail with no surface anchor cannot promise a way out');
});

test('routeToSurface returns null when the body is not standing on its own trail', () => {
    clearTrail();
    recordCrumb(bodyAt(0, 64, 0, { surface: true }));
    recordCrumb(bodyAt(0, 60, 0));
    assert.equal(routeToSurface(new Vec3(500, 60, 500)), null,
        'a far-away body has no usable route home from this trail');
});

test('formatTrailPrompt is silent when there is no route', () => {
    clearTrail();
    assert.equal(formatTrailPrompt(new Vec3(0, 56, 0)), '');
});

test('formatTrailPrompt states the hop count and the surface height', () => {
    clearTrail();
    recordCrumb(bodyAt(0, 64, 0, { surface: true }));
    recordCrumb(bodyAt(0, 60, 0));
    recordCrumb(bodyAt(0, 56, 0));
    const line = formatTrailPrompt(new Vec3(0, 56, 0));
    assert.match(line, /3/, 'the hop count must be stated');
    assert.match(line, /64/, 'the surface height must be stated');
    assert.match(line, /way out|route|surface/i);
});

test('clearTrail empties the trail', () => {
    clearTrail();
    recordCrumb(bodyAt(0, 64, 0));
    clearTrail();
    assert.equal(trailCrumbs().length, 0);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd LORE-Agent && node --test --test-concurrency=1 test/trail.test.mjs`
Expected: FAIL — `Cannot find module '.../lib/trail.js'`

- [ ] **Step 3: Write minimal implementation**

Create `LORE-Agent/lib/trail.js`:

```javascript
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

export const CRUMB_SPACING = 3;   // blocks of travel before a new crumb is worth keeping
export const LOOP_RADIUS = 4;     // returning within this of an old crumb closes a loop
export const TRAIL_CAP = 512;     // hard backstop; pruning is the real bound
export const PERSIST_DEBOUNCE_MS = 5000;

let trailFile = path.join(process.cwd(), 'memory', '.trail.json');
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
    // Oldest match wins: cutting back to the EARLIEST crumb we are near yields the
    // shortest remaining route, not merely the most recent one.
    const closed = existing.findIndex(c => distance(c, crumb) <= radius);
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
    if (anchor === -1) return existing.slice(existing.length - cap);
    const kept = existing.slice(anchor);
    // Even the descent alone can exceed the cap in a pathological world. An
    // over-long trail is still better than no trail, so trim from the oldest end.
    return kept.length > cap ? kept.slice(kept.length - cap) : kept;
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
    if (anchor === -1) return null;
    return trail.slice(anchor, nearest + 1).reverse();
}

export function formatTrailPrompt(position) {
    const route = routeToSurface(position);
    if (!route?.length) return '';
    const exit = route[route.length - 1];
    return `You know the way out: a recorded route back to open sky, ${route.length} hops from here, surfacing at Y:${exit.y}.`;
}

export async function initTrail(baseDir = process.cwd()) {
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
```

- [ ] **Step 4: Run test to verify it passes**

Run: `cd LORE-Agent && node --test --test-concurrency=1 test/trail.test.mjs`
Expected: PASS, 17 tests.

- [ ] **Step 5: Mutation-check the two rules that carry the design**

Run each mutation, confirm the named test fails, then restore the file exactly and confirm green again.

1. In `pruneLoop`, change `existing.findIndex(...)` to `existing.findLastIndex(...)`.
   Expected: `pruneLoop returns the trail to the OLDEST matching crumb, not the newest` FAILS.
2. In `capTrail`, replace the whole body with `return existing.slice(existing.length - cap);`.
   Expected: `capTrail preserves the newest surface anchor and everything after it` FAILS.
3. In `routeToSurface`, delete the line `if (nearest === -1 || best > LOOP_RADIUS * 2) return null;`.
   Expected: `routeToSurface returns null when the body is not standing on its own trail` FAILS.

Report which mutations were caught. Any that slip through means the test is not real coverage — say so.

- [ ] **Step 6: Confirm no regression**

Run: `cd LORE-Agent && npm test`
Expected: `ℹ fail 0`, lint clean.
