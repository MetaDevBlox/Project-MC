# Project LORE — Live Test 1 Audit

Date: 2026-07-20  
Benchmark: Minecraft 1.20.1, Normal difficulty  
Evidence: operator observations, 1,045-line console capture, persisted build site, stats, ledger, and trial evaluator

## Executive result

The trial did not pass the first-night gate. LORE demonstrated a real survival progression—wood gathering, crafting a table, wooden pickaxe and sword, selecting a persistent cabin site, and returning to that site after disruption—but the controller repeatedly interrupted its own supply work and had no deterministic route to recover recent drops. The cabin ended at 45/71 verified blocks and the run recorded four deaths.

The dominant failures were controller and motor-competence failures, not evidence that the SLM needed to “learn harder.” These primitives must be reliable before higher-level emergent behavior can be evaluated fairly.

## Measured evidence

| Signal | Result | Interpretation |
|---|---:|---|
| `build_house` survival directives | 200 | The survival spine monopolized deliberation while HOME was incomplete. |
| Body switches to `build_house` | 56 | Construction was repeatedly reasserted. |
| Actions superseded mid-run | 65 | The controller cancelled substantial amounts of its own work. |
| Body switches to `mine_stone` | 2 | Supply intent was rarely allowed to become the stable top-level task. |
| Cabin progress reports | 13 | Progress reached 45/71, then produced three consecutive zero-block passes. |
| Flee reflex messages | 142 | Night became a prolonged reactive loop rather than a planned survival phase. |
| Body switches to `flee` | 33 | Threats repeatedly displaced the construction objective. |
| Fight-back messages | 8 | Sword use occurred only after being cornered, not as controlled proactive combat. |
| `recover_items` occurrences | 0 | The existing corpse-run action was never selected. |
| Deaths | 4 | Zombie villager, skeleton, creeper, skeleton. |
| Gasp events | 8 | Water/egress continued to disrupt work and increase risk. |

Persisted state at the end of the capture:

- Construction site: `starter_cabin`, anchor X:110 Y:68 Z:-58
- Verified construction: 45/71 blocks
- HOME: not verified
- Death count: 4
- Last death: X:112 Y:70 Z:-48, reported as skeleton
- First-night evaluator: Normal difficulty passed; survival, verified HOME, and food reserve failed; basic tool evidence passed

## Root causes and repairs

### 1. Construction/supply oscillation

Root cause: any saved construction site caused the survival spine to choose `build_house`, even with zero blocks. `build_house` delegated to `mine_stone`, but the next mind cycle reasserted construction and often superseded the mining run. The eight-block threshold also encouraged tiny commutes.

Repair:

- Construction now gathers 24-block batches, or the exact smaller final remainder.
- The blueprint executor can place up to the same 24-block batch per pass.
- While gathering, loose drops created by the mining action cannot redirect it into a separate loot action.

### 2. Night had no phase transition

Root cause: unfinished construction continued into darkness until the reflex layer detected a nearby mob. From then on, LORE reacted tactically but had no strategic night posture.

Repair:

- Nightfall can forcibly interrupt a committed unfinished build.
- Without a verified home, exposed LORE builds an emergency shelter.
- Once sealed, it performs enclosed tunnel work if equipped or holds safely until dawn.
- An empty-handed spawn can dig a shallow hide and reuse the excavated block as its cap instead of walking into the night to find a tree.

### 3. Death recovery existed but was unreachable

Root cause: `recover_items` existed in the action vocabulary, but the HOME survival spine always outranked it. The log contains no recovery selection.

Repair:

- A recent, item-bearing death becomes a daylight recovery priority.
- Night recovery remains blocked to prevent repeat-death loops.
- A contested death site is abandoned after bounded attempts instead of looping forever.
- The persisted numeric death count is independent of prose memory files.

### 4. Blast and world drops were ignored

Root cause: pickup was embedded in a few specific actions. There was no general safe sweep for dropped-item entities after an explosion or incidental event.

Repair:

- Added a typed `collect_items` action that walks over scattered visible stacks.
- The survival layer selects it when drops are within 12 blocks and the local area is clear.
- Pickup success requires actual inventory gain; merely walking toward an item is not rewarded.

### 5. Sword policy waited until LORE was cornered

Root cause: melee combat was allowed only within 3.5 blocks under a narrow health condition, after the flee reflex had already taken control.

Repair:

- Armed, healthy, isolated encounters with ordinary early-game melee mobs can become deliberate `fight` intents.
- Wounded, unarmed, outnumbered, ranged, explosive, and higher-risk encounters still flee.
- Cornered fight-back remains as a last resort.

### 6. Surface egress used wasteful 1x1 towers

Root cause: Mineflayer pathfinding allowed `GoalY` to jump-place scaffold blocks directly beneath the agent.

Repair:

- `allow1by1towers` is disabled in the shared movement profile.
- Surface navigation must find or dig a walkable ascending route rather than consume cabin material as a vertical pillar.

### 7. HUD duplicated and accumulated information

Repair:

- The web monologue now receives only the most recent thought; a new thought replaces the prior one.
- The redundant textual inventory list and payload were removed.
- The visual slot inventory remains available.

### 8. Death reflections polluted memory

Root cause: all four constrained SLM post-mortems still invented unsupported tactics. Examples included treating a sapling as better defense than a sword and treating a stick as protection. These files were eligible for semantic recall as behavioral doctrine.

Repair:

- Model-authored tactical death reflections were removed.
- Death memories are now deterministic incident records containing only server and telemetry observations.
- The four polluted reflection files were deleted and the embedding cache was cleared.
- The real four-death count remains in structured stats and the typed outcome ledger remains intact.

## Next live-test acceptance criteria

The next fresh trial should not be judged by whether the console “looks busy.” It passes when grounded evidence shows:

1. Day 1 is reached with zero deaths on Normal or Hard.
2. A physically verified HOME exists.
3. At least one basic tool exists and hunger is at least 14 with three edible items held.
4. Construction supply trips use meaningful batches rather than a few blocks per commute.
5. Nightfall produces shelter/return-home behavior before a prolonged mob chase.
6. A recent death produces a daylight corpse run, or a clear bounded safety refusal.
7. Safe nearby drops are collected.
8. Armed one-on-one zombies/spiders are fought; unsafe combat situations are still escaped.
9. Surface egress does not build a jump tower under the agent.
10. The HUD shows one replacing thought and only the visual inventory representation.

Unit and wiring tests establish that the new policies are connected. Only another live run can validate pathfinding geometry, timing, and real server interactions.

## Dependency audit note

`npm audit --omit=dev` reports eight moderate transitive findings for the `uuid` buffer-bounds advisory through Mineflayer's authentication chain (`minecraft-protocol` → `prismarine-auth` / `yggdrasil`). NPM reports no fix available. This is not the cause of the live behavior failures, and an automatic dependency rewrite was not applied because the Minecraft 1.20.1 viewer/protocol compatibility is deliberate. The tree also contains a nested Mineflayer 2.41.0 under `mineflayer-pvp`'s utility dependency; this should be revisited during a dedicated dependency-upgrade phase, not mixed into the survival-controller trial.
