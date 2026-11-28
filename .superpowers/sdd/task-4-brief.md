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
