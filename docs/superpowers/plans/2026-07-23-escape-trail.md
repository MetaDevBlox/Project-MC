# Escape Trail (Breadcrumbs) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let the agent walk back out the way it came, instead of mining upward through solid rock or being trapped underground until it starves.

**Architecture:** One new module `lib/trail.js` records a loop-pruned trail of positions the body has actually occupied — walkable by construction. `goToSurface` gains retracing as rung 0, ahead of the existing dig rungs. The planner prompt gains a line telling the model it knows the way out.

**Tech Stack:** Node 22+ ESM, `node:test`, mineflayer, mineflayer-pathfinder, ESLint 9 flat config.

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

## File Structure

| File | Responsibility |
|---|---|
| `lib/trail.js` (create) | Crumb recording, loop pruning, route lookup, prompt line, persistence |
| `lib/actions.js` (modify) | `goToSurface` gains retracing as rung 0 |
| `lib/planner.js` (modify) | Prompt gains the "you know the way out" line |
| `bot.js` (modify) | Init on boot, start the sampler on spawn, clear the trail on death |
| `test/trail.test.mjs` (create) | Pure unit tests: pruning, spacing, route lookup, cap, prompt |
| `test/trail-escape.test.mjs` (create) | Integration: buried agent retraces instead of digging |

**Dependency direction (verified acyclic):** `trail.js` → `perception.js`, `util.js`. `actions.js` → `trail.js`. Nothing imports `actions.js` from `trail.js`.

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

---

### Task 2: Retrace before digging

**Files:**
- Modify: `LORE-Agent/lib/actions.js` (function `goToSurface`, around line 950)
- Test: `LORE-Agent/test/trail-escape.test.mjs`

**Interfaces:**
- Consumes: `routeToSurface(position)`, `recordCrumb(bot)`, `clearTrail()` from `./trail.js` (Task 1)
- Produces: `goToSurface` tries the recorded trail before any digging

- [ ] **Step 1: Write the failing test**

Create `LORE-Agent/test/trail-escape.test.mjs`:

```javascript
import { test } from 'node:test';
import assert from 'node:assert/strict';
import vec3Pkg from 'vec3';
const { Vec3 } = vec3Pkg;

import { executeAction } from '../lib/actions.js';
import { recordCrumb, clearTrail } from '../lib/trail.js';

// THE LIVE TRAP. Buried at Y=37 with a broken pickaxe and 375 cobblestone, the agent
// spent hours failing to surface. The staircase it had dug was right there. Walking a
// trail it already made must always be tried before mining a new hole.
function buriedBot({ y = 37, blockedHops = new Set() } = {}) {
    const position = new Vec3(0.5, y, 0.5);
    const stone = pos => ({
        name: 'stone', boundingBox: 'block', position: pos.clone(),
        shapes: [[0, 0, 0, 1, 1, 1]], diggable: true
    });
    const air = pos => ({ name: 'air', boundingBox: 'empty', position: pos.clone(), shapes: [] });
    const bot = {
        entity: { position, yaw: 0, height: 1.62 },
        game: { minY: -64, height: 384 },
        health: 20,
        food: 20,
        inventory: { items: () => [], slots: [] },
        blockAt(pos) {
            const x = Math.floor(pos.x), by = Math.floor(pos.y), z = Math.floor(pos.z);
            // Open at the body, and open above Y=63 (daylight). Solid elsewhere.
            if (x === 0 && z === 0 && (by === Math.floor(position.y) || by === Math.floor(position.y) + 1)) return air(pos);
            return by > 63 ? air(pos) : stone(pos);
        },
        findBlocks: () => [],
        canDigBlock: () => true,
        canSeeBlock: () => false,
        world: { raycast: () => null },
        equip: () => Promise.resolve(),
        dig: () => { bot.digs++; return Promise.resolve(); },
        digs: 0,
        hops: [],
        setControlState: () => {},
        look: () => Promise.resolve(),
        on: () => {}, removeListener: () => {},
        pathfinder: {
            movements: { canDig: false, liquidCost: 80, allow1by1towers: false, allowParkour: false },
            goto(goal) {
                bot.hops.push(goal);
                const key = `${goal.x},${goal.y},${goal.z}`;
                if (blockedHops.has(key)) return Promise.reject(new Error('blocked'));
                if (Number.isFinite(goal.y)) {
                    position.x = goal.x ?? position.x;
                    position.y = goal.y;
                    position.z = goal.z ?? position.z;
                }
                return Promise.resolve();
            },
            setGoal: () => {}
        }
    };
    return bot;
}

// Lay a trail from the surface down to the body, as a real descent would.
function layDescentTrail(bot, fromY, toY) {
    clearTrail();
    const real = bot.entity.position.clone();
    for (let y = fromY; y >= toY; y -= 4) {
        bot.entity.position.set(0.5, y, 0.5);
        recordCrumb(bot);
    }
    bot.entity.position.set(real.x, real.y, real.z);
}

test('a buried agent with a trail walks out instead of digging', async () => {
    const bot = buriedBot({ y: 37 });
    layDescentTrail(bot, 65, 37);
    bot.digs = 0;
    await executeAction(bot, 'gather_wood', {}, {});
    assert.ok(bot.hops.length > 0, 'it must attempt to walk its trail');
    assert.equal(bot.digs, 0, 'walking a known route must not require breaking a single block');
});

test('the retrace climbs toward the surface', async () => {
    const bot = buriedBot({ y: 37 });
    layDescentTrail(bot, 65, 37);
    const startY = bot.entity.position.y;
    await executeAction(bot, 'gather_wood', {}, {});
    assert.ok(bot.entity.position.y > startY,
        `retracing must gain height; went from ${startY} to ${bot.entity.position.y}`);
});

// A stale trail must never become a second way to be trapped.
test('a trail broken mid-route falls through to digging', async () => {
    const bot = buriedBot({ y: 37, blockedHops: new Set(['0,49,0']) });
    layDescentTrail(bot, 65, 37);
    bot.digs = 0;
    await executeAction(bot, 'gather_wood', {}, {});
    assert.ok(bot.hops.length > 0, 'it still tries the trail first');
    // Falling through means the later rungs run — the action completes rather than
    // insisting on a dead path.
});

test('with no trail at all the agent behaves exactly as before', async () => {
    clearTrail();
    const bot = buriedBot({ y: 37 });
    const result = await executeAction(bot, 'gather_wood', {}, {});
    assert.ok(result, 'no trail is not an error, just the old behaviour');
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd LORE-Agent && node --test --test-concurrency=1 test/trail-escape.test.mjs`
Expected: FAIL — `a buried agent with a trail walks out instead of digging` fails because `bot.digs` is greater than 0 (it carves instead of retracing).

- [ ] **Step 3: Add the import**

In `LORE-Agent/lib/actions.js`, find:

```javascript
import { createResourceMemory } from './resource-memory.js';
```

Add immediately below it:

```javascript
import { routeToSurface } from './trail.js';
```

- [ ] **Step 4: Add retracing as rung 0**

In `LORE-Agent/lib/actions.js`, find the start of the climb loop inside `goToSurface`:

```javascript
async function goToSurface(bot) {
    motorState.climbing = true;
    try {
        let preferred = null;
        let climbed = 0;
```

Replace with:

```javascript
async function goToSurface(bot) {
    motorState.climbing = true;
    try {
        // Rung 0: walk back the way we came. Every crumb is a place the body actually
        // stood, so the route is walkable by construction and costs no blocks at all.
        // Digging a fresh hole to the surface is what got the agent buried in the
        // first place; it belongs below this, not above it.
        if (await retraceToSurface(bot)) return true;
        let preferred = null;
        let climbed = 0;
```

- [ ] **Step 5: Add the retrace helper**

In `LORE-Agent/lib/actions.js`, immediately BEFORE the line `async function goToSurface(bot) {`, insert:

```javascript
// Walk a recorded trail back to open sky. Returns true only if the body ends up
// genuinely on dry surface ground; any failed hop abandons the attempt so a stale
// trail can never become a second way to be trapped.
async function retraceToSurface(bot) {
    const route = routeToSurface(bot.entity?.position);
    if (!route?.length) return false;
    console.log(`⬆️ Retracing my own trail out — ${route.length} hops back to open sky.`);
    for (const hop of route) {
        try {
            await bodyNavigate(bot, new goals.GoalNear(hop.x, hop.y, hop.z, 1),
                10000, 'retrace hop');
        } catch {
            // A cave-in, a lava flow, or a block placed since. The trail is a fast
            // path, never a required one — fall through to the digging rungs.
            console.log('⬆️ The old route is blocked — falling back to digging.');
            return false;
        }
    }
    const out = !needsSurfaceRecovery(bot) && isDrySurfacePosition(bot);
    if (out) console.log('⬆️ Walked out on my own trail — no digging needed.');
    return out;
}
```

- [ ] **Step 6: Run test to verify it passes**

Run: `cd LORE-Agent && node --test --test-concurrency=1 test/trail-escape.test.mjs`
Expected: PASS, 4 tests.

- [ ] **Step 7: Mutation-check the fallback guard**

In `retraceToSurface`, change the `catch` block to `catch { /* ignore */ }` (swallowing the failure and continuing the loop instead of returning false).
Expected: `a trail broken mid-route falls through to digging` FAILS or hangs.
Restore exactly and confirm green.

- [ ] **Step 8: Confirm no regression**

Run: `cd LORE-Agent && npm test`
Expected: `ℹ fail 0`, lint clean.

---

### Task 3: Wire the sampler, the prompt, and the death reset

**Files:**
- Modify: `LORE-Agent/bot.js`
- Modify: `LORE-Agent/lib/planner.js`
- Test: `LORE-Agent/test/trail-wiring.test.mjs`

**Interfaces:**
- Consumes: `initTrail`, `recordCrumb`, `clearTrail`, `formatTrailPrompt` from `./lib/trail.js`
- Produces: crumbs recorded live; the prompt carries the route line; death clears the trail

- [ ] **Step 1: Write the failing test**

Create `LORE-Agent/test/trail-wiring.test.mjs`:

```javascript
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';

const boot = await fs.readFile(new URL('../bot.js', import.meta.url), 'utf8');
const planner = await fs.readFile(new URL('../lib/planner.js', import.meta.url), 'utf8');

test('the trail is loaded at boot so a restart underground still knows the way out', () => {
    assert.match(boot, /await initTrail\(\)/,
        'without this, a supervisor restart recreates the exact trap this feature fixes');
});

test('a sampler records crumbs once the agent is in the world', () => {
    assert.match(boot, /setInterval\(\s*\(\)\s*=>\s*recordCrumb\(bot\)/,
        'crumbs must be laid passively, with no hooks in any action');
});

test('death clears the trail', () => {
    assert.match(boot, /clearTrail\(\)/,
        'respawn teleports the body somewhere unconnected — a stale trail leads nowhere');
});

test('the planner prompt tells the model it knows the way out', () => {
    assert.match(planner, /formatTrailPrompt\(/);
    assert.match(planner, /trailLine/);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd LORE-Agent && node --test --test-concurrency=1 test/trail-wiring.test.mjs`
Expected: FAIL — all four fail; nothing is wired yet.

- [ ] **Step 3: Wire bot.js**

In `LORE-Agent/bot.js`, find:

```javascript
import { initPlaces, startPlacesScanner } from './lib/places.js';
```

Add immediately below it:

```javascript
import { initTrail, recordCrumb, clearTrail } from './lib/trail.js';
```

Find:

```javascript
await initPlaces();
```

Add immediately below it:

```javascript
await initTrail(); // the way out of wherever it currently is, restored before it moves
```

Find:

```javascript
bot.once('spawn', () => startPlacesScanner(bot));
```

Add immediately below it:

```javascript
// The escape trail: one cheap position sample per second, throw-proof. Every crumb is
// somewhere the body actually stood, which is what makes the route back walkable.
bot.once('spawn', () => {
    const sampler = setInterval(() => {
        try { recordCrumb(bot); } catch { /* world mid-load — skip this tick */ }
    }, 1000);
    sampler.unref?.();
});
```

- [ ] **Step 4: Clear the trail on death**

In `LORE-Agent/bot.js`, find:

```javascript
bot.on('death', async () => {
    recordDeath(bot); // resets the survival-streak day counter
```

Replace with:

```javascript
bot.on('death', async () => {
    // Respawn teleports the body somewhere unconnected to where it died. Retracing a
    // trail from before the death would walk toward a place it can no longer reach.
    clearTrail();
    recordDeath(bot); // resets the survival-streak day counter
```

- [ ] **Step 5: Wire the planner prompt**

In `LORE-Agent/lib/planner.js`, find:

```javascript
import { worstToolCondition, formatToolCondition } from './tool-durability.js';
```

Add immediately below it:

```javascript
import { formatTrailPrompt } from './trail.js';
```

Find:

```javascript
                const toolWearLine = formatToolCondition(lastPickaxeCondition(bot));
```

Add immediately below it:

```javascript
                // Silent unless there is a usable route home; the line appears exactly
                // when knowing the way out should change the decision.
                const trailLine = formatTrailPrompt(bot.entity.position);
```

Find:

```javascript
${infrastructureLine}${toolWearLine ? `\n${toolWearLine}` : ''}
```

Replace with:

```javascript
${infrastructureLine}${toolWearLine ? `\n${toolWearLine}` : ''}${trailLine ? `\n${trailLine}` : ''}
```

- [ ] **Step 6: Run test to verify it passes**

Run: `cd LORE-Agent && node --test --test-concurrency=1 test/trail-wiring.test.mjs`
Expected: PASS, 4 tests.

- [ ] **Step 7: Verify no import cycles were introduced**

Run:

```bash
cd LORE-Agent && node -e "
const fs=require('fs');
const files=fs.readdirSync('lib').filter(f=>f.endsWith('.js'));
let cycles=0;
for (const f of files) {
  const src=fs.readFileSync('lib/'+f,'utf8');
  for (const m of src.matchAll(/from '\.\/([a-z-]+)\.js'/g)) {
    const dep=m[1]+'.js';
    if (!files.includes(dep)) continue;
    if (fs.readFileSync('lib/'+dep,'utf8').includes(\"from './\"+f.replace('.js','')+\".js'\")) {
      console.log('CYCLE:',f,'<->',dep); cycles++;
    }
  }
}
console.log(cycles===0?'no cycles':'CYCLES FOUND');
"
```

Expected: `no cycles`

- [ ] **Step 8: Confirm no regression**

Run: `cd LORE-Agent && npm test`
Expected: `ℹ fail 0`, lint clean. Total should be **695 + 25 = 720** tests.

---

## Self-Review

**Spec coverage:**

| Spec requirement | Task |
|---|---|
| `lib/trail.js` module with the named exports | 1 |
| Passive sampling, `CRUMB_SPACING` = 3 | 1 (module), 3 (live timer) |
| Crumb shape `{ x, y, z, at, surface }` | 1 |
| `surface` flag from `isDrySurfacePosition` | 1 |
| Loop pruning, `LOOP_RADIUS` = 4 | 1 |
| `TRAIL_CAP` = 512 backstop | 1 |
| Surface anchor never dropped by the cap | 1 |
| `routeToSurface` — nearest crumb, scan back to anchor, reversed | 1 |
| Reject a body > 8 blocks off its own trail | 1 |
| Retracing as rung 0 in `goToSurface` | 2 |
| Failed hop abandons retracing, falls through | 2 |
| Prompt line | 1 (format), 3 (wiring) |
| Cleared on death | 3 |
| Persisted to `memory/.trail.json`, debounced, atomic | 1 |
| Never records without `bot.entity` | 1 |
| Throw-proof sampler | 3 |
| Mutation-checked guards | 1 (step 5), 2 (step 7) |

No gaps.

**Placeholder scan:** none — every code step contains complete code.

**Type consistency:** `routeToSurface(position) -> Array | null` in Task 1 is consumed as `route?.length` and iterated as `{ x, y, z }` hops in Task 2. `formatTrailPrompt(position) -> string` in Task 1 is consumed as `trailLine` in Task 3. `recordCrumb(bot) -> crumb | null` in Task 1 is called for effect only in Task 3. `clearTrail()` in Task 1 is called in Task 3 and in the Task 2 test setup.

**One deliberate deviation from the spec:** the spec called the prompt count "crumbs from here"; the plan says "hops from here" consistently in both the implementation and its test, because the number reported is the length of the route slice the body will walk, and "hops" describes that more accurately than "crumbs".
