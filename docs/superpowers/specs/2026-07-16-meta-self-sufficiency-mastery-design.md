# META Self-Sufficiency & Mastery System — Design Spec

**Date:** 2026-07-16
**Status:** Approved by user (design conversation, this date)
**Scope:** `LORE-Agent/` in Project MC

## Context

META is an autonomous Minecraft survival agent: mineflayer bot + gemma4:e4b via Ollama
(CPU-only, ~45–90s per LLM call). Existing architecture: dual-process planner
(`lib/planner.js` — slow "mind" loop + continuous "body" loop), reflexes (`lib/reflex.js`),
habit tree (`lib/habits.js`), episodic memory vault (`lib/memory.js`), self-programmed
skills with validate-by-running (`lib/skills.js`), built-in actions (`lib/actions.js`).

Already landed before this spec (2026-07-16): structured-output planning (`format`
JSON schema through `lib/llm.js`), hardened `parsePlan`, body→mind outcome feedback
(`lastOutcome` prompt line), futile-stop fallback to shelter/work, night guard on
`recover_items`.

**Problem:** the agent can mine and build but dies avoidably (no drive to acquire
weapons/armor before it needs them), and it has no mechanism to measure its own
performance or invent better tactics.

## Goals & success criteria

1. **Gear & Defense:** the agent maintains combat/survival readiness on its own —
   never faces night without weapon, food, and blocks; acquires armor and shield as
   materials allow; fights competently when cornered.
2. **Mastery:** the agent measures the outcomes of its own actions, and once per
   in-game day runs one deliberate experiment — inventing a new skill or improving an
   existing one — adopting only what measurably beats its baseline.

**Success bar (user-chosen): emergent novel strategies** — the agent demonstrably
adopts tactics it was not programmed with, each justified by ledger metrics.
Efficiency metrics exist as the substrate that makes "novel and better" measurable.

**Constraint (user-chosen):** everything runs on the current stack (gemma4:e4b,
CPU-only, serial LLM queue). Design assumes minute-stale decisions; all real-time
behavior is code-level, all LLM work is slow-cadence (once per in-game day).

## Non-goals (v1)

- No dashboard/HUD visualization of ledger data.
- No parallel experiments (exactly one active at a time).
- No rewriting of built-in actions (`actions.js`) — only generated skills in `skills/`.
- No changes to reflex/body pathfinder arbitration (known "goal was changed" thrash).
- No new models, GPU changes, or cloud calls.

## Architecture

Three new modules, each mirroring an existing organ, wired into existing hooks:

| New module | Modeled on | Hook point |
|---|---|---|
| `lib/drives.js` | reflexes (code-only interval) | planner prompt + safe auto-craft via `mind.setIntent` |
| `lib/ledger.js` | body-loop productivity check | body loop in `planner.js` (already computes deltas) |
| `lib/lab.js` | dawn journal ritual | dawn hook in the mind loop |

Data flow (one-way): body outcomes → ledger → lab reads ledger at dawn → lab produces
experiments/skills → drives gate when experiments run. All Lab LLM calls use
structured outputs (JSON schema via `llm.chat({ format })`).

## Component 1: Drives (`lib/drives.js`)

Code-only readiness checker, interval ~10s, no LLM.

**Standards** (ordered, highest priority first). Each standard defines:
`id`, `met(bot)`, `needLine` (prompt text naming the closing action), and
`canCloseNow(bot)` (true when closable by crafting with materials on hand — no travel).

1. `weapon` — any sword held. Close: `craft_tools`.
2. `food` — ≥ 8 total edible items (reuse `EDIBLE` from actions.js). Close: `hunt_food`.
3. `blocks` — ≥ 16 placeable blocks (reuse `isPlaceable`). Close: `gather_wood` / `mine_stone`.
4. `armor` — ≥ 2 armor pieces owned (worn or in inventory). Close: `craft_tools`.
5. `bed` — a bed block within 8 blocks of home (`bot.findBlock` matching `_bed`), or a bed item in inventory. Close: `craft_tools` (wool via `hunt_food`).
6. `shield` — shield owned. Close: `craft_tools`.

**Exports:**
- `startDrives(bot, mind)` — starts the interval; `mind` is the `{ setIntent }` handle
  returned by `startPlanner` (same pattern as `startReflexes`).
- `topNeeds()` — up to 3 unmet-standard `needLine`s, cached from the last tick, for the
  planner prompt.
- `allGreen()` — true when standards 1–3 are met (weapon, food, blocks). The Lab uses
  this as the experiment gate; armor/bed/shield are aspirational, not gating.

**Prompt injection (`planner.js` statePrompt):** a `Readiness:` line —
either `all standards met` or `NEEDS: <top 3 need lines>`.

**Safe auto-act rule (code, in the drives tick):** set `craft_tools` via
`mind.setIntent('craft_tools', {}, null)` only when ALL hold:
- some unmet standard has `canCloseNow(bot)` true;
- no hostile within 16 (`nearestHostile(bot, 16)` null);
- `bot.health >= 14`;
- current intent is `idle` or a `FALLBACK_OK` action (export that set from planner.js);
- ≥ 60s since the last drives auto-act (cooldown).
Never fires during flee/fight/emergency (those are not FALLBACK_OK).

**`craft_tools` extension (`actions.js`):** after the existing iron steps, in order,
as materials allow: shield (1 iron ingot + 6 planks), then iron armor piece-by-piece
(helmet 5, chestplate 8, leggings 7, boots 4 ingots), and leather armor pieces if
leather is held. Add `equipArmor(bot)` helper — equips owned armor to its slots
(`head`/`torso`/`legs`/`feet`) and shield to `off-hand`; call it at the end of
`craftTools` and on spawn. Extend the cornered-fight reflex condition (`reflex.js`)
to fight back when armed AND (≥2 armor pieces worn OR health > 12), keeping the
existing creeper exclusion.

## Component 2: Ledger (`lib/ledger.js`)

Persistent per-action outcome metrics. Pure code, no LLM.

**Record shape** (one JSON line per executed action):
`{ t, action, ms, yield, damage, moved, night, productive, died }`
- `action` is the action name, or `skill:<name>` for `use_skill` executions.
- `yield` = inventory-count delta (can be negative), `damage` = health lost during the
  action (min 0), `night` from `isNight(bot)`.

**Storage:** append to `memory/ledger-<in-game-day>.jsonl`; maintain running aggregate
`memory/.ledger-summary.json`: per action `{ tries, productive, totalMs, totalYield,
totalDamage, deaths }`. Write failures are swallowed (telemetry, not truth).

**Exports:** `initLedger()`, `record(entry)`, `recordDeath()` (attributes the death to
the most recent recorded action; called from the existing `bot.on('death')` handler in
`bot.js`), `getSummary()`, `formatForPrompt(n)` — compact text of the n
worst-performing actions (lowest productive rate / highest damage) for Lab prompts.

**Body-loop wiring (`planner.js`):** capture `healthBefore` alongside the existing
`invBefore`/`posBefore`; after `executeAction`, call `ledger.record(...)` with the
measured deltas. In `executeAction`'s `use_skill` case, expose the skill name so the
ledger entry can be `skill:<name>` (pass it through deps or a return value).

## Component 3: The Lab (`lib/lab.js`)

One experiment per in-game day, driven at the existing dawn hook (where
`writeDawnJournal` fires in the mind loop).

**State** (`memory/.lab.json`):
`{ phase: 'idle'|'active', kind: 'skill_new'|'skill_rewrite', name, hypothesis,
baselineAction, baseline: {productiveRate, yieldPerMin, damagePerTry}, startedDay, trials }`

**`dawnReview(bot, systemPrompt, ctx)` behavior:**
- **phase=idle:** build a compact prompt from `ledger.formatForPrompt(3)`, the current
  skill list, and up to 2 recent tragedy filenames/summaries. Ask the LLM for ONE
  hypothesis, structured output schema:
  `{ hypothesis: string, kind: enum['skill_new','skill_rewrite'], name: string, goal: string, baselineAction: string }`
  — `skill_new` → `writeSkill(name, goal, ctx)`; `skill_rewrite` → `rewriteSkill(name,
  goal, ctx, stats)` (below; only existing generated skills are valid targets — validate,
  else fall back to `skill_new`). On success → phase=active with a baseline snapshot of
  `baselineAction` from the ledger summary. On any failure → stay idle, retry next dawn.
- **phase=active:** if `trials >= 3` or `startedDay + 2 <= today`, compute the
  experiment's ledger stats (`skill:<name>`) vs baseline. Give the LLM the numbers,
  structured verdict `{ verdict: enum['adopt','reject'], reason: string }`; code enforces
  two adopt floors regardless of the LLM's verdict: trials ≥ 1, and the experiment's
  own productive rate > 0 (an experiment that never once worked cannot be adopted). **Adopt:** keep the
  skill, `logBreakthrough('experiment-<name>', ...)` including hypothesis + numbers —
  this is the emergent-novelty artifact. **Reject:** delete the skill (or restore the
  backup for rewrites) and write `memory/experiment_<name>.md` recording why, so it
  isn't re-proposed. Either way → phase=idle.

**Trial counting:** a trial = one ledger record with action `skill:<name>` since
`startedDay` (count from the day files or an incrementing counter updated by ledger).

**Prompt injection (`planner.js`):** only while phase=active AND `drives.allGreen()`
AND (daytime OR `isSealedIn(bot)`), add:
`Experiment in progress: use_skill <name> when conditions feel safe — hypothesis:
<hypothesis> (trial <trials>/3)`. The mind chooses the moment; the gate only controls
whether the option is advertised.

**Failure isolation:** any Lab error (bad JSON, failed skill generation, Ollama down)
logs and returns to idle; it must never throw into the mind loop (call wrapped in
`.catch`, same as the journal).

## Skill-rewrite support (`lib/skills.js`)

- `rewriteSkill(name, improvementGoal, ctx, stats)` — reuses the writeSkill
  validate-by-running loop with these differences: (1) back up the current file to
  `skills/.backups/<name>-<timestamp>.js` first; (2) the prompt includes the current
  code, its ledger stats, and the improvement goal alongside `API_DOCS`; (3) on all
  attempts failing, restore the backup (the working version always survives).
- `checkSkillSource(code)` — static guard applied in BOTH `writeSkill` and
  `rewriteSkill` before writing to disk: reject code matching
  `require(`, `import `, `process.`, `child_process`, or `fs.` — the `ctx` API is the
  only sanctioned surface. Rejection counts as a failed attempt (feeds the debug loop).

## Wiring (`bot.js`)

`initLedger()` at startup; `startDrives(bot, mind)` after `startPlanner` (alongside
`startReflexes`); `ledger.recordDeath()` inside the existing death handler.

## Testing & verification

- **Unit (scriptable, like the existing parsePlan test):** drives standards against a
  mocked bot inventory; ledger aggregation math from synthetic records; lab verdict
  gating (adopt requires trials ≥ 1; auto-conclude conditions) against a synthetic
  ledger; `checkSkillSource` accepts compliant code, rejects each banned token.
- **Live smoke (one session):** observe `Readiness:` lines in prompts/log, one drives
  auto-craft trigger, a dawn hypothesis proposal, a trial via use_skill, and a recorded
  verdict at a later dawn. Verify `skills/.backups/` restore by forcing a rewrite failure.

## Rollout order

1. **Ledger** (standalone value: metrics exist from day one)
2. **Drives** + craft_tools armor/shield extension (stops the dying)
3. **Lab** + rewriteSkill (needs 1 & 2 in place)

Each step is independently shippable and verifiable.
