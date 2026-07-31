# Escape Trail (Breadcrumbs) — Design

**Date:** 2026-07-23
**Status:** Approved, not yet implemented
**Component:** `LORE-Agent/lib/trail.js` (new), with call sites in `bot.js`, `actions.js`, `planner.js`
**Part of:** Spatial Memory, subsystem 1 of 4 (see *Roadmap* at the end)

## Problem

The agent mined for hours, ended up at Y≈37, broke its only pickaxe, and could not get
out. It held 375 cobblestone and attempted `gather_wood`, `explore` and `hunt_food`
repeatedly — each died at the surface-recovery gate. Health reached 1/20 and food 0/20.

The route out **existed and was walkable**: a staircase it had dug itself, plainly
visible in a screenshot. The agent had no idea it was there.

Its spatial memory records *points* (`places.js`: village, lava, iron_vein…) and
*objects* (`infrastructure.js`: crafting_table, furnace, chest, bed). Neither records a
**sequence**, and a path out is inherently ordered. Every trip underground starts from
amnesia about how it got there.

A human does not re-dig their way to the surface. They walk back up the stairs they
made. That is the capability being added.

## Goals

- The agent can walk back out the way it came, without mining.
- Escape by digging becomes the last resort it should always have been.
- The route home is visible to the model, not just to the safety net.

## Non-goals

- Mineshaft identity, branch structure, yield memory, resumption — subsystems 2–4.
- Pathfinding improvements. This adds waypoints; `mineflayer-pathfinder` still walks.
- Any change to `places.js` or `infrastructure.js`. They already do their jobs.

## Core invariant

**Anywhere the body has stood is walkable, because it was standing there.**

This is what makes the design cheap and reliable. A trail of past positions needs no
block scanning, no traversability model, and no guessing — it is walkable by
construction. The only way a crumb becomes unreachable is if the world changed (a
cave-in, a lava flow, a placed block), which is exactly when the fallback rungs apply.

## Architecture

One new module. Not merged into `places.js`: that stores unordered tagged points with
per-type dedupe and caps; this stores a single ordered walkable sequence with loop
pruning. Different shape, different lifetime, different queries.

```
lib/trail.js
  CRUMB_SPACING, LOOP_RADIUS, TRAIL_CAP    tuning constants, gathered
  recordCrumb(bot)                          passive sampler; returns the crumb or null
  pruneLoop(trail, crumb, radius)           PURE — the shortcut rule
  trailCrumbs()                             the trail, oldest first
  routeToSurface(position)                  ordered crumbs from here to open sky, or null
  formatTrailPrompt(position)               the model-facing line, or ''
  clearTrail()                              on death/respawn
  initTrail(baseDir) / persistTrail()       survive restarts
```

### Recording

A 1s timer samples `bot.entity.position`. A crumb is recorded only when the body has
moved at least `CRUMB_SPACING` (3 blocks) from the last one.

Each crumb is:

```js
{ x, y, z, at, surface }   // surface = isDrySurfacePosition(bot) at record time
```

The `surface` flag is what makes "toward the surface" a precise query rather than an
assumption about which end of the array is up. The agent can be restarted underground,
so "index 0 is the surface" is not safe.

No hooks in any action. Whatever the agent does — dig a staircase, wander into a cave,
walk home from a hunt — the trail records it.

### Loop pruning

When a new crumb lands within `LOOP_RADIUS` (4 blocks) of an existing crumb at index
`i`, every crumb after `i` is discarded.

```
walked:  A → B → C → D → E → F → C′        (C′ is back beside C)
kept:    A → B → C                          the D-E-F round trip is dropped
```

The body is standing where C was, so the route home is A→B→C and the discarded stretch
is provably not on it. This is what keeps the trail short across hours of mining, and
it is what collapses the "mess of tunnels" in the live screenshot down to the few
crumbs that made real downward progress.

`pruneLoop` is pure and takes the radius as an argument, so the rule is testable
without a bot or a timer.

`TRAIL_CAP` (512) is a backstop only. Pruning is the real bound; the cap exists so a
pathological world (a very long straight tunnel with no loops) cannot grow memory
without limit. On overflow the OLDEST crumbs are dropped — with one exception below.

### Surface anchors are never dropped

Dropping the oldest crumbs is exactly wrong for the crumbs nearest the surface, which
are the ones that matter most. The cap therefore preserves the most recent crumb
flagged `surface` and everything after it, trimming only from the crumbs before it. If
that slice alone exceeds the cap, the trail is trimmed from the oldest end regardless
— an over-long trail is still better than none.

### Retracing

`routeToSurface(position)`:

1. Find the nearest crumb to `position`; call its index `n`.
2. Scan from `n` **downward toward index 0** and stop at the first crumb flagged
   `surface`. Because the trail is ordered oldest→newest and a descent starts at the
   surface, that crumb is the entrance of the descent the body is currently inside —
   not some older surface visit from a previous trip.
3. Return `trail[surfaceIndex .. n]` **reversed**, so the caller walks nearest-to-body
   first and open sky last.
4. Return `null` if any of: the trail is empty; no `surface` crumb exists at or before
   `n`; or the nearest crumb is further than `LOOP_RADIUS * 2` (8 blocks) from
   `position`, which means the body is not actually standing on its own trail.

`goToSurface` in `actions.js` gains this as **rung 0**:

```
0. walk the recorded trail back      <- NEW, tried first
1. dig a walkable staircase
2. carve straight up (GoalY)         <- now genuinely last resort
```

Each hop is `bodyNavigate(bot, new goals.GoalNear(crumb.x, crumb.y, crumb.z, 1), …)`.
Any hop that fails abandons retracing and falls through to rung 1. **The trail is a
fast path, never a required one** — a stale trail must never be able to trap the agent
in a second way.

### What the model sees

Injected into the planner prompt beside the existing site/infrastructure lines:

```
You know the way out: a recorded route back to open sky, 7 crumbs from
here, surfacing at Y:64.
```

The count is the length of the slice from `routeToSurface`; the Y is that slice's
final (surface) crumb.

Empty string when there is no usable route, or when the agent is already on the
surface. Silence is the default; the line appears only when it changes what a good
decision looks like.

## Lifecycle

**Death.** `bot.on('death')` clears the trail. Respawn teleports the body somewhere
unconnected, and retracing a stale trail would walk toward a place it cannot reach.

**Restart.** The trail persists to `memory/.trail.json`, following the existing pattern
(`.places.json`, `.infrastructure.json`). The supervisor auto-restarts the agent; a
restart while underground with an in-memory-only trail would recreate the exact trap
this spec exists to fix. Pruned trails are small (tens of crumbs), so the cost is
negligible.

Writes are debounced (5s) rather than per-crumb, so a 1s sampler cannot thrash the
disk. This matters under OneDrive sync.

**No entity.** No `bot.entity` means no crumb — never record while dead or mid-teleport.

## Error handling

`recordCrumb` and the retrace path never throw into their callers. Recording runs on a
timer that must not be able to kill the process (the codebase has a history of
`async setInterval` bodies escaping as unhandled rejections). Retracing failures are
ordinary control flow: they return `null` or a rejected navigation, and `goToSurface`
proceeds to the next rung.

## Testing

**Pure unit tests** (`test/trail.test.mjs`):
- `pruneLoop` on a walked sequence returns the shortcut, and preserves the trail when
  no loop exists.
- Spacing: a crumb closer than `CRUMB_SPACING` to the last is not recorded.
- `routeToSurface` returns an ordered slice ending at a surface crumb.
- `routeToSurface` returns `null` with no trail, no surface crumb, or a body far off
  its own trail.
- The cap preserves the newest surface anchor and the crumbs after it.
- `formatTrailPrompt` is empty for no route and states crumb count and surface Y
  otherwise.

**Integration** (`test/trail-escape.test.mjs`), against the live scenario:
- Buried at Y=37 with a trail leading up: `goToSurface` **retraces and does not dig**.
- Trail broken mid-route (a hop fails): falls through to digging rather than insisting
  on a dead path.
- No trail at all: behaves exactly as it does today.
- On death the trail is cleared, so no retrace is attempted after respawn.

Every test asserting a guard must fail when that guard is removed — mutation-checked,
because three tasks in the previous feature shipped tests that passed regardless of the
implementation.

## Risks

| Risk | Mitigation |
|---|---|
| Stale trail leads into a cave-in | Any failed hop abandons retracing and falls through to digging |
| Trail grows unbounded | Loop pruning is the real bound; `TRAIL_CAP` is a hard backstop |
| Cap drops the crumbs nearest the surface | Surface anchor and everything after it is preserved |
| 1s sampler thrashes the disk | Debounced 5s persistence, not per-crumb |
| Retrace loops with the immobility net | Retracing is bounded by the crumb count and gives up on first failure |

## Success criteria

1. An agent buried where it dug walks out instead of mining out.
2. `⬆️ No walkable staircase step here — carving out instead.` becomes rare in logs.
3. A restart while underground still knows the way out.
4. No regression in the existing suite; lint clean.

---

## Roadmap — subsystems 2–4 (not this spec)

Recorded here so they are not lost. Each gets its own spec.

**2. Mineshaft identity.** A shaft entrance becomes a named site; the shaft is a *tree*,
not a point — the live screenshot shows three branches off one descent. Branches hang
off the entrance, each carrying its own trail. Depends on subsystem 1: a branch *is* a
trail.

**3. Yield memory.** What each shaft actually produced, per branch: ore collected, rock
types met. Barren shafts are deprioritised, rich ones become named sources ("go here
for copper"). Depends on 2 — yield attaches to a shaft.

**4. Resumption.** On restart: where am I, which shaft is this, what was I doing, why.
Mostly emergent once 1–3 exist, plus a small objective restore. The Telemetry Matrix
already recovers the active objective.
