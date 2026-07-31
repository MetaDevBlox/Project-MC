# Task 2 brief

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
