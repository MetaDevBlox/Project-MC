# Task 6 brief

## Global Constraints

- Spec: `docs/superpowers/specs/2026-07-22-opportunistic-ore-prospecting-design.md`
- Detour budgets (spec, as edited by the user): **very_rare 20, rare 10, serves-an-open-need 12, common 4**. Straight-line distance in blocks.
- Max **2** ores per checkpoint.
- `npm test` runs ESLint first and must stay clean. Baseline before this work: **618 tests passing, 0 lint errors.**
- Run tests with `--test-concurrency=1` (already the npm script default).
- **No circular imports.** The repo currently has zero and must keep zero. `actions.js` MUST NOT import `prospecting.js`.
- **`serves` values must be real Drives standard ids.** The only valid ids are `weapon, food, blocks, home, armor, bed, shield`. The spec's table wrote "fuel" and "tools" in the Serves column; those are not ids. Coal and iron both map to `['armor', 'shield']` — the standards whose `canCloseNow` requires `iron_ingot`, which is what coal smelts and iron ore supplies. Everything else has `serves: []` and relies on the rarity floor.
- There is **no git repository** in this project. Skip every `git commit` step; instead run the test command shown and confirm it passes before moving to the next task.

---

### Task 6: Call it between actions, and mid-tunnel

**Files:**
- Modify: `LORE-Agent/lib/planner.js`
- Modify: `LORE-Agent/lib/actions.js`
- Test: `LORE-Agent/test/prospecting-wiring.test.mjs`

**Interfaces:**
- Consumes: `harvestPassingOre` (Task 5), `unmetNeedIds` (Task 1)
- Produces: `deps.prospect(bot) -> Promise<{ mined: string[] }>` available to `executeAction`

- [ ] **Step 1: Write the failing test**

Create `LORE-Agent/test/prospecting-wiring.test.mjs`:

```javascript
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';

const planner = await fs.readFile(new URL('../lib/planner.js', import.meta.url), 'utf8');
const actions = await fs.readFile(new URL('../lib/actions.js', import.meta.url), 'utf8');

test('the body loop prospects between actions', () => {
    assert.match(planner, /harvestPassingOre\(bot, \{ unmetNeeds: unmetNeedIds\(\) \}\)/,
        'prospecting must run between actions, fed by the live Drives needs');
});

test('the tunnel prospects mid-excavation through injected deps', () => {
    assert.match(planner, /prospect:/, 'the planner must inject the hook into deps');
    assert.match(actions, /deps\?\.prospect/,
        'excavation must call the injected hook, not import prospecting directly');
});

// The repo has zero circular imports and must keep zero. actions.js importing
// prospecting.js would create one, since prospecting.js imports actions.js.
test('actions.js never imports prospecting.js', () => {
    assert.doesNotMatch(actions, /from '\.\/prospecting\.js'/,
        'that import would create a cycle — the hook is injected via deps instead');
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd LORE-Agent && node --test --test-concurrency=1 test/prospecting-wiring.test.mjs`
Expected: FAIL — first two tests fail; the third already passes.

- [ ] **Step 3: Wire the planner**

In `LORE-Agent/lib/planner.js`, add to the imports:

```javascript
import { harvestPassingOre } from './prospecting.js';
```

Find the existing drives import line:

```javascript
import { topNeeds, survivalDirective, forwardPlanningLine } from './drives.js';
```

Replace with:

```javascript
import { topNeeds, survivalDirective, forwardPlanningLine, unmetNeedIds } from './drives.js';
```

Find the immobility net block added previously (it begins with the comment
`// Body-level immobility net.`) and insert this **immediately above** it:

```javascript
            // Opportunistic prospecting: the body has just finished an action and is
            // wherever that left it. Ore it can actually harvest, near enough to be
            // worth the detour, gets taken now rather than walked past forever.
            const passing = await harvestPassingOre(bot, { unmetNeeds: unmetNeedIds() });
            if (passing.mined.length) {
                console.log(`⛏️ Picked up ${passing.mined.join(', ')} on the way.`);
            }

```

- [ ] **Step 4: Inject the hook into deps**

In `LORE-Agent/lib/planner.js`, find:

```javascript
                actionResult = await executeAction(bot, act, argsUsed, deps);
```

Replace with:

```javascript
                actionResult = await executeAction(bot, act, argsUsed, {
                    ...deps,
                    // Injected rather than imported: actions.js importing prospecting.js
                    // would close an import cycle, since prospecting.js imports actions.js.
                    prospect: target => harvestPassingOre(target, { unmetNeeds: unmetNeedIds() })
                });
```

- [ ] **Step 5: Call the hook mid-tunnel**

In `LORE-Agent/lib/actions.js`, find:

```javascript
async function excavateBunkerWorkspace(bot) {
```

Replace with:

```javascript
async function excavateBunkerWorkspace(bot, deps = null) {
```

Inside the stairs loop, find:

```javascript
            if (bot.entity.position.distanceTo(stair.feet) > 1.75) break;
            stairSteps++;
```

Replace with:

```javascript
            if (bot.entity.position.distanceTo(stair.feet) > 1.75) break;
            stairSteps++;
            // A tunnel runs for tens of seconds. Without a checkpoint here the agent
            // would not look at what it just exposed until the whole thing finished.
            await deps?.prospect?.(bot);
```

Find the `mine_tunnel` call site:

```javascript
                const work = await excavateBunkerWorkspace(bot);
```

Replace with:

```javascript
                const work = await excavateBunkerWorkspace(bot, deps);
```

- [ ] **Step 6: Run test to verify it passes**

Run: `cd LORE-Agent && node --test --test-concurrency=1 test/prospecting-wiring.test.mjs`
Expected: PASS, 3 tests.

- [ ] **Step 7: Confirm no regression**

Run: `cd LORE-Agent && npm test`
Expected: `ℹ fail 0`, lint clean. Total should be **618 + 29 = 647** tests.
