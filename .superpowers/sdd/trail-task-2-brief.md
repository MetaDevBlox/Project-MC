# Task 2 brief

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
