# Task 3 brief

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
