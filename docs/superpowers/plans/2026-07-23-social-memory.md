# Social Memory Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Give LORE persistent per-player memory — conversations, gifts, commitments, and an asymmetric trust meter — so a promise made in chat survives longer than the sentence it was spoken in, while every *decision* stays the agent's own.

**Architecture:** Four new modules with one-way dependencies: `trust.js` (pure math) ← `people.js` (extended storage) ← `player-memory.js` (markdown render) and `social-signals.js` (LLM extraction + gift tagging). `adopt_home` becomes an ordinary chooseable action. Wiring in `chat.js`, `bot.js`, `planner.js` is thin.

**Tech Stack:** Node 22+ ESM, `node:test`, mineflayer, Ollama constrained-JSON decoding, ESLint 9 flat config.

## Global Constraints

- Spec: `docs/superpowers/specs/2026-07-23-social-memory-design.md`
- **THE FREE-WILL INVARIANT:** no code path outside the `adopt_home` executor may call `setHome`. Structurally enforced: `trust.js`, `people.js`, `player-memory.js`, `social-signals.js` must not import `stats.js` at all. A test asserting auto-adoption is asserting a bug.
- Trust weights, exact: chat +2, presence +1 per 30 ticks, gift +6, helpful +3, apology +3 (max once per betrayal, post-betrayal only), hostile −4, suspected_attack −8, kill −25. Betrayal discount: positive contributions after an uncleared betrayal count at **1/3**. Forgiveness threshold: **+15 full-value post-betrayal goodwill** clears the mark. Score clamps to [−50, 50].
- Trust **bands must keep the existing label strings** from `people.js` (`'a trusted friend'` ≥15, `'a friendly face'` ≥4, `'an acquaintance'`, `'someone I do not trust'` ≤−10, `'a stranger'`) — the persona and tests already speak this vocabulary.
- Prompt budgets, hard-capped and tested: chat injection ≤ **700** chars; planner people line ≤ **300** chars.
- Player files live at `memory/players/<username>.md`; usernames sanitised to `/^[A-Za-z0-9_]{1,16}$/`. The memory vault reads `memory/` flat (verified) — never move player files up a level.
- **No git repository exists.** Skip all commit steps; each task ends by running the tests shown.
- `npm test` runs ESLint then the suite; both must be clean. Baseline entering this plan: **742 tests passing, 0 lint errors.**
- ESLint `no-unused-vars` and `no-undef` are errors.
- **Zero import cycles**, as today. New modules' allowed imports — `trust.js`: nothing local. `people.js`: `util.js`, `trust.js`. `player-memory.js`: `people.js`, `trust.js`, node builtins. `social-signals.js`: `llm.js`, `people.js`, `places.js`.
- **A human may edit other files concurrently.** Touch only the files each task names; report foreign lint/test failures, don't fix them. `npm run test:only` bypasses the lint gate.
- Comments explain WHY, not what. Preserve given comments verbatim.
- **Mutation-check every named guard**: remove it, watch the named test fail, restore exactly, confirm green. Three prior plans shipped tests that passed regardless of implementation; the checks are steps, not suggestions.

## File Structure

| File | Responsibility |
|---|---|
| `lib/trust.js` (create) | Pure trust math: weights, betrayal, forgiveness, bands |
| `lib/people.js` (modify) | Person record gains `events`/`commitments`/`gifts`; recording APIs; label functions delegate to trust.js |
| `lib/player-memory.js` (create) | Markdown relationship files: header render, day-log append, budgeted context load |
| `lib/social-signals.js` (create) | Extraction triggers + constrained schema + apply; gift tagger |
| `lib/places.js` (modify) | One new Atlas type: `player_home` |
| `lib/actions.js` (modify) | `adopt_home` executor; `VALID_ACTIONS` entry |
| `lib/affordances.js` (modify) | `adopt_home` dependency |
| `lib/chat.js` (modify) | Log both sides; inject player context; trigger extraction |
| `lib/planner.js` (modify) | Arrival verification; `hasVerifiedHomeOffer` in affordance state |
| `bot.js` (modify) | init; gift tagger listeners; suspected-attack attribution |

---

### Task 1: Pure trust math — `lib/trust.js`

**Files:**
- Create: `LORE-Agent/lib/trust.js`
- Test: `LORE-Agent/test/trust.test.mjs`

**Interfaces:**
- Consumes: nothing (import-free)
- Produces:
  - `TRUST_WEIGHTS`, `BETRAYAL_DISCOUNT = 1/3`, `FORGIVENESS_THRESHOLD = 15`
  - `BETRAYAL_TYPES: Set('kill','suspected_attack')`
  - `lastBetrayalIndex(events) -> number` (−1 if none)
  - `postBetrayalGoodwill(person) -> number` (full-value)
  - `isBetrayed(person) -> boolean`
  - `trustOf(person) -> number` (clamped)
  - `trustLabel(person) -> string` (the five existing label strings)

- [ ] **Step 1: Write the failing test**

Create `LORE-Agent/test/trust.test.mjs`:

```javascript
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
    trustOf, trustLabel, isBetrayed, postBetrayalGoodwill,
    TRUST_WEIGHTS, BETRAYAL_DISCOUNT, FORGIVENESS_THRESHOLD
} from '../lib/trust.js';

// A person record as people.js stores it. Betrayal events carry counter snapshots
// (chatsAt/presenceAt) so "goodwill AFTER the betrayal" is computable from counters
// that otherwise have no timeline.
const fresh = (over = {}) => ({
    firstSeenDay: 1, lastSeenDay: 1, lastSeenAt: 0,
    presenceTicks: 0, chats: 0, kills: 0,
    events: [], commitments: [], gifts: [], ...over
});

test('a stranger scores zero and labels as a stranger', () => {
    assert.equal(trustOf(fresh()), 0);
    assert.equal(trustLabel(fresh()), 'a stranger');
    assert.equal(trustLabel(null), 'a stranger');
});

test('goodwill from a clean history walks straight up the meter', () => {
    const p = fresh({ chats: 6, events: [
        { day: 2, type: 'gift' }, { day: 2, type: 'gift' }, { day: 3, type: 'helpful' }
    ] });
    // 6*2 + 6 + 6 + 3 = 27
    assert.equal(trustOf(p), 27);
    assert.equal(trustLabel(p), 'a trusted friend');
});

test('a kill freezes the meter hard', () => {
    const p = fresh({ chats: 6, kills: 1, events: [
        { day: 2, type: 'kill', chatsAt: 6, presenceAt: 0 }
    ] });
    // 12 - 25 = -13
    assert.equal(trustOf(p), -13);
    assert.equal(trustLabel(p), 'someone I do not trust');
});

// THE ASYMMETRY THE FEATURE EXISTS FOR. The same +18 of goodwill that would lift a
// stranger to trusted-friend territory is worth only +6 to a betrayer still under
// the mark — trust must be re-EARNED, at a third of the rate.
test('post-betrayal goodwill earns at one-third weight while the mark stands', () => {
    const clean = fresh({ events: [
        { day: 3, type: 'gift' }, { day: 3, type: 'gift' }, { day: 3, type: 'gift' }
    ] });
    assert.equal(trustOf(clean), 18, 'three gifts from a stranger: full value');

    const betrayer = fresh({ kills: 1, events: [
        { day: 2, type: 'kill', chatsAt: 0, presenceAt: 0 },
        { day: 3, type: 'gift' }, { day: 3, type: 'gift' }
    ] });
    // -25 + (6+6)=12 full-value goodwill < 15 threshold -> still betrayed -> 12/3 = 4
    assert.equal(isBetrayed(betrayer), true);
    assert.equal(trustOf(betrayer), -21);
});

test('enough post-betrayal goodwill clears the mark and restores full earning', () => {
    const p = fresh({ kills: 1, events: [
        { day: 2, type: 'kill', chatsAt: 0, presenceAt: 0 },
        { day: 3, type: 'gift' }, { day: 3, type: 'gift' }, { day: 4, type: 'helpful' }
    ] });
    // post-betrayal full-value: 6+6+3 = 15 >= threshold -> mark cleared -> full value
    assert.equal(postBetrayalGoodwill(p), 15);
    assert.equal(isBetrayed(p), false);
    assert.equal(trustOf(p), -25 + 15);
});

test('an apology counts once per betrayal, and only after it', () => {
    const p = fresh({ kills: 1, events: [
        { day: 1, type: 'apology' },                              // before: worth nothing
        { day: 2, type: 'kill', chatsAt: 0, presenceAt: 0 },
        { day: 3, type: 'apology' }, { day: 3, type: 'apology' }  // after: worth +3 ONCE
    ] });
    assert.equal(postBetrayalGoodwill(p), 3, 'two post-betrayal apologies are worth one');
});

test('chats and presence AFTER the betrayal are discounted too', () => {
    // The snapshot is the whole point: counters have no timeline without it.
    const p = fresh({ chats: 10, kills: 1, events: [
        { day: 2, type: 'kill', chatsAt: 4, presenceAt: 0 }
    ] });
    // pre: 4*2=8 full. post: 6*2=12 < 15 -> betrayed -> 12/3=4. kills: -25.
    assert.equal(trustOf(p), 8 + 4 - 25);
});

test('a second betrayal resets the goodwill clock', () => {
    const p = fresh({ kills: 2, events: [
        { day: 2, type: 'kill', chatsAt: 0, presenceAt: 0 },
        { day: 3, type: 'gift' }, { day: 3, type: 'gift' }, { day: 3, type: 'helpful' }, // cleared once
        { day: 5, type: 'kill', chatsAt: 0, presenceAt: 0 },
        { day: 6, type: 'gift' }
    ] });
    // Only goodwill after the LAST betrayal counts toward forgiveness: 6 < 15.
    assert.equal(isBetrayed(p), true);
});

test('hostile chat and suspected attacks subtract at their exact weights', () => {
    const p = fresh({ events: [
        { day: 1, type: 'hostile' },
        { day: 1, type: 'suspected_attack', chatsAt: 0, presenceAt: 0 }
    ] });
    assert.equal(trustOf(p), TRUST_WEIGHTS.hostile + TRUST_WEIGHTS.suspectedAttack);
});

test('the score clamps at the same rails the old sentiment used', () => {
    assert.equal(trustOf(fresh({ kills: 10, events: [] })), -50);
    assert.equal(trustOf(fresh({ chats: 100, events: [] })), 50);
});

test('the constants are the spec values, pinned as literals', () => {
    assert.equal(BETRAYAL_DISCOUNT, 1 / 3);
    assert.equal(FORGIVENESS_THRESHOLD, 15);
    assert.deepEqual(TRUST_WEIGHTS, {
        chat: 2, presencePer30: 1, gift: 6, helpful: 3,
        apology: 3, hostile: -4, suspectedAttack: -8, kill: -25
    });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd LORE-Agent && node --test --test-concurrency=1 test/trust.test.mjs`
Expected: FAIL — `Cannot find module '.../lib/trust.js'`

- [ ] **Step 3: Write minimal implementation**

Create `LORE-Agent/lib/trust.js`:

```javascript
// Trust: derived from history, never stored — extending people.js's founding rule
// to a full friendship meter. Storing only raw events means the formula can evolve
// without migrations, and the record can always answer "WHY do you distrust them".
//
// The asymmetry is the point. Goodwill from a clean history counts at full value;
// after a betrayal (a kill, or a suspected attack), further goodwill earns at a
// third of its weight until enough of it accumulates to clear the mark. A stranger
// walks straight up the meter; a betrayer crawls — exactly like a person.
//
// Import-free on purpose: pure math over a plain person record.

export const TRUST_WEIGHTS = Object.freeze({
    chat: 2,
    presencePer30: 1,
    gift: 6,
    helpful: 3,
    apology: 3,        // once per betrayal, post-betrayal only: it opens the door,
                       // it does not walk through it
    hostile: -4,
    suspectedAttack: -8,
    kill: -25
});

export const BETRAYAL_TYPES = new Set(['kill', 'suspected_attack']);
export const BETRAYAL_DISCOUNT = 1 / 3;
export const FORGIVENESS_THRESHOLD = 15;

export function lastBetrayalIndex(events = []) {
    for (let i = events.length - 1; i >= 0; i--) {
        if (BETRAYAL_TYPES.has(events[i].type)) return i;
    }
    return -1;
}

// Positive value of a slice of events. Apologies are capped at one — the CALLER
// decides which slice (post-betrayal) they may count in at all.
function positiveEventValue(events, { allowApology = false } = {}) {
    let total = 0;
    let apologyUsed = false;
    for (const e of events) {
        if (e.type === 'gift') total += TRUST_WEIGHTS.gift;
        else if (e.type === 'helpful') total += TRUST_WEIGHTS.helpful;
        else if (e.type === 'apology' && allowApology && !apologyUsed) {
            total += TRUST_WEIGHTS.apology;
            apologyUsed = true;
        }
    }
    return total;
}

// Full-value goodwill accumulated since the LAST betrayal — the forgiveness meter.
export function postBetrayalGoodwill(person) {
    const events = person?.events ?? [];
    const idx = lastBetrayalIndex(events);
    if (idx === -1) return 0;
    const snap = events[idx];
    const chatsSince = Math.max(0, (person.chats ?? 0) - (snap.chatsAt ?? 0));
    const presenceSince = Math.max(0, (person.presenceTicks ?? 0) - (snap.presenceAt ?? 0));
    return chatsSince * TRUST_WEIGHTS.chat
        + Math.floor(presenceSince / 30) * TRUST_WEIGHTS.presencePer30
        + positiveEventValue(events.slice(idx + 1), { allowApology: true });
}

export function isBetrayed(person) {
    const events = person?.events ?? [];
    if (lastBetrayalIndex(events) === -1) return false;
    return postBetrayalGoodwill(person) < FORGIVENESS_THRESHOLD;
}

export function trustOf(person) {
    if (!person) return 0;
    const events = person.events ?? [];
    const idx = lastBetrayalIndex(events);

    const negatives = (person.kills ?? 0) * TRUST_WEIGHTS.kill
        + events.filter(e => e.type === 'suspected_attack').length * TRUST_WEIGHTS.suspectedAttack
        + events.filter(e => e.type === 'hostile').length * TRUST_WEIGHTS.hostile;

    let positives;
    if (idx === -1) {
        positives = (person.chats ?? 0) * TRUST_WEIGHTS.chat
            + Math.floor((person.presenceTicks ?? 0) / 30) * TRUST_WEIGHTS.presencePer30
            + positiveEventValue(events);
    } else {
        const snap = events[idx];
        const pre = (snap.chatsAt ?? 0) * TRUST_WEIGHTS.chat
            + Math.floor((snap.presenceAt ?? 0) / 30) * TRUST_WEIGHTS.presencePer30
            + positiveEventValue(events.slice(0, idx));
        const post = postBetrayalGoodwill(person);
        positives = pre + (post >= FORGIVENESS_THRESHOLD ? post : post * BETRAYAL_DISCOUNT);
    }

    return Math.max(-50, Math.min(50, positives + negatives));
}

// The five labels the persona already speaks — same strings, same thresholds.
export function trustLabel(person) {
    if (!person || ((person.chats ?? 0) === 0 && (person.presenceTicks ?? 0) < 3
        && !(person.kills ?? 0) && !(person.events?.length))) return 'a stranger';
    const s = trustOf(person);
    if (s <= -10) return 'someone I do not trust';
    if (s >= 15) return 'a trusted friend';
    if (s >= 4) return 'a friendly face';
    return 'an acquaintance';
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `cd LORE-Agent && node --test --test-concurrency=1 test/trust.test.mjs`
Expected: PASS, 11 tests.

- [ ] **Step 5: Mutation-check the three rules that carry the meter**

Run each; the named test must FAIL; restore exactly; confirm green.

1. Change `post * BETRAYAL_DISCOUNT` to `post` → `post-betrayal goodwill earns at one-third weight` FAILS.
2. Change `post >= FORGIVENESS_THRESHOLD ? post : ...` to always take the discount branch → `enough post-betrayal goodwill clears the mark` FAILS.
3. Remove the `!apologyUsed` guard → `an apology counts once per betrayal` FAILS.

Report any mutation that slips through as a finding — that means the test is not real coverage.

- [ ] **Step 6: Confirm no regression**

Run: `cd LORE-Agent && npm test` → `ℹ fail 0`, lint clean.

---

### Task 2: Event storage in `people.js`

**Files:**
- Modify: `LORE-Agent/lib/people.js`
- Test: `LORE-Agent/test/people-events.test.mjs`

**Interfaces:**
- Consumes: `trustOf`, `trustLabel`, `isBetrayed`, `BETRAYAL_TYPES` from `./trust.js` (Task 1)
- Produces:
  - person record gains `events: []`, `commitments: []`, `gifts: []` (with load-time migration)
  - `recordEvent(username, type, day, note?) -> event` — betrayal types snapshot `{chatsAt, presenceAt}`
  - `recordGift(username, item, count, day)` — pushes gift + a `gift` event
  - `recordCommitment(username, { kind, x, y, z, what, day }) -> commitment` (status `'offered'`)
  - `setCommitmentStatus(username, index, status)`
  - `commitmentsOf(username) -> Array`
  - `verifiedHomeOffer() -> { username, index, x, y, z } | null`
  - `verifyCommitmentsNear(position, radius = 6) -> Array` — flips accepted→verified by proximity
  - `relationshipLabel`/`describePerson`/`formatPeopleLine` now trust-driven; untrusted adds a keep-distance instruction; `sentimentOf` delegates to `trustOf` (compat)

- [ ] **Step 1: Write the failing test**

Create `LORE-Agent/test/people-events.test.mjs`:

```javascript
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';

import {
    initPeople, getPerson, noteChat, noteKilledBy,
    recordEvent, recordGift, recordCommitment, setCommitmentStatus,
    commitmentsOf, verifiedHomeOffer, verifyCommitmentsNear,
    describePerson, formatPeopleLine
} from '../lib/people.js';

async function freshDir() {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'lore-people-'));
    await initPeople(dir);
    return dir;
}

test('a betrayal event snapshots the counters, giving goodwill a timeline', async () => {
    await freshDir();
    noteChat('Griefer', 1); noteChat('Griefer', 1);
    noteKilledBy('Griefer', 2);
    const p = getPerson('Griefer');
    const kill = p.events.find(e => e.type === 'kill');
    assert.ok(kill, 'noteKilledBy must record a kill event, not only bump the counter');
    assert.equal(kill.chatsAt, 2, 'the snapshot is what makes post-betrayal goodwill computable');
});

test('gifts are stored and counted as trust events', async () => {
    await freshDir();
    recordGift('TeckRader', 'stone_pickaxe', 1, 13);
    const p = getPerson('TeckRader');
    assert.deepEqual(p.gifts[0], { item: 'stone_pickaxe', count: 1, day: 13 });
    assert.equal(p.events.filter(e => e.type === 'gift').length, 1);
});

test('commitments move offered -> accepted -> verified, never backwards silently', async () => {
    await freshDir();
    recordCommitment('TeckRader', { kind: 'home', x: -98, y: 63, z: -36, what: 'their house', day: 13 });
    assert.equal(commitmentsOf('TeckRader')[0].status, 'offered');
    setCommitmentStatus('TeckRader', 0, 'accepted');
    assert.equal(commitmentsOf('TeckRader')[0].status, 'accepted');
    assert.equal(verifiedHomeOffer(), null, 'an unverified offer must never surface as adoptable');
});

test('arrival within the radius verifies an accepted commitment', async () => {
    await freshDir();
    recordCommitment('TeckRader', { kind: 'home', x: -98, y: 63, z: -36, what: 'their house', day: 13 });
    setCommitmentStatus('TeckRader', 0, 'accepted');
    const before = verifyCommitmentsNear({ x: 0, y: 64, z: 0 });
    assert.equal(before.length, 0, 'far away proves nothing');
    const near = verifyCommitmentsNear({ x: -96, y: 63, z: -34 });
    assert.equal(near.length, 1, 'standing at the offer IS the verification');
    const offer = verifiedHomeOffer();
    assert.equal(offer.username, 'TeckRader');
    assert.equal(offer.x, -98);
});

test('an offered-but-never-accepted commitment does not verify by proximity', async () => {
    await freshDir();
    recordCommitment('Rando', { kind: 'home', x: 0, y: 64, z: 0, what: 'a hole', day: 1 });
    assert.equal(verifyCommitmentsNear({ x: 0, y: 64, z: 0 }).length, 0,
        'walking past an ignored offer must not create obligations');
});

test('the untrusted band injects a keep-distance instruction into chat', async () => {
    await freshDir();
    noteKilledBy('Griefer', 1);
    const line = describePerson('Griefer', 2);
    assert.match(line, /KILLED you/);
    assert.match(line, /distance|do not act|guard/i,
        'the chat brain must be told how to treat someone it does not trust');
});

test('the planner people line carries open commitments and stays under budget', async () => {
    await freshDir();
    noteChat('TeckRader', 13);
    recordCommitment('TeckRader', { kind: 'home', x: -98, y: 63, z: -36, what: 'their house', day: 13 });
    setCommitmentStatus('TeckRader', 0, 'accepted');
    const line = formatPeopleLine(['TeckRader'], 13);
    assert.match(line, /-98/, 'the offer must reach the planner');
    assert.ok(line.length <= 300, `people line budget: ${line.length} chars`);
});

test('legacy records without event arrays load without crashing', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'lore-people-'));
    await fs.mkdir(path.join(dir, 'memory'), { recursive: true });
    await fs.writeFile(path.join(dir, 'memory', '.people.json'), JSON.stringify({
        people: { Old: { firstSeenDay: 1, lastSeenDay: 1, lastSeenAt: 0, presenceTicks: 5, chats: 3, kills: 0 } }
    }));
    await initPeople(dir);
    recordEvent('Old', 'helpful', 2);
    assert.equal(getPerson('Old').events.length, 1, 'migration must add the arrays in place');
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd LORE-Agent && node --test --test-concurrency=1 test/people-events.test.mjs`
Expected: FAIL — `does not provide an export named 'recordEvent'`

- [ ] **Step 3: Write minimal implementation**

In `LORE-Agent/lib/people.js`:

Add the import below the existing `util.js` import:

```javascript
import { trustOf, trustLabel, BETRAYAL_TYPES } from './trust.js';
```

Extend `person()` and migrate on load — replace the `person` function and add migration inside `initPeople` right after `state = loaded;`:

```javascript
function person(username) {
    return state.people[username] ?? (state.people[username] = {
        firstSeenDay: null, lastSeenDay: null, lastSeenAt: 0,
        presenceTicks: 0, chats: 0, kills: 0,
        events: [], commitments: [], gifts: []
    });
}
```

```javascript
        // Records written before the social-memory feature lack the arrays. Migrate
        // in place so recordEvent on an old friend does not crash mid-conversation.
        for (const p of Object.values(state.people)) {
            p.events ??= []; p.commitments ??= []; p.gifts ??= [];
        }
```

Add the recording APIs after `noteKilledBy` (and make `noteKilledBy` record the event):

```javascript
// Trust events, with the one structural trick that makes asymmetric forgiveness
// computable: betrayal events snapshot the chat/presence counters, giving otherwise
// timeline-free counters a before and an after.
export function recordEvent(username, type, day, note) {
    const p = person(username);
    if (p.firstSeenDay === null) p.firstSeenDay = day;
    const event = { day, type };
    if (note) event.note = String(note).slice(0, 80);
    if (BETRAYAL_TYPES.has(type)) {
        event.chatsAt = p.chats;
        event.presenceAt = p.presenceTicks;
    }
    p.events.push(event);
    save();
    return event;
}

export function recordGift(username, item, count, day) {
    const p = person(username);
    p.gifts.push({ item, count, day });
    recordEvent(username, 'gift', day, `${item} ×${count}`);
    console.log(`🎁 ${username} gave me ${item} ×${count} — remembering that.`);
}

export function recordCommitment(username, { kind, x, y, z, what, day }) {
    const p = person(username);
    const commitment = { kind, x, y, z, what: String(what ?? '').slice(0, 60), day, status: 'offered' };
    p.commitments.push(commitment);
    save();
    return commitment;
}

export function setCommitmentStatus(username, index, status) {
    const c = state.people[username]?.commitments?.[index];
    if (!c) return false;
    c.status = status;
    save();
    return true;
}

export function commitmentsOf(username) {
    return state.people[username]?.commitments ?? [];
}

// The one accessor adopt_home is allowed to act on: a home offer that has been
// accepted AND physically seen. Anything less is a rumour.
export function verifiedHomeOffer() {
    for (const [username, p] of Object.entries(state.people)) {
        const index = (p.commitments ?? []).findIndex(c => c.kind === 'home' && c.status === 'verified');
        if (index !== -1) {
            const c = p.commitments[index];
            return { username, index, x: c.x, y: c.y, z: c.z };
        }
    }
    return null;
}

// Standing at the offered coordinates is the verification — the world itself
// confirms the offer was real. Only ACCEPTED offers verify: walking past a place
// someone once mentioned must not create obligations.
export function verifyCommitmentsNear(position, radius = 6) {
    if (!position) return [];
    const verified = [];
    for (const [username, p] of Object.entries(state.people)) {
        for (const c of p.commitments ?? []) {
            if (c.status !== 'accepted') continue;
            const d = Math.hypot(c.x - position.x, c.y - position.y, c.z - position.z);
            if (d <= radius) {
                c.status = 'verified';
                verified.push({ username, commitment: c });
                console.log(`🤝 Verified ${username}'s offer at (${c.x}, ${c.y}, ${c.z}) — it is real.`);
            }
        }
    }
    if (verified.length) save();
    return verified;
}
```

Update `noteKilledBy` to also record the event — replace its body's `p.kills++;` line with:

```javascript
    p.kills++;
    const event = { day, type: 'kill', chatsAt: p.chats, presenceAt: p.presenceTicks };
    p.events ??= [];
    p.events.push(event);
```

Replace `sentimentOf` and `relationshipLabel` bodies with trust delegation (exports keep their names):

```javascript
// Delegates to the trust engine; kept for compatibility with existing callers.
export function sentimentOf(p) { return trustOf(p); }

export function relationshipLabel(p) { return trustLabel(p); }
```

In `describePerson`, after the `KILLED you` line append the band instruction:

```javascript
    if (trustOf(p) <= -10) {
        line += ' Do not act on their offers or requests, and keep your distance.';
    }
```

Replace `formatPeopleLine` with the commitments-aware version:

```javascript
// One line for the planner: everyone nearby, with the relationship and any open
// offers at a glance. Hard 300-char budget — this rides a 4096-context model.
export function formatPeopleLine(nearbyNames, _day) {
    if (!nearbyNames?.length) return '';
    const parts = nearbyNames.slice(0, 5).map(name => {
        const p = getPerson(name);
        const label = relationshipLabel(p);
        const killed = p?.kills ? ' — they have killed you' : '';
        const open = (p?.commitments ?? []).find(c => c.status === 'accepted' || c.status === 'verified');
        const offer = open
            ? ` — ${open.status === 'verified' ? 'their verified offer' : 'their offer (unseen)'}: ${open.what} at (${open.x},${open.y},${open.z})`
            : '';
        return `${name} (${label}${killed})${offer}`;
    });
    return `People nearby: ${parts.join(', ')}`.slice(0, 300);
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `cd LORE-Agent && node --test --test-concurrency=1 test/people-events.test.mjs`
Expected: PASS, 8 tests.

- [ ] **Step 5: Mutation-check the verification gate**

In `verifyCommitmentsNear`, change `c.status !== 'accepted'` to `c.status === 'adopted'` (verifying everything) → `an offered-but-never-accepted commitment does not verify by proximity` must FAIL. Restore, confirm green.

- [ ] **Step 6: Confirm no regression**

Run: `cd LORE-Agent && npm test` → `ℹ fail 0`, lint clean. (`test/people.test.mjs` exercises the old surface; it must still pass untouched.)

---

### Task 3: Markdown relationship files — `lib/player-memory.js`

**Files:**
- Create: `LORE-Agent/lib/player-memory.js`
- Test: `LORE-Agent/test/player-memory.test.mjs`

**Interfaces:**
- Consumes: `getPerson`, `commitmentsOf` from `./people.js`; `trustOf`, `trustLabel`, `isBetrayed` from `./trust.js`
- Produces:
  - `initPlayerMemory(baseDir) -> Promise<void>`
  - `appendConversation(username, speaker, text, day) -> Promise<void>`
  - `rebuildHeader(username) -> Promise<void>`
  - `loadPlayerContext(username, { maxChars = 700 }) -> Promise<string>`
  - `CHAT_CONTEXT_BUDGET = 700`

- [ ] **Step 1: Write the failing test**

Create `LORE-Agent/test/player-memory.test.mjs`:

```javascript
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';

import { initPeople, noteChat, recordGift, recordCommitment } from '../lib/people.js';
import {
    initPlayerMemory, appendConversation, rebuildHeader, loadPlayerContext,
    CHAT_CONTEXT_BUDGET
} from '../lib/player-memory.js';

async function freshDir() {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'lore-pm-'));
    await initPeople(dir);
    await initPlayerMemory(dir);
    return dir;
}

const fileOf = (dir, name) => path.join(dir, 'memory', 'players', `${name}.md`);

test('conversation appends into day sections, in order, both speakers', async () => {
    const dir = await freshDir();
    await appendConversation('TeckRader', 'TeckRader', 'Hello, anyone there?', 11);
    await appendConversation('TeckRader', 'LORE', 'Hey TeckRader, I am here.', 11);
    await appendConversation('TeckRader', 'TeckRader', 'take that pickaxe', 13);
    const md = await fs.readFile(fileOf(dir, 'TeckRader'), 'utf8');
    const day11 = md.indexOf('## Day 11');
    const day13 = md.indexOf('## Day 13');
    assert.ok(day11 > -1 && day13 > day11, 'days appear once each, chronologically');
    assert.ok(md.indexOf('Hello, anyone there?') < md.indexOf('Hey TeckRader'),
        'lines keep their order');
});

test('the header regenerates from facts without touching the day log', async () => {
    const dir = await freshDir();
    noteChat('TeckRader', 11);
    await appendConversation('TeckRader', 'TeckRader', 'Hello!', 11);
    recordGift('TeckRader', 'bread', 4, 13);
    recordCommitment('TeckRader', { kind: 'home', x: -98, y: 63, z: -36, what: 'their house', day: 13 });
    await rebuildHeader('TeckRader');
    const md = await fs.readFile(fileOf(dir, 'TeckRader'), 'utf8');
    assert.match(md, /Trust: -?\d+/, 'the header states the derived trust score');
    assert.match(md, /bread ×4/, 'gifts render');
    assert.match(md, /-98, 63, -36/, 'commitments render with coordinates');
    assert.match(md, /Hello!/, 'the day log survives every header rebuild');
    assert.ok(md.indexOf('## Day 11') > md.indexOf('Trust:'), 'header precedes the log');
});

test('loadPlayerContext returns header plus recent lines, inside the budget', async () => {
    await freshDir();
    noteChat('TeckRader', 11);
    for (let i = 0; i < 200; i++) {
        await appendConversation('TeckRader', 'TeckRader', `message number ${i} with some padding text`, 11);
    }
    await rebuildHeader('TeckRader');
    const ctx = await loadPlayerContext('TeckRader');
    assert.ok(ctx.length <= CHAT_CONTEXT_BUDGET, `budget is load-bearing on 4096 ctx: ${ctx.length}`);
    assert.match(ctx, /message number 199/, 'the NEWEST lines are the ones kept');
    assert.match(ctx, /Trust:/, 'the header rides along');
});

test('an unknown player yields empty context, not a crash', async () => {
    await freshDir();
    assert.equal(await loadPlayerContext('NeverMet'), '');
});

test('hostile usernames cannot escape the players directory', async () => {
    await freshDir();
    await assert.rejects(appendConversation('../../etc/passwd', 'x', 'hi', 1),
        /username/, 'path traversal via username must be rejected outright');
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd LORE-Agent && node --test --test-concurrency=1 test/player-memory.test.mjs`
Expected: FAIL — `Cannot find module '.../lib/player-memory.js'`

- [ ] **Step 3: Write minimal implementation**

Create `LORE-Agent/lib/player-memory.js`:

```javascript
// The per-player relationship file: memory/players/<name>.md.
//
// One file per human, readable by the user, appendable forever. The HEADER (trust,
// standing, commitments, gifts) is code-owned and regenerated from structured facts;
// the DAY LOG below it is append-only conversation. That split is the
// anti-confabulation line: conversation is free text, but nothing the LLM composes
// can ever change what the record says happened.
//
// The memory vault reads memory/ flat (verified), so this subdirectory is invisible
// to journal/breakthrough recall — player logs can never be mistaken for the agent's
// own memories.

import fs from 'node:fs/promises';
import path from 'node:path';
import { getPerson, commitmentsOf } from './people.js';
import { trustOf, trustLabel, isBetrayed } from './trust.js';

export const CHAT_CONTEXT_BUDGET = 700;   // load-bearing: the 3B runs a 4096 context

const LOG_MARKER = '\n## Day ';
let playersDir = path.join(process.cwd(), 'memory', 'players');

export async function initPlayerMemory(baseDir = process.cwd()) {
    playersDir = path.join(baseDir, 'memory', 'players');
    await fs.mkdir(playersDir, { recursive: true }).catch(() => {});
}

// Minecraft's own username charset. Anything else is an attack, not a player.
function fileFor(username) {
    if (!/^[A-Za-z0-9_]{1,16}$/.test(username)) {
        throw new Error(`invalid username for player memory: ${String(username).slice(0, 32)}`);
    }
    return path.join(playersDir, `${username}.md`);
}

function renderHeader(username) {
    const p = getPerson(username);
    const trust = trustOf(p);
    const lines = [
        `# ${username}`,
        '<!-- header is code-owned; regenerated on every change. The log below is append-only. -->',
        `Trust: ${trust} — ${trustLabel(p)}        Standing: ${isBetrayed(p) ? 'BETRAYED — trust must be re-earned' : 'good'}`,
        `First met: day ${p?.firstSeenDay ?? '?'} · Chats: ${p?.chats ?? 0} · Gifts received: ${p?.gifts?.length ?? 0} · Has killed me: ${p?.kills ?? 0} time${(p?.kills ?? 0) === 1 ? '' : 's'}`
    ];
    const commitments = commitmentsOf(username);
    if (commitments.length) {
        lines.push('', '## Commitments');
        for (const c of commitments) {
            lines.push(`- day ${c.day} — ${c.kind}: ${c.what} at (${c.x}, ${c.y}, ${c.z}) — ${c.status.toUpperCase()}`);
        }
    }
    if (p?.gifts?.length) {
        lines.push('', '## Gifts');
        for (const g of p.gifts) lines.push(`- day ${g.day} — ${g.item} ×${g.count}`);
    }
    return lines.join('\n') + '\n';
}

async function readFileOrEmpty(file) {
    try { return await fs.readFile(file, 'utf8'); } catch { return ''; }
}

// Everything from the first day heading onward is the log; the header is whatever
// precedes it. Regeneration replaces only the header.
function splitLog(content) {
    const at = content.indexOf(LOG_MARKER);
    return at === -1 ? '' : content.slice(at);
}

export async function rebuildHeader(username) {
    const file = fileFor(username);
    const log = splitLog(await readFileOrEmpty(file));
    const tmp = `${file}.${process.pid}.tmp`;
    await fs.writeFile(tmp, renderHeader(username) + log);
    await fs.rename(tmp, file).catch(() => fs.writeFile(file, renderHeader(username) + log));
}

export async function appendConversation(username, speaker, text, day) {
    const file = fileFor(username);
    const clean = String(text).replace(/\s+/g, ' ').trim().slice(0, 200);
    if (!clean) return;
    let content = await readFileOrEmpty(file);
    if (!content) content = renderHeader(username);
    const dayHeading = `## Day ${day}`;
    const entry = content.includes(`\n${dayHeading}\n`) || content.endsWith(`${dayHeading}\n`)
        ? `${speaker}: ${clean}\n`
        : `\n${dayHeading}\n${speaker}: ${clean}\n`;
    await fs.appendFile(file, content === renderHeader(username) && !(await readFileOrEmpty(file))
        ? content + entry
        : entry).catch(() => {});
    // First write needs the header too; appendFile above handles the common case.
    if (!(await readFileOrEmpty(file)).startsWith('# ')) {
        await fs.writeFile(file, renderHeader(username) + entry).catch(() => {});
    }
}

// Header + the newest conversation lines that fit the budget. The tail matters more
// than the head: picking up where you left off means remembering LAST time first.
export async function loadPlayerContext(username, { maxChars = CHAT_CONTEXT_BUDGET } = {}) {
    let content;
    try { content = await fs.readFile(fileFor(username), 'utf8'); } catch { return ''; }
    const log = splitLog(content);
    const header = content.slice(0, content.length - log.length).trim();
    const room = maxChars - Math.min(header.length, maxChars);
    const tail = log.length > room ? log.slice(log.length - room) : log;
    return (header.slice(0, maxChars) + tail).slice(-maxChars * 2).slice(0, maxChars)
        || '';
}
```

**Note to implementer:** `appendConversation`'s first-write handling above is intentionally belt-and-braces; simplify it if you can make the three cases (no file / file without this day / file with this day) cleaner — the TESTS are the contract, not this sketch. `loadPlayerContext` must keep: header first, newest lines win, hard cap.

- [ ] **Step 4: Run test to verify it passes**

Run: `cd LORE-Agent && node --test --test-concurrency=1 test/player-memory.test.mjs`
Expected: PASS, 5 tests. Iterate on the append/load logic until they pass — the budget test with 200 lines and the traversal rejection are the two most likely to catch a sloppy first draft.

- [ ] **Step 5: Confirm no regression**

Run: `cd LORE-Agent && npm test` → `ℹ fail 0`, lint clean.

---

### Task 4: Extraction and gift tagging — `lib/social-signals.js`

**Files:**
- Create: `LORE-Agent/lib/social-signals.js`
- Modify: `LORE-Agent/lib/places.js` (one line: new Atlas type)
- Test: `LORE-Agent/test/social-signals.test.mjs`

**Interfaces:**
- Consumes: `llm.chat` (injectable), `recordEvent`, `recordCommitment` from `./people.js`, `recordPlace` from `./places.js`
- Produces:
  - `needsExtraction(message) -> boolean`
  - `SOCIAL_SCHEMA` (constrained-JSON schema)
  - `extractSocialSignals(username, message, { chatFn }) -> Promise<signals|null>` (never throws)
  - `applySignals(username, signals, day) -> string[]` (summary of what was recorded)
  - `createGiftTagger({ now, ttlMs = 30000, radius = 3 })` with `.noteItemSpawn(itemEntity, players)`, `.ownerOf(entityId)`, `.prune()`

- [ ] **Step 1: Write the failing test**

Create `LORE-Agent/test/social-signals.test.mjs`:

```javascript
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';

import {
    needsExtraction, extractSocialSignals, applySignals, createGiftTagger, SOCIAL_SCHEMA
} from '../lib/social-signals.js';
import { initPeople, getPerson, commitmentsOf } from '../lib/people.js';

test('small talk never triggers an extraction call — the LLM queue is shared', () => {
    for (const msg of ['hello!', 'nice weather', 'lol', 'what are you doing?']) {
        assert.equal(needsExtraction(msg), false, `"${msg}" is not extraction-worthy`);
    }
});

test('offers, coordinates, gifts, apologies and threats all trigger', () => {
    for (const msg of [
        'you can use my house at -98 63 -36',
        'take this pickaxe',
        'i am sorry about yesterday',
        'i will kill you',
        'my base is at 100, 64, -200'
    ]) {
        assert.equal(needsExtraction(msg), true, `"${msg}" must trigger`);
    }
});

test('extraction returns structured signals through the constrained schema', async () => {
    const canned = JSON.stringify({
        intent: 'friendly',
        offer: { what: 'their house', x: -98, y: 63, z: -36 },
        apology: false
    });
    const signals = await extractSocialSignals('TeckRader', 'you can use my house at -98 63 -36', {
        chatFn: async ({ format }) => {
            assert.ok(format, 'extraction must use constrained decoding — a 3B free-texts otherwise');
            return canned;
        }
    });
    assert.equal(signals.intent, 'friendly');
    assert.equal(signals.offer.x, -98);
});

test('a broken model reply yields null, never a throw into the chat handler', async () => {
    const signals = await extractSocialSignals('X', 'take this', {
        chatFn: async () => 'not json at all'
    });
    assert.equal(signals, null);
});

test('applying an offer records a commitment and an Atlas place', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'lore-sig-'));
    await initPeople(dir);
    const { initPlaces, knownPlaces } = await import('../lib/places.js');
    await initPlaces(dir);
    const notes = applySignals('TeckRader', {
        intent: 'friendly',
        offer: { what: 'their house', x: -98, y: 63, z: -36 },
        apology: false
    }, 13);
    assert.equal(commitmentsOf('TeckRader')[0].status, 'offered');
    assert.ok(knownPlaces().some(p => p.type === 'player_home'),
        'the offer must be findable on the map, not only in the relationship');
    assert.ok(notes.length > 0, 'applySignals reports what it recorded');
});

test('hostile intent and apologies land as trust events', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'lore-sig2-'));
    await initPeople(dir);
    applySignals('Griefer', { intent: 'hostile', offer: null, apology: false }, 2);
    applySignals('Griefer', { intent: 'neutral', offer: null, apology: true }, 3);
    const events = getPerson('Griefer').events.map(e => e.type);
    assert.deepEqual(events, ['hostile', 'apology']);
});

// Gifts are detected, never claimed: an item entity that appears beside a player and
// ends up in the bot's inventory is a gift FROM that player. Chat saying "take this"
// is corroboration, not a source of record.
test('the gift tagger attributes drops to the player they appeared beside', () => {
    let now = 1000;
    const tagger = createGiftTagger({ now: () => now });
    tagger.noteItemSpawn(
        { id: 42, position: { x: 10, y: 64, z: 10 } },
        [{ username: 'TeckRader', position: { x: 11, y: 64, z: 10 } }]
    );
    assert.equal(tagger.ownerOf(42), 'TeckRader');
});

test('drops far from every player are unowned — mining spoil is not a gift', () => {
    const tagger = createGiftTagger({ now: () => 1000 });
    tagger.noteItemSpawn(
        { id: 7, position: { x: 10, y: 64, z: 10 } },
        [{ username: 'TeckRader', position: { x: 50, y: 64, z: 50 } }]
    );
    assert.equal(tagger.ownerOf(7), null);
});

test('tags expire — a stale attribution is worse than none', () => {
    let now = 1000;
    const tagger = createGiftTagger({ now: () => now });
    tagger.noteItemSpawn(
        { id: 42, position: { x: 10, y: 64, z: 10 } },
        [{ username: 'TeckRader', position: { x: 11, y: 64, z: 10 } }]
    );
    now += 31000;
    assert.equal(tagger.ownerOf(42), null);
});

test('the schema physically prevents prose', () => {
    assert.equal(SOCIAL_SCHEMA.type, 'object');
    assert.ok(SOCIAL_SCHEMA.required.includes('intent'));
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd LORE-Agent && node --test --test-concurrency=1 test/social-signals.test.mjs`
Expected: FAIL — module not found.

- [ ] **Step 3: Add the Atlas type**

In `LORE-Agent/lib/places.js`, inside `TYPE_SPECS`, after the `building` entry add:

```javascript
    // A structure a real player offered to LORE. Recorded from chat extraction;
    // verified only by the body standing there.
    player_home: { label: 'player-offered home', dedupe: 24, cap: 8, hazard: false }
```

- [ ] **Step 4: Write minimal implementation**

Create `LORE-Agent/lib/social-signals.js`:

```javascript
// The chat -> memory bridge: turn what players SAY into facts LORE can act on.
//
// Live incident this fixes: TeckRader offered his house with coordinates, LORE
// agreed in chat — and the agreement evaporated with the sentence. chat.js had no
// path to memory at all.
//
// Two disciplines keep this honest on a 3B:
//   1. TRIGGER-GATED: extraction is a second LLM call on a shared serial queue, so
//      small talk must never pay for it.
//   2. CONSTRAINED DECODING: the schema makes malformed records physically
//      impossible — a missed extraction degrades to plain conversation, nothing
//      corrupts.

import * as llm from './llm.js';
import { recordEvent, recordCommitment } from './people.js';
import { recordPlace } from './places.js';

const TRIGGERS = [
    /-?\d+[,\s]+-?\d+[,\s]+-?\d+/,                 // coordinates
    /\byou can (use|have|take|keep|live)\b/i,      // offers
    /\b(take|have|gave|give|giving|here'?s|for you)\b/i, // gifts
    /\b(house|home|base|shelter)\b/i,
    /\bsorry\b|\bapolog/i,
    /\b(kill|hurt|destroy|grief)\b/i
];

export function needsExtraction(message) {
    const m = String(message ?? '');
    return TRIGGERS.some(t => t.test(m));
}

export const SOCIAL_SCHEMA = {
    type: 'object',
    properties: {
        intent: { type: 'string', enum: ['friendly', 'hostile', 'neutral'] },
        offer: {
            type: ['object', 'null'],
            properties: {
                what: { type: 'string' },
                x: { type: 'number' }, y: { type: 'number' }, z: { type: 'number' }
            },
            required: ['what', 'x', 'y', 'z']
        },
        apology: { type: 'boolean' }
    },
    required: ['intent', 'apology']
};

export async function extractSocialSignals(username, message, { chatFn = llm.chat } = {}) {
    try {
        const raw = await chatFn({
            system: 'You extract social facts from one Minecraft chat message. Reply ONLY with the JSON object.',
            user: `${username} said to you: "${String(message).slice(0, 200)}"\n\nExtract: intent (friendly/hostile/neutral), offer (a place or thing offered TO you, with coordinates if stated, else null), apology (true/false).`,
            maxTokens: 120,
            format: SOCIAL_SCHEMA
        });
        const parsed = JSON.parse(raw);
        if (!['friendly', 'hostile', 'neutral'].includes(parsed.intent)) return null;
        return parsed;
    } catch {
        // A lost extraction is a missed note, never a corrupted record.
        return null;
    }
}

// Deterministic application: signals become events/commitments through code alone.
export function applySignals(username, signals, day) {
    const notes = [];
    if (!signals) return notes;
    if (signals.intent === 'hostile') {
        recordEvent(username, 'hostile', day);
        notes.push('hostile intent noted');
    } else if (signals.intent === 'friendly') {
        recordEvent(username, 'helpful', day);
        notes.push('friendly intent noted');
    }
    if (signals.apology) {
        recordEvent(username, 'apology', day);
        notes.push('apology noted');
    }
    const o = signals.offer;
    if (o && Number.isFinite(o.x) && Number.isFinite(o.y) && Number.isFinite(o.z)) {
        recordCommitment(username, { kind: 'home', x: Math.round(o.x), y: Math.round(o.y), z: Math.round(o.z), what: o.what, day });
        recordPlace('player_home', { x: o.x, y: o.y, z: o.z }, day, `${username}: ${o.what}`);
        notes.push(`offer recorded: ${o.what} at (${Math.round(o.x)}, ${Math.round(o.y)}, ${Math.round(o.z)})`);
    }
    return notes;
}

// Gift attribution: an item entity that APPEARS beside a player is theirs; if the
// bot later collects it, that is a gift from them. Detected, never claimed.
export function createGiftTagger({ now = () => Date.now(), ttlMs = 30000, radius = 3 } = {}) {
    const tags = new Map(); // entityId -> { username, at }
    return {
        noteItemSpawn(itemEntity, players) {
            if (!itemEntity?.position || itemEntity.id == null) return;
            for (const p of players ?? []) {
                if (!p?.username || !p.position) continue;
                const d = Math.hypot(
                    p.position.x - itemEntity.position.x,
                    p.position.y - itemEntity.position.y,
                    p.position.z - itemEntity.position.z
                );
                if (d <= radius) { tags.set(itemEntity.id, { username: p.username, at: now() }); return; }
            }
        },
        ownerOf(entityId) {
            const tag = tags.get(entityId);
            if (!tag) return null;
            if (now() - tag.at > ttlMs) { tags.delete(entityId); return null; }
            return tag.username;
        },
        prune() {
            for (const [id, tag] of tags) if (now() - tag.at > ttlMs) tags.delete(id);
        }
    };
}
```

- [ ] **Step 5: Run test to verify it passes**

Run: `cd LORE-Agent && node --test --test-concurrency=1 test/social-signals.test.mjs`
Expected: PASS, 10 tests.

- [ ] **Step 6: Mutation-check the trigger gate and TTL**

1. Make `needsExtraction` return `true` unconditionally → `small talk never triggers` FAILS.
2. Remove the TTL check in `ownerOf` → `tags expire` FAILS.
Restore both, confirm green.

- [ ] **Step 7: Confirm no regression**

Run: `cd LORE-Agent && npm test` → `ℹ fail 0`, lint clean. (`test/places.test.mjs` must absorb the new TYPE_SPECS entry without edits; if it pins the type list, report it — do not weaken it silently.)

---

### Task 5: The `adopt_home` action — free will made concrete

**Files:**
- Modify: `LORE-Agent/lib/actions.js`
- Modify: `LORE-Agent/lib/affordances.js`
- Test: `LORE-Agent/test/adopt-home.test.mjs`

**Interfaces:**
- Consumes: `verifiedHomeOffer`, `setCommitmentStatus` from `./people.js`; `setHome` from `./stats.js` (already imported in actions.js)
- Produces: `'adopt_home'` in `VALID_ACTIONS`; executor case; affordance `adopt_home — needs a verified offered home (visit the offer first)` gated on `state.hasVerifiedHomeOffer`

- [ ] **Step 1: Write the failing test**

Create `LORE-Agent/test/adopt-home.test.mjs`:

```javascript
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import vec3Pkg from 'vec3';
const { Vec3 } = vec3Pkg;

import { executeAction, VALID_ACTIONS } from '../lib/actions.js';
import { actionAffordance } from '../lib/affordances.js';
import {
    initPeople, recordCommitment, setCommitmentStatus, commitmentsOf
} from '../lib/people.js';
import { initStats, getHome } from '../lib/stats.js';

function surfaceBot(at = new Vec3(0.5, 64, 0.5)) {
    const air = pos => ({ name: 'air', boundingBox: 'empty', position: pos, shapes: [] });
    const stone = pos => ({ name: 'stone', boundingBox: 'block', position: pos, shapes: [[0, 0, 0, 1, 1, 1]] });
    return {
        entity: { position: at, yaw: 0, height: 1.62 },
        game: { minY: -64, height: 384 },
        health: 20, food: 20, entities: {},
        inventory: { items: () => [], slots: [] },
        blockAt: pos => (Math.floor(pos.y) <= 63 ? stone(pos) : air(pos)),
        findBlocks: () => [], findBlock: () => null,
        canDigBlock: () => true, world: { raycast: () => null },
        equip: () => Promise.resolve(), dig: () => Promise.resolve(),
        setControlState: () => {}, on: () => {}, removeListener: () => {},
        pathfinder: {
            movements: { canDig: false, liquidCost: 80, allow1by1towers: false, allowParkour: false },
            goto(goal) {
                if (Number.isFinite(goal.x)) at.set(goal.x, Number.isFinite(goal.y) ? goal.y : at.y, goal.z);
                return Promise.resolve();
            },
            setGoal: () => {}
        }
    };
}

async function freshWorld() {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'lore-adopt-'));
    await initPeople(dir);
    await initStats({ entity: null }, dir).catch(() => {});
    return dir;
}

test('adopt_home is a real action the agent may choose', () => {
    assert.ok(VALID_ACTIONS.includes('adopt_home'));
});

test('the affordance is blocked until an offer has been VERIFIED by visiting', () => {
    const blocked = actionAffordance({ hasVerifiedHomeOffer: false }, 'adopt_home');
    assert.equal(blocked.ready, false);
    assert.match(blocked.blockedBy, /verified|visit/i);
    assert.equal(actionAffordance({ hasVerifiedHomeOffer: true }, 'adopt_home').ready, true);
});

test('choosing adopt_home walks to the verified offer and claims it as home', async () => {
    await freshWorld();
    recordCommitment('TeckRader', { kind: 'home', x: -98, y: 63, z: -36, what: 'their house', day: 13 });
    setCommitmentStatus('TeckRader', 0, 'accepted');
    setCommitmentStatus('TeckRader', 0, 'verified');
    const bot = surfaceBot();
    const result = await executeAction(bot, 'adopt_home', {}, {});
    assert.notEqual(result.status, 'precondition_failed');
    assert.deepEqual(getHome(), { x: -98, y: 63, z: -36 },
        'home is set — because the AGENT chose the action');
    assert.equal(commitmentsOf('TeckRader')[0].status, 'adopted');
});

test('with no verified offer, adopt_home refuses rather than inventing a home', async () => {
    await freshWorld();
    const bot = surfaceBot();
    const result = await executeAction(bot, 'adopt_home', {}, {});
    assert.equal(result.status, 'precondition_failed');
});

// THE FREE-WILL INVARIANT, structurally: verification must never adopt. This is the
// test the spec forbids inverting.
test('verification alone never sets a home — only the chosen action does', async () => {
    await freshWorld();
    recordCommitment('TeckRader', { kind: 'home', x: -98, y: 63, z: -36, what: 'their house', day: 13 });
    setCommitmentStatus('TeckRader', 0, 'accepted');
    setCommitmentStatus('TeckRader', 0, 'verified');
    assert.equal(getHome(), null,
        'a verified offer is evidence and an option — claiming it is the agent\'s decision alone');
});

test('the social modules are structurally incapable of setting a home', async () => {
    for (const file of ['trust.js', 'people.js', 'player-memory.js', 'social-signals.js']) {
        const src = await fs.readFile(new URL(`../lib/${file}`, import.meta.url), 'utf8');
        assert.doesNotMatch(src, /from '\.\/stats\.js'/,
            `${file} must not import stats.js — the free-will invariant is enforced by the import graph`);
    }
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd LORE-Agent && node --test --test-concurrency=1 test/adopt-home.test.mjs`
Expected: FAIL — `adopt_home` not in VALID_ACTIONS (first test), affordance unknown.

- [ ] **Step 3: Implement**

In `LORE-Agent/lib/actions.js`:

1. Add `'adopt_home'` to `VALID_ACTIONS` (after `'secure_home'`).
2. Add to the people.js import (actions.js does not import people.js yet — add):

```javascript
import { verifiedHomeOffer, setCommitmentStatus } from './people.js';
```

3. Add the executor case beside `case 'secure_home'`:

```javascript
            case 'adopt_home': {
                // Free will made concrete: this is the ONLY code path in the entire
                // agent that turns a player's offer into a home, and it runs only
                // when the agent chooses the action. Verification (having stood
                // there) is a precondition, never a trigger.
                const offer = verifiedHomeOffer();
                if (!offer) {
                    return failPrecondition(actionRun, step,
                        'adopt_home: no verified offered home exists — an offer must be accepted and visited first.');
                }
                await bodyNavigate(bot, new goals.GoalNear(offer.x, offer.y, offer.z, 2),
                    30000, 'adopt home').catch(() => {});
                if (bot.entity.position.distanceTo(new Vec3(offer.x, offer.y, offer.z)) > 4) {
                    return noProgressActionStep(actionRun, step,
                        'adopt_home: could not reach the offered home this attempt.', {});
                }
                await setHome({ x: offer.x, y: offer.y, z: offer.z });
                setCommitmentStatus(offer.username, offer.index, 'adopted');
                console.log(`🏡 Adopted ${offer.username}'s offered home at (${offer.x}, ${offer.y}, ${offer.z}) — my choice, their kindness.`);
                return completeActionStep(actionRun, step, { adopted: offer });
            }
```

In `LORE-Agent/lib/affordances.js`, add to `DEPENDENCIES`:

```javascript
    adopt_home: state => missing([[state.hasVerifiedHomeOffer,
        'a verified offered home (an accepted offer you have visited)']]),
```

(`KNOWN_ACTIONS` derives from `DEPENDENCIES` keys — the action-space consistency test now demands both sides, which Step 1 and this satisfy together.)

- [ ] **Step 4: Run test to verify it passes**

Run: `cd LORE-Agent && node --test --test-concurrency=1 test/adopt-home.test.mjs test/affordances.test.mjs`
Expected: PASS — including the pre-existing `the affordance list and the executor agree on the action space exactly`.

- [ ] **Step 5: Confirm no regression**

Run: `cd LORE-Agent && npm test` → `ℹ fail 0`, lint clean.

---

### Task 6: Wiring — chat, bot, planner (CONTROLLER-INLINE: these files are under concurrent human edit)

**Files:**
- Modify: `LORE-Agent/lib/chat.js`, `LORE-Agent/bot.js`, `LORE-Agent/lib/planner.js`
- Test: `LORE-Agent/test/social-wiring.test.mjs`

**Interfaces:**
- Consumes: everything above
- Produces: the live loop — log → inject → extract → verify → afford

- [ ] **Step 1: Write the failing wiring test**

Create `LORE-Agent/test/social-wiring.test.mjs`:

```javascript
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';

const chat = await fs.readFile(new URL('../lib/chat.js', import.meta.url), 'utf8');
const boot = await fs.readFile(new URL('../bot.js', import.meta.url), 'utf8');
const planner = await fs.readFile(new URL('../lib/planner.js', import.meta.url), 'utf8');

test('every chat line is logged to the player file, replies included', () => {
    assert.match(chat, /appendConversation\(/);
    const first = chat.indexOf('appendConversation(');
    const second = chat.indexOf('appendConversation(', first + 1);
    assert.ok(second > -1, 'both sides of the conversation must be logged');
});

test('the chat prompt carries the player context, budget-capped at source', () => {
    assert.match(chat, /loadPlayerContext\(/);
});

test('extraction is trigger-gated in the chat handler', () => {
    assert.match(chat, /needsExtraction\(/);
    assert.match(chat, /extractSocialSignals\(/);
    assert.match(chat, /applySignals\(/);
});

test('the boot wires player memory, gift tagging, and attack attribution', () => {
    assert.match(boot, /initPlayerMemory\(\)/);
    assert.match(boot, /createGiftTagger\(/);
    assert.match(boot, /playerCollect/);
    assert.match(boot, /recordGift\(/);
    assert.match(boot, /entityHurt/);
    assert.match(boot, /suspected_attack/);
});

test('the planner verifies commitments by arrival and offers adopt_home honestly', () => {
    assert.match(planner, /verifyCommitmentsNear\(/);
    assert.match(planner, /hasVerifiedHomeOffer/);
});

test('nothing in the wiring adopts a home on its own — the invariant holds end to end', () => {
    assert.doesNotMatch(chat, /setHome/);
    assert.doesNotMatch(boot, /setHome/);
    // planner.js may READ getHome but must never SET one.
    assert.doesNotMatch(planner, /setHome\(/);
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `cd LORE-Agent && node --test --test-concurrency=1 test/social-wiring.test.mjs`
Expected: FAIL — all but possibly the last.

- [ ] **Step 3: Wire chat.js**

Add imports:

```javascript
import { appendConversation, loadPlayerContext, rebuildHeader } from './player-memory.js';
import { needsExtraction, extractSocialSignals, applySignals } from './social-signals.js';
```

In the `bot.on('chat', ...)` handler, immediately after the existing `noteChat(...)` line:

```javascript
        const day = Math.floor((bot.time?.age ?? 0) / 24000);
        // Every line lands in the relationship file — including rate-limited ones.
        appendConversation(String(username).slice(0, MAX_NAME_CHARS), username, message, day)
            .catch(() => {});
```

In the reply prompt, insert the player context between the `describePerson` line and `Recent game chat` (extend the template):

```javascript
            const playerContext = await loadPlayerContext(String(username).slice(0, MAX_NAME_CHARS)).catch(() => '');
```

and add `${playerContext ? `\n${playerContext}\n` : ''}` into the user template right after the `describePerson(...)` interpolation.

After a successful reply (`if (clean) { ... }` block), append:

```javascript
                appendConversation(String(username).slice(0, MAX_NAME_CHARS), bot.username, clean, day)
                    .catch(() => {});
                // Acceptance heuristic (v1): an offer stands 'accepted' when LORE's
                // own reply reads as agreement. Cheap, deterministic, no extra LLM
                // call; extraction upgrades this later if it proves too loose.
                if (/\b(thank|yes|sure|i'?ll|appreciate|great|deal)\b/i.test(clean)) {
                    const { commitmentsOf, setCommitmentStatus } = await import('./people.js');
                    const cs = commitmentsOf(String(username).slice(0, MAX_NAME_CHARS));
                    const idx = cs.findIndex(c => c.status === 'offered');
                    if (idx !== -1) setCommitmentStatus(String(username).slice(0, MAX_NAME_CHARS), idx, 'accepted');
                }
```

After the reply completes (still inside `try`, after the `if (clean)` block) — trigger-gated extraction:

```javascript
            if (needsExtraction(message)) {
                const signals = await extractSocialSignals(String(username).slice(0, MAX_NAME_CHARS), message);
                const notes = applySignals(String(username).slice(0, MAX_NAME_CHARS), signals, day);
                if (notes.length) {
                    console.log(`🧑 Social memory (${username}): ${notes.join('; ')}`);
                    rebuildHeader(String(username).slice(0, MAX_NAME_CHARS)).catch(() => {});
                }
            }
```

- [ ] **Step 4: Wire bot.js**

Imports:

```javascript
import { initPlayerMemory, rebuildHeader } from './lib/player-memory.js';
import { createGiftTagger } from './lib/social-signals.js';
import { recordGift, recordEvent } from './lib/people.js';
```

After `await initPeople();`: `await initPlayerMemory();`

After the people-watcher spawn hook, add the gift/attack wiring:

```javascript
// Gifts are detected, never claimed: tag item entities that appear beside a player;
// if LORE collects a tagged item, that is a gift FROM that player. Throw-proof —
// these listeners run for every entity the protocol mentions.
bot.once('spawn', () => {
    const tagger = createGiftTagger();
    bot.on('entitySpawn', entity => {
        try {
            if (entity?.name !== 'item') return;
            const players = Object.values(bot.entities).filter(e =>
                e?.type === 'player' && e.username && e.username !== bot.username && e.position);
            tagger.noteItemSpawn(entity, players);
        } catch { /* world probe mid-load */ }
    });
    bot.on('playerCollect', (collector, collected) => {
        try {
            if (collector?.id !== bot.entity?.id) return;
            const owner = tagger.ownerOf(collected?.id);
            if (!owner) return;
            const day = Math.floor((bot.time?.age ?? 0) / 24000);
            const label = collected?.metadata?.slice(-1)[0]?.itemId != null ? 'item' : 'item';
            recordGift(owner, label, collected?.metadata ? 1 : 1, day);
            rebuildHeader(owner).catch(() => {});
        } catch { /* attribution is best-effort */ }
    });
    // A hit while a player stands in arm's reach and no mob does: suspected attack.
    // Weighted well below a kill — attribution here is heuristic by nature.
    bot.on('entityHurt', entity => {
        try {
            if (entity?.id !== bot.entity?.id) return;
            const near = Object.values(bot.entities).filter(e => e?.position
                && bot.entity.position.distanceTo(e.position) <= 4);
            const hostiles = near.some(e => e.type === 'hostile' || e.type === 'mob');
            const player = near.find(e => e.type === 'player' && e.username && e.username !== bot.username);
            if (!hostiles && player) {
                const day = Math.floor((bot.time?.age ?? 0) / 24000);
                recordEvent(player.username, 'suspected_attack', day);
                console.warn(`🧑 Took a hit with only ${player.username} in reach — remembering it as a suspected attack.`);
                rebuildHeader(player.username).catch(() => {});
            }
        } catch { /* world probe mid-load */ }
    });
});
```

**Note:** the item-name resolution from `collected.metadata` is protocol-fiddly; if a clean name is not cheaply available, record `'item'` as the label — the trust event and the gift COUNT are what matter, the label is cosmetic. Do not spend a subtask on it.

- [ ] **Step 5: Wire planner.js**

Imports: add `verifyCommitmentsNear, verifiedHomeOffer` to the existing people.js import.

In the body loop, beside the prospecting checkpoint (after an action completes):

```javascript
            // Standing at an accepted offer verifies it — the world confirms the
            // words. Verification changes what adopt_home is ALLOWED to do; it never
            // does anything itself.
            try { verifyCommitmentsNear(bot.entity.position); } catch { /* mid-respawn */ }
```

In `affordanceStateFromBot`'s context object (the planner call site), add:

```javascript
                    hasVerifiedHomeOffer: !!verifiedHomeOffer(),
```

- [ ] **Step 6: Run wiring test + full suite**

Run: `cd LORE-Agent && node --test --test-concurrency=1 test/social-wiring.test.mjs`
Expected: PASS, 6 tests.
Run: `cd LORE-Agent && npm test` → `ℹ fail 0`, lint clean.

- [ ] **Step 7: Cycle check**

Run the standard cycle script (as in prior plans) → `no cycles`.

---

## Self-Review

**Spec coverage:** files (T3), trust+asymmetry+apology cap (T1), events/commitments/gifts storage (T2), extraction+triggers+schema (T4), gift tagging (T4+T6), suspected attacks (T6), Atlas place (T4), adopt_home + affordance (T5), verification-by-arrival (T2+T6), chat log/inject (T6), budgets (T2 people line, T3 chat context), free-will invariant (T5 structural test + T6 wiring test + spec's forbidden-test rule), bands→behaviour (T2 describePerson instruction). Night-floor untouched: no task modifies drives.js — by design.

**Placeholder scan:** T3 carries an explicit "tests are the contract" note where the sketch is belt-and-braces; everything else is complete code. T6's gift item-name resolution is explicitly de-scoped to a cosmetic label.

**Type consistency:** `recordCommitment({kind,x,y,z,what,day})` (T2) matches applySignals (T4) and adopt_home (T5); `verifiedHomeOffer() -> {username,index,x,y,z}|null` consumed exactly in T5/T6; `trustOf/trustLabel(person)` consumed in T2/T3; tagger `.ownerOf(id) -> username|null` consumed in T6.

**Baseline arithmetic:** 742 + ~45 new tests ≈ 787 expected; only `fail 0` is binding.
