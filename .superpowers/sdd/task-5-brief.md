# Task 5 brief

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
# Task 4 brief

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
