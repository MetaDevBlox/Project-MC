# Task 1 brief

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
