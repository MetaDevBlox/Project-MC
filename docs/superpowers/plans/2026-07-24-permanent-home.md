# The Permanent Home Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The agent builds a permanent home on its first day — of dirt if that is all it has — sleeps in it, and later upgrades it to proper material by its own choice.

**Architecture:** Material tiers decide what a house may be made of. The blueprint's material is chosen when the site is designed and recorded on the site, so one structure is always one material. A shell that encloses becomes HOME immediately; being *finished* additionally requires proper material and fixtures. `upgrade_home` converts a provisional house cell by cell without ever opening the shell.

**Tech Stack:** Node 22+ ESM, `node:test`, mineflayer, ESLint 9 flat config.

## Global Constraints

- Spec: `docs/superpowers/specs/2026-07-24-permanent-home-design.md`
- **THE PRINCIPLE:** dirt gets a roof up tonight; the house is not *finished* until it is proper material AND furnished. Upgrading is completing the job, not decoration.
- Material tiers, exact. **proper**: `cobblestone, stone, andesite, granite, diorite, sandstone, cut_sandstone, smooth_sandstone, red_sandstone, packed_mud, mud_bricks`, any `*_planks`, any `*_log`. **provisional**: `dirt, coarse_dirt, grass_block, rooted_dirt`. Everything else stays excluded (gravity blocks and fluids as today).
- `isConstructionMaterial(name)` keeps its exact current meaning (proper only, excludes dirt). Nothing counted as permanent-home stock today changes.
- `CONSTRUCTION_BATCH_BLOCKS` stays **24**. `starter_cabin` stays **5×5×3 = 80 cells**.
- **One material per structure.** Patchwork came from mixing, not from dirt — a blueprint that declares dirt and is verified against dirt is a clean dirt house.
- Free will: the spine may surface upgrading as a readiness gap; it must NEVER force `upgrade_home`. No test may assert that upgrading happens automatically.
- **There is NO git repository.** Skip all commit steps; each task ends by running the tests shown.
- `npm test` runs ESLint then the suite. Both clean. Baseline entering this plan: **835 tests passing, 0 lint errors.**
- ESLint `no-unused-vars` and `no-undef` are errors. Zero import cycles (repo has none).
- **MEMORY FENCE:** `LORE-Agent/memory/` is live agent state. Never create, modify, or delete anything in it. Test scratch goes through `os.tmpdir()` via `fs.mkdtemp`.
- A human may edit other files concurrently. Touch only the files each task names.
- Comments explain WHY, not what. Preserve given comments verbatim.
- **Mutation-check every named guard**: remove it, watch the named test fail, restore exactly, confirm green.

## Existing interfaces (verified on disk — do not re-derive)

- `EMPTY_SITE = { blueprint, anchor, phase, cursor, placed, total, attempts, startedDay, completions }`
- `lockSite({ blueprint, anchor, total, day })`, `updateSite(fields)`, `siteState()`, `completeSite({day})`
- `verifyStructure(bot, layout, anchor, { requiredFixtures = ['crafting_table','furnace','chest'], requirePalette = false })` → `{ structureComplete, usable, homeReady, missingCells, wrongMaterialCells, pendingCells, missingFixtures, verifiedCells, totalCells, ... }`
- `preferredMaterialForRole(layout, role)` reads `layout.foundation_material | wall_material | accent_material`; roles are `foundation | walls | accents | roof`
- `compileLayout(layout)` → `{ cells: [{ dx, dy, dz, role }] }`
- `BUILTIN_BLUEPRINTS.starter_cabin` = hollow_box 5×5×3, all three materials `cobblestone`
- `designBlueprint(bot, { name })` — for a KNOWN name it loads, finds an anchor, and calls `lockSite` (no LLM)
- `actions.js:1477` sets home, gated on `report.homeReady`
- `strictPalette` in `buildHouse` = `active.blueprint === 'starter_cabin'`

## File Structure

| File | Responsibility |
|---|---|
| `lib/materials.js` (create) | Material tiers, best-available choice — pure, import-free |
| `lib/architecture.js` (modify) | Site records `material`; `materialiseLayout`; `designBlueprint` chooses; completion state |
| `lib/actions.js` (modify) | Home on enclosure; `upgrade_home` executor; `strictPalette` follows the site |
| `lib/affordances.js` (modify) | `upgrade_home` dependency |
| `lib/drives.js` (modify) | Dusk finishes a near-complete shell; upgrade surfaced as a gap |
| `lib/planner.js` (modify) | Home line states provisional vs finished |

---

### Task 1: Material tiers — `lib/materials.js`

**Files:** Create `LORE-Agent/lib/materials.js`; Test `LORE-Agent/test/materials.test.mjs`

**Interfaces:**
- Consumes: nothing (import-free)
- Produces: `PROPER_MATERIALS: Set`, `PROVISIONAL_MATERIALS: Set`, `isProperMaterial(name)`, `isProvisionalMaterial(name)`, `materialTier(name) -> 'proper'|'provisional'|null`, `bestAvailableMaterial(invCounts, needed) -> string|null`

- [ ] **Step 1: Write the failing test**

Create `LORE-Agent/test/materials.test.mjs`:

```javascript
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
    isProperMaterial, isProvisionalMaterial, materialTier, bestAvailableMaterial
} from '../lib/materials.js';

// THE PRINCIPLE. A dirt box is a legitimate first night and is NOT a finished house.
// The tiers are what let the agent have a roof tonight and still know it owes itself
// a proper one.
test('stone-family blocks and wood are proper building material', () => {
    for (const name of ['cobblestone', 'stone', 'andesite', 'sandstone',
        'oak_planks', 'acacia_planks', 'oak_log', 'mud_bricks']) {
        assert.equal(isProperMaterial(name), true, `${name} should build a finished house`);
        assert.equal(materialTier(name), 'proper');
    }
});

test('dirt and its relatives are provisional — a roof, not a finished house', () => {
    for (const name of ['dirt', 'coarse_dirt', 'grass_block', 'rooted_dirt']) {
        assert.equal(isProvisionalMaterial(name), true);
        assert.equal(isProperMaterial(name), false, 'a dirt house is never FINISHED');
        assert.equal(materialTier(name), 'provisional');
    }
});

// Gravity blocks fall out of walls and onto the builder; fluids are not blocks.
test('gravity blocks and non-blocks are neither tier', () => {
    for (const name of ['sand', 'gravel', 'water', 'lava', 'torch', 'wheat_seeds']) {
        assert.equal(materialTier(name), null, `${name} must never be built with`);
        assert.equal(isProperMaterial(name), false);
        assert.equal(isProvisionalMaterial(name), false);
    }
});

// The agent builds in the best thing it actually HAS. With 80 cobblestone in the pack
// it builds in stone immediately, exactly as a person would — dirt is the floor of the
// choice, never the default.
test('the best available proper material wins when there is enough of it', () => {
    assert.equal(bestAvailableMaterial({ cobblestone: 90, dirt: 200 }, 80), 'cobblestone');
    assert.equal(bestAvailableMaterial({ oak_planks: 90, dirt: 200 }, 80), 'oak_planks');
});

test('proper material outranks dirt even when dirt is far more plentiful', () => {
    assert.equal(bestAvailableMaterial({ cobblestone: 80, dirt: 999 }, 80), 'cobblestone');
});

test('dirt is chosen only when no proper material covers the build', () => {
    assert.equal(bestAvailableMaterial({ cobblestone: 12, dirt: 200 }, 80), 'dirt',
        'twelve cobble cannot build an eighty-cell house; dirt can, tonight');
});

test('the largest sufficient proper stack wins over a smaller sufficient one', () => {
    assert.equal(bestAvailableMaterial({ cobblestone: 81, oak_planks: 200 }, 80), 'oak_planks');
});

test('nothing sufficient yields nothing — never a half-material house', () => {
    assert.equal(bestAvailableMaterial({ cobblestone: 5, dirt: 9 }, 80), null);
    assert.equal(bestAvailableMaterial({}, 80), null);
});

test('gravity blocks are never selected however many are held', () => {
    assert.equal(bestAvailableMaterial({ sand: 999, gravel: 999 }, 80), null);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd LORE-Agent && node --test --test-concurrency=1 test/materials.test.mjs`
Expected: FAIL — `Cannot find module '.../lib/materials.js'`

- [ ] **Step 3: Write minimal implementation**

Create `LORE-Agent/lib/materials.js`:

```javascript
// What a house may be made of, and what "finished" means.
//
// The agent had built exactly ONE house in its entire recorded history (138
// build_shelter attempts against 1 build_house), and the reason was the material:
// starter_cabin demanded 80 COBBLESTONE, which needs a pickaxe, exposed stone, and
// eighty surviving trips. Dirt is hand-diggable and directly underfoot.
//
// So dirt is allowed — and a dirt house is explicitly NOT FINISHED. That is the whole
// design: a roof tonight, a proper house later, and the agent knows the difference.
//
// Import-free on purpose: pure names and arithmetic.

// A finished house may be made of these.
export const PROPER_MATERIALS = new Set([
    'cobblestone', 'stone', 'andesite', 'granite', 'diorite',
    'sandstone', 'cut_sandstone', 'smooth_sandstone', 'red_sandstone',
    'packed_mud', 'mud_bricks'
]);

// Good enough to enclose a shell tonight; never good enough to call it done.
export const PROVISIONAL_MATERIALS = new Set([
    'dirt', 'coarse_dirt', 'grass_block', 'rooted_dirt'
]);

export function isProperMaterial(name) {
    return PROPER_MATERIALS.has(name)
        || (typeof name === 'string' && (name.endsWith('_planks') || name.endsWith('_log')));
}

export function isProvisionalMaterial(name) {
    return PROVISIONAL_MATERIALS.has(name);
}

// Anything not in a tier is never built with — notably sand and gravel, which fall
// out of a wall and onto whoever is standing under it.
export function materialTier(name) {
    if (isProperMaterial(name)) return 'proper';
    if (isProvisionalMaterial(name)) return 'provisional';
    return null;
}

// The best material the agent can ACTUALLY finish this build with.
//
// Proper material always beats provisional, however much dirt is held: with enough
// cobblestone the house is built in stone from the start. Dirt wins only when nothing
// proper covers the job, which is exactly when a person would also grab dirt.
export function bestAvailableMaterial(invCounts = {}, needed = 0) {
    let proper = null, provisional = null;
    for (const [name, count] of Object.entries(invCounts)) {
        if (count < needed || needed <= 0) continue;
        const tier = materialTier(name);
        if (tier === 'proper' && (!proper || count > invCounts[proper])) proper = name;
        else if (tier === 'provisional' && (!provisional || count > invCounts[provisional])) provisional = name;
    }
    return proper ?? provisional;
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `cd LORE-Agent && node --test --test-concurrency=1 test/materials.test.mjs`
Expected: PASS, 9 tests.

- [ ] **Step 5: Mutation-check the two rules that carry the design**

Each mutation must fail its named test; restore exactly; confirm green.

1. In `bestAvailableMaterial`, `return proper ?? provisional;` → `return provisional ?? proper;`
   Expected: `proper material outranks dirt even when dirt is far more plentiful` FAILS.
2. In `materialTier`, add `if (name === 'sand') return 'proper';` at the top.
   Expected: `gravity blocks are never selected however many are held` FAILS.

Report any mutation that slips through — that is a finding.

- [ ] **Step 6: Confirm no regression**

Run: `cd LORE-Agent && npm test` → `ℹ fail 0`, lint clean.

---

### Task 2: The site records its material, and the blueprint is built in it

**Files:** Modify `LORE-Agent/lib/architecture.js`; Test `LORE-Agent/test/site-material.test.mjs`

**Interfaces:**
- Consumes: `bestAvailableMaterial`, `isProvisionalMaterial` from `./materials.js` (Task 1)
- Produces:
  - `materialiseLayout(layout, material) -> layout` (pure; all three role materials set)
  - `EMPTY_SITE` gains `material: null`
  - `lockSite({ blueprint, anchor, total, day, material })` records it
  - `siteState()` exposes `material` and derived `provisional`
  - `designBlueprint` chooses the material from live inventory and materialises the layout before siting

- [ ] **Step 1: Write the failing test**

Create `LORE-Agent/test/site-material.test.mjs`:

```javascript
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';

import {
    initArchitecture, materialiseLayout, lockSite, siteState, clearSite,
    compileLayout, BUILTIN_BLUEPRINTS, preferredMaterialForRole
} from '../lib/architecture.js';

const scratch = () => fs.mkdtemp(path.join(os.tmpdir(), 'lore-site-')).then(initArchitecture);

test('materialising a layout sets every role to one material', () => {
    const built = materialiseLayout(BUILTIN_BLUEPRINTS.starter_cabin, 'dirt');
    for (const role of ['foundation', 'walls', 'accents', 'roof']) {
        assert.equal(preferredMaterialForRole(built, role), 'dirt',
            `${role} must use the chosen material — mixing is what produced the patchwork shell`);
    }
});

test('materialising does not mutate the original blueprint', () => {
    materialiseLayout(BUILTIN_BLUEPRINTS.starter_cabin, 'dirt');
    assert.equal(BUILTIN_BLUEPRINTS.starter_cabin.wall_material, 'cobblestone',
        'the library design is a template, not a scratchpad');
});

test('materialising preserves the shape exactly', () => {
    const before = compileLayout(BUILTIN_BLUEPRINTS.starter_cabin).cells.length;
    const after = compileLayout(materialiseLayout(BUILTIN_BLUEPRINTS.starter_cabin, 'dirt')).cells.length;
    assert.equal(after, before, 'a dirt cabin is the same 5x5x3 cabin');
});

test('a site built of dirt reports itself provisional', async () => {
    await scratch();
    lockSite({ blueprint: 'starter_cabin', anchor: { x: 0, y: 64, z: 0 }, total: 80, day: 1, material: 'dirt' });
    assert.equal(siteState().material, 'dirt');
    assert.equal(siteState().provisional, true, 'a dirt house is a home in progress');
});

test('a site built of stone is not provisional', async () => {
    await scratch();
    lockSite({ blueprint: 'starter_cabin', anchor: { x: 0, y: 64, z: 0 }, total: 80, day: 1, material: 'cobblestone' });
    assert.equal(siteState().provisional, false);
});

test('a site with no recorded material is not called provisional', async () => {
    await scratch();
    lockSite({ blueprint: 'starter_cabin', anchor: { x: 0, y: 64, z: 0 }, total: 80, day: 1 });
    assert.equal(siteState().provisional, false,
        'unknown is not the same as dirt — never invent an upgrade job');
});

test('clearing the site clears the material with it', async () => {
    await scratch();
    lockSite({ blueprint: 'starter_cabin', anchor: { x: 0, y: 64, z: 0 }, total: 80, day: 1, material: 'dirt' });
    clearSite();
    assert.equal(siteState().material, null);
    assert.equal(siteState().provisional, false);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd LORE-Agent && node --test --test-concurrency=1 test/site-material.test.mjs`
Expected: FAIL — `materialiseLayout` is not exported.

- [ ] **Step 3: Implement**

In `LORE-Agent/lib/architecture.js`:

Add the import at the top of the file, beside the other local imports:

```javascript
import { bestAvailableMaterial, isProvisionalMaterial } from './materials.js';
```

Add `materialiseLayout` immediately after `preferredMaterialForRole`:

```javascript
// One structure, one material. The earlier "patchwork shell" came from MIXING
// materials, not from dirt — a layout materialised to a single block and verified
// against it produces a clean house whatever that block is.
export function materialiseLayout(layout, material) {
    if (!material) return layout;
    return {
        ...layout,
        foundation_material: material,
        wall_material: material,
        accent_material: material
    };
}
```

Extend `EMPTY_SITE` (add `material`):

```javascript
const EMPTY_SITE = { blueprint: null, anchor: null, phase: null, cursor: 0, placed: 0, total: 0, attempts: {}, startedDay: null, material: null, completions: [] };
```

Record it in `lockSite`:

```javascript
export function lockSite({ blueprint, anchor, total, day, material = null }) {
    site = { ...site, blueprint, anchor, total, material, phase: 'building', cursor: 0, placed: 0, attempts: {}, startedDay: day };
    saveSite();
}
```

Expose the derived flag from `siteState` — replace it with:

```javascript
// `provisional` is DERIVED, never stored: the material is the fact, and "is this
// house finished" is a question asked of that fact. An unknown material is not dirt
// — never invent an upgrade job for a house that may already be stone.
export function siteState() {
    return { ...site, provisional: isProvisionalMaterial(site.material) };
}
```

In `designBlueprint`, inside the KNOWN-name branch, choose the material and materialise
before siting. Replace the block that begins `const compiled = compileLayout(existing);`
down to the `lockSite({...})` call with:

```javascript
            const compiled = compileLayout(existing);
            const anchor = findBuildSite(bot, compiled.cells);
            if (!anchor) {
                throw new Error(`design_blueprint: "${slug(name)}" is ready but there is no flat-enough ground nearby — move somewhere open and try again.`);
            }
            // Build in the best material actually held. With enough cobblestone this
            // is a stone cabin from the first block; with only dirt it is a dirt
            // cabin tonight and an upgrade job tomorrow.
            const counts = {};
            for (const item of bot.inventory.items()) counts[item.name] = (counts[item.name] ?? 0) + item.count;
            const material = bestAvailableMaterial(counts, compiled.cells.length)
                ?? bestAvailableMaterial(counts, CONSTRUCTION_BATCH_MINIMUM);
            const layout = materialiseLayout(existing, material);
            if (material) await saveBlueprint({ ...layout, name: slug(name) });
            lockSite({
                blueprint: slug(name),
                anchor: { x: anchor.x, y: anchor.y, z: anchor.z },
                total: compiled.cells.length,
                material,
                day: Math.floor((bot.time?.age ?? 0) / 24000)
            });
            console.log(`🏗️ Sited "${slug(name)}" (${compiled.cells.length} blocks${material ? ` of ${material}` : ''}) at X:${anchor.x} Y:${anchor.y} Z:${anchor.z}.`);
            return { name: slug(name), total: compiled.cells.length, anchor, material };
```

Add the constant near `CAPS` at the top of the file:

```javascript
// Enough to start a shell even when the full build is not yet funded — the site is
// resumable, so beginning is better than waiting for a perfect stock.
export const CONSTRUCTION_BATCH_MINIMUM = 24;
```

- [ ] **Step 4: Run test to verify it passes**

Run: `cd LORE-Agent && node --test --test-concurrency=1 test/site-material.test.mjs`
Expected: PASS, 7 tests.

- [ ] **Step 5: Mutation-check**

1. In `siteState`, `isProvisionalMaterial(site.material)` → `true`.
   Expected: `a site built of stone is not provisional` FAILS.
2. In `materialiseLayout`, drop the `wall_material` line.
   Expected: `materialising a layout sets every role to one material` FAILS.

- [ ] **Step 6: Confirm no regression**

Run: `cd LORE-Agent && npm test` → `ℹ fail 0`, lint clean. `test/architecture.test.mjs` must pass untouched; if it pins `EMPTY_SITE` shape or `lockSite` arity, report it rather than weakening it.

---

### Task 3: A shell that encloses IS a home; finishing needs more

**Files:** Modify `LORE-Agent/lib/actions.js`; Test `LORE-Agent/test/home-completion.test.mjs`

**Interfaces:**
- Consumes: `siteState()`, `verifyStructure` (existing); `isProvisionalMaterial` (Task 1)
- Produces: `homeCompletionState({ usable, missingFixtures, provisional }) -> { isHome, finished, outstanding: string[] }` exported from `lib/actions.js`; `setHome` now fires on `usable` rather than `homeReady`

- [ ] **Step 1: Write the failing test**

Create `LORE-Agent/test/home-completion.test.mjs`:

```javascript
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { homeCompletionState } from '../lib/actions.js';

// A shell with walls, a roof and a door is a HOME the moment it encloses — that is
// what the agent sleeps in. Being FINISHED is a further claim: proper material and
// its fixtures. Conflating the two is why a completed shell never became a home:
// setHome required a chest to already be inside it.
test('an enclosed shell is a home even before it is finished', () => {
    const state = homeCompletionState({ usable: true, missingFixtures: ['chest'], provisional: true });
    assert.equal(state.isHome, true, 'it has walls and a roof — it is somewhere to live');
    assert.equal(state.finished, false);
});

test('a house of dirt is never finished, however well furnished', () => {
    const state = homeCompletionState({ usable: true, missingFixtures: [], provisional: true });
    assert.equal(state.isHome, true);
    assert.equal(state.finished, false, 'dirt is a roof tonight, not a finished house');
    assert.ok(state.outstanding.some(o => /dirt|material|upgrade/i.test(o)),
        'and it must say WHY it is unfinished');
});

test('a house of proper material still needs its fixtures', () => {
    const state = homeCompletionState({ usable: true, missingFixtures: ['bed'], provisional: false });
    assert.equal(state.finished, false);
    assert.ok(state.outstanding.some(o => /bed/.test(o)));
});

test('proper material plus every fixture is a finished house', () => {
    const state = homeCompletionState({ usable: true, missingFixtures: [], provisional: false });
    assert.equal(state.isHome, true);
    assert.equal(state.finished, true);
    assert.deepEqual(state.outstanding, []);
});

test('an unenclosed shell is not a home at all', () => {
    const state = homeCompletionState({ usable: false, missingFixtures: [], provisional: false });
    assert.equal(state.isHome, false);
    assert.equal(state.finished, false);
});

test('outstanding work is reported in the order it should be done', () => {
    const state = homeCompletionState({
        usable: true, missingFixtures: ['bed', 'furnace'], provisional: true
    });
    assert.match(state.outstanding[0], /material|dirt|upgrade/i,
        'walls before furniture — a fixture in a dirt house gets rebuilt around');
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd LORE-Agent && node --test --test-concurrency=1 test/home-completion.test.mjs`
Expected: FAIL — `homeCompletionState` is not exported.

- [ ] **Step 3: Implement**

In `LORE-Agent/lib/actions.js`, add the import beside the other local imports:

```javascript
import { isProvisionalMaterial } from './materials.js';
```

Add the pure function immediately above `async function buildHouse`:

```javascript
// Two different claims, kept apart.
//
// isHome: the shell encloses — walls, roof, floor, a clear doorway. This is somewhere
// to sleep, and it is true the moment the last cell lands, whatever it is made of.
//
// finished: additionally built of PROPER material and furnished. A dirt box is a
// legitimate first night and is not a finished house; upgrading it is completing the
// job, not decorating.
//
// These were previously one flag (`homeReady`), which required a chest to be inside
// before the building counted as a home at all — so a finished shell never became one.
export function homeCompletionState({ usable, missingFixtures = [], provisional = false } = {}) {
    const outstanding = [];
    // Walls before furniture: a fixture placed in a dirt house gets rebuilt around.
    if (provisional) outstanding.push('the walls are still dirt — upgrade_home replaces them with proper material');
    for (const fixture of missingFixtures) outstanding.push(`it still needs a ${fixture}`);
    return {
        isHome: !!usable,
        finished: !!usable && !provisional && missingFixtures.length === 0,
        outstanding
    };
}
```

Now change where home is established. Find in `actions.js`:

```javascript
    const establishingHome = !getHome() && report.homeReady;
```

Replace with:

```javascript
    // A shell that encloses IS a home. Requiring homeReady here meant a chest had to
    // be inside before the building counted, so a completed shell was never adopted
    // and the agent kept sleeping in holes beside its own house.
    const establishingHome = !getHome() && report.usable;
```

And find the log line inside `if (establishingHome) {`:

```javascript
        console.log(entranceSecured
            ? '🏠 This structure passed every HOME check and its entrance is secured.'
            : '🏠 HOME established, but its entrance still needs a wooden door before night.');
```

Replace with:

```javascript
        const completion = homeCompletionState({
            usable: report.usable,
            missingFixtures: report.missingFixtures,
            provisional: siteState().provisional
        });
        console.log(completion.finished
            ? '🏠 HOME established and FINISHED — proper walls, and every fixture in place.'
            : `🏠 HOME established — I can live here tonight. Still to do: ${completion.outstanding.join('; ')}.`);
        if (!entranceSecured) console.log('🏠 Its entrance still needs a wooden door before night.');
```

- [ ] **Step 4: Run test to verify it passes**

Run: `cd LORE-Agent && node --test --test-concurrency=1 test/home-completion.test.mjs`
Expected: PASS, 6 tests.

- [ ] **Step 5: Mutation-check**

1. `finished: !!usable && !provisional && missingFixtures.length === 0` → drop `&& !provisional`.
   Expected: `a house of dirt is never finished, however well furnished` FAILS.
2. `isHome: !!usable` → `isHome: !!usable && missingFixtures.length === 0`.
   Expected: `an enclosed shell is a home even before it is finished` FAILS.

- [ ] **Step 6: Confirm no regression**

Run: `cd LORE-Agent && npm test` → `ℹ fail 0`, lint clean.

---

### Task 4: `upgrade_home` — finishing the job

**Files:** Modify `LORE-Agent/lib/actions.js`, `LORE-Agent/lib/affordances.js`; Test `LORE-Agent/test/upgrade-home.test.mjs`

**Interfaces:**
- Consumes: `siteState`, `loadBlueprint`, `compileLayout`, `updateSite`, `materialiseLayout`, `saveBlueprint` (architecture); `bestAvailableMaterial`, `isProvisionalMaterial` (materials); `digBlockAndCollect`, `placeBlockAt` equivalents already in actions.js
- Produces: `'upgrade_home'` in `VALID_ACTIONS`; executor case; affordance `upgrade_home — needs a provisional home and proper building material` gated on `state.homeIsProvisional && state.hasProperMaterial`; `UPGRADE_BATCH_CELLS = 12`

- [ ] **Step 1: Write the failing test**

Create `LORE-Agent/test/upgrade-home.test.mjs`:

```javascript
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import vec3Pkg from 'vec3';
const { Vec3 } = vec3Pkg;

import { executeAction, VALID_ACTIONS, upgradeOrder } from '../lib/actions.js';
import { actionAffordance } from '../lib/affordances.js';
import {
    initArchitecture, lockSite, siteState, saveBlueprint, materialiseLayout,
    BUILTIN_BLUEPRINTS, compileLayout
} from '../lib/architecture.js';

test('upgrade_home is a real action the agent may choose', () => {
    assert.ok(VALID_ACTIONS.includes('upgrade_home'));
});

test('the affordance needs both a provisional home and proper material', () => {
    assert.equal(actionAffordance({ homeIsProvisional: false, hasProperMaterial: true }, 'upgrade_home').ready, false);
    assert.equal(actionAffordance({ homeIsProvisional: true, hasProperMaterial: false }, 'upgrade_home').ready, false);
    assert.equal(actionAffordance({ homeIsProvisional: true, hasProperMaterial: true }, 'upgrade_home').ready, true);
    assert.match(actionAffordance({ homeIsProvisional: true, hasProperMaterial: false }, 'upgrade_home').blockedBy,
        /material/i);
});

// THE INVARIANT THAT MATTERS. Upgrading happens one cell at a time: break dirt, place
// stone, immediately. If the agent is interrupted — night, a creeper, a restart — the
// shell it is standing in must still be closed. An upgrade that opens the roof and
// then stops is worse than never upgrading.
test('cells are upgraded roof and walls first, floor last', () => {
    const cells = [
        { index: 0, dx: 0, dy: 0, dz: 0, role: 'foundation' },
        { index: 1, dx: 0, dy: 1, dz: 0, role: 'walls' },
        { index: 2, dx: 0, dy: 2, dz: 0, role: 'roof' }
    ];
    const order = upgradeOrder(cells);
    assert.notEqual(order[order.length - 1].role, 'roof',
        'the roof must not be the last thing standing between it and the sky');
    assert.equal(order[order.length - 1].role, 'foundation',
        'the floor is the safest thing to be missing for a moment');
});

function homeBot({ material = 'dirt', proper = 64, anchor = new Vec3(0, 64, 0) } = {}) {
    const position = new Vec3(2.5, 65, 2.5);
    const placed = new Map();
    const key = (x, y, z) => `${x},${y},${z}`;
    const bot = {
        entity: { position, yaw: 0, height: 1.62 },
        game: { minY: -64, height: 384 },
        health: 20, food: 20, entities: {},
        inventory: { items: () => (proper > 0 ? [{ name: 'cobblestone', count: proper, type: 4 }] : []), slots: [] },
        registry: { itemsByName: { cobblestone: { id: 4 } }, blocksByName: {} },
        digs: [], places: [],
        blockAt(pos) {
            const k = key(Math.floor(pos.x), Math.floor(pos.y), Math.floor(pos.z));
            const name = placed.get(k) ?? material;
            return {
                name, boundingBox: name === 'air' ? 'empty' : 'block',
                position: new Vec3(Math.floor(pos.x), Math.floor(pos.y), Math.floor(pos.z)),
                shapes: name === 'air' ? [] : [[0, 0, 0, 1, 1, 1]]
            };
        },
        findBlocks: () => [], findBlock: () => null,
        canDigBlock: () => true,
        world: { raycast: () => null },
        equip: () => Promise.resolve(),
        dig(block) {
            bot.digs.push({ ...block.position, name: block.name });
            placed.set(key(block.position.x, block.position.y, block.position.z), 'air');
            return Promise.resolve();
        },
        placeBlock(ref, face) {
            const p = { x: ref.position.x + face.x, y: ref.position.y + face.y, z: ref.position.z + face.z };
            bot.places.push(p);
            placed.set(key(p.x, p.y, p.z), 'cobblestone');
            return Promise.resolve();
        },
        setControlState: () => {}, look: () => Promise.resolve(),
        on: () => {}, removeListener: () => {},
        pathfinder: {
            movements: { canDig: false, liquidCost: 80, allow1by1towers: false, allowParkour: false },
            goto: () => Promise.resolve(), setGoal: () => {}
        }
    };
    return bot;
}

async function scratchSite(material) {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'lore-up-'));
    await initArchitecture(dir);
    await saveBlueprint(materialiseLayout(BUILTIN_BLUEPRINTS.starter_cabin, material));
    const total = compileLayout(BUILTIN_BLUEPRINTS.starter_cabin).cells.length;
    lockSite({ blueprint: 'starter_cabin', anchor: { x: 0, y: 64, z: 0 }, total, day: 2, material });
    return dir;
}

test('upgrading a dirt house replaces dirt with proper material', async () => {
    await scratchSite('dirt');
    const bot = homeBot({ material: 'dirt' });
    const result = await executeAction(bot, 'upgrade_home', {}, {});
    assert.notEqual(result.status, 'precondition_failed');
    assert.ok(bot.digs.length > 0, 'dirt must actually come out');
    assert.ok(bot.digs.every(d => d.name === 'dirt'), 'only provisional cells are touched');
    assert.ok(bot.places.length > 0, 'and proper material must go in');
    assert.equal(bot.digs.length, bot.places.length,
        'every hole is filled the same tick it is opened — the shell never stands open');
});

test('a house already of proper material refuses the upgrade', async () => {
    await scratchSite('cobblestone');
    const bot = homeBot({ material: 'cobblestone' });
    const result = await executeAction(bot, 'upgrade_home', {}, {});
    assert.equal(result.status, 'precondition_failed');
    assert.equal(bot.digs.length, 0, 'a stone house is not torn apart to be rebuilt in stone');
});

test('without proper material it refuses rather than dismantling the house', async () => {
    await scratchSite('dirt');
    const bot = homeBot({ material: 'dirt', proper: 0 });
    const result = await executeAction(bot, 'upgrade_home', {}, {});
    assert.equal(result.status, 'precondition_failed');
    assert.equal(bot.digs.length, 0,
        'never remove a wall it cannot replace — that is how a home becomes a ruin');
});

test('with no home at all there is nothing to upgrade', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'lore-up-'));
    await initArchitecture(dir);
    const bot = homeBot();
    assert.equal((await executeAction(bot, 'upgrade_home', {}, {})).status, 'precondition_failed');
});

test('an upgrade is bounded per run so it can be interrupted safely', async () => {
    await scratchSite('dirt');
    const bot = homeBot({ material: 'dirt', proper: 200 });
    await executeAction(bot, 'upgrade_home', {}, {});
    assert.ok(bot.digs.length <= 12,
        'a whole 80-cell house is not rebuilt in one uninterruptible action');
});

test('the site stops being provisional once every cell is proper', async () => {
    await scratchSite('dirt');
    const bot = homeBot({ material: 'dirt', proper: 200 });
    // Run enough batches to convert the whole shell.
    for (let i = 0; i < 12; i++) await executeAction(bot, 'upgrade_home', {}, {});
    assert.equal(siteState().provisional, false, 'the job is finished and recorded as finished');
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd LORE-Agent && node --test --test-concurrency=1 test/upgrade-home.test.mjs`
Expected: FAIL — `upgradeOrder` not exported, `upgrade_home` not in VALID_ACTIONS.

- [ ] **Step 3: Implement**

In `LORE-Agent/lib/actions.js`:

Add `'upgrade_home'` to `VALID_ACTIONS`, immediately after `'adopt_home',`.

Extend the architecture import to include what the executor needs (find the existing
`from './architecture.js'` import and add these names): `materialiseLayout`,
`saveBlueprint`, `updateSite`.

Extend the materials import: `import { isProvisionalMaterial, isProperMaterial, bestAvailableMaterial } from './materials.js';`

Add above `async function buildHouse`:

```javascript
// One batch of upgrading. Bounded so a night, a creeper, or a restart can interrupt
// the job harmlessly — the site persists and the next run picks up where this stopped.
export const UPGRADE_BATCH_CELLS = 12;

// Roof and walls first, floor last.
//
// Each cell is opened and refilled immediately, but an interruption can still land
// between two cells. The floor is the only part of a shell that can be briefly
// missing without letting the weather, the mobs, or the daylight in — so it goes
// last, and the roof is never the thing left undone.
export function upgradeOrder(cells) {
    const rank = role => (role === 'roof' ? 0 : role === 'walls' || role === 'accents' ? 1 : 2);
    return [...cells].sort((a, b) => rank(a.role) - rank(b.role) || a.index - b.index);
}
```

Add the executor case immediately before `case 'adopt_home':`:

```javascript
            case 'upgrade_home': {
                // Finishing the job. A dirt house was a legitimate first night; this
                // is what turns it into a house. The agent CHOOSES this — the spine
                // may report the gap, it never forces the work.
                const upgradeSite = siteState();
                if (!upgradeSite.blueprint || !upgradeSite.anchor) {
                    return failPrecondition(actionRun, step,
                        'upgrade_home: there is no home site to upgrade yet.');
                }
                if (!upgradeSite.provisional) {
                    return failPrecondition(actionRun, step,
                        'upgrade_home: this home is already built of proper material.');
                }
                const upgradeLayout = await loadBlueprint(upgradeSite.blueprint);
                if (!upgradeLayout) {
                    return failPrecondition(actionRun, step,
                        'upgrade_home: the blueprint for this home is missing.');
                }
                const upgradeCounts = {};
                for (const item of bot.inventory.items()) {
                    if (isProperMaterial(item.name)) {
                        upgradeCounts[item.name] = (upgradeCounts[item.name] ?? 0) + item.count;
                    }
                }
                const target = bestAvailableMaterial(upgradeCounts, 1);
                if (!target) {
                    return failPrecondition(actionRun, step,
                        'upgrade_home: no proper building material is held — never open a wall that cannot be closed again.');
                }
                const upgradeAnchor = new Vec3(upgradeSite.anchor.x, upgradeSite.anchor.y, upgradeSite.anchor.z);
                const { cells: upgradeCells } = compileLayout(upgradeLayout);
                const held = () => invCount(bot, target);
                let converted = 0;
                for (const cell of upgradeOrder(upgradeCells.map((c, index) => ({ ...c, index })))) {
                    if (converted >= UPGRADE_BATCH_CELLS || held() < 1) break;
                    const at = upgradeAnchor.offset(cell.dx, cell.dy, cell.dz);
                    const current = bot.blockAt(at);
                    if (!current || !isProvisionalMaterial(current.name)) continue;
                    // Break and refill in the same breath — the shell is never left
                    // standing open on this cell.
                    if (!await digBlockAndCollect(bot, at)) continue;
                    if (await placeBlockAt(bot, at, target)) converted++;
                }
                if (converted === 0) {
                    return noProgressActionStep(actionRun, step,
                        'upgrade_home: no provisional cell could be replaced this pass.',
                        { converted: 0 });
                }
                // Re-read the world: the house is only "proper" when no dirt remains.
                const stillProvisional = upgradeCells.some(cell => isProvisionalMaterial(
                    bot.blockAt(upgradeAnchor.offset(cell.dx, cell.dy, cell.dz))?.name));
                if (!stillProvisional) {
                    updateSite({ material: target });
                    await saveBlueprint(materialiseLayout(upgradeLayout, target));
                    console.log(`🏠 The house is proper ${target} now — the job is finished.`);
                } else {
                    console.log(`🏠 Upgraded ${converted} cells to ${target}; more dirt remains.`);
                }
                return completeActionStep(actionRun, step, { converted, material: target });
            }
```

**Note to implementer:** `placeBlockAt(bot, pos, name)` is the helper name assumed
above. `actions.js` already has block-placement helpers — find the one used by
`build_blueprint` to place a specific material at a specific cell and use THAT name.
Do not write a second placement primitive; if the existing helper has a different
signature, adapt the call, not the codebase.

In `LORE-Agent/lib/affordances.js`, add to `DEPENDENCIES`:

```javascript
    // Finishing a provisional house. Needs both the job and the means.
    upgrade_home: state => missing([
        [state.homeIsProvisional, 'a home that is still provisional (a dirt shell)'],
        [state.hasProperMaterial, 'proper building material — cobblestone, planks, or logs']
    ]),
```

- [ ] **Step 4: Run test to verify it passes**

Run: `cd LORE-Agent && node --test --test-concurrency=1 test/upgrade-home.test.mjs test/affordances.test.mjs`
Expected: PASS — including the pre-existing action-space consistency test.

- [ ] **Step 5: Mutation-check the two safety guards**

1. Remove the `if (!target)` precondition (allow upgrading with no material).
   Expected: `without proper material it refuses rather than dismantling the house` FAILS.
2. In `upgradeOrder`, make `rank` return `0` for everything (no ordering).
   Expected: `cells are upgraded roof and walls first, floor last` FAILS.

- [ ] **Step 6: Confirm no regression**

Run: `cd LORE-Agent && npm test` → `ℹ fail 0`, lint clean.

---

### Task 5: Dusk finishes a nearly-complete shell; the upgrade is surfaced

**Files:** Modify `LORE-Agent/lib/drives.js`, `LORE-Agent/lib/planner.js`; Test `LORE-Agent/test/home-drive.test.mjs`

**Interfaces:**
- Consumes: `siteState()` via the planner's existing `constructionSite` local
- Produces: `survivalDirective` accepts `shellNearlyDone` and `homeProvisional`; planner passes them; home prompt line states provisional vs finished; affordance state gains `homeIsProvisional`, `hasProperMaterial`

- [ ] **Step 1: Write the failing test**

Create `LORE-Agent/test/home-drive.test.mjs`:

```javascript
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';

import { survivalDirective } from '../lib/drives.js';

// LIVE: the agent stopped a nearly-finished house at dusk and dug a hole beside it.
// An enclosed house IS shelter — walking away from one that is six blocks from done
// to sleep in dirt is the single most visible symptom of the old rule.
test('a shell within one batch of done is finished at dusk instead of abandoned', () => {
    const directive = survivalDirective({
        hasHome: false, hasConstructionSite: true, shellNearlyDone: true,
        placeableBlocks: 30, food: 20, hasEdible: true,
        duskSoon: true, sheltered: false, hasPickaxe: true
    });
    assert.equal(directive.action, 'build_house');
    assert.match(directive.reason, /finish|nearly|close/i);
});

test('a shell far from done still yields to night cover', () => {
    const directive = survivalDirective({
        hasHome: false, hasConstructionSite: true, shellNearlyDone: false,
        placeableBlocks: 30, food: 20, hasEdible: true,
        duskSoon: true, sheltered: false, hasPickaxe: true
    });
    assert.equal(directive.action, 'build_shelter',
        'half a house is not shelter — the bunker is still correct');
});

test('a nearly-done shell with no blocks cannot be finished, so shelter wins', () => {
    const directive = survivalDirective({
        hasHome: false, hasConstructionSite: true, shellNearlyDone: true,
        placeableBlocks: 0, food: 20, hasEdible: true,
        duskSoon: true, sheltered: false, hasPickaxe: true
    });
    assert.equal(directive.action, 'build_shelter');
});

test('acute survival still outranks finishing a shell', () => {
    const starving = survivalDirective({
        hasHome: false, hasConstructionSite: true, shellNearlyDone: true,
        placeableBlocks: 30, food: 1, hasEdible: false,
        duskSoon: true, sheltered: false, hasPickaxe: true
    });
    assert.equal(starving.action, 'hunt_food');
});

// FREE WILL: the spine may report that the house is unfinished. It must never take
// the decision to upgrade — that belongs to the agent.
test('a provisional home is never forced into an upgrade by the spine', async () => {
    const directive = survivalDirective({
        hasHome: true, homeSecure: true, homeProvisional: true,
        placeableBlocks: 64, food: 20, hasEdible: true
    });
    assert.notEqual(directive?.action, 'upgrade_home',
        'upgrading is the agent\'s call, like every choice above the survival floor');
    const drives = await fs.readFile(new URL('../lib/drives.js', import.meta.url), 'utf8');
    assert.doesNotMatch(drives, /action: 'upgrade_home'/,
        'the spine must not be able to issue this action at all');
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd LORE-Agent && node --test --test-concurrency=1 test/home-drive.test.mjs`
Expected: FAIL — the dusk branch returns `build_shelter` for a nearly-done shell.

- [ ] **Step 3: Implement the dusk rule**

In `LORE-Agent/lib/drives.js`, add the two parameters to `chooseDirective`'s destructured
signature, beside `hasConstructionSite`:

```javascript
    shellNearlyDone = false,
    homeProvisional = false,   // eslint-disable-line no-unused-vars
```

(`homeProvisional` is accepted so the planner can pass it and the readiness line can
use it; the spine deliberately does nothing with it — upgrading is never forced.)

Then, inside the dusk branch, BEFORE the existing `if (Number.isFinite(temporaryShelterDistance)...)`:

```javascript
    if (!hasHome && duskSoon && !sheltered) {
        // A shell that is one batch from enclosing IS tonight's shelter. Walking away
        // from a nearly-finished house to dig a hole beside it was the most visible
        // failure in the live logs.
        if (hasConstructionSite && shellNearlyDone && placeableBlocks > 0) {
            return {
                action: 'build_house',
                reason: 'the shell is nearly closed — finishing it is faster than digging, and the house itself is tonight\'s cover'
            };
        }
```

- [ ] **Step 4: Wire the planner**

In `LORE-Agent/lib/planner.js`, in the `survivalDirective({...})` call, beside
`hasConstructionSite`:

```javascript
                    shellNearlyDone: !!constructionSite.blueprint
                        && Number.isFinite(constructionSite.total)
                        && (constructionSite.total - (constructionSite.placed ?? 0)) <= CONSTRUCTION_BATCH_BLOCKS,
                    homeProvisional: !!constructionSite.provisional,
```

In `affordanceStateFromBot`'s context object, add:

```javascript
                    homeIsProvisional: !!getHome() && !!buildSite.provisional,
                    hasProperMaterial: bot.inventory.items()
                        .some(item => isProperMaterial(item.name) && item.count > 0),
```

Add the import: `import { isProperMaterial } from './materials.js';`

Finally, make the home line honest. Find the `Home Base:` line in the state prompt and
replace its `established at ...` segment so a provisional home says so:

```javascript
Home Base: ${home ? `established at X:${home.x} Y:${home.y} Z:${home.z} (${homeDist} blocks away; entrance ${homeEntranceSecure(bot) ? 'SECURE' : 'OPEN AND UNSAFE'})${constructionSite.provisional ? ' — a DIRT shell: a home in progress, not finished. upgrade_home replaces the walls with proper material.' : ''}${homeDist < 3 ? ' — YOU ARE HOME RIGHT NOW: return_home is pointless here; deposit_items, craft_tools, or building upgrades are what home is FOR' : ''}` : 'none yet — you have never built a permanent home'}${constructionLine}${outlook ? `\nFood Outlook: ${outlook}` : ''}
```

- [ ] **Step 5: Run test to verify it passes**

Run: `cd LORE-Agent && node --test --test-concurrency=1 test/home-drive.test.mjs`
Expected: PASS, 5 tests.

- [ ] **Step 6: Mutation-check**

1. Remove `&& placeableBlocks > 0` from the new dusk branch.
   Expected: `a nearly-done shell with no blocks cannot be finished, so shelter wins` FAILS.
2. Remove `&& shellNearlyDone`.
   Expected: `a shell far from done still yields to night cover` FAILS.

- [ ] **Step 7: Confirm no regression**

Run: `cd LORE-Agent && npm test` → `ℹ fail 0`, lint clean.

---

### Task 6: The day-one integration test

**Files:** Test `LORE-Agent/test/first-day-home.test.mjs` (create). No production changes expected — if one is needed, that is a finding from the earlier tasks.

- [ ] **Step 1: Write the test**

Create `LORE-Agent/test/first-day-home.test.mjs`:

```javascript
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';

import { bestAvailableMaterial } from '../lib/materials.js';
import {
    initArchitecture, materialiseLayout, compileLayout, lockSite, siteState,
    BUILTIN_BLUEPRINTS, preferredMaterialForRole
} from '../lib/architecture.js';
import { homeCompletionState } from '../lib/actions.js';

// THE WHOLE POINT OF THIS PLAN, end to end and without a live server.
//
// Day one: no pickaxe, no stone, a stack of hand-dug dirt. The agent must get a real
// home out of that — walls, roof, somewhere to sleep — and must know it still owes
// itself a proper one. Before this work it had built ONE house in its entire recorded
// history (138 build_shelter attempts to 1 build_house), because starter_cabin
// demanded eighty cobblestone it could not get.
test('a day-one agent with only dirt still gets a home, honestly labelled', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'lore-day1-'));
    await initArchitecture(dir);

    const cells = compileLayout(BUILTIN_BLUEPRINTS.starter_cabin).cells.length;
    const inventory = { dirt: 96 };                    // hand-dug, no pickaxe needed

    const material = bestAvailableMaterial(inventory, cells);
    assert.equal(material, 'dirt', 'dirt is what it has, so dirt is what it builds with');

    const layout = materialiseLayout(BUILTIN_BLUEPRINTS.starter_cabin, material);
    assert.equal(preferredMaterialForRole(layout, 'walls'), 'dirt');
    assert.equal(compileLayout(layout).cells.length, cells, 'same cabin, cheaper walls');

    lockSite({ blueprint: 'starter_cabin', anchor: { x: 0, y: 64, z: 0 }, total: cells, day: 1, material });
    assert.equal(siteState().provisional, true);

    // The shell encloses. It is a home — and it is not finished.
    const enclosed = homeCompletionState({
        usable: true, missingFixtures: ['bed', 'crafting_table', 'furnace'],
        provisional: siteState().provisional
    });
    assert.equal(enclosed.isHome, true, 'it can sleep here tonight');
    assert.equal(enclosed.finished, false);
    assert.ok(enclosed.outstanding.length >= 2, 'and it is told exactly what is left');
});

test('the same agent holding cobblestone builds in stone from the first block', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'lore-day1b-'));
    await initArchitecture(dir);
    const cells = compileLayout(BUILTIN_BLUEPRINTS.starter_cabin).cells.length;
    const material = bestAvailableMaterial({ cobblestone: 96, dirt: 300 }, cells);
    assert.equal(material, 'cobblestone', 'with the good stuff in hand it does not settle');
    lockSite({ blueprint: 'starter_cabin', anchor: { x: 0, y: 64, z: 0 }, total: cells, day: 1, material });
    assert.equal(siteState().provisional, false);
    const done = homeCompletionState({ usable: true, missingFixtures: [], provisional: siteState().provisional });
    assert.equal(done.finished, true, 'stone walls plus fixtures is a finished house');
});
```

- [ ] **Step 2: Run it**

Run: `cd LORE-Agent && node --test --test-concurrency=1 test/first-day-home.test.mjs`
Expected: PASS, 2 tests. Any failure here is a real gap in Tasks 1–5, not a test bug — fix the production code.

- [ ] **Step 3: Full suite and lint**

Run: `cd LORE-Agent && npm test` → `ℹ fail 0`, lint clean.

- [ ] **Step 4: Cycle check**

Run the standard cycle script used by previous plans → `no cycles`.

---

## Self-Review

**Spec coverage:** material tiers (T1); blueprint material chosen at design time + recorded on the site + one material per structure (T2); home on enclosure and three-condition completion (T3); `upgrade_home` with never-open-the-shell ordering and both refusals (T4); dusk finishes a near-complete shell + provisional stated in the prompt + affordance state (T5); day-one dirt house end to end (T6). Free will: T5 asserts the spine can never issue `upgrade_home`, both by behaviour and by source scan.

**Deliberately not covered** (spec's non-goals): expansion, second rooms, decoration, multiple homes.

**Placeholder scan:** one flagged note in T4 — `placeBlockAt` is the assumed name of an existing placement helper; the implementer must find the real one used by `build_blueprint` rather than write a second primitive. Everything else is complete code.

**Type consistency:** `bestAvailableMaterial(invCounts, needed) -> string|null` (T1) consumed in T2/T4/T6. `materialiseLayout(layout, material) -> layout` (T2) consumed in T4/T6. `siteState().provisional: boolean` (T2) consumed in T3/T4/T5. `homeCompletionState({usable, missingFixtures, provisional}) -> {isHome, finished, outstanding}` (T3) consumed in T6. `upgradeOrder(cells) -> cells` (T4) tested directly.

**Baseline arithmetic:** 835 + ~36 new ≈ 871 expected; only `fail 0` is binding.
