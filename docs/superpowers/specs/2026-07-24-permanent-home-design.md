# The Permanent Home — Design

**Date:** 2026-07-24
**Status:** Approved pending review
**Component:** `LORE-Agent/lib/architecture.js`, `drives.js`, `actions.js`, `affordances.js`
**Focus:** This is the ONE feature. Nothing else starts until the agent reliably builds,
finishes, and lives in a permanent home.

## The evidence

Across every run on disk:

```
build_shelter : 138 attempts
build_house   :   1 attempt  -> failed after 604ms (GASP interrupted it)
```

The agent has never built a house. Not "built one badly" — never attempted one twice.

## Why

**1. The material, not the size.** `starter_cabin` demands 80 **cobblestone**
(`strictPalette`). That requires: craft a pickaxe → find exposed stone → mine 80
blocks → carry them home without dying. The agent has been asked to build a stone
house before it can reliably feed itself. Dirt is hand-diggable, needs no tool, and is
directly underfoot.

**2. The window is too narrow for four supply runs.** 80 cells at a 24-block batch is
four trips. The spine forces `build_shelter` from tick 9000 (dusk) through the whole
night, so `build_house` can only fire in roughly the first 37% of a day, and only when
it is also fed, surfaced, and carrying 24 blocks. It has never had four such windows in
a row.

**3. Everything upstream was broken until today.** `mine_stone` could not extract
cobblestone from grassland (quarry bug), the agent kept trapping itself underground,
and it starved beside edible fish. Those are fixed; they were the precondition for any
of this.

**4. A nearly-finished house loses to a hole in the ground.** At dusk the spine forces
`build_shelter` regardless of how close the shell is to enclosing.

## The principle

A dirt box is a legitimate first night. It is **not** a finished house.

So the agent may build from whatever it has — and the house is tracked as
**provisional** until it is made of proper material and furnished. Upgrading is not
optional polish; it is finishing the job. That gives the agent shelter tonight and a
standing, honest reason to come back and complete it.

## Material tiers

| Tier | Blocks | Meaning |
|---|---|---|
| **proper** | cobblestone, stone, andesite/granite/diorite, planks, logs, sandstone, mud bricks | A finished house may be made of these |
| **provisional** | dirt, coarse dirt, grass block | Gets a roof up tonight; the house is not done |
| **never** | sand, gravel (gravity), any fluid-adjacent | Excluded as today |

`isConstructionMaterial` keeps its current meaning (proper material only). A new
`isProvisionalMaterial` names the dirt tier. Nothing that is currently counted as
permanent-home stock changes.

## Design

### 1. The blueprint chooses its material when the site is designed

`designBlueprint` picks the **best material the agent actually has enough of**, in
order: cobblestone → planks/logs → dirt. The choice is written into the site record, so
every cell of that structure uses one material and `verifyStructure` keeps enforcing it
strictly.

This is what prevents the "patchwork shell" the earlier trial produced. Patchwork came
from *mixing* materials, not from dirt — a blueprint that declares dirt and is verified
against dirt is a clean dirt house.

Dirt is the floor, not the default: with 80 cobblestone in the pack it builds in stone
immediately, exactly as a person would.

### 2. Provisional houses are real homes, and honestly labelled

When the shell encloses, `setHome` fires **regardless of material**. It is a home: it
has walls, a roof, a door, and the agent sleeps there.

The site records `material` and a derived `provisional` flag. The prompt states it
plainly:

```
Home Base: established at X:-118 Y:64 Z:-183 (a DIRT shell — a home in progress,
not finished. upgrade_home replaces it with cobblestone, wall by wall.)
```

### 3. Completion has three conditions, all visible

A house is **finished** when all three hold:

1. the shell is structurally complete (`verifyStructure.structureComplete`)
2. it is built of **proper** material (not provisional)
3. its fixtures are placed: bed, crafting table, furnace, door

Anything less is `home in progress`, and the agent is told which condition is
outstanding. This replaces the current binary and is what makes "upgrade" a real goal
rather than an aesthetic preference.

### 4. `upgrade_home` — a new action

Replaces provisional cells with proper material, one batch at a time, resumable across
days and restarts (the site already persists).

- **Precondition:** a home exists, it is provisional, and the agent holds proper
  material.
- **Method:** for each provisional cell, break it and place the proper block. Walls
  and roof before floor, so the shell is never opened to the sky mid-upgrade.
- **Never leaves a hole:** one cell at a time, replaced immediately; if interrupted,
  the shell is still closed.
- **Affordance:** `upgrade_home — needs a provisional home and proper building material`.

Upgrading is the agent's choice, like every action above the survival floor. The spine
surfaces it as a readiness gap ("your home is still dirt"), never forces it.

### 5. Dusk finishes a nearly-complete shell

If the remaining cells are within one batch **and** the agent holds the blocks, dusk
lets the build finish — an enclosed house *is* shelter. Otherwise night cover wins
outright as it does today.

This is the direct fix for the observed behaviour of stopping short and digging a hole
beside a nearly-finished building.

### 6. Fixtures complete the home

Already modelled by `homeFixtureTargets` and never reached in practice. With the shell
now achievable, the furnishing phase gets its first real exercise: crafting table,
furnace, chest, bed, and a door via the existing `secure_home`.

The bed matters most — it is what makes the house *do* something (skip the night,
set spawn) and closes the loop the user asked for: **build it, sleep in it, upgrade
it, use it again.**

## What is deliberately NOT in this spec

- **Expansion / second rooms.** Comes after a finished house exists.
- **Aesthetic choices.** No windows, no decoration.
- **Multiple houses.** One home, upgraded over time.
- **Any other subsystem.** Nothing else starts until this works live.

## Testing

Pure and mock-world, with mutation checks on every guard:

- Material selection picks the best available tier; falls back to dirt; never mixes.
- A dirt house sets `home` and reports `provisional: true`.
- A cobblestone house of the same shape reports `provisional: false`.
- Completion requires all three conditions — each one withheld in turn must keep the
  house unfinished.
- `upgrade_home` replaces provisional cells with proper ones, never opens the shell,
  and resumes correctly from a partial upgrade.
- `upgrade_home` refuses without a home, without provisional cells, or without
  material.
- Dusk finishes a shell within one batch; dusk still shelters when the shell is far
  from done.
- **Integration:** an agent with 80 dirt and no pickaxe ends the sequence with a home
  set and `provisional: true` — the day-one outcome this whole spec exists for.

## Success criteria

1. Live: the agent builds and enters a permanent home on its first day, of dirt if
   that is what it has.
2. Live: it sleeps in the bed rather than digging a bunker beside the house.
3. Live: on a later day, holding cobblestone, it chooses `upgrade_home` and the walls
   become stone without the shell ever opening.
4. `build_shelter : build_house` stops being 138:1.
5. No regression; lint clean.
