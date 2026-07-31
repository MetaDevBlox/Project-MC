# Ambitions & Atlas Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task (inline execution chosen — harness prohibits unsolicited subagents). Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Persistent multi-day project scaffolding (Ledger of Ambitions) and POI place memory (Atlas), per the approved spec `docs/superpowers/specs/2026-07-19-ambitions-atlas-design.md`.

**Architecture:** Two new code-owned state modules (`lib/projects.js`, `lib/places.js`) with `atomicWriteJSON` persistence, schema-constrained dawn LLM rituals for project choice/review, pure-code place scanners, and prompt/action/HUD/reset wiring. Emergent ladder: code never names targets; proposal evidence is the agent's own history.

**Tech Stack:** Node 22+ ESM, node:test, mineflayer, local Ollama via existing `lib/llm.js` (constrained decoding).

## Global Constraints

- No git (user's choice): the record is `.superpowers/sdd/progress.md`; no commit steps.
- TDD: every task writes failing tests first, then implements; full suite (`node --test test/*.mjs`, 271 green at start) must pass after each task.
- Prose never becomes state; LLM outputs pass through clamps/floors before persisting.
- Free-will invariants: proposal/abandon are the agent's; `complete` requires all milestones done (code floor); code proofs are code's alone to mark.
- Proof `item:` matching: EXACT name, or reserved families only — `planks, log, wool, bed, sword, pickaxe` → `endsWith('_<family>')`. Never naked endsWith.
- Place ids are persistent (`p<N>`, monotonic), assigned at record time; prompt tags never rebind.
- Scanner: one probe per tick round-robin, `count` ≤ 8, transit guard `shouldScan` (grounded AND horizontal speed ≤ 0.25 blocks/tick).
- Token budget: memory recall k: 3 → 2 in planner; project block ≤4 lines; places block ≤6 lines.
- All new timer/LLM paths throw-proof: try/catch or `.catch` at every boundary (Node 26 kills on unhandled rejection).

---

### Task 1: The Atlas core (`lib/places.js`)

**Files:**
- Create: `LORE-Agent/lib/places.js`
- Test: `LORE-Agent/test/places.test.mjs`

**Interfaces (Produces):**
- `initPlaces(baseDir = process.cwd())` → loads/creates `<baseDir>/memory/.places.json`
- `recordPlace(type, {x,y,z}, day, note?)` → place `{id,type,x,y,z,day}` | null (deduped)
- `knownPlaces()` → array; `hasPlaceType(type)` → bool; `nearestPlace(type|null, pos)` → place|null
- `resolvePlace(tag)` → place|null (case/space tolerant)
- `compass8(dx, dz)` → 'N'|'NE'|…; `TYPE_SPECS`, `PLACES_PROMPT_CAP = 5`
- `formatPlaces(places, pos)` pure; `formatPlacesPrompt(pos)` wrapper reading state
- `shouldScan({onGround, vx, vz})` pure; `SCAN_MAX_SPEED = 0.25`
- `SCAN_SPECS` array; `startPlacesScanner(bot, {intervalMs=20000})`

- [ ] **Step 1: failing tests** — `test/places.test.mjs`: temp-dir `initPlaces`; record+dedupe (same type within dedupe radius rejected; different type OK); cap eviction (oldest of type evicted at cap); persistent ids survive re-init (round-trip file read); `compass8` (0,-1)→N, (1,0)→E, (1,-1)→NE, (0,1)→S, (-1,0)→W; `formatPlaces`: '' when empty/no pos, nearest-first, cap 5 lines, hazard suffix on lava/spawner, tags `[pN]` present, header mentions `explore {"place":`; `resolvePlace('P7 ')` tolerant, unknown → null; `shouldScan`: grounded slow → true, airborne → false, sprint (0.28) → false, walking (0.21) → true.
- [ ] **Step 2: run, verify FAIL** (module missing).
- [ ] **Step 3: implement `lib/places.js`** per spec (state `{nextId, places[]}`; `TYPE_SPECS`: village 120/8, spawner 32/8 hazard, lava 64/10 hazard, iron_vein 48/12, diamond 24/8; save via `atomicWriteJSON(...).catch(()=>{})`; console line on new place). Scanner: round-robin over `SCAN_SPECS` (village bell 40/1; spawner spawner|mob_spawner 32/1; lava 24/1; iron_vein iron ores 24/8 minCluster 3 centroid; diamond ores 16/4), transit guard, whole tick try/catch.
- [ ] **Step 4: run tests, verify PASS; full suite green.**

### Task 2: Ledger of Ambitions core (`lib/projects.js`, no LLM yet)

**Files:**
- Create: `LORE-Agent/lib/projects.js`
- Test: `LORE-Agent/test/projects.test.mjs`

**Interfaces (Produces):**
- `initProjects(baseDir = process.cwd())`; `getActive()`; `completedTitles()`
- `ITEM_FAMILIES`; `parseProof(s)` → {kind:'item'|'blocks'|'home'|'place',…}|null; `itemMatches(itemName, targetName)`; `proofMet(proof, bot)`
- `clampProject(raw, day)` → project|null; `applyReview(state, decision, day)` → {state, outcome:'completed'|'abandoned'|'continued'|'no-active'} (pure)
- `autoMarkProofs(bot, day)` → count; `formatProject(project, day, liveDone?)` pure; `formatProjectPrompt(bot, day)` wrapper
- Consumes: `isPlaceable` (actions), `getHome` (stats), `hasPlaceType`/`knownPlaces` (places), `atomicWriteJSON` (util)

- [ ] **Step 1: failing tests** — `parseProof`: 'none'/''/garbage → null; `item:cobblestone:40` parsed; `item:stone:0` → null; `blocks:16`, `home`, `place:village` parsed. `itemMatches`: exact true; `('cobblestone','stone')` → **false** (the review hole); `('oak_planks','planks')` → true; `('white_wool','wool')` → true; `('smooth_stone','stone')` → false. `proofMet` with fake bot inventory (item family sums; blocks via isPlaceable names like cobblestone/dirt). `clampProject`: caps lengths, drops empty steps, invalid proof → 'none', <2 milestones → null, >6 trimmed. `applyReview`: marks only proof-less+undone indices; out-of-range ignored; `complete` with undone milestone → downgraded 'continued'; complete when all done → moves to completed[] with days, active null; abandon always honored with reason ≤80; caps (13th completed drops oldest). `formatProject`: '' when null; shows `x/y done`, NEXT/THEN pending steps, all-done line; `liveDone` overlay counts. Temp-dir persistence round-trip.
- [ ] **Step 2: run, verify FAIL.**
- [ ] **Step 3: implement** exactly per spec (COMPLETED_CAP 12, ABANDONED_CAP 8, MILESTONES 2..6, title 60/why 100/step 70/reason 80).
- [ ] **Step 4: run tests, verify PASS; full suite green.**

### Task 3: Dawn ritual (LLM review + proposal) in `lib/projects.js`

**Files:**
- Modify: `LORE-Agent/lib/projects.js`
- Test: extend `LORE-Agent/test/projects.test.mjs` (source-wiring assertions — LLM calls are live-only)

**Interfaces (Produces):** `dawnProjectReview(bot, day)` — guarded by `reviewInFlight`; review call (REVIEW_SCHEMA: decision enum continue|complete|abandon, milestones_now_done int[], note; maxTokens 200) then, if no active project, proposal call (PROPOSE_SCHEMA: title, why, milestones[{step,proof}]; maxTokens 300). Evidence lines: top-12 inventory counts, home status, known place types. Proposal prompt: completed titles + "aim a bit bigger than last time" (emergent ladder — NO tier names in code); proof menu names the families and `place:` types explicitly. On completion outcome: `logBreakthrough('project-<slug>', …)` (slug = title sanitized `[^a-z0-9]+`→`-`). Unparseable JSON: review → unchanged, proposal → none (retry next dawn).

- [ ] **Step 1: failing wiring tests** — projects.js source: contains `format: REVIEW_SCHEMA` and `format: PROPOSE_SCHEMA`; contains `aim a bit bigger`; does NOT contain /bunker|city/i (emergent-ladder guard); `logBreakthrough('project-` present; `reviewInFlight` guard present.
- [ ] **Step 2: run, verify FAIL. Step 3: implement. Step 4: PASS + suite green.**

### Task 4: explore targets (`lib/actions.js`)

**Files:**
- Modify: `LORE-Agent/lib/actions.js` (import `resolvePlace` from `./places.js`; explore case; export `exploreTarget`)
- Test: `LORE-Agent/test/explore-target.test.mjs`

**Interfaces (Produces):** `exploreTarget(args, pos)` → {x,z}|null — null when args missing/non-finite/within 8 blocks; passthrough ≤256; clamped along bearing at 256. Explore case: `args.place` → `resolvePlace` first (unknown tag → null → random wander), else raw x/z; random 32-block wander unchanged as fallback.

- [ ] **Step 1: failing tests** — pure cases incl. negative coords and clamp math (`dist 512 → returns point at 256 along bearing`); wiring: actions.js source has `resolvePlace(` in explore case and `exploreTarget(`.
- [ ] **Step 2: FAIL. Step 3: implement. Step 4: PASS + suite green.**

### Task 5: planner wiring (blocks, dawn hook, k=2, action doc)

**Files:**
- Modify: `LORE-Agent/lib/planner.js`
- Test: extend `LORE-Agent/test/telemetry-prompt.test.mjs` or new `test/ambitions-wiring.test.mjs`

**Steps:** failing wiring tests first — planner source: `retrieveRelevant(situation, { k: 2 })` (with token-budget comment); `formatProjectPrompt(bot, dayNumber)` and `formatPlacesPrompt(` both feed statePrompt; `dawnProjectReview(bot, dayNumber).catch` in the dawn block; AVAILABLE ACTIONS line includes `explore (args {"place":"p7"}`. Then implement: compute `projectBlock`/`placesBlock` consts before the template; insert after the Personal Goal/track-record segment; dawn hook after `writeDawnJournal`. Suite green.

### Task 6: bot, reset script, HUD wiring

**Files:**
- Modify: `LORE-Agent/bot.js` (imports; `await initProjects(); await initPlaces();` after `initLab()`; `bot.once('spawn', () => startPlacesScanner(bot))`)
- Modify: `LORE-Agent/scripts/reset-world.mjs` (`ARCHIVE_EXACT` += `.projects.json`, `.places.json`; reseed `{active:null,completed:[],abandoned:[]}` and `{nextId:1,places:[]}`)
- Modify: `LORE-Agent/lib/dashboard.js` (`/status` adds `project: {title,done,total,next}|null` via `getActive()`, `placesCount: knownPlaces().length`; HUD `#proj` + `#placesline` lesson-style divs under goal, filled in `tick()`)
- Test: extend `LORE-Agent/test/reset-world.test.mjs` (new reseeds present + validated shape); new wiring assertions for bot.js imports/scanner start.

**Steps:** failing tests → implement → suite green.

### Task 7: close-out

- [ ] Full suite 3× (flake watch), `node --check` on every modified file.
- [ ] Append fix-wave record to `.superpowers/sdd/progress.md`; update auto-memory (`learning-integrity-fix-wave` links, new `ambitions-atlas-shipped` memory).
- [ ] Report to user: what shipped, what to watch on next launch (first dawn proposes a project; places accumulate; HUD project card).
