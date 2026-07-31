# Task 2 report: Event storage in `people.js`

## Status: DONE

## What changed

### `LORE-Agent/lib/people.js` (modified, surgically extended)

1. Added `import { trustOf, trustLabel, BETRAYAL_TYPES } from './trust.js';` below the `util.js` import.
2. `person()` now initializes `events: [], commitments: [], gifts: []` on every new record.
3. `initPeople()` migrates legacy records in place after load: `p.events ??= []; p.commitments ??= []; p.gifts ??= [];` for every existing person (indentation adjusted to 4 spaces to match the surrounding function body — the brief's snippet showed 8, no ESLint indent rule exists so this was a readability-only fix, not a behavioral one).
4. `noteKilledBy` now also pushes a `{ day, type: 'kill', chatsAt, presenceAt }` event (with a defensive `p.events ??= []` for records that predate migration on this exact code path), in addition to the existing `p.kills++` and `console.warn`.
5. Added new exports, verbatim from the brief: `recordEvent`, `recordGift`, `recordCommitment`, `setCommitmentStatus`, `commitmentsOf`, `verifiedHomeOffer`, `verifyCommitmentsNear`.
6. `sentimentOf` and `relationshipLabel` now delegate to `trustOf`/`trustLabel` from `trust.js` (the stranger check that used to live in `relationshipLabel` is gone from `people.js` — it now lives solely in `trust.js`'s `trustLabel`, per Task 1, so there is no duplication).
7. `describePerson` appends a keep-distance instruction when `trustOf(p) <= -10`.
8. `formatPeopleLine` is now commitments-aware (surfaces an open `accepted`/`verified` offer per person) and hard-capped to 300 chars via `.slice(0, 300)`.

### `LORE-Agent/test/people-events.test.mjs` (new file, verbatim from brief)

8 tests covering: kill-event snapshotting, gift recording, commitment status progression, proximity verification (positive and negative cases), the untrusted keep-distance chat line, the planner people-line budget/commitment surfacing, and legacy-record migration.

No other files were touched. `chat.js`, `planner.js`, `bot.js`, `trust.js` were read-only references.

## Commands run, with real output

### Step 2 — failing test first (TDD red)

```
$ cd LORE-Agent && node --test --test-concurrency=1 test/people-events.test.mjs
```

```
file:///C:/Users/Joshu/OneDrive/Desktop/Project%20MC/LORE-Agent/test/people-events.test.mjs:10
    commitmentsOf, verifiedHomeOffer, verifyCommitmentsNear,
    ^^^^^^^^^^^^^
SyntaxError: The requested module '../lib/people.js' does not provide an export named 'commitmentsOf'
    at #asyncInstantiate (node:internal/modules/esm/module_job:327:21)
    ...
ℹ tests 1
ℹ pass 0
ℹ fail 1
```

Failed for the right reason: missing exports, exactly as the brief predicted (the actual first missing name reported was `commitmentsOf` rather than `recordEvent`, an artifact of import-declaration ordering in the error message, not a different defect).

### Step 4 — implementation, test passes (TDD green)

```
$ cd LORE-Agent && node --test --test-concurrency=1 test/people-events.test.mjs
```

```
🧑 Griefer KILLED me — remembering that.
✔ a betrayal event snapshots the counters, giving goodwill a timeline (5.3678ms)
🎁 TeckRader gave me stone_pickaxe ×1 — remembering that.
✔ gifts are stored and counted as trust events (3.4149ms)
✔ commitments move offered -> accepted -> verified, never backwards silently (1.5293ms)
🤝 Verified TeckRader's offer at (-98, 63, -36) — it is real.
✔ arrival within the radius verifies an accepted commitment (1.2869ms)
✔ an offered-but-never-accepted commitment does not verify by proximity (1.6307ms)
🧑 Griefer KILLED me — remembering that.
✔ the untrusted band injects a keep-distance instruction into chat (2.1236ms)
✔ the planner people line carries open commitments and stays under budget (2.4602ms)
✔ legacy records without event arrays load without crashing (3.2684ms)
ℹ tests 8
ℹ pass 8
ℹ fail 0
```

All 8 tests pass, matching the brief's "Expected: PASS, 8 tests."

### Step 5 — mutation check (MANDATORY, per instructions)

Mutated `verifyCommitmentsNear`: changed `if (c.status !== 'accepted') continue;` to `if (c.status === 'adopted') continue;` (verifies everything except a status that never occurs, i.e. verifies regardless of real status).

```
$ cd LORE-Agent && node --test --test-concurrency=1 test/people-events.test.mjs
```

```
🤝 Verified Rando's offer at (0, 64, 0) — it is real.
✖ an offered-but-never-accepted commitment does not verify by proximity (2.0748ms)
  AssertionError [ERR_ASSERTION]: walking past an ignored offer must not create obligations
  1 !== 0
  actual: 1, expected: 0
ℹ tests 8
ℹ pass 7
ℹ fail 1
```

**Mutation result: CONFIRMED.** The named test (`an offered-but-never-accepted commitment does not verify by proximity`) failed for the correct reason — the guard is load-bearing, not vestigial.

Restored `if (c.status !== 'accepted') continue;` byte-exactly (verified via re-reading the file after the Edit call — no diff introduced elsewhere).

```
$ cd LORE-Agent && node --test --test-concurrency=1 test/people-events.test.mjs
```

```
ℹ tests 8
ℹ pass 8
ℹ fail 0
```

Green again after restore.

### Step 6 — no regression, old test file untouched

```
$ cd LORE-Agent && node --test --test-concurrency=1 test/people.test.mjs
```

```
✔ meeting someone records first/last seen and builds presence over time (4.838ms)
✔ sentiment: chats and shared time warm it, being killed freezes it (0.579ms)
✔ sentiment is clamped to a sane band (1.7358ms)
✔ relationship labels follow sentiment (0.2968ms)
✔ describePerson gives the chat layer a usable relationship line (0.3078ms)
✔ formatPeopleLine renders nearby players with relationships, or nothing (0.1912ms)
✔ parseKiller reads the server death broadcast, only for real known players (0.1782ms)
✔ relationships survive a re-init from disk (153.1949ms)
✔ people memory is wired into chat, planner, boot, and reset (wiring) (2.4979ms)
ℹ tests 9
ℹ pass 9
ℹ fail 0
```

All 9 pre-existing tests pass, file left byte-for-byte untouched (only read, never edited).

### Full suite

```
$ cd LORE-Agent && npm test
```

```
> project-lore@1.0.0 test
> npm run lint && node --test --test-concurrency=1 test/*.mjs

> project-lore@1.0.0 lint
> eslint .

[... 761 tests ...]
✔ a stranger scores zero and labels as a stranger (1.4539ms)
✔ goodwill from a clean history walks straight up the meter (0.1546ms)
✔ a kill freezes the meter hard (0.1769ms)
✔ post-betrayal goodwill earns at one-third weight while the mark stands (0.1509ms)
✔ enough post-betrayal goodwill clears the mark and restores full earning (0.1289ms)
✔ an apology counts once per betrayal, and only after it (0.1172ms)
✔ chats and presence AFTER the betrayal are discounted too (0.1042ms)
✔ a second betrayal resets the goodwill clock (0.0891ms)
✔ hostile chat and suspected attacks subtract at their exact weights (0.1291ms)
✔ the score clamps at the same rails the old sentiment used (0.2244ms)
✔ the constants are the spec values, pinned as literals (0.6325ms)
[...]
ℹ tests 761
ℹ suites 0
ℹ pass 761
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
ℹ duration_ms 32575.3321
```

`eslint .` produced no output (clean — ESLint prints nothing on success) and `npm test` chains lint before the suite via `&&`, so the suite only ran because lint exited 0. 761 = 753 (task's stated baseline) + 8 new tests. 0 failures, 0 lint errors.

## Free-will invariant check

Grepped `lib/people.js` for `stats.js` and `setHome`: zero matches. No new import of `stats.js` was introduced, and nothing in the new code calls `setHome`. `verifiedHomeOffer`/`verifyCommitmentsNear` only read/flip commitment status and return data — they do not touch physical home state. Invariant intact.

## Things I was unsure about / deviations

- **Baseline count discrepancy**: the brief's Global Constraints section states baseline 742, but the orchestrator's task instructions state baseline 753. I trusted the task instructions (per-task context) over the brief's stale global section, and 753 + 8 = 761 matched exactly, confirming 753 was correct and 742 was stale (likely referring to an earlier point before Task 1's `trust.js` tests were added).
- **Migration block indentation**: the brief's Step 3 snippet shows the migration loop indented 8 spaces (as if inside the `try` block), but placed it textually after the `catch` block closes, at the `initPeople` function-body level. I placed it functionally where specified (after `catch`, unconditional, applies whether load succeeded or defaulted to `{ people: {} }`) and used 4-space indentation to match the actual nesting level and surrounding code style. This is a whitespace-only judgment call; behavior matches the brief exactly — no ESLint indent rule exists to enforce either way.
- Only `lib/people.js` and `test/people-events.test.mjs` were touched, per the "touch only" constraint. `test/people.test.mjs`, `trust.js`, `chat.js`, `planner.js`, `bot.js` were read for context but not modified.
- No git operations were attempted (repo confirmed absent).
