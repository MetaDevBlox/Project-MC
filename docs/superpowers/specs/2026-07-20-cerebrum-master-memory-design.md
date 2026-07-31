# Cerebrum: Master Memory for LORE

**Date:** 2026-07-20
**Status:** Approved design, pre-implementation
**Author:** Joshu + Claude

---

## 1. Problem

LORE's memory is spread across ~15 loose `.md` files (breakthroughs, failures, experiments,
journals) that are semantically recalled and injected into every planning cycle. Three defects
followed from this shape (see `memory/lore-confabulation-loop-diagnosis.md`):

- **No trust levels.** A fabricated hypothesis ("smelting stone increases durability 50%") and a
  measured fact ("mining stone yields cobblestone") were stored and recalled as equally true.
- **Self-reinforcing echo.** Full journal texts were injected into the prompt that writes the next
  journal, so entries drifted into near-verbatim repeats and stale narrative "facts" outlived the
  telemetry that contradicted them.
- **No consolidation.** Knowledge never condensed; it only accumulated as noise.

A hand-written rule already living in the persona ("Torches light areas, and monsters only spawn in
darkness", `persona.js:73`) was ignored — LORE mined in pitch dark all night. So a rule buried in a
prose blob does not change behavior. The fix must make user rules structurally prominent and durable.

## 2. Goals

1. **One human-readable master file** the user can open and understand at a glance.
2. **User rules are law** — authored by the user, never editable by the agent, structurally protected.
3. **Facts are earned, not asserted** — the agent's "known" knowledge is gated on measured evidence.
4. **The agent keeps its autonomy** — it invents its own goals, ideas, and hypotheses. Creativity is
   preserved by separating *desires* (free) from *facts* (gated).
5. **Self-directed learning** — the agent discovers world mechanics by doing and promotes them to
   "known" after repeated confirmation, with no LLM in the verification loop.
6. **Replaces** the three injected memory blocks (tragedies / breakthroughs / journals), cutting prompt
   tokens and killing the echo loop.

## 3. Non-goals (YAGNI)

- **No automatic nightly LLM condensation** in v1. Accumulate structured entries; do not rewrite or
  summarize. Condensation is a manual step the user triggers ("condense it when ready") and Claude
  performs, until there is enough data and enough Laws to justify automating it.
- **No LLM-authored content in v1 at all** (compute-saving decision, 2026-07-20). The `MY LIFE` nightly
  reflection and the SLM-proposed-hypothesis path are **deferred**. v1 is 100% deterministic: it adds no
  new LLM calls and, in fact, retires the one existing daily journal call. The `MY LIFE` zone still
  exists in the file and may be hand-edited, but nothing writes it automatically yet. Revisited once the
  deterministic foundation works as intended.
- No vector/embedding recall of Cerebrum content — the whole file is small enough to inject wholesale.
- No UI. It is a markdown file.
- No deletion of the raw `.md` audit trail — those remain on disk as the source record.

## 4. The core idea: trust zones

The Cerebrum separates knowledge **by trust level, not by topic.** The governing distinction:

> A made-up **goal** is harmless creativity. A made-up **fact** is a bug.

"I want to build a lighthouse" is a desire and cannot be wrong. "Zombies take 50% less damage from
behind" is a claim about world mechanics and, if false, corrupts every decision that leans on it. The
old system put both in one pile and recalled both as true. The Cerebrum puts them in different zones
with different rules about who may write them.

## 5. File structure

### 5.1 Two layers

- **`memory/CEREBRUM.md`** — the human-readable rendered view. Injected into the system prompt.
- **`memory/.cerebrum.json`** — machine state: the structured hypothesis records and their confirmation
  counts. Code reads/writes this; it is never parsed out of the prose. (Follows the existing dotfile
  convention: `.ledger-summary.json`, `.lab.json`, `.projects.json`.)

`CEREBRUM.md` is **rendered** from two sources each night: the user's `LAWS` section (preserved
verbatim) plus the agent sections (rendered from `.cerebrum.json`). This guarantees the counts and the
prose never disagree, and that a 3B model can never corrupt the counts by editing prose.

### 5.2 Layout of `CEREBRUM.md`

```markdown
# 🧠 CEREBRUM — LORE's master memory

## ⚖️ LAWS
<!-- Authored by Joshu. LORE reads these every cycle and obeys them. LORE NEVER edits this section. -->
- Never mine in the dark. Place a torch every 8 blocks in a tunnel.
- Never dig straight down.

<!-- ═══════════ everything below is LORE's own memory — rendered nightly, do not hand-edit ═══════════ -->

## ✅ WHAT I KNOW WORKS
<!-- Facts proven by 4+ measured confirmations. -->
- Mining stone gives me cobblestone. (proven day 2 — 4×)

## 💀 WHAT HAS KILLED ME
<!-- Drawn from real recorded deaths. -->
- Building a shelter after dark got me killed twice. Dig in before night.

## 🌱 MY LIFE
<!-- My own goals, projects, and how I feel. I write these freely. -->
- I want a real house with a window facing the sunrise, not another dirt box.

## 🔬 THINGS I'M TESTING
<!-- Hunches. Not facts yet. Each needs 4 confirmations to graduate. -->
- Mining stone gives cobblestone.        [mine_stone → cobblestone]   ▓▓▓░ 3/4
- Smelting cobblestone gives stone.      [smelt_iron → stone]         ▓░░░ 1/4
```

### 5.3 Zone semantics

| Zone | Author | Trust | Written when |
|------|--------|-------|--------------|
| `LAWS` | User only | Absolute — obeyed like the prime directives | User hand-edits the file |
| `WHAT I KNOW WORKS` | Code (promoted) | Proven fact | A hypothesis reaches 4 confirmations |
| `WHAT HAS KILLED ME` | Code | Measured | A death is recorded in the ledger |
| `MY LIFE` | User hand-edit (v1); SLM later | Desire, not fact | Deferred — no auto-writer in v1 |
| `THINGS I'M TESTING` | Code auto-discovers (v1); SLM proposes later | Unproven | On first observation of a new (action, item) pair |

## 6. The promotion engine (4-confirmation learning)

### 6.1 Governing principle

> **The SLM proposes hypotheses. Code counts confirmations. The SLM never touches the counter.**

This is the integrity wall. If the model could assert "I've seen this 4 times," it would eventually
claim 4 having seen 0 — the exact confabulation being eliminated. The counter is code-only, incremented
solely by a real measured event.

### 6.2 Hypothesis data model (`.cerebrum.json`)

```json
{
  "hypotheses": [
    {
      "id": "mine_stone->cobblestone",
      "text": "Mining stone gives me cobblestone.",
      "trigger": { "action": "mine_stone", "gained": "cobblestone" },
      "count": 3,
      "proposedDay": 1,
      "origin": "auto",           // "auto" (code-discovered) | "slm" (proposed by the model)
      "promotedDay": null
    }
  ],
  "proven": [
    { "text": "...", "trigger": {...}, "promotedDay": 2, "confirmations": 4 }
  ],
  "life": [ { "day": 2, "text": "I want a house facing the sunrise." } ],
  "deaths": [ { "day": 3, "action": "hunt_food", "cause": "Skeleton" } ]
}
```

The ledger records the `action` at time of death but not the `cause` string; `cause` is best-effort from
the Mineflayer death/health event and may be omitted when unavailable. `action` and `day` are always
present.

### 6.3 The new observation signal (main new plumbing)

The ledger records `yield` as a **scalar** (`invAfter - invBefore`) — it cannot say *which* item was
gained. The engine needs per-item gains attributed to an action. Add a lightweight observation in the
body loop, alongside the existing yield computation:

1. Before executing an action, snapshot the inventory as a `name → count` map.
2. After it returns, diff against the snapshot to get `gained: { itemName: delta>0 }`.
3. Emit one observation `{ action, gained: [itemNames], productive }` to the Cerebrum module.

This is additive and does not disturb the scalar ledger the Lab depends on.

### 6.4 A confirmation

A confirmation is: **one action-run in which the triggered item actually appeared.** Counted **once per
run**, regardless of quantity — mining once for 5 cobblestone is 1 confirmation, not 5 ("4 successful
attempts," per the user). No-op runs (0 ms precondition bails) never confirm.

On each observation, code finds every hypothesis whose `trigger.action` matches and whose
`trigger.gained` is in the observed `gained` set, and increments `count`. When `count` reaches **4**,
the hypothesis moves from `hypotheses` to `proven`, stamped `promotedDay` and `4×`, and appears under
`WHAT I KNOW WORKS` at the next render.

### 6.5 How hypotheses are born

- **Auto-discovery (`origin: "auto"`) — the reliable path.** The first time an action produces an item
  with no existing hypothesis for that `(action, item)` pair, code creates one at `count: 1`. The agent
  literally learns the world's mechanics by acting in it. Item names come straight from the observed
  inventory, so they are always valid.
- **SLM proposal (`origin: "slm"`) — the creative path. DEFERRED (v1 does not implement this).** In a
  later phase the model may propose non-obvious causal hunches ("hitting from behind reduces damage"),
  each structured as `{text, action, gained}`, validated against `bot.registry.itemsByName` and dropped
  if invalid. Starts at `count: 0`, confirms through the same code-only counter. The `.cerebrum.json`
  schema already carries the `origin` field so this path can be added without a migration.

In v1, auto-discovery is the **sole** source of hypotheses. It guarantees the deterministic mechanics
get learned with zero LLM cost; the creative "make ideas from the world" autonomy arrives with the
deferred SLM path.

### 6.6 Relationship to the existing Lab

The Lab (`lib/lab.js`) already counts real trials from the ledger and gates skill adopt/reject on them.
The Cerebrum promotion engine is the same shape aimed at world-mechanic facts. v1 keeps them separate
(the Lab judges skills; the Cerebrum judges facts) to avoid entangling two working systems. A future
consolidation is possible but out of scope.

## 7. Update cadence (v1: code-only, no LLM)

v1 has **no LLM dawn pass.** Everything that mutates the Cerebrum is a deterministic reaction to a
measured event:

1. **On each observation** — auto-discover a new hypothesis or increment an existing count; promote at 4.
2. **On each recorded death** — append a `WHAT HAS KILLED ME` entry.
3. **On any of the above** — re-render `CEREBRUM.md` from `.cerebrum.json` + the preserved `LAWS`
   section (debounced so a burst of observations does not rewrite the file repeatedly).

The existing daily journal call (`writeDawnJournal`, `planner.js:298`) is **retired** in v1 — that is
the compute saving. Its creative role (`MY LIFE`) returns in the deferred SLM phase. Nothing is ever
rewritten or summarized; the file only grows. When it grows noisy, the user asks Claude to condense it
by hand.

## 8. Prompt integration

`buildPersona` (`persona.js:34`) currently injects `${tragedies}`, `${breakthroughs}`, `${journals}`.
Replace all three with a single `${cerebrum}` block containing the full rendered `CEREBRUM.md` (minus
the top-level H1). The hand-written `WORLD KNOWLEDGE` scaffold stays for now — it is the starting
knowledge the agent refines through discovery. `retrieveRelevant` (`memory.js:110`) is no longer called
to fill the persona; the loose `.md` files stay on disk as the audit trail only. Because v1 also retires
`writeDawnJournal` (§7), the journal echo loop is closed from both ends: journals are neither recalled
into the prompt nor generated.

Net effect on the prompt: one curated, bounded, trust-ranked document instead of 15 competing texts,
and the journal-echo loop is gone because the journal is no longer recalled into its own writer.

## 9. Integrity invariants (must hold; each becomes a test)

1. The nightly render **never** modifies bytes inside the `LAWS` section.
2. A hypothesis count can **only** be incremented by a code-emitted observation, never by LLM output.
3. Promotion requires `count >= 4`; nothing appears in `WHAT I KNOW WORKS` without it.
4. No-op action runs (0 ms precondition bails) do not confirm hypotheses.
5. `WHAT HAS KILLED ME` entries come only from recorded ledger deaths.
6. The `LAWS` section is never injected as an "achievement" or discovery — it is obeyed, not learned.

(Deferred-phase invariant, not tested in v1: SLM-proposed hypotheses with an item not in the registry
are dropped, never rendered.)

## 10. Migration of existing memory

- Existing `breakthrough_*.md` that correspond to real crafted milestones are true; seed them into
  `proven` (or leave as audit-only and let the agent re-earn them — decide at plan time).
- `experiment_*.md` with 0 trials and `failure_reflection_*.md` containing fabricated mechanics
  (saplings craft into trees, a village that was never observed) are **not** migrated. They remain in
  the archive as history and are no longer injected.
- The ~14 echo/fabrication files stop reaching the prompt the moment §8 lands, regardless of migration.

## 11. Testing strategy

Pure-function and wiring tests, matching the repo's existing `node:test` style:

- `woodStarved`-style pure tests for the confirmation counter: 3→4 promotes, 3 stays, no-op does not tick.
- Render test: given a `.cerebrum.json` fixture, the rendered `CEREBRUM.md` places items in the right
  zones and preserves a supplied `LAWS` block byte-for-byte.
- Observation-diff test: an inventory snapshot before/after yields the correct `gained` set.
- Integrity wiring test: no code path increments a count from parsed prose or from LLM text.
- Prompt-integration test: `buildPersona` emits the cerebrum block and no longer emits the three old
  blocks.

## 12. Deferred / open items

- **`MY LIFE` auto-writing + SLM-proposed hypotheses** — the LLM-authored creative phase, deferred from
  v1 on 2026-07-20 to save compute. Schema (`origin`, `life[]`) already accommodates it.
- **Automatic condensation** of `WHAT I KNOW WORKS` / `MY LIFE` once they grow large (manual for now).
- **Decay/forgetting** of proven facts that later stop reproducing (not needed until facts can go stale).
- **Merging Lab and Cerebrum** verification machinery.
- **Seeding vs re-earning** existing breakthroughs — resolved at plan time.
```
