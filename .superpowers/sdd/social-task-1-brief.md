# Task 1 brief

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
