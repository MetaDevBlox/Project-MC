# Opportunistic Ore Prospecting Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make LORE mine worthwhile ore it passes incidentally, instead of walking by lapis because lapis is not a word it knows.

**Architecture:** A new `lib/prospecting.js` holds an ore table, a pure valuation function, and a bot-facing harvest routine. It is **not** a reflex — the body invokes it inside its own execution, so it never competes for navigation. Two call sites: the planner body loop between actions, and `excavateBunkerWorkspace` after each stair step (injected through the existing `deps` object so `actions.js` never imports `prospecting.js`).

**Tech Stack:** Node 22+ ESM, `node:test`, mineflayer, ESLint 9 flat config.

## Global Constraints

- Spec: `docs/superpowers/specs/2026-07-22-opportunistic-ore-prospecting-design.md`
- Detour budgets (spec, as edited by the user): **very_rare 20, rare 10, serves-an-open-need 12, common 4**. Straight-line distance in blocks.
- Max **2** ores per checkpoint.
- `npm test` runs ESLint first and must stay clean. Baseline before this work: **618 tests passing, 0 lint errors.**
- Run tests with `--test-concurrency=1` (already the npm script default).
- **No circular imports.** The repo currently has zero and must keep zero. `actions.js` MUST NOT import `prospecting.js`.
- **`serves` values must be real Drives standard ids.** The only valid ids are `weapon, food, blocks, home, armor, bed, shield`. The spec's table wrote "fuel" and "tools" in the Serves column; those are not ids. Coal and iron both map to `['armor', 'shield']` — the standards whose `canCloseNow` requires `iron_ingot`, which is what coal smelts and iron ore supplies. Everything else has `serves: []` and relies on the rarity floor.
- There is **no git repository** in this project. Skip every `git commit` step; instead run the test command shown and confirm it passes before moving to the next task.

## File Structure

| File | Responsibility |
|---|---|
| `lib/prospecting.js` (create) | Ore table, pure valuation, candidate selection, harvest routine |
| `lib/drives.js` (modify) | Expose unmet standard **ids**, not just prose need lines |
| `lib/actions.js` (modify) | Export two module-private helpers; call the injected prospect hook mid-tunnel |
| `lib/planner.js` (modify) | Call prospecting between actions; inject the hook into `deps` |
| `test/prospecting.test.mjs` (create) | Pure valuation + table integrity |
| `test/prospecting-selection.test.mjs` (create) | Candidate selection against a mock world |
| `test/prospecting-integration.test.mjs` (create) | The screenshot scenario end-to-end |
| `test/drives-need-ids.test.mjs` (create) | Drives exposes unmet ids |

**Dependency direction (verified acyclic):**
`prospecting.js` → `perception.js`, `actions.js`, `telemetry.js`. Nothing imports `prospecting.js` except `planner.js`. `actions.js` receives it via `deps` injection.

---

### Task 1: Drives exposes unmet standard ids

`computeNeeds()` currently returns `needs` as an array of human-readable strings. Prospecting needs the machine-readable ids to decide whether an ore serves a live need.

**Files:**
- Modify: `LORE-Agent/lib/drives.js`
- Test: `LORE-Agent/test/drives-need-ids.test.mjs`

**Interfaces:**
- Consumes: nothing
- Produces: `computeNeeds(bot) -> { needs: string[], ids: string[], green: boolean, closable: boolean }` and `unmetNeedIds() -> string[]`

- [ ] **Step 1: Write the failing test**

Create `LORE-Agent/test/drives-need-ids.test.mjs`:

```javascript
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { computeNeeds } from '../lib/drives.js';

// computeNeeds reports prose need LINES for the prompt. Prospecting has to decide
// whether an ore serves a live need, which needs the machine-readable standard id.
function bareBot() {
    return {
        inventory: { items: () => [], slots: [] },
        food: 20,
        findBlock: () => null
    };
}

test('computeNeeds reports the ids of unmet standards alongside the prose', () => {
    const { ids } = computeNeeds(bareBot());
    assert.ok(Array.isArray(ids), 'ids must be an array');
    assert.ok(ids.includes('weapon'), 'a bot with no sword has an open weapon need');
    assert.ok(ids.includes('blocks'), 'a bot with no blocks has an open blocks need');
    assert.ok(ids.includes('armor'), 'a bot with no armor has an open armor need');
});

test('a satisfied standard does not appear in ids', () => {
    const armed = {
        inventory: {
            items: () => [{ name: 'stone_sword', count: 1, type: 1 }],
            slots: []
        },
        food: 20,
        findBlock: () => null
    };
    assert.ok(!computeNeeds(armed).ids.includes('weapon'));
});

test('every reported id is a real standard id', () => {
    const valid = new Set(['weapon', 'food', 'blocks', 'home', 'armor', 'bed', 'shield']);
    for (const id of computeNeeds(bareBot()).ids) {
        assert.ok(valid.has(id), `unexpected standard id: ${id}`);
    }
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd LORE-Agent && node --test --test-concurrency=1 test/drives-need-ids.test.mjs`
Expected: FAIL — `ids must be an array` (computeNeeds returns no `ids` key, so it is `undefined`).

- [ ] **Step 3: Write minimal implementation**

In `LORE-Agent/lib/drives.js`, change `computeNeeds` to also return ids:

```javascript
export function computeNeeds(bot) {
    const unmet = STANDARDS.filter(s => { try { return !s.met(bot); } catch { return true; } });
    return {
        // needLine may be a plain string or a function of the bot, so a need can
        // report live numbers (e.g. blocks carried vs blocks required).
        needs: unmet.map(s => {
            try {
                return typeof s.needLine === 'function' ? s.needLine(bot) : s.needLine;
            } catch { return s.id ? `Need: ${s.id} (unavailable)` : 'Need: unknown'; }
        }),
        // Machine-readable form of the same list. The prose above is for the prompt;
        // this is for code that has to reason about WHICH need is open.
        ids: unmet.map(s => s.id),
        green: !unmet.some(s => CORE.has(s.id)),
        closable: unmet.some(s => { try { return s.canCloseNow(bot); } catch { return false; } })
    };
}
```

Update the cache initialiser and add the accessor. Find:

```javascript
let cached = { needs: [], green: false, closable: false };
```

Replace with:

```javascript
let cached = { needs: [], ids: [], green: false, closable: false };
```

And immediately after `export function allGreen() { return cached.green; }` add:

```javascript
// The unmet standards as ids, for code that must reason about which need is open
// (prospecting decides whether an ore is worth a detour from exactly this list).
export function unmetNeedIds() { return [...(cached.ids ?? [])]; }
```

- [ ] **Step 4: Run test to verify it passes**

Run: `cd LORE-Agent && node --test --test-concurrency=1 test/drives-need-ids.test.mjs`
Expected: PASS, 3 tests.

- [ ] **Step 5: Confirm no regression**

Run: `cd LORE-Agent && npm test`
Expected: `ℹ fail 0`, lint clean.

---

### Task 2: The ore table and pure valuation

**Files:**
- Create: `LORE-Agent/lib/prospecting.js`
- Test: `LORE-Agent/test/prospecting.test.mjs`

**Interfaces:**
- Consumes: nothing (this task is pure — no imports)
- Produces:
  - `ORES: Record<string, { tier: 'wooden'|'stone'|'iron'|'diamond', rarity: 'common'|'rare'|'very_rare', serves: string[] }>`
  - `ORE_NAMES: string[]`
  - `DETOUR_BUDGET: { veryRare: 20, rare: 10, needed: 12, common: 4 }`
  - `MAX_ORES_PER_CHECKPOINT: 2`
  - `oreUrgency({ ore: string, unmetNeeds?: string[], distance?: number }) -> { worthIt: boolean, budget: number }`

- [ ] **Step 1: Write the failing test**

Create `LORE-Agent/test/prospecting.test.mjs`:

```javascript
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { ORES, ORE_NAMES, DETOUR_BUDGET, oreUrgency } from '../lib/prospecting.js';

const VALID_NEED_IDS = new Set(['weapon', 'food', 'blocks', 'home', 'armor', 'bed', 'shield']);

test('the table covers every ore the overworld and nether can present', () => {
    for (const name of [
        'coal_ore', 'copper_ore', 'iron_ore', 'lapis_ore', 'redstone_ore',
        'gold_ore', 'emerald_ore', 'diamond_ore',
        'deepslate_coal_ore', 'deepslate_copper_ore', 'deepslate_iron_ore',
        'deepslate_lapis_ore', 'deepslate_redstone_ore', 'deepslate_gold_ore',
        'deepslate_emerald_ore', 'deepslate_diamond_ore',
        'nether_gold_ore', 'nether_quartz_ore', 'ancient_debris'
    ]) {
        assert.ok(ORES[name], `${name} missing from the ore table`);
    }
});

test('every entry is internally valid', () => {
    for (const [name, entry] of Object.entries(ORES)) {
        assert.ok(['wooden', 'stone', 'iron', 'diamond'].includes(entry.tier), `${name} bad tier`);
        assert.ok(['common', 'rare', 'very_rare'].includes(entry.rarity), `${name} bad rarity`);
        assert.ok(Array.isArray(entry.serves), `${name} serves must be an array`);
        for (const id of entry.serves) {
            assert.ok(VALID_NEED_IDS.has(id), `${name} serves unknown need id "${id}"`);
        }
    }
});

test('a deepslate variant matches its base ore', () => {
    for (const base of ['coal_ore', 'iron_ore', 'lapis_ore', 'diamond_ore']) {
        const deep = ORES[`deepslate_${base}`];
        assert.deepEqual(deep, ORES[base], `deepslate_${base} must value the same as ${base}`);
    }
});

test('ORE_NAMES lists exactly the table keys', () => {
    assert.deepEqual([...ORE_NAMES].sort(), Object.keys(ORES).sort());
});

// Rarity floor: worth a detour with every readiness standard already green.
test('rare ore is always worth a detour even with no open need', () => {
    assert.equal(oreUrgency({ ore: 'lapis_ore', unmetNeeds: [], distance: 8 }).worthIt, true);
    assert.equal(oreUrgency({ ore: 'lapis_ore', unmetNeeds: [] }).budget, DETOUR_BUDGET.rare);
});

test('very rare ore earns the largest budget of all', () => {
    assert.equal(oreUrgency({ ore: 'diamond_ore', unmetNeeds: [] }).budget, DETOUR_BUDGET.veryRare);
    assert.equal(oreUrgency({ ore: 'emerald_ore', unmetNeeds: [], distance: 18 }).worthIt, true);
});

// Drives coupling: iron serves armor and shield.
test('an open armor need raises iron above its common floor', () => {
    assert.equal(oreUrgency({ ore: 'iron_ore', unmetNeeds: [] }).budget, DETOUR_BUDGET.common);
    assert.equal(oreUrgency({ ore: 'iron_ore', unmetNeeds: ['armor'] }).budget, DETOUR_BUDGET.needed);
});

test('an unrelated open need does not raise an ore that cannot serve it', () => {
    assert.equal(oreUrgency({ ore: 'copper_ore', unmetNeeds: ['armor', 'food'] }).budget,
        DETOUR_BUDGET.common);
});

test('the larger of the two signals wins', () => {
    // diamond serves nothing, but very_rare (20) must beat needed (12).
    assert.equal(oreUrgency({ ore: 'diamond_ore', unmetNeeds: ['armor'] }).budget,
        DETOUR_BUDGET.veryRare);
});

test('distance beyond the budget is not worth it', () => {
    assert.equal(oreUrgency({ ore: 'lapis_ore', distance: DETOUR_BUDGET.rare + 1 }).worthIt, false);
    assert.equal(oreUrgency({ ore: 'lapis_ore', distance: DETOUR_BUDGET.rare }).worthIt, true);
});

test('common ore with no need is effectively adjacent-only', () => {
    assert.equal(oreUrgency({ ore: 'copper_ore', distance: 5 }).worthIt, false);
    assert.equal(oreUrgency({ ore: 'copper_ore', distance: 4 }).worthIt, true);
});

test('a block that is not an ore is never worth anything', () => {
    assert.deepEqual(oreUrgency({ ore: 'stone', distance: 0 }), { worthIt: false, budget: 0 });
    assert.deepEqual(oreUrgency({ ore: undefined }), { worthIt: false, budget: 0 });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd LORE-Agent && node --test --test-concurrency=1 test/prospecting.test.mjs`
Expected: FAIL — `Cannot find module '.../lib/prospecting.js'`.

- [ ] **Step 3: Write minimal implementation**

Create `LORE-Agent/lib/prospecting.js`:

```javascript
// Opportunistic ore prospecting: the value judgement, and the ore vocabulary itself.
//
// Before this module the agent's entire ore vocabulary was three names — iron_ore,
// deepslate_iron_ore and coal_ore, all inside mine_iron's matcher. It tunnelled
// straight past exposed lapis because lapis was not a word it knew. Ore was mined
// only when a geometric excavation plan happened to run through it.
//
// This file is deliberately import-free: it is a table and a pure function, so the
// policy can be reasoned about and tested without a world.

// Minimum pickaxe tier that yields a drop. Mining above your tier destroys the ore
// and gives nothing, which is the silent-loss case the safety gates exist to prevent.
export const ORE_TIERS = Object.freeze({ wooden: 0, stone: 1, iron: 2, diamond: 3 });

// `serves` holds REAL Drives standard ids (weapon, food, blocks, home, armor, bed,
// shield) and nothing else. Coal and iron both map to armor/shield: those are the
// standards whose canCloseNow() requires iron_ingot, which is what iron ore supplies
// and coal smelts. Every other ore serves no current standard and relies on the
// rarity floor — because "no current need" is not "no future need".
export const ORES = Object.freeze({
    coal_ore: { tier: 'wooden', rarity: 'common', serves: ['armor', 'shield'] },
    deepslate_coal_ore: { tier: 'wooden', rarity: 'common', serves: ['armor', 'shield'] },

    copper_ore: { tier: 'stone', rarity: 'common', serves: [] },
    deepslate_copper_ore: { tier: 'stone', rarity: 'common', serves: [] },

    iron_ore: { tier: 'stone', rarity: 'common', serves: ['armor', 'shield'] },
    deepslate_iron_ore: { tier: 'stone', rarity: 'common', serves: ['armor', 'shield'] },

    lapis_ore: { tier: 'stone', rarity: 'rare', serves: [] },
    deepslate_lapis_ore: { tier: 'stone', rarity: 'rare', serves: [] },

    redstone_ore: { tier: 'iron', rarity: 'rare', serves: [] },
    deepslate_redstone_ore: { tier: 'iron', rarity: 'rare', serves: [] },

    gold_ore: { tier: 'iron', rarity: 'rare', serves: [] },
    deepslate_gold_ore: { tier: 'iron', rarity: 'rare', serves: [] },
    nether_gold_ore: { tier: 'iron', rarity: 'rare', serves: [] },

    emerald_ore: { tier: 'iron', rarity: 'very_rare', serves: [] },
    deepslate_emerald_ore: { tier: 'iron', rarity: 'very_rare', serves: [] },

    diamond_ore: { tier: 'iron', rarity: 'very_rare', serves: [] },
    deepslate_diamond_ore: { tier: 'iron', rarity: 'very_rare', serves: [] },

    ancient_debris: { tier: 'diamond', rarity: 'very_rare', serves: [] },
    nether_quartz_ore: { tier: 'wooden', rarity: 'common', serves: [] }
});

export const ORE_NAMES = Object.freeze(Object.keys(ORES));

// Maximum straight-line detour, in blocks, that each signal justifies. These are
// starting values and are expected to need tuning against real runs — they are
// gathered here so tuning is a one-line change rather than a code hunt.
export const DETOUR_BUDGET = Object.freeze({
    veryRare: 20,   // diamond, emerald, ancient debris — always worth going for
    rare: 10,       // lapis, redstone, gold — always worth a short detour
    needed: 12,     // serves a currently-open readiness need
    common: 4       // common ore with nothing needing it: effectively adjacent only
});

// A rich cave must not indefinitely derail the action that was actually chosen.
export const MAX_ORES_PER_CHECKPOINT = 2;

// Two independent signals, combined by taking the LARGER budget: what the agent
// currently needs, and what it may never walk past again.
export function oreUrgency({ ore, unmetNeeds = [], distance = 0 } = {}) {
    const entry = ORES[ore];
    if (!entry) return { worthIt: false, budget: 0 };

    let budget = DETOUR_BUDGET.common;
    if (entry.rarity === 'very_rare') budget = Math.max(budget, DETOUR_BUDGET.veryRare);
    else if (entry.rarity === 'rare') budget = Math.max(budget, DETOUR_BUDGET.rare);
    if (entry.serves.some(need => unmetNeeds.includes(need))) {
        budget = Math.max(budget, DETOUR_BUDGET.needed);
    }
    return { worthIt: distance <= budget, budget };
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `cd LORE-Agent && node --test --test-concurrency=1 test/prospecting.test.mjs`
Expected: PASS, 12 tests.

- [ ] **Step 5: Confirm no regression**

Run: `cd LORE-Agent && npm test`
Expected: `ℹ fail 0`, lint clean.

---

### Task 3: Candidate selection against a world

Pick the ore actually worth going for: nearest first, tool-gated, safety-gated, budget-gated.

**Files:**
- Modify: `LORE-Agent/lib/prospecting.js`
- Test: `LORE-Agent/test/prospecting-selection.test.mjs`

**Interfaces:**
- Consumes: `oreUrgency`, `ORE_NAMES`, `DETOUR_BUDGET` (Task 2); `reachableBlockCandidates` from `lib/perception.js`
- Produces: `selectPassingOre(bot, { unmetNeeds?: string[], canHarvest?: (block) => boolean, isSafe?: (block) => boolean }) -> { block, budget, distance } | null`

- [ ] **Step 1: Write the failing test**

Create `LORE-Agent/test/prospecting-selection.test.mjs`:

```javascript
import { test } from 'node:test';
import assert from 'node:assert/strict';
import vec3Pkg from 'vec3';
const { Vec3 } = vec3Pkg;

import { selectPassingOre } from '../lib/prospecting.js';

// Anything not listed is solid stone, so listed blocks with an air neighbour are the
// only exposed candidates (selection reuses reachableBlockCandidates, which requires
// an open face — no x-ray through untouched rock).
function oreWorld(entries, { origin = new Vec3(0.5, 64, 0.5) } = {}) {
    const map = new Map();
    for (const [x, y, z, name] of entries) map.set(`${x},${y},${z}`, name);
    const block = (pos, name) => ({
        name, boundingBox: name === 'air' ? 'empty' : 'block',
        position: new Vec3(pos.x, pos.y, pos.z),
        shapes: name === 'air' ? [] : [[0, 0, 0, 1, 1, 1]]
    });
    return {
        entity: { position: origin, height: 1.62 },
        blockAt(pos) {
            const key = `${Math.floor(pos.x)},${Math.floor(pos.y)},${Math.floor(pos.z)}`;
            return block(
                { x: Math.floor(pos.x), y: Math.floor(pos.y), z: Math.floor(pos.z) },
                map.get(key) ?? 'stone'
            );
        },
        findBlocks({ matching, count = 48 }) {
            const found = [];
            for (const [key, name] of map) {
                const [x, y, z] = key.split(',').map(Number);
                if (matching(block({ x, y, z }, name))) found.push(new Vec3(x, y, z));
                if (found.length >= count) break;
            }
            return found;
        }
    };
}

test('an exposed lapis vein within budget is selected', () => {
    const bot = oreWorld([[3, 64, 0, 'lapis_ore'], [3, 65, 0, 'air']]);
    const pick = selectPassingOre(bot, { unmetNeeds: [] });
    assert.ok(pick, 'lapis inside the rare budget must be selected');
    assert.equal(pick.block.name, 'lapis_ore');
});

test('ore the held tool cannot harvest is never selected', () => {
    const bot = oreWorld([[3, 64, 0, 'lapis_ore'], [3, 65, 0, 'air']]);
    assert.equal(selectPassingOre(bot, { canHarvest: () => false }), null,
        'mining above tier destroys the ore — it must be skipped, not attempted');
});

test('ore with a fluid neighbour is never selected', () => {
    const bot = oreWorld([[3, 64, 0, 'lapis_ore'], [3, 65, 0, 'air']]);
    assert.equal(selectPassingOre(bot, { isSafe: () => false }), null);
});

test('ore sealed inside untouched rock is not a candidate', () => {
    const bot = oreWorld([[3, 64, 0, 'diamond_ore']]); // every face solid stone
    assert.equal(selectPassingOre(bot, {}), null, 'prospecting must not x-ray');
});

test('common ore beyond the adjacent-only budget is ignored', () => {
    const bot = oreWorld([[9, 64, 0, 'copper_ore'], [9, 65, 0, 'air']]);
    assert.equal(selectPassingOre(bot, { unmetNeeds: [] }), null);
});

test('the same common ore is taken once a need makes it worth the walk', () => {
    const bot = oreWorld([[9, 64, 0, 'iron_ore'], [9, 65, 0, 'air']]);
    assert.equal(selectPassingOre(bot, { unmetNeeds: [] }), null, 'no need: too far');
    const wanted = selectPassingOre(bot, { unmetNeeds: ['armor'] });
    assert.ok(wanted, 'an open armor need makes iron at 9 blocks worth it');
    assert.equal(wanted.block.name, 'iron_ore');
});

test('the nearest worthwhile ore wins', () => {
    const bot = oreWorld([
        [8, 64, 0, 'lapis_ore'], [8, 65, 0, 'air'],
        [2, 64, 0, 'lapis_ore'], [2, 65, 0, 'air']
    ]);
    assert.equal(selectPassingOre(bot, {}).block.position.x, 2);
});

test('plain stone is never a candidate', () => {
    const bot = oreWorld([[1, 64, 0, 'stone'], [1, 65, 0, 'air']]);
    assert.equal(selectPassingOre(bot, {}), null);
});

test('the reported distance is the straight-line distance actually used', () => {
    const bot = oreWorld([[3, 64, 0, 'lapis_ore'], [3, 65, 0, 'air']]);
    const pick = selectPassingOre(bot, {});
    assert.ok(Math.abs(pick.distance - bot.entity.position.distanceTo(pick.block.position)) < 1e-6);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd LORE-Agent && node --test --test-concurrency=1 test/prospecting-selection.test.mjs`
Expected: FAIL — `does not provide an export named 'selectPassingOre'`.

- [ ] **Step 3: Write minimal implementation**

Add to the **top** of `LORE-Agent/lib/prospecting.js` (above the existing comment block):

```javascript
import { reachableBlockCandidates } from './perception.js';
```

Then append to the end of the file:

```javascript
// The widest budget any signal can produce — the scan radius. Candidates are then
// filtered down by their own per-ore budget.
const SCAN_RADIUS = Math.max(...Object.values(DETOUR_BUDGET));

// The best ore worth breaking stride for, or null.
//
// `canHarvest` and `isSafe` are injected rather than imported so this stays testable
// without a live bot, and so prospecting never has to reach back into actions.js for
// them mid-selection.
export function selectPassingOre(bot, {
    unmetNeeds = [],
    canHarvest = () => true,
    isSafe = () => true
} = {}) {
    if (!bot?.entity?.position) return null;
    // Exposure-based, not line-of-sight: ore sealed in untouched rock has six solid
    // faces and never becomes a candidate, so this grants no x-ray vision.
    const candidates = reachableBlockCandidates(bot, {
        matching: block => !!block && Object.prototype.hasOwnProperty.call(ORES, block.name),
        maxDistance: SCAN_RADIUS,
        count: 48
    });
    for (const block of candidates) {
        const distance = bot.entity.position.distanceTo(block.position);
        const { worthIt, budget } = oreUrgency({ ore: block.name, unmetNeeds, distance });
        if (!worthIt) continue;
        // Tool tier first: breaking what we cannot collect destroys it outright.
        if (!canHarvest(block)) continue;
        if (!isSafe(block)) continue;
        return { block, budget, distance };
    }
    return null;
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `cd LORE-Agent && node --test --test-concurrency=1 test/prospecting-selection.test.mjs`
Expected: PASS, 9 tests.

- [ ] **Step 5: Confirm no regression**

Run: `cd LORE-Agent && npm test`
Expected: `ℹ fail 0`, lint clean.

---

### Task 4: Export the two primitives prospecting needs

`digBlockAndCollect` and `activeConstructionArea` are module-private in `actions.js`. Prospecting needs both. This is a one-line-each change kept as its own task because it touches a 2800-line file and is independently reviewable.

**Files:**
- Modify: `LORE-Agent/lib/actions.js`
- Test: `LORE-Agent/test/prospecting-integration.test.mjs` (created in Task 5; this task is verified by the existing suite)

**Interfaces:**
- Consumes: nothing
- Produces: `digBlockAndCollect(bot, blockPos, gotoTimeout?) -> Promise<boolean>` and `activeConstructionArea() -> Promise<object|null>`, both exported

- [ ] **Step 1: Export the two helpers**

In `LORE-Agent/lib/actions.js` find:

```javascript
async function digBlockAndCollect(bot, blockPos, gotoTimeout = 30000) {
```

Replace with:

```javascript
// Exported for lib/prospecting.js, which needs the same fluid-safe dig-and-collect
// path that every other resource action uses rather than a parallel implementation.
export async function digBlockAndCollect(bot, blockPos, gotoTimeout = 30000) {
```

Find:

```javascript
async function activeConstructionArea() {
```

Replace with:

```javascript
// Exported for lib/prospecting.js so a detour cannot mine out the agent's own build.
export async function activeConstructionArea() {
```

- [ ] **Step 2: Verify nothing broke**

Run: `cd LORE-Agent && npm test`
Expected: `ℹ fail 0`, lint clean. (Adding `export` to a used function is additive; no call sites change.)

---

### Task 5: The harvest routine and its safety gates

**Files:**
- Modify: `LORE-Agent/lib/prospecting.js`
- Test: `LORE-Agent/test/prospecting-integration.test.mjs`

**Interfaces:**
- Consumes: `selectPassingOre` (Task 3); `digBlockAndCollect`, `activeConstructionArea`, `canHarvestBlock`, `fluidNeighbour`, `isProtectedShelter`, `isProtectedConstructionCell` from `lib/actions.js`; `nearestHostile` from `lib/telemetry.js`; `getHome` from `lib/stats.js`
- Produces: `harvestPassingOre(bot, { unmetNeeds?: string[], limit?: number }) -> Promise<{ mined: string[] }>`

- [ ] **Step 1: Write the failing test**

Create `LORE-Agent/test/prospecting-integration.test.mjs`:

```javascript
import { test } from 'node:test';
import assert from 'node:assert/strict';
import vec3Pkg from 'vec3';
const { Vec3 } = vec3Pkg;

import { harvestPassingOre } from '../lib/prospecting.js';

// THE SCREENSHOT CASE: the agent tunnelled straight past an exposed lapis vein.
function tunnelBot({ items = [], ore = 'lapis_ore', oreAt = [2, 64, 0], canHarvest = true } = {}) {
    const position = new Vec3(0.5, 64, 0.5);
    const broken = new Set();
    const named = new Map([
        [`${oreAt[0]},${oreAt[1]},${oreAt[2]}`, ore],
        [`${oreAt[0]},${oreAt[1] + 1},${oreAt[2]}`, 'air']
    ]);
    const make = (x, y, z) => {
        const key = `${x},${y},${z}`;
        const name = broken.has(key) ? 'air' : (named.get(key) ?? 'stone');
        return {
            name, boundingBox: name === 'air' ? 'empty' : 'block',
            position: new Vec3(x, y, z),
            shapes: name === 'air' ? [] : [[0, 0, 0, 1, 1, 1]],
            harvestTools: canHarvest ? undefined : { 999: true }
        };
    };
    const bot = {
        entity: { position, height: 1.62 },
        health: 20,
        entities: {},
        inventory: { items: () => items, slots: [] },
        mined: [],
        blockAt: pos => make(Math.floor(pos.x), Math.floor(pos.y), Math.floor(pos.z)),
        findBlocks({ matching, count = 48 }) {
            const found = [];
            for (const [key] of named) {
                const [x, y, z] = key.split(',').map(Number);
                if (matching(make(x, y, z))) found.push(new Vec3(x, y, z));
                if (found.length >= count) break;
            }
            return found;
        },
        canDigBlock: () => true,
        registry: { blocksByName: {} },
        dig(block) {
            broken.add(`${block.position.x},${block.position.y},${block.position.z}`);
            bot.mined.push(block.name);
            return Promise.resolve();
        },
        world: { raycast: () => null },
        on: () => {}, removeListener: () => {},
        setControlState: () => {},
        pathfinder: {
            movements: { canDig: false, liquidCost: 80, allow1by1towers: false, allowParkour: false },
            goto(goal) {
                position.x = (goal.x ?? position.x) - 1;
                if (Number.isFinite(goal.y)) position.y = goal.y;
                position.z = goal.z ?? position.z;
                return Promise.resolve();
            },
            setGoal: () => {}
        }
    };
    return bot;
}

test('an adequate pickaxe passing exposed lapis mines it', async () => {
    const bot = tunnelBot({ items: [{ name: 'stone_pickaxe', count: 1, type: 5 }] });
    const result = await harvestPassingOre(bot, { unmetNeeds: [] });
    assert.deepEqual(result.mined, ['lapis_ore']);
    assert.deepEqual(bot.mined, ['lapis_ore']);
});

test('without a usable pickaxe the same lapis is left intact', async () => {
    const bot = tunnelBot({ items: [], canHarvest: false });
    const result = await harvestPassingOre(bot, { unmetNeeds: [] });
    assert.deepEqual(result.mined, []);
    assert.deepEqual(bot.mined, [], 'breaking it would destroy it for nothing');
});

test('a hostile in reach postpones prospecting entirely', async () => {
    const bot = tunnelBot({ items: [{ name: 'stone_pickaxe', count: 1, type: 5 }] });
    bot.entities = {
        1: { name: 'zombie', type: 'hostile', position: new Vec3(3, 64, 0) }
    };
    const result = await harvestPassingOre(bot, { unmetNeeds: [] });
    assert.deepEqual(result.mined, [], 'fighting or fleeing outranks a detour');
});

test('low health postpones prospecting', async () => {
    const bot = tunnelBot({ items: [{ name: 'stone_pickaxe', count: 1, type: 5 }] });
    bot.health = 9;
    assert.deepEqual((await harvestPassingOre(bot, {})).mined, []);
});

test('nothing worth taking returns an empty result rather than throwing', async () => {
    const bot = tunnelBot({ items: [{ name: 'stone_pickaxe', count: 1, type: 5 }], ore: 'stone' });
    assert.deepEqual((await harvestPassingOre(bot, {})).mined, []);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd LORE-Agent && node --test --test-concurrency=1 test/prospecting-integration.test.mjs`
Expected: FAIL — `does not provide an export named 'harvestPassingOre'`.

- [ ] **Step 3: Write minimal implementation**

Add these imports at the top of `LORE-Agent/lib/prospecting.js`, below the existing `perception.js` import:

```javascript
import {
    digBlockAndCollect, activeConstructionArea, canHarvestBlock,
    fluidNeighbour, isProtectedShelter, isProtectedConstructionCell
} from './actions.js';
import { nearestHostile } from './telemetry.js';
import { getHome } from './stats.js';
```

Then append to the end of the file:

```javascript
// Thresholds borrowed verbatim from the auto-act guard in startDrives, so prospecting
// stands down for danger on exactly the same terms as the rest of the agent.
export const PROSPECT_HOSTILE_RANGE = 10;
export const PROSPECT_MIN_HEALTH = 14;

// Mine up to `limit` worthwhile ores near the body, then return. Never throws: this
// is an opportunistic extra, and a failed detour must not fail the action that was
// actually chosen.
export async function harvestPassingOre(bot, {
    unmetNeeds = [],
    limit = MAX_ORES_PER_CHECKPOINT
} = {}) {
    const mined = [];
    try {
        if (!bot?.entity?.position) return { mined };
        // Sealed cover is a decision, not an obstacle. Never dig out of it for ore.
        if (isProtectedShelter(bot)) return { mined };
        if ((bot.health ?? 20) < PROSPECT_MIN_HEALTH) return { mined };
        if (nearestHostile(bot, PROSPECT_HOSTILE_RANGE)) return { mined };

        const protectedArea = await activeConstructionArea();
        const home = getHome();

        for (let taken = 0; taken < limit; taken++) {
            const pick = selectPassingOre(bot, {
                unmetNeeds,
                canHarvest: block => canHarvestBlock(bot, block),
                isSafe: block => !fluidNeighbour(bot, block.position)
                    && !isProtectedConstructionCell(block.position, protectedArea, home)
            });
            if (!pick) break;
            const name = pick.block.name;
            console.log(`⛏️ Passing ${name} ${Math.round(pick.distance)} blocks away — taking it.`);
            if (!await digBlockAndCollect(bot, pick.block.position)) break;
            mined.push(name);
        }
    } catch (err) {
        // An opportunistic detour must never break the real action.
        console.log(`⛏️ Prospecting stopped: ${err.message}`);
    }
    return { mined };
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `cd LORE-Agent && node --test --test-concurrency=1 test/prospecting-integration.test.mjs`
Expected: PASS, 5 tests.

- [ ] **Step 5: Verify no import cycle was introduced**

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

- [ ] **Step 6: Confirm no regression**

Run: `cd LORE-Agent && npm test`
Expected: `ℹ fail 0`, lint clean.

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

---

## Self-Review

**Spec coverage:**

| Spec requirement | Task |
|---|---|
| Ore vocabulary (~24 names, deepslate + nether) | 2 |
| `oreUrgency` pure valuation | 2 |
| `findPassingOre` / candidate selection | 3 (named `selectPassingOre`) |
| `harvestPassingOre` | 5 |
| Drives set priority | 1 + 2 + 6 |
| Rarity floor | 2 |
| Tool-tier gate | 3 + 5 |
| Fluid gate | 5 |
| Cover gate | 5 |
| Threat/health gate | 5 |
| Construction gate | 5 |
| 2-ore cap | 2 (constant) + 5 (loop) |
| Call site: body loop | 6 |
| Call site: mine_tunnel | 6 |
| Reuse `reachableBlockCandidates` | 3 |
| Reuse `canHarvestBlock`, `fluidNeighbour`, `digBlockAndCollect` | 5 |
| Never throws into the body loop | 5 |
| Screenshot integration test | 5 |

**Two deliberate deviations from the spec, both flagged in Global Constraints:**

1. The spec's Serves column used `fuel` and `tools`, which are not real Drives ids. Corrected to `['armor', 'shield']` for coal and iron; everything else `[]` on the rarity floor.
2. The spec named the selector `findPassingOre`; the plan uses `selectPassingOre` consistently in every task, since it returns a decision record rather than just a block.

**Not implemented from the spec:** `resourceMemory` recording of skipped/out-of-budget ore. It is described in the spec's data flow but adds a second concern to every gate and is not needed for any success criterion. **Recommend deferring to a follow-up** rather than silently dropping it — flag this to the user.

**Placeholder scan:** none — every code step contains complete code.

**Type consistency:** `selectPassingOre` returns `{ block, budget, distance }` in Task 3 and is consumed with exactly those fields in Task 5. `harvestPassingOre` returns `{ mined: string[] }` in Task 5 and is consumed as `passing.mined` in Task 6. `unmetNeedIds()` returns `string[]` in Task 1 and is passed as `unmetNeeds` in Tasks 5 and 6.
