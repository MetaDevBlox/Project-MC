# Ambitions & Atlas — persistent projects + place memory (2026-07-19)

Approved approach: **A — code-owned state + dawn rituals** (user-approved in session).
Free-will setting: **emergent ladder** (user-approved) — the code never names
bunker/house/city; progression emerges from the agent's own completed-project history.

No git (user's choice) — `.superpowers/sdd/progress.md` is the record of execution.

## Problem

LORE's entire long-term intent is one 120-char string (`status.currentGoal`) the LLM
re-emits each cycle, and its spatial memory is `home` plus its last death site. Nothing
an agent wants or discovers survives in structured form across days, so multi-day
ambitions (bunker → house → city) cannot exist, and discovered villages/ore/lava are
forgotten within one context refresh.

## Design doctrine (inherited from the codebase)

- Code provides structure, persistence, and measurement; the LLM provides content and
  choice. Prose never becomes state (telemetry-firewall rule).
- Claims are verified by code where possible (Lab adopt-floors rule).
- Free will: the agent proposes, completes, and abandons its own projects; the system
  never assigns one.
- Token-lean: both new prompt blocks together ≤ ~120 tokens against num_ctx 4096.

---

## Module 1 — The Ledger of Ambitions (`lib/projects.js`, `memory/.projects.json`)

### State schema

```json
{
  "active": {
    "title": "Build a stone house by the river",     // ≤60 chars
    "why": "somewhere safe to smelt and sleep",       // ≤100 chars
    "milestones": [                                    // 2..6 entries
      { "step": "gather 40 cobblestone",              // ≤70 chars
        "proof": "item:cobblestone:40",               // see proof grammar
        "done": true, "doneDay": 3 }
    ],
    "startedDay": 2,
    "updatedDay": 4
  },
  "completed": [ { "title": "...", "startedDay": 0, "completedDay": 2 } ],  // cap 12, oldest dropped
  "abandoned": [ { "title": "...", "reason": "...", "day": 3 } ]            // cap 8, reason ≤80
}
```

Persistence via `atomicWriteJSON`. `initProjects(baseDir = process.cwd())` mirrors
`initLedger`/`initSkills` so tests run in temp dirs.

### Proof grammar (code-verifiable milestone claims)

`parseProof(s)` → typed check or `null` (null = LLM-judged at dawn):

- `none` (or unparseable) → null
- `item:<name>:<count>` → inventory holds ≥ count of matching items. Matching is
  EXACT (`i.name === name`) unless `name` is a reserved family keyword — `planks`,
  `log`, `wool`, `bed`, `sword`, `pickaxe` — which match `i.name.endsWith('_<family>')`.
  A naked `endsWith` was rejected in review: `"cobblestone".endsWith("stone")` is true,
  so `item:stone:40` would falsely pass on cobblestone — a floor bypass. The proposal
  prompt lists the family keywords explicitly so the model uses them.
- `blocks:<count>` → placeable-block count ≥ count (reuses `isPlaceable`)
- `home` → `getHome()` truthy
- `place:<type>` → the Atlas knows a place of that type (`hasPlaceType`)

`autoMarkProofs(bot, day)` marks proof-met milestones `done` (with `doneDay`); runs at
dawn before the review call.

Formatter naming (used consistently below and in tests): pure core
`formatProject(project, day, liveDone)` renders from plain data; wrapper
`formatProjectPrompt(bot, day)` reads module state, evaluates proofs live for display
(not persisted, so mid-day progress shows without extra writes), and delegates to the
core. The Atlas mirrors this: pure `formatPlaces(places, pos)` + wrapper
`formatPlacesPrompt(pos)`.

### Dawn ritual (`dawnProjectReview(bot, day)`)

Runs from the planner's existing dawn block (fire-and-forget with `.catch`, guarded by
a `reviewInFlight` flag like the Lab). All LLM calls go through the existing serial
queue with constrained-decoding schemas.

1. `autoMarkProofs` — code-verified progress first.
2. **If a project is active** — one LLM call (maxTokens ~200), schema:
   `{ decision: 'continue'|'complete'|'abandon', milestones_now_done: int[], note: string }`
   Evidence in prompt: milestone list with done/proof status, top-12 inventory counts,
   home status, known place types, days on project. Rules stated: mark done only what
   the evidence proves; abandoning requires a reason.
   `applyReview` (pure, exported):
   - `milestones_now_done` indices clamped to existing, not-yet-done, proof-null
     milestones (code-proof milestones are code's to mark).
   - `complete` is honored only if ALL milestones are done after marks — otherwise
     downgraded to `continue` (completion is a claim about the world, not a choice;
     claims meet floors — same doctrine as Lab adoption).
   - `abandon` is always honored (that IS free will) and records the reason.
   - Escape hatch for an unmeetable code-proof (e.g. the model typo'd an item name at
     proposal time): such a milestone can never be marked done by either side, the
     complete-floor holds, and the intended resolution is `abandon` — the review
     evidence shows per-milestone proof status, so the model can see it is stuck.
3. **If no project is active** (fresh boot, just completed, just abandoned) — one LLM
   call (maxTokens ~300), schema:
   `{ title, why, milestones: [ { step, proof } ] }`
   Evidence: completed-project titles ("you have built these — aim a bit bigger than
   last time"), inventory summary, home status, known place types. Proof tags offered
   as an explicit menu (`item:<name>:<n>`, `blocks:<n>`, `home`, `place:<type>`, `none`).
   `clampProject` (pure, exported) sanitizes: length caps, 2–6 milestones, empty steps
   dropped, invalid proofs → `none`; a proposal with <2 usable milestones is discarded
   (retry next dawn).

The emergent ladder lives entirely in the proposal evidence: no tier names, no
suggested targets — only its own history plus "aim a bit bigger."

### Prompt block (every planning cycle, ≤4 lines)

```
--- MY PROJECT: Build a stone house by the river (2/4 done, day 3 on it) ---
NEXT: build walls and a roof (build_house)
THEN: craft a bed and sleep in it
```

Empty string when no active project (dawn will create one; no nagging).

---

## Module 2 — The Atlas (`lib/places.js`, `memory/.places.json`)

### State

```json
{ "nextId": 8,
  "places": [ { "id": "p7", "type": "village", "x": 120, "y": 64, "z": -340, "day": 2 } ] }
```

Ids are PERSISTENT, assigned once at record time from a monotonic counter (`p7` names
that village forever). Review finding incorporated: per-prompt positional indices
would rebind as the nearest-5 ordering changes with movement — the model would read
`[p1]`, the list would reorder before the body acts, and it would walk to the wrong
place. Stable ids make the tag→coordinate mapping deterministic across any delay.

### Discovery — pure code, zero LLM

`startPlacesScanner(bot, { intervalMs = 20000 })`: every tick runs ONE probe from a
round-robin over `SCAN_SPECS` (full cycle ~100s; keeps `findBlock(s)` cost negligible).
Every probe wrapped in try/catch (world probes throw mid-respawn — reflex lesson).
Review findings incorporated: every probe carries an explicit small result-count cap
(`count` ≤ 8), and a transit guard skips the tick when the bot is airborne or moving
faster than 0.25 blocks/tick horizontally (walking ≈0.215 still scans, so discovery
works during normal travel; sprint-speed transit and falls — where chunk churn makes
probes expensive — do not probe). Guard exported pure as `shouldScan({ onGround, vx, vz })`.

| type        | detect                                            | maxDist | dedupe radius | cap |
|-------------|---------------------------------------------------|---------|---------------|-----|
| village     | `bell` block                                      | 40      | 120           | 8   |
| spawner     | `spawner` / `mob_spawner` block                   | 32      | 32            | 8   |
| lava        | `lava` block                                      | 24      | 64            | 10  |
| iron_vein   | ≥3 of `iron_ore`/`deepslate_iron_ore` in 24 (centroid) | 24 | 48            | 12  |
| diamond     | any `diamond_ore`/`deepslate_diamond_ore` in 16   | 16      | 24            | 8   |

`recordPlace(type, pos, day)` rejects a new place within the type's dedupe radius of
an existing same-type place; at cap, the oldest of that type is evicted. Persisted via
`atomicWriteJSON` only on change.

### Prompt block (every planning cycle, ≤6 lines)

```
--- PLACES I KNOW (go with explore {"place":"<tag>"}) ---
[p7] village 210m NE (X:120 Z:-340)
[p2] lava 40m S (X:-80 Z:-60) — hazard
[p4] iron vein 90m E (X:10 Y:40 Z:-100)
```

Nearest 5 across all types, distance live-computed, 8-way compass (`compass8`:
Minecraft -Z = N, +X = E). `spawner`/`lava` lines carry “— hazard”.

### Making places actionable

- Primary path (review finding incorporated): `explore {"place":"p7"}` — the model
  emits the short tag it just read, never coordinates. 3B models transpose digits and
  drop minus signs when replicating numbers across context steps; the tag shifts the
  entire parsing burden to code. `resolvePlace(tag)` maps id → true coordinates
  deterministically; an unknown tag falls through to random wander.
- Fallback path: raw args `{x, z}` still accepted — `exploreTarget(args, pos)` (pure)
  returns null when args are absent/invalid/within 8 blocks (random wander), and
  clamps targets to 256 blocks per leg along the bearing (`explore` is REPEATABLE so
  long journeys proceed leg by leg).
  AVAILABLE ACTIONS line documents it: `explore (args {"place":"p7"} to travel to a
  known place, or {"x":..,"z":..})`.
- Project proofs may reference `place:<type>` — "find a village" becomes code-verifiable.

---

## Integration

- **planner.js** — statePrompt gains both blocks after the Personal Goal line; dawn
  block gains `dawnProjectReview(bot, dayNumber).catch(...)`; memory recall drops
  `k: 3 → 2` (six full memories beat nine truncated ones; frees ~650 tokens, the two
  new blocks cost ~120 — net headroom improves against the 4096 window).
- **bot.js** — `initProjects()`, `initPlaces()` at boot; `bot.once('spawn', () =>
  startPlacesScanner(bot))`.
- **scripts/reset-world.mjs** — `ARCHIVE_EXACT` += `.projects.json`, `.places.json`;
  reseeds `{ active: null, completed: [], abandoned: [] }` and `{ places: [] }`.
- **dashboard.js** — `/status` adds `project: { title, next, done, total } | null` and
  `placesCount`; HUD renders a project line (🏗️ title — next … (d/t)) and a places
  count line under the goal.
- **Failure handling** — dawn LLM failure: caught, retried next dawn; unparseable
  review: project unchanged; unparseable/unusable proposal: none created, retry next
  dawn; scanner throws: swallowed per-tick. Nothing new can crash the agent or block
  the body.

## Non-goals (v1)

No LLM place naming; no animal-herd tracking; no mid-day project edits (dawn-only);
no multi-project queue; no pathfinder integration beyond the explore target; no
project content in the telemetry matrix (the matrix stays pure physical state).

## Testing (TDD on the existing 271-test suite)

- `projects.test.mjs` — parseProof/proof evaluation (fake bot), clampProject,
  applyReview (index clamping, complete-floor downgrade, abandon-with-reason,
  completed/abandoned caps), formatProject rendering, temp-dir persistence round-trip.
- `places.test.mjs` — recordPlace dedupe + cap eviction, compass8, formatPlaces
  (empty → '', nearest-first, cap 5, hazard notes), hasPlaceType/nearestPlace,
  temp-dir persistence round-trip.
- `explore-target.test.mjs` — exploreTarget null/passthrough/clamp cases + wiring.
- Wiring tests — planner includes both format calls + dawn hook; bot.js init/scanner;
  reset-world test extended for the two new reseeds.
