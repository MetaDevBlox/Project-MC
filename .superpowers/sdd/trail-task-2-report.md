# Task 2 report: Retrace before digging

## What changed

- **Created** `LORE-Agent/test/trail-escape.test.mjs` — exact content from the brief's Step 1 (4 tests).
- **Modified** `LORE-Agent/lib/actions.js`:
  - Added `import { routeToSurface } from './trail.js';` immediately below the `createResourceMemory` import (line 28).
  - Inserted a new `retraceToSurface(bot)` helper immediately before `async function goToSurface(bot) {` (brief Step 5, verbatim, including the WHY comment).
  - Inserted rung 0 at the top of `goToSurface`'s try block: `if (await retraceToSurface(bot)) return true;` plus the brief's verbatim comment, ahead of the existing staircase and carve-out rungs (brief Step 4). No other lines in `goToSurface` or elsewhere in the 2800-line file were touched.

## Commands and real output

### Step 2 — failing run (before implementation)

```
$ cd LORE-Agent && node --test --test-concurrency=1 test/trail-escape.test.mjs
```
```
✖ a buried agent with a trail walks out instead of digging (10.7309ms)
✔ the retrace climbs toward the surface (4.9023ms)
✔ a trail broken mid-route falls through to digging (3.7315ms)
✔ with no trail at all the agent behaves exactly as before (1.6419ms)
ℹ tests 4
ℹ pass 3
ℹ fail 1

✖ failing tests:
test at test\trail-escape.test.mjs:72:1
✖ a buried agent with a trail walks out instead of digging (10.7309ms)
  AssertionError [ERR_ASSERTION]: walking a known route must not require breaking a single block
  1 !== 0
  actual: 1, expected: 0
```
Failed for the expected reason: the agent carved (`bot.digs === 1`) instead of retracing, since rung 0 did not exist yet.

### Step 6 — passing run (after implementation)

```
$ cd LORE-Agent && node --test --test-concurrency=1 test/trail-escape.test.mjs
```
```
⬆️ Retracing my own trail out — 7 hops back to open sky.
⬆️ Walked out on my own trail — no digging needed.
...
⬆️ The old route is blocked — falling back to digging.
⬆️ No walkable staircase step here — carving out instead.
⬆️ Carved 19.0 blocks toward the surface.
...
✔ a buried agent with a trail walks out instead of digging (8.5567ms)
✔ the retrace climbs toward the surface (2.6468ms)
✔ a trail broken mid-route falls through to digging (2.8638ms)
✔ with no trail at all the agent behaves exactly as before (3.8788ms)
ℹ tests 4
ℹ pass 4
ℹ fail 0
```
All 4 pass.

## Mutation check (Step 7) — FINDING

Mutated the `catch` block in `retraceToSurface` from:
```javascript
} catch {
    console.log('⬆️ The old route is blocked — falling back to digging.');
    return false;
}
```
to:
```javascript
} catch { /* ignore */ }
```
(swallowing a failed hop and continuing the loop instead of aborting the retrace).

Re-ran `node --test --test-concurrency=1 test/trail-escape.test.mjs`:

```
⬆️ Retracing my own trail out — 7 hops back to open sky.
⬆️ Walked out on my own trail — no digging needed.        <-- 3rd (blocked-hop) test, mutated
✔ a buried agent with a trail walks out instead of digging (10.7796ms)
✔ the retrace climbs toward the surface (2.6163ms)
✔ a trail broken mid-route falls through to digging (3.2692ms)
✔ with no trail at all the agent behaves exactly as before (3.2808ms)
ℹ tests 4
ℹ pass 4
ℹ fail 0
```

**The mutation did NOT produce a failure. All 4 tests still pass.** This is the exact failure mode the task brief warned about (Task 1's guard-mutation-slipped-through defect repeating).

Root cause: the test `'a trail broken mid-route falls through to digging'` only asserts `bot.hops.length > 0` and has a comment ("Falling through means the later rungs run...") with no corresponding assertion. In the test's mock `pathfinder.goto`, a hop's promise resolving sets `position` directly to that hop's goal coordinates regardless of the physical path taken by earlier hops — so when the blocked hop (`0,49,0`) is silently skipped, the loop still walks through the remaining hops in the route array and lands on the final (surface) hop, which succeeds and satisfies `isDrySurfacePosition`. The retrace therefore reports success (`⬆️ Walked out on my own trail`) under the mutated code, identically to the correctly-guarded code's happy path — the test cannot tell the two apart because it never checks `bot.digs`, the final position, or that navigation stopped at the blocked hop.

Per the task instructions ("If a mutation does NOT produce a failure, say so plainly — that is a finding"), I restored the guard exactly as specified and did not alter the test file's assertions, since the brief's Step 1 code was to be used verbatim and Step 7 only instructed restoring, not strengthening the test. **This guard is currently unverified by its test** — the same class of gap flagged as the root cause of the Task 1 incident. A follow-up should strengthen the third test to assert e.g. `bot.digs > 0` (falling through must actually reach the digging rungs) or that `bot.entity.position` does not end up above the blocked hop, before this guard can be considered covered.

Restored the `catch` block exactly to its original form and re-ran:

```
$ cd LORE-Agent && node --test --test-concurrency=1 test/trail-escape.test.mjs
```
```
⬆️ The old route is blocked — falling back to digging.
⬆️ No walkable staircase step here — carving out instead.
⬆️ Carved 19.0 blocks toward the surface.
...
✔ a buried agent with a trail walks out instead of digging (9.8466ms)
✔ the retrace climbs toward the surface (3.7913ms)
✔ a trail broken mid-route falls through to digging (4.6064ms)
✔ with no trail at all the agent behaves exactly as before (2.4955ms)
ℹ tests 4
ℹ pass 4
ℹ fail 0
```
Green, guard restored verbatim.

## Step 8 — full regression run

```
$ cd LORE-Agent && npm test
```
```
> project-lore@1.0.0 lint
> eslint .
(no output — 0 errors)

... 719 tests ...
ℹ tests 719
ℹ suites 0
ℹ pass 719
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
ℹ duration_ms 37379.5988
```
715 baseline + 4 new trail-escape tests = 719, all passing. ESLint (`eslint .`) produced no output/errors — ran clean.

## Things I was unsure about

1. **The mutation-check finding above is the main thing I was unsure how to handle.** I chose to follow the brief's instruction to restore the guard exactly and report the gap, rather than unilaterally rewriting the verbatim Step 1 test content to add a stronger assertion, since the task explicitly gave that test code as-is and Step 7 only says "restore exactly and confirm green." If the intent was for me to also fix the test coverage gap, that was not done — flagging it here instead per the "say so plainly" instruction.
2. I did not touch any other file. No lint or test failures were observed in files outside my scope, so there was nothing else to report there.
