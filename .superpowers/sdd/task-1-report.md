# Task 1 Completion Report

## Summary
Task 1 completed successfully: `computeNeeds()` now returns machine-readable `ids` alongside prose needs, and `unmetNeedIds()` accessor added for prospecting use.

## Changes Made

### 1. Created test file: `LORE-Agent/test/drives-need-ids.test.mjs`
- 3 comprehensive tests verifying ids array behavior
- Tests: computeNeeds reports ids, satisfied standards are excluded, all ids are valid standard ids

### 2. Modified: `LORE-Agent/lib/drives.js`

#### Change 1: Updated `computeNeeds()` return value
- Added `ids: unmet.map(s => s.id)` to the return object
- Placed between `needs` and `green` for logical ordering
- Included explanatory comment: "Machine-readable form of the same list. The prose above is for the prompt; this is for code that has to reason about WHICH need is open."

#### Change 2: Updated cache initializer (line 392)
- From: `let cached = { needs: [], green: false, closable: false };`
- To: `let cached = { needs: [], ids: [], green: false, closable: false };`

#### Change 3: Added `unmetNeedIds()` export (after line 411)
```javascript
// The unmet standards as ids, for code that must reason about which need is open
// (prospecting decides whether an ore is worth a detour from exactly this list).
export function unmetNeedIds() { return [...(cached.ids ?? [])]; }
```

## Test Results

### Step 2 - Verify test fails (before implementation)
```
Expected: FAIL — "ids must be an array" ✓
Output: 3 tests, 0 pass, 3 fail (as expected)
Error: "ids must be an array" (computeNeeds returned no ids key, so undefined)
```

### Step 4 - Verify test passes (after implementation)
```
Command: cd LORE-Agent && node --test --test-concurrency=1 test/drives-need-ids.test.mjs
✔ computeNeeds reports the ids of unmet standards alongside the prose (1.0729ms)
✔ a satisfied standard does not appear in ids (0.2885ms)
✔ every reported id is a real standard id (0.1496ms)
ℹ tests 3
ℹ suites 0
ℹ pass 3
ℹ fail 0
```

### Step 5 - Confirm no regression
```
Command: cd LORE-Agent && npm test
Result:
  ℹ tests 621
  ℹ suites 0
  ℹ pass 621
  ℹ fail 0
  Duration: 41929.4751ms
  
  ESLint: ✓ (no output indicates clean)
```

**Status: All 621 tests passing (618 baseline + 3 new), zero lint errors.**

## No Concerns
- TDD process followed exactly as specified
- No unused variables introduced (ESLint clean)
- Cache structure updated consistently
- No circular imports (actions.js not modified)
- All standard ids are valid: weapon, food, blocks, home, armor, bed, shield
- Return value properly maintains backward compatibility (existing fields unchanged)

## Fix: unmetNeedIds coverage

### Tests Added to `test/drives-need-ids.test.mjs`

**Test 1: Copy-on-return guards internal state integrity**
```javascript
test('unmetNeedIds hands out a copy — mutations do not corrupt the internal cache', () => {
    // The implementation must return a shallow copy via spread (`[...cached.ids]`)
    // rather than the internal array itself. If a caller mutates the returned
    // reference (e.g. `first.push('injected')`), the cache must remain pristine
    // for the next query. This guards against silent breakage if a future
    // simplification removed the spread operator without a failing test.
    const first = unmetNeedIds();
    first.push('hacked');
    const second = unmetNeedIds();
    assert.ok(!second.includes('hacked'),
        'the accessor must hand out a copy — a caller must not be able to corrupt the cache');
});
```

**Test 2: Pre-spawn state returns array (not undefined)**
```javascript
test('unmetNeedIds returns an array in the pre-spawn state', () => {
    // Before startDrives runs and bot.on("spawn") fires its first computation,
    // the module-level cache defaults to `{ ids: [], ... }`. This test verifies
    // that unmetNeedIds() returns the empty array (not undefined, not null, not
    // throwing) in the initial state before any bot has driven a tick. A future
    // refactor that returns undefined instead would fail this, as code relying
    // on Array methods (e.g. `.includes()` downstream) would break.
    const preTick = unmetNeedIds();
    assert.ok(Array.isArray(preTick),
        'unmetNeedIds must return an array even before drives have ticked');
    assert.strictEqual(preTick.length, 0,
        'the default cache state holds an empty needs array at module load');
});
```

### Verification

**Command 1: Test file alone**
```
node --test --test-concurrency=1 test/drives-need-ids.test.mjs
```

**Output:**
```
✔ computeNeeds reports the ids of unmet standards alongside the prose (2.6527ms)
✔ a satisfied standard does not appear in ids (0.8271ms)
✔ every reported id is a real standard id (0.3425ms)
✔ unmetNeedIds hands out a copy — mutations do not corrupt the internal cache (0.2108ms)
✔ unmetNeedIds returns an array in the pre-spawn state (0.2899ms)
ℹ tests 5
ℹ suites 0
ℹ pass 5
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
ℹ duration_ms 703.0133
```

**Command 2: Full test suite**
```
npm test
```

**Summary Output:**
```
ℹ tests 623
ℹ suites 0
ℹ pass 623
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
ℹ duration_ms 69500.269
```

**Lint:** ESLint passed (no errors)

### Fix Rationale

1. **Mutation safety test**: Validates the spread-copy contract. If the implementation were simplified to `return cached.ids;`, a caller could pollute the internal state. The test fails without the spread operator.

2. **Pre-spawn state test**: Ensures the function returns an empty array at module load (before any bot interaction). This covers the binding constraint that unmetNeedIds() never returns undefined or throws. Code downstream relying on `.includes()` would break if this guarantee were removed.

Both tests enforce the documented behaviour and prevent silent regressions from future refactorings.
