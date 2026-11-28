# Task 3 brief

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
