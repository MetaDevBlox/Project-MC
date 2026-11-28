# Task 4 brief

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
