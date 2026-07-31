# Task 5 report (reconstructed by the controller)

## Provenance — read this first
The implementer subagent was terminated mid-flight by a session limit, AFTER writing all
code to disk but BEFORE writing this report. Its last recovered output was:

    "Clean — no mutation-test leftovers anywhere, and `actions.js` has exactly the two
     intended `export` additions. Let me do a final full read of the three touched files
     before writing the report."

Everything below was therefore VERIFIED BY THE CONTROLLER against the files on disk, not
copied from the implementer's claims. The implementer's own test-run output is lost; the
command output below is from the controller's independent re-run.

## What changed
- `lib/actions.js` — exactly two declarations gained `export` (the folded-in Task 4):
  - line 386: `export async function digBlockAndCollect(bot, blockPos, gotoTimeout = 30000)`
  - line 722: `export async function activeConstructionArea()`
  Nothing else in that 2800-line file was touched.
- `lib/prospecting.js` — added `PROSPECT_HOSTILE_RANGE`, `PROSPECT_MIN_HEALTH`, and
  `harvestPassingOre(bot, { unmetNeeds, limit })`.
- `test/prospecting-integration.test.mjs` — new, 8 tests.

## Controller verification (independent re-run)

    $ node --test --test-concurrency=1 test/prospecting-integration.test.mjs
    ✔ an adequate pickaxe passing exposed lapis mines it
    ✔ without a usable pickaxe the same lapis is left intact
    ✔ a hostile in reach postpones prospecting entirely
    ✔ low health postpones prospecting
    ✔ nothing worth taking returns an empty result rather than throwing
    ✔ a sealed shelter postpones prospecting even with an exposed ore and full health
    ✔ a rich vein stops at the per-checkpoint cap instead of derailing the whole trip
    ✔ an explicit limit caps a checkpoint even tighter than the default
    ℹ pass 8   ℹ fail 0

    $ npm test          -> ℹ tests 666   ℹ pass 666   ℹ fail 0
    $ eslint .          -> clean (exit 0)

    $ cycle check       -> no cycles
    $ grep "from './prospecting.js'" lib/actions.js  -> no match (import direction correct)

The implementer went BEYOND the brief's 5 prescribed tests: it added the sealed-shelter
gate test and two per-checkpoint-cap tests, which the dispatch explicitly asked for after
two earlier tasks shipped tests that passed regardless of the implementation.

## Unverified / open
- Strict TDD chronology cannot be confirmed — the red-phase output died with the agent.
  The reviewer should treat gate coverage as UNPROVEN and mutation-test each gate.
- No report exists of anything the implementer was unsure about.

## Controller mutation-test verification (replaces the lost red-phase evidence)

Because the implementer died before reporting, the controller mutation-tested every
binding guard directly. Each: mutate -> run -> restore -> confirm byte-identical.

| # | Guard mutated | Result |
|---|---|---|
| a | sealed-shelter gate removed | CAUGHT (1 test failed) |
| b | low-health gate removed | CAUGHT (1 test failed) |
| c | hostile-nearby gate removed | CAUGHT (1 test failed) |
| d | tool-tier predicate forced to `() => true` | CAUGHT (1 test failed) |
| e | per-checkpoint cap replaced with 99 | CAUGHT (2 tests failed) |
| f | try/catch changed to rethrow | **SLIPPED THROUGH — 8/8 still green** |

(f) was the module's single most important contract and had zero coverage.

## Fix applied by the controller
Added two tests to `test/prospecting-integration.test.mjs`:
- `a throwing world never propagates out of prospecting` (async fault: dig rejects)
- `a synchronous fault in the world model is contained too` (sync fault: blockAt throws)

Verified by mutation: with the catch rethrowing, BOTH fail; restored, both pass.

    $ npm test   -> ℹ tests 668  ℹ pass 668  ℹ fail 0
    $ eslint .   -> clean

## Scope verification
`diff` of actions.js against the pre-task snapshot shows exactly two changed declarations,
each gaining `export` plus an explanatory comment. Nothing else in the 2800-line file.
No import cycles; actions.js does not import prospecting.js.
