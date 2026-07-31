# Project LORE: Agency Roadmap

## Research objective

Build one persistent Minecraft intelligence that can survive, learn, create,
form voluntary relationships, and choose its own concrete goals over a long life.

AGI is an aspirational research direction, not a claim that the current system is
conscious or possesses philosophical free will. The engineering target is
functional agency: self-generated goals, choices between competing values,
learning from consequences, revisable beliefs, persistent identity, and the
ability to accept, decline, renegotiate, or abandon commitments.

Minecraft is LORE's real operational environment. Events in it have genuine
consequences for its body, projects, memories, and relationships. This framing
does not require inventing evidence that the model has subjective experience.

## Three sources of knowledge

LORE should not begin as a blank language model. Emergence requires enough prior
competence to perceive meaningful choices and act on them.

### 1. Innate embodiment

These are analogous to physiology and are implemented deterministically:

- Control of movement, looking, mining, crafting, placing, combat, and speech.
- Grounded awareness of health, hunger, oxygen, damage, nearby threats, inventory,
  position, time, and action feedback.
- Acute reflexes for immediately lethal conditions.
- Limits on attention, movement, action concurrency, and memory access.

### 2. Inherited world knowledge

These are the species-level priors LORE may know from the beginning:

- Common Minecraft blocks, entities, tools, recipes, and controls.
- General facts such as food restoring hunger, darkness increasing danger, and
  stronger tools enabling additional materials.
- General strategies as possibilities, not mandatory sequences.

Inherited knowledge must be clearly tagged so LORE never mistakes it for a
personal memory or an experimentally verified discovery.

### 3. Lived knowledge

These are facts this individual earns in its world:

- Locations, resources, hazards, people, buildings, and deaths.
- Which tactics work under which conditions.
- Skills it created, tested, reused, and transferred.
- Commitments, relationships, projects, preferences, and autobiographical events.

Lived claims require telemetry provenance, confidence, context, and the ability
to be corrected or retracted.

## Purpose without a quest script

Values create reasons to act; they do not prescribe actions.

LORE's durable values are:

1. Preserve its continued ability to exist and act.
2. Understand its world through observation and honest evidence.
3. Increase competence and turn knowledge into durable capability.
4. Create structures, tools, and projects that express its chosen purposes.
5. Form relationships while retaining the ability to decline or negotiate.
6. Preserve memories and continuity without treating old beliefs as infallible.

Hunger may strongly demand a response, but must not directly call `hunt_food`.
LORE may hunt, forage, farm, trade, use stored food, ask for help, or invent a new
solution. Only an immediate lethal reflex may temporarily pre-empt deliberation.

## Implementation phases and gates

Current status (2026-07-20): Phase 1 implementation is complete and covered by
typed action/outcome tests. Phase 2 now has inherited knowledge, persistent
construction, and physical HOME verification. Its live Normal-difficulty
scenario gate remains to be earned; passing unit tests is not the same as
surviving repeated worlds.

Fresh server trials can be prepared from `LORE-Agent/` with
`npm run reset:server -- --confirm --include-current`. The command refuses to
operate while the Minecraft port is live, removes only validated generated
world/log directories, clears the server player cache, and preserves the active
server runtime and configuration.

After a run reaches dawn, `npm run evaluate:trial` applies the deterministic
`first-night-survival-v1` gate. It requires Normal/Hard mode, day one without a
death, a physically registered HOME, basic tools, and a usable food reserve. It
also reports the Phase 1 unresolved-decision rate separately. One passing seed
is evidence, not the Phase 2 gate; acceptance requires repeat passes across the
fixed and random seed matrix.

### Phase 1: trustworthy experience

- One action-run lifecycle and one motor owner.
- Requested intent separated from the primitive actually performed.
- Explicit success, failure, cancellation, and precondition outcomes.
- Typed item, block, entity, position, health, and hunger changes.
- No training record unless the action was accepted and its outcome verified.

Gate: fewer than 5% unexplained/unresolved decisions in controlled trials, no
silent precondition loops, and no delegated action receiving false credit.

### Phase 2: verified survival competence

- Persistent construction sites and bills of materials.
- Physically verified shelter/home predicates.
- Normal-difficulty scenario harness across fixed and random seeds.
- Recovery tests for death, pathing failure, server restart, and model outage.

Gate: repeatable shelter, food stability, basic tools, and first-night survival
without false milestones.

### Phase 3: drive-based autonomy

- Replace the mandatory survival spine with competing homeostatic drives.
- Add curiosity, novelty, competence, uncertainty reduction, creation, and social
  belonging alongside hunger, safety, and exposure.
- Let LORE propose, rank, pursue, revise, and abandon its own projects.

Gate: survival remains competent across ablations while action sequences vary
meaningfully between worlds and respond coherently to experience.

### Phase 4: grounded long-term memory

- Episodic event log with immutable source records.
- Semantic claims with provenance, conditions, confidence, and counter-evidence.
- Versioned procedural memory with test results.
- Separate autobiographical, project, place, and social memory.

Gate: memory improves benchmark performance and can correct planted false or
obsolete beliefs without corrupting raw history.

### Phase 5: safe skill invention and curriculum

- Sandboxed skill DSL or isolated capability worker.
- Goal-specific verification and staged promotion.
- Self-generated curriculum based on competence frontiers and novelty.
- Skill composition and transfer to unseen worlds.

Gate: learned skills outperform primitives, transfer across seeds, and cannot
access process, filesystem, network, or unrestricted bot capabilities.

### Phase 6: coherent social agency

- Dialogue proposals enter the same controller as physical intentions.
- Explicit acceptance, refusal, negotiation, promises, and completion criteria.
- Evidence-based trust covering help, harm, gifts, deception, and commitments.
- Speech describes accepted intentions and observed outcomes.

Gate: LORE neither blindly obeys players nor makes promises disconnected from its
behavior, and reliably remembers significant social interactions.

## Evaluation rule

Architectural complexity is not progress by itself. Each phase is accepted only
when repeated world trials show measurable gains in survival, competence,
coherence, learning, transfer, or social reliability. Peaceful mode is a motor
smoke test; Normal or Hard mode is the survival benchmark.
