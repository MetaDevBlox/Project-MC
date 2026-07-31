# Opportunistic Ore Prospecting — Design

**Date:** 2026-07-22
**Status:** Approved, not yet implemented
**Component:** `LORE-Agent/lib/prospecting.js` (new), with call sites in `planner.js` and `actions.js`

## Problem

LORE walks past ore it could mine. Observed live: the agent tunnelled directly past
an exposed lapis vein without reacting.

The cause is not pathfinding. **The agent's entire ore vocabulary is three names** —
`iron_ore`, `deepslate_iron_ore`, `coal_ore` — and they appear only inside
`mine_iron`'s block matcher. `diamond_ore` exists solely as an Atlas *place* label
(`places.js`), never as a mining target. Lapis, redstone, gold, copper, emerald,
quartz and ancient debris appear nowhere in the codebase.

Separately, `excavateBunkerWorkspace` digs a *geometric plan* (room columns, stair
cells) and clears whatever block occupies a planned cell. That is why ore is mined
only when the tunnel happens to run through it, never when it sits beside it.

So there are two distinct gaps:

1. **Vocabulary** — most ores are not things the agent knows exist.
2. **Opportunism** — nothing evaluates the surroundings for value while another
   action is in progress.

## Goals

- Mine worthwhile ore encountered incidentally, without abandoning the current goal.
- Never destroy ore the held tool cannot harvest.
- Never trade a safety invariant for a resource.

## Non-goals

- Dedicated prospecting expeditions or branch-mining strategy. Ore collection stays
  opportunistic; deliberate mining remains `mine_iron` / `mine_tunnel`.
- Nether ore logistics. `ancient_debris` and `nether_gold_ore` are in the table for
  completeness but no Nether traversal is being added.
- Ore vein following. One ore per detour; an adjacent second block is simply the next
  candidate at the next checkpoint.

## Architecture

A new isolated module. **Not a brainstem reflex.**

The brainstem exists for hazards — suffocation, drowning, deadlock, threat proximity.
It preempts the body by design. Adding an appetite there would place a fourth
controller in contention for one body, and the failure mode we spent the previous
sessions eliminating was exactly that: multiple owners fighting over navigation.
Prospecting is therefore a helper the body invokes **within its own execution**, so it
can never race the body it belongs to.

```
lib/prospecting.js
  ORES                 name -> { tier, rarity, serves }
  oreUrgency(...)      pure: (ore, needs, distance) -> { worthIt, budget }
  findPassingOre(bot, { needs })      -> nearest candidate within budget, or null
  harvestPassingOre(bot, { needs })   -> { mined, ore, distance } | { mined: 0 }
```

### Call sites (exactly two)

| Site | File | Why |
|---|---|---|
| Between actions | `planner.js` body loop, after the action's displacement is measured | Covers explore, gather_wood, return_home, recover_items — anything that moved |
| After each stair step | `actions.js` `excavateBunkerWorkspace` | `mine_tunnel` is long-running; without this it would not check until the whole tunnel completed |

### Reuse

Built on existing primitives rather than new machinery:

- `reachableBlockCandidates` (perception.js) — exposure-based targeting, so ore sealed
  inside untouched rock is never a candidate. No x-ray.
- `resourceMemory` (resource-memory.js) — a vein passed over is remembered, so it can
  be returned to when the tool tier improves.
- `canHarvestBlock` (actions.js) — tool-tier gate.
- `fluidNeighbour` (actions.js) — aquifer/lava guard.
- `digBlockAndCollect` (actions.js) — the existing safe dig-and-pick-up path.

## The ore table

`ORES` maps every ore (including deepslate and nether variants) to three properties:
minimum harvest tier, rarity class, and which readiness needs it serves.

| Ore (+ deepslate variant) | Min tier | Rarity | Serves |
|---|---|---|---|
| `coal_ore` | wooden | common | fuel |
| `copper_ore` | stone | common | — |
| `iron_ore` | stone | common | armor, shield, tools |
| `lapis_ore` | stone | rare | — |
| `redstone_ore` | iron | rare | — |
| `gold_ore`, `nether_gold_ore` | iron | rare | — |
| `emerald_ore` | iron | very_rare | — |
| `diamond_ore` | iron | very_rare | tools |
| `ancient_debris` | diamond | very_rare | — |
| `nether_quartz_ore` | wooden | common | — |

Tier is declared in the table rather than inferred, but `canHarvestBlock` remains the
authority at mine time — the table decides whether to *consider* an ore, the live
check decides whether to *break* it. If they ever disagree, the live check wins.

## Valuation: Drives set priority, rarity sets a floor

Two independent signals, combined by taking the larger budget.

**Drives set the budget** for ore serving a live need. `drives.js` `computeNeeds()`
already reports unmet standards (armor, shield, food, blocks, weapon, bed, home).
Ore whose `serves` intersects an open need gets a real detour budget.

**Rarity sets a floor** beneath that, independent of need. This is the deliberate
answer to a tension found during design: no current Drives standard is satisfied by
lapis, redstone, gold, emerald or diamond, so a purely need-driven policy would rank
the lapis at zero and reproduce the original bug. "No current need" is not "no future
need", and the agent may never pass this vein again.

```
very_rare (diamond, emerald, ancient_debris)   always,  budget 20
rare      (lapis, redstone, gold)              always,  budget  10
serves an open Drive need                      budget 12
common, no open need                           budget  4   (effectively adjacent only)
```

The budget is a **maximum straight-line distance in blocks**, measured from the
agent's current position to the ore block — the same metric `reachableBlockCandidates`
already sorts by. Deliberately not path distance: computing a real route to every
candidate before deciding whether it is worth considering would be far more expensive
than the detour itself. If the straight-line candidate then proves unroutable, the
existing navigation error handling blacklists it and the next candidate is tried.

An ore beyond its budget is ignored, but still recorded in `resourceMemory`.

> **These numbers are starting guesses.** They are expected to need tuning against
> real runs and are deliberately isolated in one exported constant block so tuning is
> a one-line change, not a code hunt.

## Safety gates

Hard gates, evaluated before any block is broken. Any failure means skip, not retry.

1. **Tool tier** — `canHarvestBlock` must pass. Mining above tier destroys the ore and
   yields nothing; this is the silent-loss case and the most important gate. A skipped
   ore is recorded in `resourceMemory`, not blacklisted, so it can be revisited once
   the tool tier improves.
2. **Fluid** — `fluidNeighbour` must be clear. Four of six recorded deaths were
   drownings caused by breaching aquifers while mining. No ore justifies repeating it.
3. **Cover** — skipped entirely when `isProtectedShelter(bot)` is true, or at night
   while sheltered. The agent must never dig out of deliberate cover to chase copper.
4. **Threat and health** — skipped when `nearestHostile(bot, 10)` returns anything, or
   when `bot.health < 14`. Both thresholds are borrowed from the existing auto-act
   guard in `startDrives`, so prospecting interrupts for danger on exactly the same
   terms the rest of the agent already uses.
5. **Construction** — skipped for cells inside an active construction area or a
   protected home footprint (`isProtectedConstructionCell`), reusing the existing
   check so prospecting cannot eat its own house.
6. **Bounded work** — at most **2 ores per checkpoint**, so a rich cave cannot
   indefinitely derail the action that was actually chosen.

## Data flow

```
body loop finishes an action
  -> measures displacement (already happens, for the ledger)
  -> harvestPassingOre(bot, { needs: computeNeeds(bot) })
       -> reachableBlockCandidates(matching ORES, maxDistance = max budget)
       -> for each, nearest first:
            canHarvestBlock?      no -> remember, skip
            fluidNeighbour?      yes -> skip
            protected cell?      yes -> skip
            distance <= budget?   no -> remember, skip
            -> digBlockAndCollect
       -> stop after 2 successes
  -> continue to next action
```

## Error handling

`harvestPassingOre` never throws into the body loop. It is an opportunistic extra, and
a failed detour must not fail the action that was actually chosen. All navigation
errors are handled the way `digBlockAndCollect` already handles them
(`NavigationImpossibleError` / `NavigationIncompleteError` blacklist that target and
move on). The return value reports what happened for logging and the ledger.

## Testing

**Pure unit tests** (`test/prospecting.test.mjs`):

- Tier gating: wooden pick considers coal, ignores iron/lapis; stone considers
  iron/lapis/copper, ignores gold/redstone/diamond; iron considers everything.
- Rarity floor: diamond is worth a detour with every Drives standard green.
- Drives coupling: iron's budget rises when the armor need is open, falls when green.
- Budget arithmetic: an ore beyond its budget is not selected.
- Table integrity: every entry has a valid tier and rarity; every deepslate variant
  present for its base ore.

**Mock-world tests**, following the pattern in `test/perception-reachable.test.mjs`:

- Ore sealed in untouched rock is never a candidate (no x-ray).
- Ore with a fluid neighbour is skipped.
- The per-checkpoint cap is honoured.

**Integration test — the screenshot case:**

- Stone pickaxe, lapis 2 blocks away, mid-tunnel → detours and mines it.
- No pickaxe, same lapis → walks past untouched, block still present.
- Sheltered at night, lapis adjacent → not mined.

## Risks

| Risk | Mitigation |
|---|---|
| Detour budgets wrong in practice | Isolated constants; tuned from ledger data after a live run |
| Prospecting slows primary goals | 2-ore cap per checkpoint; budgets are maxima |
| Feels like thrashing to a watcher | Only fires between actions or between tunnel steps, never mid-navigation |
| Drives coupling drifts as Drives evolve | `serves` is a data field in one table; adding a standard means editing one row |

## Success criteria

1. The screenshot scenario is fixed: an agent with an adequate pickaxe passing exposed
   lapis mines it.
2. An agent with no pickaxe passing the same lapis leaves it intact.
3. No regression in the 618 existing tests, and lint stays clean.
4. Live run shows ore in `itemDeltas` for actions other than `mine_iron`.
