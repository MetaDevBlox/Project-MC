# Task 2 brief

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
