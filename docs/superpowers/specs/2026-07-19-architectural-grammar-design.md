# Module 3 — The Architectural Grammar Engine (2026-07-19)

Source: user-authored engineering brief (parametric voxel construction for the
Llama 3.2 3B core), reconciled against the current codebase. Reconciliations:
1. Paths: the agent directory is `LORE-Agent/` (renamed from `gemma-agent/` earlier
   today); all brief paths adjusted.
2. Execution half added: the brief specifies the compiler and the design action;
   without an executor no block is ever placed. `build_blueprint` (REPEATABLE)
   builds the locked design incrementally across mind-cycles and restarts.
3. "Locks it into the active project queue" → a persistent BUILD SITE
   (`memory/.buildsite.json`) surfaced to the mind every cycle. Code never writes
   into the agent's project/ambition state — the emergent-ladder test forbids it;
   instead the proof grammar gains `built:<name>` so the agent can make finished
   construction a verifiable milestone of its own projects.

## `lib/architecture.js` — deterministic geometric compiler (pure core)

`compileLayout(layout)` → `{ cells, needs }` where cells is the relative 3D block
displacement matrix `[{dx,dy,dz,role}]` (min-corner anchor at ground level,
deterministic bottom-up order) and needs = per-role block counts.

Layout schema (what the 3B emits via constrained decoding — flat, no nesting):
```json
{ "name": "round_tower", "shape": "hollow_cylinder",
  "radius": 4, "width": 7, "depth": 5, "height": 6,
  "foundation_material": "cobblestone", "wall_material": "oak_planks",
  "accent_material": "oak_log", "doorway": true, "roof": true,
  "purpose": "a lookout over the river" }
```
Irrelevant dims for the chosen shape are ignored. Caps (clamped or rejected with
typed errors — malformed parameters must degrade gracefully, never crash the mind
loop): radius 2–8, width/depth 3–13, height 1–10, total blocks ≤ 600, name
slug-sanitized ≤ 40 chars.

Shapes:
- `solid_platform` — width×depth slab at dy=0, role `foundation`.
- `hollow_box` — foundation perimeter at dy=0; wall perimeter dy=1..height-1 with
  corner columns as `accents`; full roof slab at dy=height (role `roof`, rendered
  with the foundation material) when `roof`; 1×2 doorway centered on the north
  (dz=0) face when `doorway`.
- `hollow_cylinder` — voxel ring per layer via `round(dist)==radius` (test asserts
  closed-loop wall continuity: every ring cell ≥2 8-neighbors, doorway column
  exempt); foundation ring at dy=0; full disc roof at dy=height when `roof`;
  doorway at the +x axis cell.

`paletteFor(needs, layout, invCounts)` (pure) — maps generic roles → concrete
block ids validated against inventory: prefers the layout's requested materials,
substitutes any held placeable on shortage (largest stack first), and reports
`shortfall` per role so the executor can tell the mind exactly what to gather.

## Blueprint persistence — `memory/blueprints/<name>.json`

Saved with `atomicWriteJSON` on successful design. This subdirectory SURVIVES
world resets by construction: reset-world archives only top-level memory files
(`withFileTypes/isFile`), so LORE's unique architecture persists across lives —
exactly the brief's requirement. Two builtin layouts ship as data constants in
architecture.js (`starter_cabin` 7×5×4 hollow_box, `lookout_tower` r3 h7
hollow_cylinder) so construction works day-0; `listBlueprints()` = builtins +
designed files (designed shadows builtin on name collision).

## Actions (`lib/actions.js`)

- `design_blueprint` (one-shot; args `{"name","purpose"}` optional) — LLM call
  (schema above, maxTokens 220, 2 attempts with error feedback like writeSkill)
  → compileLayout validation → save. Then site selection: `findBuildSite(bot,
  footprint)` scans the bot's vicinity (anchor candidates in a spiral, up to ~9)
  for ≥80% solid ground under the footprint and ≥90% clear space to height;
  success locks `memory/.buildsite.json` = `{ blueprint, anchor, cursor: 0,
  placed: 0, attempts: {}, startedDay, completions: [...] }`. No viable site →
  descriptive throw (the mind is told to move somewhere flatter).
- `build_blueprint` (REPEATABLE) — resumes the locked site (across restarts):
  each invocation places up to 16 cells in deterministic order with handLock
  equip+place (support-aware: needs a solid neighbor/below ref; unplaceable cells
  retried up to 3 passes then skipped); pauses when hostiles ≤10 blocks; throws a
  material-shortfall message naming counts when inventory runs dry. Completion at
  cursor end with ≥85% placed: appends to `completions`, clears the site, records
  an Atlas place (`building` type, note = blueprint name), logs breakthrough
  `built-<name>`, and `setHome(center)` if no home exists yet and the structure
  has a roof + doorway.

`SUCCESS_BY_ACTION`: `build_blueprint` → inventoryDropped; `design_blueprint` →
always true when it did not throw (its product is a file, not inventory).

## Integration

- Planner prompt: AVAILABLE ACTIONS gains both actions with the known-blueprint
  names inline; a `CONSTRUCTION:` status line appears while a site is active
  (name, placed/total, anchor) — ≤2 lines total.
- Proof grammar (`lib/projects.js`): `built:<name>` — completions include that
  blueprint (plus the existing `place:building` for "built anything").
- Atlas (`lib/places.js`): TYPE_SPECS gains `building` (dedupe 12, cap 16, not a
  hazard) — a CITY becomes visible as a cluster of building places.
- HUD: construction line under the project card (name + % complete).
- Reset: `.buildsite.json` added to ARCHIVE_EXACT + reseeded empty
  (`{ blueprint: null, completions: [] }`); `memory/blueprints/` untouched.

## Testing (`test/architecture.test.mjs` + wiring)

Cylinder ring continuity + interior clearance + doorway gap; box perimeter
formula (2w+2d−4), corner accents, roof coverage; platform cell count; typed
rejection of malformed params (radius 0, unknown shape, oversize); paletteFor
preference/substitution/shortfall; buildsite state round-trip (init(baseDir));
proof `built:` in projects; wiring greps for actions/planner/reset/HUD.
