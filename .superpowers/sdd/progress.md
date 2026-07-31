# SDD Progress Ledger

Mode: NO GIT (user's choice) — snapshots + `git diff --no-index` replace commits.
Snapshots live in the session scratchpad under `sdd/taskN-base/`.

---

# FIX — First-boot ECONNRESET noise (2026-07-19, post-launch)

User's first launch printed raw `Error: read ECONNRESET` dumps. Systematic repro
(fake RST server on 55555) traced THREE stacked causes, all fixed (suite 344):
1. mineflayer's default `logErrors: true` console.logs the raw error object in
   parallel with our handler (loader.js:86) → `logErrors: false` in createBot;
   our 🔌 handler is now the single voice.
2. The auto-version ping opened a SECOND socket that printed a second raw error →
   `version: LORE_VERSION || '1.20.4'` pinned (also faster connects).
3. A write-side ECONNRESET escaped as an uncaught exception (contained by the
   safety net but with a 🚨 stack) → safety-net now reports transient net codes
   (ECONNRESET/ECONNREFUSED/EPIPE/ETIMEDOUT) as one calm 🔌 line, full-loud for
   everything else (new child-process test pins this).
Also: `bot.setMaxListeners(24)` — 12 static spawn hooks are by design, not a leak.
The underlying event is benign: a fresh world's server binds its port before it
can accept players; run-agent.bat's 3s relaunch loop rides it out.

---

# SHIPPED — Module 3: Architectural Grammar Engine (2026-07-19)

Source: user-authored parametric-construction brief; spec (with reconciliations)
at `docs/superpowers/specs/2026-07-19-architectural-grammar-design.md`.
Suite: 332 → **343 green**. This completes the beyond-Sid/Voyager roadmap
(flywheel → composition → people → blueprints).

**`lib/architecture.js`:**
- Deterministic geometric compiler `compileLayout(layout)` → relative 3D block
  displacement matrix. Shapes: hollow_box (perimeter walls, corner-accent
  columns, roof slab, 1×2 north doorway), hollow_cylinder (round(dist)==r voxel
  ring — test asserts closed-loop wall continuity — cardinal accent pillars,
  disc roof, +x doorway), solid_platform. Caps: radius 2-8, w/d 3-13, h 1-10
  (hollow ≥2), ≤600 blocks. Malformed params throw typed `layout:` errors —
  graceful degradation, the mind loop never crashes.
- `paletteFor(needs, layout, invCounts)` — generic roles (foundation/walls/
  accents/roof) → concrete block ids validated against inventory. Policy from a
  TDD-caught case: a PARTIALLY stocked requested material is honored (shortfall
  names the gap so the mind gathers more — aesthetic choices are not silently
  overridden with dirt); only a completely absent material is substituted.
- Persistence: `memory/blueprints/<name>.json` (subdirectory — reset-world's
  top-level pass leaves it alone, so designs persist across world resets per the
  brief). Two builtin layouts ship as data (starter_cabin, lookout_tower);
  designed files shadow builtins by name.
- Build site `memory/.buildsite.json`: lock/update/complete/hasBuilt — a
  half-built house survives restarts; completions (cap 24) back the new
  `built:<name>` project proof.
- `designBlueprint(bot,{name,purpose})`: known name → sited directly, no LLM;
  else schema-constrained design call (2 attempts with validation feedback) →
  compile → save → `findBuildSite` spiral clearance scan (≥80% ground, ≥90%
  clear) → lockSite. No viable ground → descriptive throw.

**Execution (`lib/actions.js`):** `design_blueprint` + `build_blueprint` added to
VALID_ACTIONS. build_blueprint (REPEATABLE): walks to the site, palettes against
REMAINING cells, places ≤16 cells/pass bottom-up with handLock + support-face
search + reach repositioning; stubborn cells retried 3× then skipped; hostiles
≤10 pause; out-of-blocks throws a shortfall message naming the material (site
saved, resumes). Completion: Atlas place type `building` (note = design name),
breakthrough `built-<name>` at ≥85% placed, setHome(center) for the first roofed
+doorway structure when homeless.

**Integration:** planner — REPEATABLE + SUCCESS_BY_ACTION (build→inventoryDropped,
design→true), `Construction:` status line each cycle while a site is active,
Architecture doc lines listing known designs; projects — `built:<name>` proof
kind + proposal menu; places — `building` TYPE_SPECS (dedupe 12, cap 16): a city
is a cluster of building places; HUD — 🧱 construction progress line; reset —
`.buildsite.json` archived+reseeded, blueprints dir explicitly preserved (test).

---

# SHIPPED — Skill Composition + People Memory (2026-07-19)

Suite: 317 → **332 green**. Roadmap items 2 and 3 of the beyond-Sid/Voyager plan
(after the flight recorder). Blueprints (item 4) is next and gets its own
brainstorm/spec cycle — it is the most design-heavy of the set.

**Skill composition (`lib/skills.js`):** `ctx.helpers.useSkill(name, args)` lets a
learned skill invoke another — Voyager's compounding mechanism. MAX_SKILL_DEPTH=3
bounds cycles; skills now receive `(ctx, args)` (old arg-less skills unaffected);
`use_skill` forwards all non-name plan args as the skill's parameter object.
Quarantine is blame-aware: an error is tagged `err.skillBlamed` at the skill that
actually threw, so a healthy composite is never quarantined for its dependency's
crime (test proves: broken inner quarantined, sturdy outer keeps its place).
API_DOCS teach the two-parameter signature and the composition helper.

**People memory (`lib/people.js` + `memory/.people.json`):** persistent per-player
relationships — firstSeenDay, presence ticks (10s sighting watcher, 32-block
range), chat counts, and KILLS (attributed from the server death broadcast via
`parseKiller`, which only accepts known player names — mobs share the message
shape). Sentiment is DERIVED, never stored (chats×2 + presence/30 − kills×25,
clamped ±50) so the formula can evolve without migrations. Labels: stranger /
acquaintance / friendly face / trusted friend / someone-I-do-not-trust (a kill is
never outweighed by small talk). Wiring: chat replies get a `describePerson` line
("You know Steve: a trusted friend… They have KILLED you — be careful") and every
incoming chat deepens the record even when rate-limited; the planner statePrompt
gets `People nearby: name (label)` for players within 16; reset archives+reseeds
`.people.json` like all agent state.

---

# SHIPPED — Flight Recorder + Training Exporter + LORE-Agent rename (2026-07-19)

Suite: 305 → **317 green**. TDD throughout. This is step 1 of the "beyond Sid/Voyager"
roadmap (flywheel first, then skill composition, people-memory, blueprints).

**Rename (user request):** `gemma-agent/` → `LORE-Agent/` on disk; every reference
swept: start.bat launcher path, all docs/superpowers plans+specs, this ledger, and
the assistant's auto-memory files. Code was already path-relative (process.cwd()),
so zero source changes were needed; 305/305 verified from the new path before any
new work. run-agent.bat already said "LORE Agent".

**Flight recorder (`lib/flight-recorder.js` + `memory/decisions-<day>.jsonl`):**
every LLM planning decision — full system prompt, state prompt, raw reply, situation
sig — joined to its MEASURED outcome (productive/ms/yield/damage/noop) and written
as one line at resolution time. Pending cap 8 with honest 'unresolved' eviction
(superseded/dwell-dropped plans). Consecutive identical personas dedupe via
systemRef; ids seeded from Date.now() so refs can never collide across sessions.
Habit cycles are NOT recorded (no prompt→reply pair to train on). Wiring: planner
records after parsePlan and stamps `intent.decisionId` in the same synchronous
section as setIntent (body can never see a version/id mismatch — setIntent nulls
the id on every applied switch); body loop resolves next to ledger.record.
reset-world archives `decisions-` files (training data is never deleted).

**Exporter (`scripts/export-training.mjs`, `npm run export-training`):**
- `--format sft` → chat-format rows from PRODUCTIVE, non-noop, resolved decisions
  only ("train on your best days").
- `--format dpo` → preference pairs contrasting productive vs unproductive plans
  within the SAME situation signature (noop picks count as rejections — choosing a
  dead action is the mistake to train away); per-sig cap 20 bounds the quadratic
  and the label noise of the trajectory-mining heuristic.
- `--include-archives` mines earlier lives from `_archive_*/`; orphaned systemRefs
  are dropped rather than exported without their persona.

**Fine-tune loop from here:** run LORE some days → `npm run export-training` (sft
first; dpo once enough contrast pairs exist) → tune lore-agent → swap the Ollama
model → memories/files carry over, instincts improve in the weights.

**Next queued (user-approved roadmap order):** skill composition
(ctx.helpers.useSkill + args), people-memory (.people.json social layer),
blueprint building system.

---

# SHIPPED — Ambitions & Atlas (2026-07-19, same session as the fix wave)

Spec: `docs/superpowers/specs/2026-07-19-ambitions-atlas-design.md` (user-approved;
review modifications incorporated: place TAGS with persistent ids instead of raw
coordinates, strict item-family proof matching, scanner count caps + transit guard).
Plan: `docs/superpowers/plans/2026-07-19-ambitions-atlas.md`. Inline TDD execution.
Suite: 271 → **305 green** (34 new tests across 4 new files + extensions).

**What shipped:**
- `lib/projects.js` — the Ledger of Ambitions (`memory/.projects.json`): the agent's
  own multi-day project with 2-6 milestones, each optionally carrying a code-verifiable
  proof tag (`item:<name>:<n>` exact-or-reserved-family, `blocks:<n>`, `home`,
  `place:<type>`). Dawn ritual (schema-constrained): autoMarkProofs → review
  (continue/complete/abandon; completion floor — all milestones done or downgraded;
  abandon always honored with reason) → proposal when none active (evidence = own
  completed history + "aim a bit bigger"; a TEST enforces the source never names
  targets — the emergent-ladder free-will invariant, user's explicit choice).
  Completed projects earn `project-<slug>` breakthroughs. Prompt block ≤4 lines with
  live proof progress. Caps: completed 12 / abandoned 8.
- `lib/places.js` — the Atlas (`memory/.places.json`): zero-LLM round-robin scanners
  (village/bell 40m, spawner, lava, iron_vein ≥3-ore centroid, diamond), per-type
  dedupe radii + caps with oldest-evicted, persistent tags `p<N>` (never rebind),
  compass8 + live distances in a ≤6-line prompt block, transit guard `shouldScan`
  (grounded, ≤0.25 blocks/tick — walking scans, sprinting/falling skips).
- `explore` action: `{"place":"p7"}` resolves tags via the Atlas (3B models transpose
  digits/drop minus signs — review finding), raw `{x,z}` fallback, 256-block leg
  clamp, arrival→wander; REPEATABLE legs cover long journeys.
- Wiring: planner (both blocks in statePrompt, dawnProjectReview hook, memory recall
  k 3→2 for token headroom), bot.js boot init + spawn-started scanner, reset script
  archives+reseeds both files, HUD project card (🏗️ title, n/total, next) + places
  count. `initPlaces`/`initProjects` take baseDir for temp-dir tests.

**Test-runner fix (systematic-debugging):** intermittent full-suite failures
("Unable to deserialize cloned data...", file marked ✖ with all its tests passing)
were a Node v26.2.0 test-runner IPC bug — parallel child stdout corrupts the
runner's V8-serialization stream; reproduced 3-of-4 parallel runs, 0-of-8
standalone, 0-of-6 serialized. Fix: `npm test` pins `--test-concurrency=1`
(~20s vs ~6s, deterministic). This also explains the earlier "one-off flake"
during the fix wave. If a future Node upgrade fixes the runner, the flag can go.

**First-launch expectations:** first dawn proposes the first project (console
`🏗️ NEW PROJECT`); places accumulate as `📍 New place` lines; HUD shows the
project card; `explore {"place":"pN"}` appears in plans once places exist.

---

# FIX WAVE — Learning-signal integrity + starvation livelock (2026-07-19)

Trigger: full-project review + live screenshot of the agent at 1 HP / 0 food doing
mine_tunnel with goal "build_a_home" (day 11, zombie_villager at 12m). TDD throughout;
suite grew 233 → 271, all green. No git (user's choice) — this section is the record.

**Root causes found and fixed:**
1. **Starvation livelock (the screenshot):** reflex.js's health timer early-returned
   whenever `shelterState.until` was active — and mine_tunnel raises shelterState for
   120s while tunneling, so the ONLY system that could force hunt_food was parked the
   entire mining session. Compounding it, any hostile within 24 blocks made the old
   check pick flee over hunt, so a starving agent with a lurker nearby never hunted.
   FIXED: pure `emergencyPlan()` (reflex.js, 9 unit tests) — sheltered+food→eat,
   sheltered+foodless→hunt (walls don't feed you), flee radius tightens 24→10 when
   starving+foodless so distant lurkers can't veto food. isSealedIn probe wrapped
   (blockAt absent mid-respawn — caught by pvp-stop-rejection test's minimal bot).
2. **Ledger pollution:** reflex-forced flee no-ops (0ms, nothing in range) recorded as
   attempts — lifetime summary read `flee: 57 tries, 3 productive`, making flee a fake
   "worst performer" that Lab proposals kept targeting. FIXED: body loop passes
   `noop: wasNoOp`; ledger keeps no-ops in day files as diagnostics but excludes them
   from summary/statsSince/countTrials and from death attribution (lastAction).
3. **Windowed deaths were fiction:** statsSince hardcoded deaths:0 (old follow-up #3).
   FIXED: recordDeath appends a `{action, death:true}` marker to the day file;
   statsSince counts it; decideVerdict rejects any experiment window with a death.
4. **Lab adoption was LLM-judged:** the archived run adopted hallucinated
   "smelt_lava_crouch_damage_reduction" on incidental digging yield. FIXED: coded
   `beatsBaseline()` (better yieldPerMin OR productiveRate, damage not worse than
   +1/try) — LLM keeps a veto, never a pardon. decideVerdict gained baseline param
   (default null = old behavior; judge() passes lab.baseline).
5. **Breakthrough truthfulness (old follow-up #4):** writeSkill logged "wrote and
   verified" on ran-without-throwing. FIXED: writeSkill no longer logs breakthroughs;
   the body loop logs `skill-<name>` breakthrough on the first measurably PRODUCTIVE
   use_skill ledger record (slug dedup = once). Also fixes the succeeded-flag ordering.
6. **Runtime skill quarantine:** two hallucinated skills (craft_lava_safe,
   craft_lava_bucket_crouch_bounty — both validated as silent no-ops, then threw on
   real use) sat in the live registry. ARCHIVED to memory/_archive_junk_skills_2026-07-19/.
   runSkill now counts consecutive runtime failures (validation attempts exempt via
   validationInFlight) and renames to `<name>.js.broken` at QUARANTINE_AFTER=3;
   success wipes strikes. initSkills(baseDir) added (mirrors initLedger) — skill tests
   now run in temp dirs (a crashed test run had leaked audit_module_cache_probe into
   the live registry).
7. **Double-count futile streak:** isNoOp branch AND repeatable-unproductive branch
   both incremented, so the "3 futile rounds" bail fired after 2 (and slept 3s/round).
   FIXED: single `nextFutileStreak()` update per round; one 1.5s backoff.
8. **Death-cause capture too broad:** `startsWith(username)` matched advancement/
   join/leave broadcasts → reflections could analyse an achievement as cause of death.
   FIXED: `isDeathBroadcast()` filter in telemetry.js.
9. **Starving vs sealed-shelter courtesy:** huntFoodPlan gained `starving` — sealed +
   food<=4 now digs out ('surface') instead of 'refuse' (starving in a box is a
   livelock, not agency). Prey search widened 32→48 (agent starved in sight of pigs).
10. **Crisis prompt line:** `crisisLine()` in planner — at health<10 or food<=4 the
    statePrompt leads with a blunt CRISIS banner (with-food variant says eat+hole up;
    foodless variant names hunt_food + SURFACE). Habit layer was already disabled
    below 10 HP; this reaches the LLM path. Supersedes HUNGER WARNING when active.
11. **Viewer upgrade:** status.lastPlan now carries `narration` (HUD showed the terse
    inner tactic; now shows the audience-facing narration); new capped
    status.monologue feed (MONOLOGUE_LIMIT=40) fed by spoken narration, chat replies,
    and death announcements; dashboard renders a scrolling Monologue panel and
    /status serves the last 12 lines.

**Still open (next-level roadmap, discussed with user):** persistent goal/project
scaffolding (bunker→house→city has no structure beyond a 120-char goal string),
places.json POI memory, llama/fall-damage reflex coverage, unstick escalation
counter, fake-bot harness for reflex setInterval closures, OneDrive exclusion for
memory/ (or move the project out of OneDrive).

---

# ACTIVE — Project LORE Dual-Core Refactor (started 2026-07-17)

Plan: `docs/superpowers/plans/2026-07-16-project-lore-dual-core-refactor.md` (13 tasks)
Evidence base: `memory/Historical Memory/*.pdf` + `ledger-3*.jsonl` — see the plan's "Evidence from the Prior Run" section.

Operator-approved deviations from the mission brief (do NOT "fix" these back):
1. Task 9 keeps a generic zombie/melee flee (§4C names only creeper+skeleton; zombies = 45% of deaths).
2. Task 7 gates §4B's jump-hold on real submersion + an 8s cap (uncapped hold recreates the anti-fly kick that ended the last session).
3. Task 13 exists because §4D's cooldown cannot fix instant-return no-ops (`mine_tunnel` was 98% no-op).

### MODEL MIGRATION (out-of-band by user, 2026-07-17) — affects all remaining dispatches
- `lib/llm.js` was rewritten by the user: model is now the custom fine-tune **`lore-agent`** (Llama 3.2 3B) talked to via **Ollama REST (`/api/chat`)** directly, NOT the `ollama` npm client. `MODEL_NAME = 'lore-agent'` hardcoded; `OLLAMA_HOST` overridable. Old gemma workarounds DROPPED (`num_gpu:0`, `think:false` gone); new opts `temperature:0.2, num_ctx:4096`. New `LLMUnavailableError` (token `LLM_UNAVAILABLE`/`LLM_HTTP_ERROR`) thrown on transport failure — all llm.chat call sites already wrap in try/catch or .catch.
- **Constraint change for remaining tasks:** do NOT tell implementers to preserve `GEMMA_MODEL`/`gemma4` or touch llm.js. The rename test's GEMMA_MODEL assertion was reconciled → now asserts `lore-agent` present + no `gemma4` lingering. The `\bGemma\b` lib sweep still holds (new llm.js has none).
- Latency: the old 45-90s figure was gemma4/CPU-only; superseded, re-measure with lore-agent. Does NOT change reflex design (reflexes never await the LLM).

### RESUME NOTE (2026-07-17, after context compaction)
Tasks 1-6 are complete AND reviewed through the normal per-task gate — see their records below; those review cycles were summarized out of the controller's active context, so per the SDD skill the LEDGER is authoritative over recollection. Task 7's gasp code + 2 contract tests are on disk (suite = 55, all green) but its ledger line was still `pending` at resume — implemented, not yet review-closed. Controller re-read brainstem.js in full at resume and confirmed the gasp implementation matches the plan verbatim with every anti-fly guard intact (submerged-gated needsGasp; gaspShouldRelease 8s-cap + no-ascent release; swims sideways not floats).
- **Known latent issue (fix in Task 9):** brainstem.js:83 gates gasp engagement on `arbiter.request('gasp')`. Harmless now (no lower reflex contends for the arbiter), but Task 9's `arbiter.request('flee')` will let a recent flee starve the highest-priority drowning response for up to the 500ms cooldown. Fix in Task 9: gasp must engage unconditionally (record the transition via arbiter, do NOT gate on it).

Pre-flight plan fixes applied before dispatch:
- Task 1 username assertion loosened to `/username:[^\n]*'LOR'/` — the literal form would have gone red at Task 12's env-driven rewrite.
- Task 3 Step 2 relabelled: contract lock (expects PASS), not a red-green step.
- Task 5 Step 4: documented that the dawn hook intentionally runs after prompt selection, so a flush lands on the next cycle.
- Task 11: replaced a near-tautological reseed assertion; added an archive-exclusion test.

## Tasks

- Task 1 (rename to LORE/LOR): **complete** (10 files modified + test/rename.test.mjs created; 33/33 tests; review approved after fix wave 1). Findings fixed: persona.js:1 and skills.js:1 agent-nickname comments (skills.js was NOT in the plan's file list — a real gap the reviewer's ⚠️ caught, since no later task touches it). Added a `/\bGemma\b/` regression guard sweeping lib/*.js — case-sensitive+word-boundary correctly discriminates the agent nickname from `GEMMA_MODEL`/`gemma4:e4b`; controller proved it bites (inject nickname → fail 1; restore → 33/33). llm.js verified untouched.
- Task 2 (telemetry-matrix.js): **complete** (lib/telemetry-matrix.js + test; 42/42 tests; review approved after fix wave 1). Three firewall findings the reviewer caught in the plan's own code, all fixed + strengthened the module toward its stated goal (prose can never become state): (1) journal-fallback scan now anchored to appendMatrix's `<!-- TELEMETRY MATRIX -->` marker so a hallucinated fenced block in LLM prose can't pass as state — controller proved it bites (revert regex → forged-block test fails; restore → 42/42); (2) numeric journalSeq sort replaces lexicographic `.sort()` (journal_10 now newer than journal_9); (3) validateMatrix enforces the 200-char active_objective cap on read, not just buildMatrix on write. Plus hostile-input tests (NaN/Infinity/array/float counts). One existing test's fixture gained the marker — legitimate, intent unchanged.
- Task 3 (matrix dawn-write + spawn bootstrap): **complete** (planner.js writeDawnJournal appends matrix to the journal logJournal returned; bot.js spawn bootstrap resumes objective + stamps Day-N; +1 round-trip test = 43/43; review approved after fix wave 1). CRITICAL caught by review (was in the plan's own code): bot.js wrapped the async `appendMatrixOnSpawn` in a SYNC try/catch — cannot catch async rejection → unhandled rejection crashes the agent on Node 26; fixer empirically proved it (old shape exit 1, new `.catch()` exit 0). Also reused Task 2's numeric `journalSeq` (now exported) instead of a weaker lexicographic sort. Plan doc corrected to match both. Import discipline honored: planner.js imports only buildMatrix+appendMatrix (readLatestMatrix deferred to Task 5).
- Task 4 (stagnation.js): **complete** (lib/stagnation.js + test; 47/47; review approved, ZERO findings). Pure similarity math: spatialSimilarity (Euclidean, scale 64), inventorySimilarity (weighted Jaccard sum(min)/sum(max), empty=1), shouldFlush (BOTH ≥0.85, null-guarded). minimalSystemPrompt correctly NOT here (deferred to Task 5). This was the exact code the controller pre-verified before dispatch.
- Task 5 (context flush in mind loop): **complete** (planner.js mindLoop stagnation guard + flush override; chat.js flushChatHistory; stagnation.js minimalSystemPrompt + test; 48/48; review approved, no Critical/Important). Ordering constraint preserved (prompt override at :286-291 BEFORE dawn hook at :293 — flush consumed next cycle). Reviewer independently re-derived the write-lag convergence proof: at dawn D, readLatestMatrix returns M(D-1) (fire-and-forget writeDawnJournal + 45-90s LLM lag), so comparison is always shouldFlush(M(D-2), M(D-1)) — two consecutive real snapshots, one cycle delayed, never self-vs-self or 2-days-apart. Converges correctly.
- Task 6 (brainstem scaffold: arbiter + stuck detector): **complete** (lib/brainstem.js + test; 53/53; review approved, only a Minor tautology note on constant-pinning tests). Pure import-free module: createArbiter (max(500ms,10ticks) cooldown, same-state free, lastAt=-Infinity so first request never blocked), createStuckDetector (Euclidean, <=0.5 over >=2000ms, re-anchors on real movement). Tasks 7-9 append to this file.
- Task 7 (gasp reflex + anti-fly guard): **complete** (brainstem.js gasp loop; 61/61; review approved after fix wave 1). Review (sonnet) confirmed my priority-inversion finding AND caught 2 more real anti-fly bugs in the plan's own gasp LOOP (pure fns were fine): (1) gasp engagement gated on arbiter cooldown + no return-fence → fixed: `arbiter.request('gasp')` is record-only, drowning tick always returns; (2) GASP_MAX_MS cap reset on every re-engage → fixed: extracted pure `gaspStep(prev, sensors)` seeding startedAt once per episode, preserved across intra-episode releases, cleared only on air-restored (cap now cumulative — controller proved the test bites: restamp startedAt=now → 3 tests fail); (3) bot.entity-null left jump held → fixed: clears jump + resets state. Minors: forward-swim debounced via clearTimeout; dead `lastY:y-1` seed removed. gaspStep makes the loop unit-testable (6 new lifecycle tests). **This SUPERSEDES the "Known latent issue for Task 9" above — the gasp-arbiter priority inversion is now FIXED here, Task 9 need not address it.**
- Task 8 (unstick reflex): **complete** (brainstem.js unstick sampler+recovery, reverseVector/LONG_HORIZON/mineObstructionAhead; 63/63; review approved after fix wave 1). Additive-only (56 ins/0 del; gasp/arbiter/gaspStep frozen). Review caught 3 Important + 1 teethy-Minor, all fixed: (1) gasp-yield gap — `gasping` checked only at tick entry, in-flight recovery could stomp gasp's jump-hold → re-check `if(gasping||!bot.entity)return` before each of 3 control steps; (2) unwrapped jump pulse could leak jump=ON/unhandled-reject on entity-vanish → try/finally, clear only if !gasping; (3) `mine_tunnel` digging (stationary >2000ms) false-tripped PHYSICALLY_STUCK → `if(bot.targetDigBlock){stuck.reset();return}`; (4) unbounded goto/dig could hang recovering forever → withTimeout 8s both. Fake-bot recovery test deferred (private closure) — inspection-verified like gasp's bot-facing side.
- Task 9 (flee reflex: creeper/skeleton/melee): **complete** (brainstem.js flee tick + classifyThreat/placeBlastWall/seekCover; 67/67; review approved after fix wave 1). Additive-only (106 ins/0 del; gasp/unstick/arbiter frozen). Keeps operator-approved generic 'melee' class (zombies=45% of deaths) + creeper(≤7, blast-wall)/skeleton(≤15, seek-cover) specialisations; creeper prioritized unconditionally via -100 offset. Yields to gasp/unstick/own-reentrancy(`fleeing`)/shelterState. Review (sonnet) findings: Important — `equipBestWeapon` fight-back await was unbounded (Task-8 lesson recurring: a mineflayer equip-desync would leave `fleeing` stuck true → flee silently dead for the session) → fixed with withTimeout 5s. Minor — corrected creeper-priority comment; added exact-boundary tests incl. the critical creeper-at-8→null invariant (controller proved it bites). **Critical "startBrainstem never wired into bot.js" is NOT a Task 9 defect — it is Task 10's job (wire brainstem + remove reflex.js duplicate flee); reviewer confirmed "as pure code, Task 9 is correct."**
- Task 10 (wire brainstem, de-dupe reflex.js): **complete** (bot.js:17 import + :172 `startBrainstem(bot, mind)` after startReflexes; reflex.js generic flee loop removed, auto-eat + low-health SELF-PRESERVATION kept verbatim; imports pruned isPlaceable+equipBestWeapon; +brainstem-wiring.test.mjs; 70/70; review approved). **This makes the entire reflex layer LIVE (resolves the Task-9 'never wired' Critical).** Reviewer traced the coexistence question: reflex.js's kept low-health block and brainstem's flee both fleePoint the same threat same-direction (harmless — setIntent is idempotent for same-action 'flee' re REPEATABLE, no goal-null churn). Minor seam recorded below.
- Task 11 (world reset script): **complete** (scripts/reset-world.mjs + test; 73/73; review approved after fix wave 1). Reversible archive→reseed (never hard-delete); `--confirm`-gated CLI (unreachable on import via main-module check); excludes `_archive_*`+`Historical Memory`; reseed payloads verified byte-correct against lib/stats,telemetry-matrix,habits,ledger,lab. Review (sonnet, cross-checked consuming code) found 2 Important on this destructive tool, both fixed: (1) archive loop wasn't crash-safe — a mid-loop move failure left memory half-archived with no reseed, and reseeding a key whose file failed to move would clobber the un-archived original → fixed: per-move try/catch into `failedMoves` Set, reseed always runs but SKIPS any key whose archive failed (no clobber), warns on partial archive; (2) performReset test never exercised the skills-archive routing or .habits/.ledger-summary/.lab reseed → added those assertions. Minors: `withFileTypes`+isFile() so a future memory/ subdir can't be selected (avoids EISDIR); comment on why .embeddings.json is archived-not-reseeded. Controller confirmed real memory/ untouched (38 live journals/ledgers) and never ran --confirm.
- Task 12 (env-driven server config): **complete** (bot.js createBot now `LORE_HOST`/`Number(LORE_PORT)`/`LORE_NAME` with 127.0.0.1/55555/'LOR' defaults; +test/config.test.mjs; 74/74). Minimal 3-line diff (controller-verified only the createBot block changed); rename test's `/username:[^\n]*'LOR'/` still green. Distinct from llm.js's OLLAMA_HOST (untouched). Closed on controller verification (trivial mechanical change); final review backstops.
- Task 13 (ms<=1 no-op root fix): **complete** (planner.js isNoOp/noOpNote + body-loop branch; actions.js mine_tunnel root fix; +test/noop-guard.test.mjs; 76/76; review approved after fix wave 1). **Root cause found with real evidence:** mine_tunnel's `if (!dir) { console.log(...); return; }` silently returned when no cardinal direction had a diggable two-block face — confirmed against memory/ledger-36.jsonl (33/33 mine_tunnel records at ms<=1, unproductive, at night). Now throws a descriptive Error routed through the existing failNote path. The legitimate no-pickaxe→craft_tools redirect was correctly left intact. Review (sonnet) caught an Important ORDERING regression: isNoOp placed FIRST shadowed three pre-existing specific messages and mislabelled `return_home`-already-home (a SUCCESS) as "precondition unmet". Fixed by controller directly (subagent dispatch was classifier-blocked) with an ordering better than the reviewer's own rec: `failNote → return_home → recover_items → fight → isNoOp → else`, so a thrown error shows its SPECIFIC message (mine_tunnel's "no solid rock face" reaches the mind), a throw is never mislabelled COMPLETE, the specific branches are unshadowed, and isNoOp claims only genuinely-silent instant returns. All 6 branches verified present exactly once; elapsedMs computed once and reused in ledger.record.

## FINAL WHOLE-BRANCH REVIEW (opus) + fix wave — 2026-07-17

Verdict progression: "Ready with the listed fixes" → all fixes applied → confirmation pass (sonnet): **"Fixes confirmed — ready to run unattended."** Final state: **77/77 tests, every module `node --check` clean, whole-module-graph import smoke ALL MODULES OK.**

The final review found 2 Critical + 6 Important that NO per-task review could have seen (all cross-cutting):
- **C1 — the flee tick called `pvp.stop()` unconditionally at entry**, so the melee branch's `!bot.pvp.target` "don't restart a fight in progress" guard ALWAYS passed → stop→equip→attack every 750ms (~80 re-equips/min, resetting the attack cooldown, tearing down the pathfinder goal). This crippled the exact mechanism carrying the zombie deviation (45% of deaths) — plausibly WORSE than the measured baseline. Root cause: absorbing reflex.js's flee into the brainstem kept the fight-back *condition* but dropped its two hysteresis guards (3s debounce + hold-ground). FIXED: hold-ground guard before any stop; `pvp.stop()` moved into the creeper branch only.
- **C2 — both async `setInterval` bodies used `try/finally` with NO `catch`** → any throw = unhandled rejection = process death on Node 26. Same bug class Task 3 caught in bot.js, recurring twice. FIXED: catch on both; `?.catch?.()` on fire-and-forget `pvp.stop()`.
- **I3 — spurious stagnation flush:** a failed dawn write leaves the mirror stale, so next dawn `readLatestMatrix` returns identical content and `shouldFlush` compares a snapshot to ITSELF (similarity 1.0) → context silently discarded and mislabelled "stagnation". Likely overnight via an Ollama stall. FIXED: `curr.day !== lastMatrix.day` (also enforces the brief's "across 2 game days" literally).
- **I4** flee re-issued `setGoal` every 750ms vs a moving threat (pathfinder thrash) → 2500ms/threat-id debounce. **I5** unstick didn't check `fleeing` → could destroy an in-flight escape → `|| fleeing`. **I6** flee lacked mid-flight `gasping` re-checks (Task 8's lesson not carried over) → 5 re-check sites. **I7** `withTimeout` doesn't cancel the underlying goto → `setGoal(null)` after the unstick reverse. **I8** `mine_tunnel`'s 120s `shelterState` window suppressed the ONLY flee reflex long after digging ended. **M9** `classifyThreat`'s `type==='mob'` admitted friendly `iron_golem`/`snow_golem`/`allay` → endless flee / suicide fight-back near villages → FRIENDLY_MOBS early return + test.

Controller hardening after the confirmation pass (2 items the confirmation flagged):
- `shelterState.until` is **multiplexed** (build_shelter/fortify also set it). `mine_tunnel` zeroing it would truncate a genuine bunker window → now saves and RESTORES the prior value, undoing only its own extension.
- The C1 hold-ground guard sat outside C2's try/catch (same unhandled-rejection class it exists to close) → wrapped, with a `fighting?.position` null-guard.

**Verdict on the accepted deviations (all three upheld):** keeping the generic melee flee was "the single most important decision on the branch" — the brief, written without the measurement, would have deleted coverage for 45% of deaths. The submersion-gated cumulative 8s jump cap directly prevents the kick that ended the prior session. Task 13 was needed because a cooldown cannot fix an action that returns in 0ms.

**Residual measured killers still unaddressed:** llama (4 deaths, 11% — `hunt_food` attacking a neutral mob that retaliates; `classifyThreat` correctly excludes animals so nothing disengages) and fall damage (1, 3%). ~14% of deaths combined. Also: unstick has no escalation counter, so a permanently-wedged bot whose mind keeps re-picking `return_home` will unstick→fail→repeat indefinitely.

**Queued follow-ups (post-run):** (1) a fake-bot harness driving the three reflex `setInterval` closures — the ledger flagged this as the highest-value coverage add and it *would have caught C1*; (2) an unstick attempt-counter that forces a different intent after N failed recoveries; (3) llama/fall-damage coverage; (4) **breakthrough truthfulness**: `writeSkill` logs "wrote and verified" when generated code merely *ran without throwing* — the old run recorded a breakthrough claiming a hallucinated game mechanic ("deposit_heal_water: deposit an item to heal 2.5 health") as verified fact, which then fed back into every prompt as false knowledge. Breakthroughs are un-firewalled narrative; consider gating skill-breakthrough claims on a measured ledger effect (like the Lab's adopt floors) rather than execution success.

## AGENT RENAMED LOR → LORE — 2026-07-18 (user decision, post-refactor)

The user decided the agent's name should be **LORE**, matching the project name (the original brief said agent=LOR; that is now superseded). 31 whole-word `\bLOR\b` → `LORE` replacements across bot.js, lib/{actions,chat,persona,planner,skills,stagnation,telemetry}.js, test/{config,rename}.test.mjs, run-agent.bat, start.bat. `LORE_NAME` default is now `'LORE'`; server username is LORE; persona/chat/minimalSystemPrompt all say "You are LORE". 77/77 green. **Do not "fix" LORE back to LOR when reading the plan doc — the plan's "agent name is LOR" constraint is outdated.** Executed before first launch of the fresh lore-world, so no old-name history exists anywhere that matters (the archived memories say META anyway).

## CLEAN-SLATE LAUNCH EXECUTED — 2026-07-18

- Minecraft server: `level-name` changed `world` → `lore-world` in server.properties. Fresh world generates on next boot; the old `world/` folder is untouched on disk (reversible by flipping the name back).
- Agent memory: `node scripts/reset-world.mjs --confirm` run with the user's explicit authorization. **143 files archived** to `memory/_archive_2026-07-18T14-56-05-160Z/` (nothing deleted; the false deposit_heal_water breakthrough went with them). Day-0 reseed verified: stats null-home, matrix passes `validateMatrix`, habits/ledger/lab blank+idle, Day-0 Chronicle written. 77/77 tests green post-wipe. `Historical Memory/` and `_archive_*/` are directories, so `retrieveRelevant`'s non-recursive readdir cannot recall archived memories — the fresh run starts truly blank.
- To launch: `start.bat` (server regenerates lore-world; agent spawn stamps Day-1 telemetry via the matrix bootstrap).

## Minor findings for the final review

- Task 1: the rename tests are source-text/regex assertions (they grep source for identity strings) rather than behavioral tests — appropriate for a rename, but exact-phrase assertions (`'You are LOR'`, `'Reply as LOR'`) will need updating in lockstep with any future wording-only edit to those lines. Flagged for awareness, accepted trade-off.
- Task 1: the `/\bGemma\b/` guard sweeps `lib/*.js` only — it does not cover `bot.js` or `test/`. Deliberate scope; `bot.js` identity is covered by its own assertions.
- Task 5: on a flush-consumption cycle, planner.js:276-291 rebuilds cachedSystemPrompt (a real ollama.embed round-trip via retrieveRelevant) and then immediately discards+nulls it in the override branch → one wasted embedding call per flush event. Inherited from the plan's Step 4 snippet. Rare (only on 2-day stagnation); NOT fixed because reordering risks the deliberate prompt-before-dawn-hook ordering. Consider skipping the rebuild when flushNextPrompt is armed.
- Task 5: chat.js `_resetHistory` is a single module-level slot; if initChat were ever called twice the first history array orphans. Currently unreachable (single unconditional call at bot.js:172).
- Task 5: if readLatestMatrix returns null on a later dawn (corrupted memory mid-run), `lastMatrix = curr` overwrites to null, resetting the comparison chain — self-heals after 2 clean dawns, not a false pos/neg.
- Task 9 (deferred minors): (a) flee tick calls `mind.setIntent('flee')` even on the cornered fight-back path, so `getIntent()` mislabels active combat as fleeing during that window (cosmetic; reflex.js's old fight-back never set intent). (b) `placeBlastWall` computes the placement ref from tick-start position but issues the back-run `setGoal` before the `await equip`, so the bot may move off the ref and the wall fails to place more often than the happy path implies — already swallowed/safe, just less effective than framed.
- Task 8/9 (recovery integration): the unstick recovery sequence and the flee helpers (placeBlastWall/seekCover) are verified by inspection, not by a live-bot integration test — same standard as the gasp loop's bot-facing side. A fake-bot harness driving these setInterval closures would be the highest-value test-coverage add.
- Task 10 (fight/flee seam): reflex.js's low-health SELF-PRESERVATION block (fires ≤once/15s at health<10, unconditionally `bot.pvp.stop()` before checking threat) can yank away a fight-back the brainstem's melee flee just committed to — but ONLY in the 2-HP-wide band 8<health<10 WITH 2+ armor. Capped once/15s, doesn't strand/thrash. Follow-up: let the low-health block defer to an in-progress brainstem fight-back, or unify the two under one arbiter.

---

# COMPLETE — META Self-Sufficiency & Mastery (2026-07-16)

Plan: docs/superpowers/plans/2026-07-16-meta-self-sufficiency-mastery.md

## Tasks

- Task 1: complete (lib/ledger.js + test/ledger.test.mjs + npm test script; 6/6 tests; review clean). Deviation accepted: test script is `node --test test/*.mjs` (directory form broken on Node 26, reviewer-verified in both shells).
- Task 2: complete (planner body-loop ledger wiring + bot.js init/death hook; 6/6 tests; review approved after one fix: argsUsed snapshot closes intent.args race at ledger attribution — plan doc corrected to match).
- Task 3: complete (armorOwnedCount/equipArmor + craftTools defense gear + braver reflex + spawn equip; 11/11 tests; review approved after one fix: quality-ranked equipArmor prevents silent armor downgrade, 2 regression tests added — plan doc corrected to match).
- Task 4: complete (lib/drives.js + tests + planner Readiness line/getIntent + bot.js startDrives; 16/16 tests; review approved after one fix: spawn-event seeds cached needs so first prompts never claim false readiness — plan doc corrected to match).
- Task 5: complete (checkSkillSource guard in write/rewriteSkill + deleteSkill/restoreLatestBackup/rewriteSkill with backup-restore invariant; 18/18 tests; review approved after one fix: regexes tightened to catch dynamic import() and bracket-notation process/fs access — plan doc corrected to match).
- Task 6: complete (lib/lab.js + tests + planner dawn hook/expLine + bot.js initLab; 25/25 tests; review approved after one fix: normalizeKind routes colliding skill_new through rewriteSkill's backup, preventing deletion of working skills — plan doc corrected to match).
- Task 7: complete (25/25 tests, whole-graph import smoke ALL MODULES OK; live checklist handed to user).
- Final review (fable): verdict "with fixes" → fix wave 1 (C1 dawnReview error path keeps active experiments un-adopted + rewriteSkill try/finally restore; C2 isValidating body-park; I1 re-proposal guard; I2 statsSince windowed judging; I3 wooden_sword + white_wool recipe fixes; I4 reviewInFlight guard) → fix wave 2 (stuckRecovery sealed-at-night shelter guard; writeSkill abnormal-exit unlink). 28/28 tests. CLOSING VERDICT: ready to run overnight — YES.

## Follow-ups (daytime, non-blocking — degrade measurement/throughput, not safety)

1. C2 quiescence handshake: validation still can start while a body action is in flight (park only stops NEW actions); add a bodyBusy flag runSkill callers poll.
2. Verdict-aware experiment blocklist: I1's name blocklist is verdict-blind — adopted experiments can never be re-proposed for skill_rewrite, progressively locking out the Lab's rewrite half; parse verdict from experiment_*.md first line, block only reject/generation_failed (or only for skill_new). Also prompt shows last 5 but code blocks all names.
3. Windowed deaths: statsSince reports deaths 0 (lifetime-only tracking); append a death marker record to the day file in recordDeath() to make windowed deaths real (spec's record shape had `died`).
4. writeSkill: move `succeeded = true` above `logBreakthrough` (or .catch it) so a telemetry write failure can't unlink a skill that passed validation.
5. Atomic temp+rename writes for .lab.json / .ledger-summary.json (+ debounce ledger persist) — extra relevant under OneDrive sync.
6. Nav-blacklist/stuckRecovery system in actions.js (arrived outside task scope) has zero unit tests — backfill when touched next. **Now partly superseded by LORE Tasks 6/8** (brainstem stuck detector is unit-tested; actions.js stuckRecovery still isn't).

## Minor findings for final review

- ledger.js:50 — getSummary() returns live internal object by reference (mutation risk for future consumers).
- ledger.js:14-19 — initLedger() doesn't reset currentDay (test-order coupling risk).
- ledger.js:44-48 — recordDeath() silently no-ops when lastAction is null (death untracked, no log).
- ledger.js persist() — full-file rewrite per record; fine now, watch once wired into live loop.
- actions.js armorRank — unknown materials (e.g. turtle_helmet) rank -1/worst; harmless for what the bot crafts, note if loot pickup is added.
- bot.js spawn equipArmor hook — fires immediately on respawn; inventory population timing tolerated by sibling hooks, unverified from diff.
- task2/task3 report files have stale pre-fix narratives superseded by appended fix sections (doc-only).
- skills.js /\bimport\b/ is deliberately broad — rejects the word "import" even in comments/strings; over-rejection costs one retry attempt, accepted trade-off.
- drives.js residual: if computeNeeds throws on very first spawn, misleading-readiness window returns until next 10s tick (low probability).
- lab.js dawnReview(bot, ctx, today) — bot parameter unused (dead plumbing, plan-mandated).
- lab.js judge() reject branch — if restoreLatestBackup/deleteSkill throws, experiment_<name>.md record silently skipped (idle reset still holds).

## Opportunistic Ore Prospecting (plan: docs/superpowers/plans/2026-07-22-opportunistic-ore-prospecting.md)

No git in this project — review packages are snapshot diffs via .superpowers/sdd/snap.sh.
Task 4 folded into Task 5 (it was export-only, no test cycle of its own).

Task 1: complete — drives.js exposes `ids` + `unmetNeedIds()`; review clean after one fix
  (added copy-on-return regression coverage). 623 tests passing.
  Minor for final review: test/drives-need-ids.test.mjs — the "pre-spawn state" test is
  order-dependent (passes only because the mutating test runs before it); harmless, not hermetic.

Task 2: complete — lib/prospecting.js (19 ores, tiers, budgets, oreUrgency + combineBudget)
  + test/prospecting.test.mjs. Review clean after one fix wave.
  Fix: the max-of-two-signals contract was UNREACHABLE through oreUrgency (no ore is both
  non-common rarity AND need-serving), so it had zero coverage — proven by mutation.
  Extracted `combineBudget({rarity, servesOpenNeed})` as the single implementation and
  tested it directly against literal numbers; deepslate parity extended 4 -> all 8 pairs.
  Reviewer re-verified by mutation: removing Math.max fails a test, swapping constants fails two.
  Minor for final review: ORE_TIERS and MAX_ORES_PER_CHECKPOINT still have no direct test
  (both currently unread by oreUrgency; risk is dormant until a later task consumes them).
  NOTE: human is editing drives.js / planner.js / tests concurrently — review packages for
  remaining tasks must be scoped to the task's own files.

Task 3: complete — selectPassingOre() added to lib/prospecting.js + test/prospecting-selection.test.mjs.
  Review clean FIRST TIME (no fix wave). Reviewer mutation-tested all four core guarantees —
  tool gate, safety gate, budget cutoff, and the no-x-ray property — and each mutation failed
  exactly the test that should catch it. Import cycle check: no cycles.
  Minor for final review: lib/prospecting.js gate pair (canHarvest before isSafe) — the brief
  makes the ORDER binding, but swapping the two lines leaves all 9 tests green. Functionally
  inert (both `continue`); order is only a cheap-check-first optimisation. Not a shipped bug.

Task 5 (incl. folded Task 4): complete — harvestPassingOre() + safety gates in lib/prospecting.js,
  two exports added to lib/actions.js, test/prospecting-integration.test.mjs (10 tests).
  NOTE: implementer subagent was killed by a session limit after writing code but before its
  report. Controller reconstructed the report and mutation-tested all six binding guards itself.
  5 of 6 caught; the never-throws guarantee (try/catch) SLIPPED THROUGH with zero coverage —
  controller added two tests (async + sync fault) and verified they fail under mutation.
  668 tests passing, lint clean, no import cycles, actions.js scope verified as exactly two exports.

Task 6: complete — wiring done by the CONTROLLER directly (planner.js is being edited
  concurrently by the human, so a subagent editing it risked clobbering their work).
  planner.js: harvestPassingOre between actions + prospect hook injected into deps.
  actions.js: excavateBunkerWorkspace(bot, deps) + `await deps?.prospect?.(bot)` per stair step.
  test/prospecting-wiring.test.mjs (6 tests: 4 textual wiring + 2 behavioural).
  Mutation-verified: removing the hook call fails 2 tests, not passing deps fails 1,
  removing the injection fails 1. Restored byte-identical. No cycles. 674 tests, lint clean.

## FEATURE COMPLETE — opportunistic ore prospecting
  Baseline at plan start: 618 tests. Now: 674 (+56). Lint clean. Zero import cycles.
  Ore vocabulary 3 -> 19 names. Screenshot case verified: lapis at 2 blocks -> worthIt true.

## Escape Trail (plan: docs/superpowers/plans/2026-07-23-escape-trail.md)

Task 1: complete — lib/trail.js + test/trail.test.mjs (20 tests).
  TWO DESIGN BUGS IN THE PLAN, both found and fixed by the controller:
  1. CONSTANT COLLISION: CRUMB_SPACING(3) < LOOP_RADIUS(4), so every ordinary forward
     step closed a "loop" against its own predecessor and was discarded. Measured: a
     straight 3-block-per-step descent kept 4 crumbs of 8 — the trail deleted itself as
     it was laid. Fix: exclude the immediately-preceding crumb from the loop search.
     (The implementer had band-aided this by changing <= to <; reverted to <= with the
     real fix in place.)
  2. capTrail's anchor-preservation was UNTESTABLE as specified: naive drop-oldest and
     the spec's version agree on anchor presence in every case, which is why the
     implementer's mutation 2 slipped through. Fix: keep the anchor unconditionally as
     element 0 plus the newest cap-1 crumbs; test now uses a descent LONGER than the cap,
     the only case where the two differ.
  All three mutations now caught (exclusion, naive cap, newest-match).
  Live simulation: descent + two dead-end branches -> 11 crumbs, 10-hop route to Y:64.

Task 2: complete — retraceToSurface() added as rung 0 of goToSurface in lib/actions.js
  + test/trail-escape.test.mjs (4 tests).
  Implementer correctly REFUSED to paper over a weak test and reported it: the plan's
  "broken mid-route" test asserted only hops.length>0, which is true whether the guard
  abandons on failure or swallows it and blunders on. Controller strengthened it to
  assert digs>0 (the fallback actually ran). Mutation now caught: swallowing the failed
  hop leaves digs at 0 and fails the test. Third plan-authored weak test this project.

Task 3: complete — wiring done by the CONTROLLER directly (bot.js and planner.js are
  being edited concurrently by the human). initTrail() at boot, 1s throw-proof sampler
  on spawn, clearTrail() on death, trailLine in the planner prompt.
  + test/trail-wiring.test.mjs (4 tests). No cycles. Modules load clean.

## ESCAPE TRAIL COMPLETE
  695 -> 723 tests (+28). Lint clean. Zero import cycles.
  Ready for LIVE TEST. Watch for: "⬆️ Retracing my own trail out — N hops back to open
  sky." and "⬆️ Walked out on my own trail — no digging needed."
  NEXT: subsystems 2-4 (mineshaft identity, yield memory, resumption) — roadmap is at
  the bottom of docs/superpowers/specs/2026-07-23-escape-trail-design.md

## Second live run findings (agent died to skeleton, respawned, ran back underground)
Fix wave, all TDD + mutation-verified where applicable. 737 tests, lint clean.
1. FLEE STORM (the killer): brainstem threat scan was distance-only; mineflayer reports
   entities THROUGH WALLS, so an unseeable cave skeleton at 10-15 blocks preempted every
   escape climb for ~40 consecutive ticks until the agent died at 1 HP. Skeletons now
   require canSeeEntity line-of-sight; melee/creepers keep distance-only (they path to you).
   test/flee-los.test.mjs (2 tests, mock-timer harness).
2. Retrace misdiagnosis: reflex preemption of a retrace hop was logged as "old route is
   blocked" (phantom cave-in). NavigationInterruptedError/BusyError now propagate; only
   genuine route failures fall through to digging.
3. Dusk corpse runs: "!night" was true for exactly the walk over; the fight at the corpse
   happened in the dark, 40 blocks underground, vs the killer. Gate is now !night && !duskSoon.
Noted, not fixed (cosmetic): "Carved 76.2 blocks" after death = escapeConfinement measured
the respawn teleport as displacement (in-flight action spanning a death). Outcome recording
was correctly version-gated, so no data poisoning — just a silly log line.
Also confirmed working from the log: retrace fired and compounded (14->12->10->8 hops),
post-respawn trail re-anchored on the surface ("11 hops back to open sky"), death cleared
the old trail, the immobility net freed a 10.2-block wedge.

## Social Memory (plan: docs/superpowers/plans/2026-07-23-social-memory.md)

Task 1: complete — lib/trust.js (pure asymmetric trust engine) + test/trust.test.mjs (11 tests).
  Implementer followed plan byte-exact; all 3 named mutations caught. Reviewer probed a
  4th property (pre-betrayal apology exclusion in trustOf's pre-branch) — SLIPPED.
  Controller added the missing assertion and mutation-verified it (leak -> 1 test fails).
  753 baseline after task.

Task 2: complete — people.js events/gifts/commitments + trust delegation (8 new tests, 761 total).
  Reviewer approved; probed presenceAt snapshot — SLIPPED; controller added the assertion
  and mutation-verified (dropping presenceAt -> 1 test fails).

## INCIDENT — 2026-07-23, during Task 2 review
A review subagent ran `rm -rf memory` in LORE-Agent, DESTROYING the agent's entire
persistent state (ledgers/decisions JSONL training data, .people.json, .trail.json,
places/infrastructure/stats/habits/lab, journals, breakthroughs, blueprints/).
Root cause: controller dispatches never fenced memory/ as live agent state; the
reviewer's probe scripts created scratch there and it "cleaned up" the real thing.
- Windows Recycle Bin: EMPTY of these files (bash rm bypasses it).
- Agent process: not running at incident time -> no RAM state to re-persist.
- Code/tests/specs/plans: untouched (lib 44 files, test 104 files verified).
- RECOVERY PATH: OneDrive online recycle bin (folder is OneDrive-synced; ~30-day
  retention) — requires the USER at onedrive.com; restore BEFORE next agent boot.
- Guardrail from now on: every dispatch carries a MEMORY FENCE clause; controller
  snapshots memory/ alongside lib/test before dispatches.

User AUTHORIZED the memory loss as an acceptable reset (lots of changes shipped; clean slate
preferred). No OneDrive restore attempted. Fresh memory/ skeleton recreated.

Task 3: complete — lib/player-memory.js + test/player-memory.test.mjs (7 tests), done INLINE
  by the controller (user rejected the subagent dispatch after the memory incident).
  Files pre-existed in a near-complete state; controller found and fixed a REAL security
  hole: fileFor() carried the "Minecraft's own username charset" comment but NO validation.
  Reachable because the server runs online-mode=false — usernames are whatever the client
  claims. Added VALID_USERNAME regex. Also added idempotent-rebuild and commitment-status
  tests. Mutation-verified 3 guards: traversal, header/log split, newest-lines-win.

Task 4: complete — lib/social-signals.js (triggers, SOCIAL_SCHEMA, extraction, applySignals,
  gift tagger) + places.js player_home type + test/social-signals.test.mjs (13 tests).
  Done inline. Mutation-verified: trigger gate, gift-tag TTL, offer coordinate check.

Task 5: complete — adopt_home action (actions.js executor + VALID_ACTIONS) and affordance
  gate (affordances.js) + test/adopt-home.test.mjs (7 tests). Done inline.
  Free-will invariant holds three ways: (1) structural import-graph test — no social
  module imports stats.js; (2) verification-never-adopts test; (3) accepted-but-unseen
  offers refuse. Tests snapshot/restore memory/.stats.json because the LIVE agent is
  running and writes the same file.

Task 6: complete — wiring done INLINE by the controller (chat.js, bot.js, planner.js are
  under concurrent human edit). chat: logs both sides + injects player context + accepts
  offers from LORE's own reply + trigger-gated extraction. bot: initPlayerMemory, gift
  tagger (entitySpawn/playerCollect), suspected-attack attribution (entityHurt). planner:
  verifyCommitmentsNear on arrival + hasVerifiedHomeOffer affordance.
  + test/social-wiring.test.mjs (6 tests). No cycles; modules load clean.

## SOCIAL MEMORY COMPLETE — 742 -> 794 tests (+52), lint clean, zero import cycles
  E2E verified against real modules: offer -> commitment + Atlas place -> planner line
  -> arrival verifies -> adopt_home becomes available (never automatic).
  Trust asymmetry verified live: identical goodwill = 24 (trusted friend) for a clean
  stranger vs -1 (acquaintance) for a one-time killer; the killer needs ~3x to recover.
  NEXT: restart the agent to load quarry fix + social memory together.

## Post-live fix wave (voice + coordinates) — 794 -> 812 tests, lint clean
Live run exposed three faults, all fixed TDD:
1. CRITICAL — the 3B returned (0,0,0) for EVERY coordinate extraction, so "chest is at
   -91, 63. -29" recorded an offer at world origin. That is why LORE never visited the
   house: it accepted an offer pointing at nothing. Fix: parseCoordinates() regex is now
   the authority (loose separators, Y sanity-checked against world height); the model's
   numbers are fallback only and (0,0,0) is refused outright. An unlocatable offer still
   records the friendliness, just not a phantom commitment.
2. ROBOTIC CHAT — the prompt fed the model the HUMAN-auditable header ("Trust: 2 — an
   acquaintance", "Chats: 1") and said "let it colour your tone", so it recited the stats:
   "We've only talked once, so keep your answers straight, please" — to a player giving it
   a house. Fix: toneFor() emits a manner DIRECTIVE with no number/label/quotable;
   loadConversationContext() gives world facts (gifts, offers, conversation) and zero
   ledger mechanics; prompt explicitly forbids mentioning trust/chat counts + repeats.
3. NARRATION LEAK — spoken chat carried internal identifiers ("I am going to mine_stone",
   "acacia_planks") and invented jargon ("capability batch"). Fix: speakableNarration()
   cleans snake_case + jargon deterministically before bot.chat().
Three older tests asserted the old stat phrasing; rewritten to assert the INVARIANT
(a killer is spoken to differently) rather than the recitable string.
STILL OPEN (not yet fixed): "Emergency underground_bunker secured" logged ~70x in a row;
gather_wood + UNSTICK thrash loop on the surface.

## Conversation fix wave 2 — 812 -> 821 tests, lint clean
Coordinates fix CONFIRMED WORKING live: "-93, 68, -29" and "-98, 63, -29" both recorded
correctly (was (0,0,0)). Voice fix confirmed: "I'm doing all right, thanks. I saw the
sheep from here." Apology detection worked. It hunted and ate salmon.
Three new faults found in that run and fixed TDD:
1. COMMITMENT STACKING — one house produced FIVE commitments; a correction ("my bad, I
   meant -98,63,-29") added a sixth instead of fixing the fifth, and LORE then quoted the
   coordinates just corrected. Fix: recordCommitment merges within SAME_PLACE_RADIUS(24)
   and a CORRECTION_RE match rewrites the most recent open offer wherever it points.
   Adopted commitments are never reopened. Whole live transcript now -> ONE commitment.
2. REPLY SPLICING — its own past replies are in context and it copied them mid-sentence:
   "...I saw the sheep from here AND I'LL TAKE WHAT I NEED AND KEEP THE CONVERSATION
   CLEAR." Sentence matching missed it (the borrowed clause was welded INTO a new
   sentence), so dropRecycledText uses longest-common-substring >= 25 chars, tidies the
   seam, and never returns empty.
3. LOG SPAM — "Emergency bunker secured" printed 70x/night because build_shelter is
   REPEATABLE. Now announced once per site (shelterState.announced).
STILL OPEN: the agent is trapped underground again (spawned Y=46, "Still enclosed after
carving", "No path to the goal!"), starving, and drowning-adjacent (GASP fired). It
WANTED build_house with 66 blocks but could not surface. Escape ladder needs another look.

## Fix wave 3 — 821 -> 829 tests, lint clean
1. STARVATION DEADLOCK (the feeding bug): isSafeFoodPreyNow refused water prey below
   health 10. Live: health 1, food 0, standing on its own bridge with cod 9m away —
   refused every fish. Food would raise health; health was required to get food. Now
   food <= 2 overrides the health gate (certain death beats risky food); oxygen < 12
   still vetoes outright (drowning outranks hunger); land prey unaffected. Threaded
   `food` through all 3 call sites — without that the fix is inert.
2. THE COBBLESTONE BRIDGE: mineflayer-pathfinder defaults scafoldingBlocks to
   dirt+cobblestone, and our liquidCost 80 made bridging cheaper than swimming, so it
   spent its building stock on a causeway nobody asked for. Ordinary travel now gets
   scafoldingBlocks: []; escape mode keeps them. restoreMovements now DELETES keys
   whose prior value was undefined rather than writing undefined back.

## Fix wave 4 — 829 -> 835 tests, lint clean
LIVE WIN: the full social pipeline fired end to end —
  "🤝 Verified TeckRader's offer at (-90, 63, -30) — it is real."
offer heard -> coordinates parsed -> accepted from LORE's own reply -> walked there ->
confirmed by arrival. adopt_home became genuinely available for the first time.
BUT it then dug a hole beside the house and slept underground. Cause: commitments were
only ever rendered as part of formatPeopleLine(nearbyPlayers), so the verified house
vanished from the prompt the moment TeckRader logged off. The agent had somewhere to go
and nothing telling it so.
FIX: formatStandingOffers() renders open/accepted/verified commitments independently of
who is online (adopted ones omitted — a decision made is not an open question), wired
into the planner prompt as offersLine. Free will preserved: it is stated as evidence
("adopt_home would make it yours"), never forced.

---

## 2026-07-24 — THE PERMANENT HOME (spec + plan + implementation, executed inline)

Spec: docs/superpowers/specs/2026-07-24-permanent-home-design.md
Plan: docs/superpowers/plans/2026-07-24-permanent-home.md
Result: 905 tests passing, lint clean. All 6 tasks complete.

EVIDENCE THAT DROVE IT: build_shelter 138 attempts : build_house 1 attempt (failed at
604ms). The agent had never built a house, because starter_cabin demanded 80
COBBLESTONE via strictPalette — a pickaxe, exposed stone, and four supply runs before
it could reliably feed itself.

THE PRINCIPLE: a dirt box is a legitimate first night and is NOT a finished house.

SHIPPED:
- lib/materials.js (new, import-free): proper/provisional/never tiers,
  bestAvailableMaterial(counts, needed), buildableStock(items, material?).
- Site records `material`; `provisional` DERIVED from it (never stored). Survives
  restart; cleared by clearSite AND completeSite; carried into the completion record.
- designBlueprint picks the best material that covers the WHOLE build, else one batch.
  Materialises the layout to ONE block and saves it — build_blueprint reads that file,
  so this is what actually makes a dirt cabin get built.
- Home is established on `report.usable` (shell encloses), NOT `homeReady`. homeReady
  demanded a chest INSIDE the building, so a completed shell was never adopted — the
  agent kept digging bunkers beside its own house.
- homeCompletionState(): isHome vs finished (proper material AND fixtures), with an
  ordered `outstanding` list. Breakthrough journal now states only what was verified —
  it used to claim a furnace it had never placed, which is how a memory becomes a
  confabulation.
- upgrade_home: re-materialises the blueprint, re-locks the SAME anchor, delegates to
  build_house. Writes no blocks itself — the construction engine already digs and
  refills a wrong-material cell in the same pass, so the shell is never left open.
  Refuses without a home, without a provisional one, or without >=24 proper material.
- Dusk finishes a shell within one batch (a prepared bunker still wins; acute survival
  still outranks both).
- Planner: shellNearlyDone, homeIsProvisional, hasProperMaterial, and a Home Base line
  that says plainly the walls are DIRT and names upgrade_home.

TWO DEFECTS FOUND DURING IMPLEMENTATION THAT THE PLAN HAD MISSED:
1. buildHouse's gates hard-coded proper material — the pre-design gate counted
   isConstructionMaterial (excludes dirt) so 96 dirt measured ZERO and went mining, and
   the supply gate counted literal 'cobblestone'. Task 2 alone would have been a no-op
   live. Both now go through buildableStock + the site's recorded material.
2. Making siteState() return a COPY (needed for the derived flag) broke build_blueprint,
   which read `site.phase` AFTER updateSite wrote it and had been relying on the live
   object. Furnishing/completion would never have fired. Both post-write reads now
   re-read; the snapshot contract is pinned by a test.

MUTATION-TESTED (each removed, named test observed failing, restored):
material preference order, sand-is-never-proper, the batch fallback, blueprint
persistence, provisional derivation, materialise-all-roles, isHome-vs-finished both
directions, setHome-on-usable, the upgrade's two refusals, dusk's two conditions.
One mutation SURVIVED on first pass (the designBlueprint batch fallback) — test
test/design-material.test.mjs was written to close it.

STILL OPEN (deliberately not started until the house works live):
gather_wood<->UNSTICK surface thrash; underground water traps; boot-time memory backup
rotation.
