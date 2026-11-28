# Task 6 brief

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
