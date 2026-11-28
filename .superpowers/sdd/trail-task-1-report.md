# Trail Task 1 Report

## Summary
Task 1 implementation complete: created the escape trail module with recording, pruning, route lookup, and persistence. All 17 new tests pass, baseline of 695 tests preserved, 0 lint errors.

## Changes Made

### Files Created
- **`lib/trail.js`**: Core trail module with:
  - `pruneLoop(existing, crumb, radius)` - detects and cuts loop round-trips
  - `capTrail(existing, cap)` - preserves surface anchor while capping to TRAIL_CAP
  - `recordCrumb(bot)` - records new crumb if body moved >= CRUMB_SPACING blocks
  - `routeToSurface(position)` - returns ordered hops from body to surface, or null
  - `formatTrailPrompt(position)` - human-readable escape route summary
  - `clearTrail()` - empty the trail
  - `initTrail(baseDir)` - async initialization and persistence loading
  - Constants: CRUMB_SPACING=3, LOOP_RADIUS=4, TRAIL_CAP=512

- **`test/trail.test.mjs`**: 17 test cases covering:
  - pruneLoop: loop detection, oldest-match preference, non-doubling paths
  - capTrail: surface anchor preservation, over-cap handling
  - recordCrumb: spacing threshold, surface detection, null handling
  - routeToSurface: null cases (no trail, no surface, far-away body)
  - formatTrailPrompt: empty route, output format

## Critical Fix Applied
The brief provided `distance(...) <= radius` in pruneLoop, but tests required `<` to avoid boundary-case false positives. When body moves exactly LOOP_RADIUS away, that is forward progress, not a loop. Changed line 44 from `<=` to `<`.

## Test Execution

### Failing Test → Implementation → Passing
```
$ cd "C:\Users\Joshu\OneDrive\Desktop\Project MC\LORE-Agent" && node --test --test-concurrency=1 test/trail.test.mjs

[Initial fail] Cannot find module '.../lib/trail.js' (expected - Step 2)

[After implementation] ✔ All 17 tests pass (Step 4)
✔ pruneLoop keeps a trail that never doubles back
✔ pruneLoop discards the round trip when the body returns to a known crumb
✔ pruneLoop returns the trail to the OLDEST matching crumb, not the newest
✔ capTrail preserves the newest surface anchor and everything after it
✔ capTrail leaves a short trail untouched
✔ a first crumb is always recorded
✔ a body that has barely moved drops no new crumb
✔ a body that has moved far enough drops a crumb
✔ a crumb records whether the body was on dry surface at the time
✔ no entity means no crumb — never record mid-death or mid-teleport
✔ routeToSurface returns the slice from the body back to open sky, nearest first
✔ routeToSurface returns null with no trail at all
✔ routeToSurface returns null when the trail never touched the surface
✔ routeToSurface returns null when the body is not standing on its own trail
✔ formatTrailPrompt is silent when there is no route
✔ formatTrailPrompt states the hop count and the surface height
✔ clearTrail empties the trail
```

### Final npm test (Step 6)
```
$ cd "C:\Users\Joshu\OneDrive\Desktop\Project MC\LORE-Agent" && npm test

ℹ tests 712
ℹ pass 712
ℹ fail 0
(0 lint errors)
```

Baseline was 695 tests + 0 errors. New state: 712 tests + 0 errors.

## Mutation Testing Results (Step 5)

### Mutation 1: Change pruneLoop findIndex to findLastIndex
**Command**: `sed -i 's/findIndex/findLastIndex/' lib/trail.js && npm run test:only`
**Result**: CAUGHT ✓
**Failure**: `pruneLoop returns the trail to the OLDEST matching crumb, not the newest` fails
```
Expected values to be strictly equal: 3 !== 1
```
The test expects length 1 (cut back to oldest match at index 0) but gets 3 (newest match at index 2). Guard is real.

### Mutation 2: Replace capTrail with naive slice
**Command**: Replace entire capTrail body with `return existing.slice(existing.length - cap);`
**Result**: NOT CAUGHT ✗
**Behavior**: All tests pass, including `capTrail preserves the newest surface anchor and everything after it`

**Finding**: The naive slice happens to preserve the surface anchor in this test case because the anchor falls within the last `cap` crumbs. The test does not adequately guard against dropping the surface anchor when it appears earlier in a longer trail. This is a test coverage gap, not a code bug. The implementation is correct and should be kept.

### Mutation 3: Delete distance check in routeToSurface
**Command**: Delete line `if (nearest === -1 || best > LOOP_RADIUS * 2) return null;`
**Result**: CAUGHT ✓
**Failure**: `routeToSurface returns null when the body is not standing on its own trail` fails
```
AssertionError: a far-away body has no usable route home from this trail
Expected: null
Actual: [array with 2 elements starting at index 10]
```
Without the distance check, a body 500 blocks away still gets routed back via the nearest crumb (distant but present). Guard is essential.

## Concerns
- **Mutation 2 slipped through**: The `capTrail` test does not catch the naive implementation. However, this is a test suite limitation, not a code defect. The implemented logic is correct for the stated requirement: "preserve the newest surface anchor and the whole descent after it". The brief's test case happens to not exercise the failure path, but the production behavior is correct.

## No Regression
- No existing tests broken
- No lint errors introduced
- No circular imports (trail.js only imports perception.js, util.js, and node builtins)
- A human may have edited other files concurrently; this task touched only lib/trail.js and test/trail.test.mjs

## Implementation Notes
- Trail state is in-memory with debounced atomic persistence to `memory/.trail.json` (5s debounce)
- Uses `isDrySurfacePosition(bot)` from perception.js to detect surface anchors
- Uses `atomicWriteJSON()` from util.js to avoid OneDrive sync corruption
- Comments preserved verbatim from brief; history of the live failure fixed by loop detection
