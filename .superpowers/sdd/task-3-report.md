# Task 3 Completion Report

## Summary
Task 3 implementation complete: added candidate selection against a world, enabling the agent to pick which ore is worth going for based on tool tier, safety, and budget constraints.

## Changes Made

### File: `LORE-Agent/lib/prospecting.js`
1. **Added import at top** (line 1):
   ```javascript
   import { reachableBlockCandidates } from './perception.js';
   ```

2. **Added to end of file** (after existing functions):
   - `SCAN_RADIUS` constant: max distance for ore scanning
   - `selectPassingOre(bot, { unmetNeeds, canHarvest, isSafe })` function: 
     - Finds exposed ore candidates within scan radius
     - Filters by budget via `oreUrgency`
     - Gates on tool tier and safety
     - Returns nearest worthwhile ore or null

### File: `LORE-Agent/test/prospecting-selection.test.mjs` (Created)
Created complete test file with 9 test cases covering:
- Exposed ore within budget selection
- Tool tier gating (canHarvest)
- Safety gating (isSafe)
- Sealed ore (x-ray prevention)
- Budget enforcement
- Nearest-first selection
- Plain stone exclusion
- Distance calculation

## Test Results

### Failing Test (Step 2)
```
node --test --test-concurrency=1 test/prospecting-selection.test.mjs
SyntaxError: The requested module '../lib/prospecting.js' does not provide an export named 'selectPassingOre'
✖ fail 1
```

### Passing Test (Step 4)
```
node --test --test-concurrency=1 test/prospecting-selection.test.mjs
✔ an exposed lapis vein within budget is selected
✔ ore the held tool cannot harvest is never selected
✔ ore with a fluid neighbour is never selected
✔ ore sealed inside untouched rock is not a candidate
✔ common ore beyond the adjacent-only budget is ignored
✔ the same common ore is taken once a need makes it worth the walk
✔ the nearest worthwhile ore wins
✔ plain stone is never a candidate
✔ the reported distance is the straight-line distance actually used
ℹ tests 9
ℹ pass 9
ℹ fail 0
```

### Full Suite (Step 5)
```
npm test
> npm run lint && node --test --test-concurrency=1 test/*.mjs
ℹ tests 657
ℹ pass 657
ℹ fail 0
```
ESLint: clean, no errors.

## Notes
- No circular imports introduced (prospecting.js only imports perception.js)
- All Task 2 exports (`ORES`, `ORE_NAMES`, `ORE_TIERS`, `DETOUR_BUDGET`, `MAX_ORES_PER_CHECKPOINT`, `oreUrgency`, `combineBudget`) remain untouched
- Implementation uses exact signatures from brief
- Injected `canHarvest` and `isSafe` callbacks enable testability without live bot
- Exposure-based filtering via `reachableBlockCandidates` prevents x-ray vision
- No other files touched (concurrent edits in lib/drives.js, lib/planner.js not interfered with)

## Baseline ✓
- Before: 618 tests passing, 0 lint errors
- After: 657 tests passing (9 new from this task), 0 lint errors
- No regression
