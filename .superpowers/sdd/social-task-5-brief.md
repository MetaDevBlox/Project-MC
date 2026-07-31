# Task 5 brief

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
