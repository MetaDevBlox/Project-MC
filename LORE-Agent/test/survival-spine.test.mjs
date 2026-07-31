import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { survivalDirective, HOUSE_BLOCKS } from '../lib/drives.js';

// The spine exists because a 3B model polled every 2s would not execute a multi-step
// goal: across a whole session it carried 1196 placeable blocks and never built a home.
// Code now drives the survival floor deterministically.

// Crossing the block threshold is a command, not a suggestion — the file header
// comment on chooseDirective explains why: a 3B model left free to ignore a mere
// "you may want to build a house" suggestion carried 1196 placeable blocks across
// a whole session and never once spent them. Gathering toward the threshold stays
// advisory (tested below); only the trigger itself is forced.
test('no home + enough blocks -> build the house, and it is not optional', () => {
    const d = survivalDirective({ hasHome: false, placeableBlocks: 40, food: 20, hasEdible: true });
    assert.equal(d.action, 'build_house');
    assert.notEqual(d.advisory, true, 'once resourced, starting the house must not be left to the model to ignore');
});

test('below the block threshold, gathering toward a home is still an advisory option', () => {
    const d = survivalDirective({ hasHome: false, placeableBlocks: 5, food: 20, hasEdible: true, hasPickaxe: true });
    assert.equal(d.action, 'mine_stone');
    assert.equal(d.advisory, true, 'the model keeps free will over goals while still below the material threshold');
});

test('no home + too few blocks -> gather stone', () => {
    assert.equal(survivalDirective({ hasHome: false, placeableBlocks: 5, food: 20, hasEdible: true, hasPickaxe: true }).action, 'mine_stone');
});

test('the construction-pass threshold is exact', () => {
    assert.equal(survivalDirective({ hasHome: false, placeableBlocks: HOUSE_BLOCKS - 1, food: 20, hasEdible: true, hasPickaxe: true }).action, 'mine_stone');
    assert.equal(survivalDirective({ hasHome: false, placeableBlocks: HOUSE_BLOCKS, food: 20, hasEdible: true }).action, 'build_house');
});

test('an active construction site gathers a useful batch instead of commuting after a few blocks', () => {
    const directive = survivalDirective({
        hasHome: false, hasConstructionSite: true, remainingConstructionBlocks: 40,
        placeableBlocks: 8, food: 20, hasEdible: true, hasPickaxe: true
    });
    assert.equal(directive.action, 'mine_stone');
    assert.equal(directive.advisory, false);
    assert.match(directive.reason, /construction batch/i);
});

test('the final construction trip only gathers what remains', () => {
    const base = {
        hasHome: false, hasConstructionSite: true, remainingConstructionBlocks: 7,
        food: 20, hasEdible: true, hasPickaxe: true
    };
    assert.equal(survivalDirective({ ...base, placeableBlocks: 6 }).action, 'mine_stone');
    assert.equal(survivalDirective({ ...base, placeableBlocks: 7 }).action, 'build_house');
});

test('the home-material goal respects its tool dependencies', () => {
    const base = { hasHome: false, placeableBlocks: 5, food: 20, hasEdible: true };
    assert.equal(survivalDirective(base).action, 'gather_wood');
    assert.equal(survivalDirective({ ...base, canCraftPickaxe: true }).action, 'craft_tools');
    assert.equal(survivalDirective({ ...base, hasPickaxe: true }).action, 'mine_stone');
});

test('night interrupts unfinished construction for shelter, then keeps work enclosed', () => {
    const exposed = survivalDirective({
        hasHome: false, hasConstructionSite: true, remainingConstructionBlocks: 40,
        placeableBlocks: 30, food: 20, hasEdible: true, night: true, sheltered: false
    });
    assert.equal(exposed.action, 'build_shelter');
    assert.equal(exposed.force, true, 'night shelter must be able to interrupt a committed build pass');

    assert.equal(survivalDirective({
        hasHome: false, placeableBlocks: 0, food: 20, hasEdible: true,
        night: true, sheltered: true, hasPickaxe: true
    }).action, 'idle');

    assert.equal(survivalDirective({
        hasHome: false, placeableBlocks: 0, food: 20, hasEdible: true,
        night: true, sheltered: true, canCraftPickaxe: true
    }).action, 'craft_tools');
});

test('dusk preparation returns to a known bunker or closes the tool chain first', () => {
    const base = {
        hasHome: false, placeableBlocks: 5, food: 20, hasEdible: true,
        duskSoon: true, sheltered: false
    };
    const known = survivalDirective({ ...base, temporaryShelterDistance: 32 });
    assert.equal(known.action, 'build_shelter');
    assert.deepEqual(known.args, { reuse: true });
    assert.equal(survivalDirective(base).action, 'gather_wood');
    assert.equal(survivalDirective({ ...base, canCraftPickaxe: true }).action, 'craft_tools');
    assert.equal(survivalDirective({ ...base, hasPickaxe: true }).action, 'build_shelter');
});

test('low health and hunger cannot keep an unsheltered agent ranging after dusk begins', () => {
    const directive = survivalDirective({
        hasHome: false, placeableBlocks: 3, health: 8.8, food: 6, hasEdible: false,
        duskSoon: true, sheltered: false, hasPickaxe: false, canCraftPickaxe: true,
        huntCoolingDown: true, huntRecoveryTarget: { x: 500, z: 500 }
    });
    assert.equal(directive.action, 'craft_tools');
    assert.match(directive.reason, /dusk|bunker/i);
});

test('once inside the dusk bunker it holds the verified boundary instead of oscillating outside', () => {
    const directive = survivalDirective({
        hasHome: false, hasConstructionSite: true, remainingConstructionBlocks: 26,
        placeableBlocks: 7, food: 15, hasEdible: false,
        duskSoon: true, sheltered: true, hasPickaxe: true
    });
    assert.equal(directive.action, 'idle');
    assert.match(directive.reason, /holding|boundary/i);
});

test('a hungry body already in dusk cover conserves calories', () => {
    const directive = survivalDirective({
        hasHome: false, placeableBlocks: 7, food: 8, hasEdible: false,
        duskSoon: true, sheltered: true, hasPickaxe: true
    });
    assert.equal(directive.action, 'idle');
    assert.match(directive.reason, /conserving energy/i);
});

test('nearby edible drops are recovered before another hunt', () => {
    const d = survivalDirective({
        hasHome: false, placeableBlocks: 0, health: 1.3, food: 0,
        hasEdible: false, nearbyDrops: true, nearbyEdibleDrop: true
    });
    assert.equal(d.action, 'collect_items');
    assert.match(d.reason, /safer than starting another hunt/i);
});

test('recent death recovery and safe loose loot outrank construction during daylight', () => {
    const base = { hasHome: false, placeableBlocks: 40, food: 20, hasEdible: true };
    assert.equal(survivalDirective({ ...base, recentDeath: true }).action, 'recover_items');
    assert.equal(survivalDirective({ ...base, nearbyDrops: true }).action, 'collect_items');
    assert.notEqual(survivalDirective({ ...base, recentDeath: true, night: true, sheltered: false }).action,
        'recover_items', 'night never starts the deterministic corpse run');
});

test('home exists -> null, handing free will back to the LLM', () => {
    assert.equal(survivalDirective({
        hasHome: true, homeSecure: true, placeableBlocks: 100, food: 20, hasEdible: true
    }), null);
});

test('night near a secure home still means enter it, not stop beside its wall', () => {
    const directive = survivalDirective({
        hasHome: true, homeSecure: true, homeDistance: 3,
        placeableBlocks: 20, food: 18, hasEdible: true,
        night: true, sheltered: false
    });
    assert.equal(directive.action, 'return_home');
    assert.equal(directive.force, true);
});

test('a nearby secure home outranks digging a respawn bunker', () => {
    const directive = survivalDirective({
        hasHome: true, homeSecure: true, homeDistance: 20,
        placeableBlocks: 0, food: 20, hasEdible: false,
        night: true, sheltered: false, recentRespawn: true
    });
    assert.equal(directive.action, 'return_home');
});

test('inside home, a bed skips the hostile hours', () => {
    const directive = survivalDirective({
        hasHome: true, homeSecure: true, homeDistance: 0,
        placeableBlocks: 20, food: 18, hasEdible: true,
        night: true, sheltered: true, insideHome: true,
        hasBed: true, bedReady: true
    });
    assert.equal(directive.action, 'sleep_in_bed');
    assert.equal(directive.force, true);
});

test('inside cover, night workshop tasks precede idling', () => {
    const base = {
        hasHome: true, homeSecure: true, homeDistance: 0,
        placeableBlocks: 20, food: 18, hasEdible: true,
        night: true, sheltered: true, insideHome: true,
        hasBed: false
    };
    assert.equal(survivalDirective({ ...base, canCraftBed: true }).action, 'craft_tools');
    assert.equal(survivalDirective({ ...base, rawIronReady: true }).action, 'smelt_iron');
    assert.equal(survivalDirective({ ...base, processableReady: true }).action, 'process_materials');
    assert.equal(survivalDirective({ ...base, hasPickaxe: true }).action, 'idle',
        'a surface cabin is not permission to mine through its shell');
});

test('a remote protected mine remains held safely even after a permanent home exists', () => {
    const directive = survivalDirective({
        hasHome: true, homeSecure: true, homeDistance: 30,
        placeableBlocks: 20, food: 18, hasEdible: true,
        night: true, sheltered: true, insideHome: false,
        hasBed: false, hasPickaxe: true
    });
    assert.equal(directive.action, 'idle');
});

test('daylight closes the home bed dependency with wool, or seeks sheep', () => {
    const base = {
        hasHome: true, homeSecure: true, hasBed: false,
        placeableBlocks: 20, food: 18, hasEdible: true
    };
    assert.equal(survivalDirective({ ...base, canCraftBed: true }).action, 'craft_tools');
    const wool = survivalDirective(base);
    assert.equal(wool.action, 'hunt_food');
    assert.deepEqual(wool.args, { prey: 'sheep' });
});

test('a secure home with visible damage schedules human-style maintenance', () => {
    const directive = survivalDirective({
        hasHome: true,
        homeSecure: true,
        homeMaintenanceNeeded: true,
        placeableBlocks: 0,
        food: 20,
        hasEdible: true
    });
    assert.equal(directive.action, 'maintain_home');
    assert.match(directive.reason, /vegetation|blast holes/i);
});

test('night safety outranks starvation and stops long-distance food travel', () => {
    const far = survivalDirective({
        hasHome: true, homeSecure: true, homeDistance: 180,
        placeableBlocks: 2, food: 0, hasEdible: false, night: true, sheltered: false
    });
    assert.equal(far.action, 'build_shelter');
    assert.equal(far.force, true);
    assert.match(far.reason, /too far from home/i);
});

test('an empty-handed night respawn digs in instead of entering the flee loop', () => {
    const recovery = survivalDirective({
        hasHome: true, homeSecure: false, homeDistance: 45,
        placeableBlocks: 0, food: 20, hasEdible: false,
        night: true, sheltered: false, recentRespawn: true
    });
    assert.equal(recovery.action, 'build_shelter');
    assert.equal(recovery.force, true);
    assert.match(recovery.reason, /fresh empty-handed night spawn/i);
});

test('an empty-handed respawn already underground holds instead of digging deeper', () => {
    const directive = survivalDirective({
        hasHome: false, placeableBlocks: 0, food: 20, hasEdible: false,
        night: true, sheltered: false, recentRespawn: true, underground: true,
        hasPickaxe: false, canCraftPickaxe: false
    });
    assert.equal(directive.action, 'idle');
    assert.match(directive.reason, /refusing to dig deeper/);
});

test('an open cabin is repaired in daylight before it is treated as night cover', () => {
    assert.equal(survivalDirective({
        hasHome: true, homeSecure: false, canSecureHome: true,
        placeableBlocks: 0, food: 20, hasEdible: false
    }).action, 'secure_home');
    assert.equal(survivalDirective({
        hasHome: true, homeSecure: false, canSecureHome: false,
        placeableBlocks: 0, food: 20, hasEdible: false
    }).action, 'gather_wood');
});

test('starving with NO food outranks building — get food first', () => {
    assert.equal(survivalDirective({ hasHome: false, placeableBlocks: 40, food: 5, hasEdible: false }).action, 'hunt_food');
});

test('starving but CARRYING food does not hunt — the eat reflex handles it, spine proceeds to the home goal', () => {
    assert.equal(survivalDirective({ hasHome: false, placeableBlocks: 40, food: 5, hasEdible: true }).action, 'build_house');
});

test('every directive carries a human-readable reason for the HUD', () => {
    for (const s of [
        { hasHome: false, placeableBlocks: 40, food: 20, hasEdible: true },
        { hasHome: false, placeableBlocks: 5, food: 20, hasEdible: true },
        { hasHome: false, placeableBlocks: 40, food: 5, hasEdible: false }
    ]) {
        const d = survivalDirective(s);
        assert.ok(typeof d.reason === 'string' && d.reason.length > 0);
    }
});

const planner = () => fs.readFile(new URL('../lib/planner.js', import.meta.url), 'utf-8');

test('the mind loop enforces acute directives but exposes ordinary readiness to free deliberation (wiring)', async () => {
    const src = await planner();
    const spineIdx = src.indexOf('survivalDirective({'); // the call site, not the import
    const habitIdx = src.indexOf('getHabit(sig)');
    // The DECISION llm call specifically (writeDawnJournal also calls llm.chat earlier).
    const llmIdx = src.indexOf('const raw = await llm.chat');
    assert.ok(spineIdx !== -1, 'spine is wired in');
    assert.ok(spineIdx < habitIdx, 'spine is consulted before habits');
    assert.ok(habitIdx < llmIdx, 'and both before the decision LLM call');
    assert.match(src, /if \(directive && !directive\.advisory\) \{[\s\S]*?continue; \/\/ acute safety or an existing commitment outranks deliberation/);
    assert.match(src, /SURVIVAL READINESS OPTION:[\s\S]*?possibility, not an order/,
        'safe daylight dependencies must inform rather than replace the model decision');
});

// The spine is pure and stateless by design, so it could not know that the directive
// it was about to issue had already failed 25 times in this exact spot. Live log:
//   Spine: [build_shelter] -> "build_shelter keeps accomplishing nothing" ->
//   body falls back to gather_wood -> Spine: [build_shelter] -> ... forever.
// Purity is right; the caller now passes the failure history IN as an input.
test('a directive that keeps failing is not re-issued unchanged', () => {
    const base = {
        hasHome: false, placeableBlocks: 2, food: 20, hasEdible: true,
        duskSoon: true, hasPickaxe: true, sheltered: false
    };
    assert.equal(survivalDirective(base).action, 'build_shelter');
    const stuck = survivalDirective({ ...base, failureStreaks: { build_shelter: 3 } });
    assert.notEqual(stuck.action, 'build_shelter',
        'the spine must stop demanding an action that cannot succeed here');
});

test('an exhausted directive explains itself rather than silently changing course', () => {
    const directive = survivalDirective({
        hasHome: false, placeableBlocks: 2, food: 20, hasEdible: true,
        duskSoon: true, hasPickaxe: true, failureStreaks: { build_shelter: 3 }
    });
    assert.match(directive.reason, /failed|another|elsewhere|relocat/i);
});

test('a failure streak below the limit still issues the directive', () => {
    const directive = survivalDirective({
        hasHome: false, placeableBlocks: 2, food: 20, hasEdible: true,
        duskSoon: true, hasPickaxe: true, failureStreaks: { build_shelter: 1 }
    });
    assert.equal(directive.action, 'build_shelter');
});

test('a streak on one action never suppresses a different directive', () => {
    const directive = survivalDirective({
        hasHome: false, placeableBlocks: 2, food: 5, hasEdible: false,
        failureStreaks: { build_shelter: 9 }
    });
    assert.equal(directive.action, 'hunt_food');
});

// Acute night safety is not negotiable. A body outside in the dark must keep trying
// to make cover even if the last few attempts failed — the alternative is standing
// still among mobs, which is how the agent died repeatedly before the spine existed.
test('a forced night-safety directive survives its own failure streak', () => {
    const directive = survivalDirective({
        hasHome: false, placeableBlocks: 8, food: 20, hasEdible: true,
        night: true, sheltered: false, failureStreaks: { build_shelter: 9 }
    });
    assert.equal(directive.action, 'build_shelter');
    assert.equal(directive.force, true);
});

// Loot pickup is opportunistic; making night cover is time-critical. Ordering them
// the other way round produced a live oscillation, because `nearbyDrops` is
// suppressed while a collecting action is already the intent:
//   spine -> collect_items ; intent becomes collect_items
//   -> nearbyDrops now false -> spine -> build_shelter ; intent changes
//   -> nearbyDrops true again -> spine -> collect_items ...
// Neither job ever finished. Dusk shelter must hold its priority over loose items.
test('approaching dusk without cover outranks picking up loose drops', () => {
    const directive = survivalDirective({
        hasHome: false, placeableBlocks: 2, food: 20, hasEdible: true,
        duskSoon: true, sheltered: false, hasPickaxe: true,
        nearbyDrops: true
    });
    assert.equal(directive.action, 'build_shelter');
});

test('night without cover outranks picking up loose drops', () => {
    const directive = survivalDirective({
        hasHome: false, placeableBlocks: 8, food: 20, hasEdible: true,
        night: true, sheltered: false, nearbyDrops: true
    });
    assert.equal(directive.action, 'build_shelter');
});

test('in safe daylight with cover in hand, loose drops are still worth collecting', () => {
    const directive = survivalDirective({
        hasHome: false, placeableBlocks: 40, food: 20, hasEdible: true,
        duskSoon: false, night: false, nearbyDrops: true
    });
    assert.equal(directive.action, 'collect_items');
});

// Food on the ground is different: starving beats sheltering, and eating is fast.
test('edible drops still outrank shelter when there is nothing else to eat', () => {
    const directive = survivalDirective({
        hasHome: false, placeableBlocks: 2, food: 4, hasEdible: false,
        duskSoon: true, sheltered: false, nearbyEdibleDrop: true
    });
    assert.equal(directive.action, 'collect_items');
});

// The exhaustion gate substituted `explore` for any directive that kept failing. But
// explore shares gather_wood's precondition (both surface-recover first), so when the
// blocker was "buried underground" the substitute failed identically — and because
// the outcome window is only 6 entries, gather_wood's streak decayed below the limit
// and the spine handed it straight back. Live result, forever:
//   Spine: [gather_wood] -> fails 3x -> Spine: [explore] -> fails 3x -> [gather_wood]
// A replacement that is ALSO failing is not a relocation, it is the other half of a
// loop.
test('an exhausted directive is not replaced by an action that is failing too', () => {
    const directive = survivalDirective({
        hasHome: false, placeableBlocks: 2, food: 20, hasEdible: true,
        hasPickaxe: false, canCraftPickaxe: false,
        failureStreaks: { gather_wood: 3, explore: 3 }
    });
    assert.notEqual(directive?.action, 'explore',
        'substituting a co-failing action produces an oscillation, not an escape');
});

test('with the substitute healthy, relocation still happens', () => {
    const directive = survivalDirective({
        hasHome: false, placeableBlocks: 2, food: 20, hasEdible: true,
        hasPickaxe: false, canCraftPickaxe: false,
        failureStreaks: { gather_wood: 3 }
    });
    assert.equal(directive.action, 'explore');
});

test('when both the directive and its substitute are exhausted, the mind takes over', () => {
    const directive = survivalDirective({
        hasHome: false, placeableBlocks: 2, food: 20, hasEdible: true,
        hasPickaxe: false, canCraftPickaxe: false,
        failureStreaks: { gather_wood: 5, explore: 5 }
    });
    assert.equal(directive, null,
        'the deterministic spine has run out of ideas and must hand back free will');
});

// The upstream cause of the hours-long strand: the agent mined until its only pickaxe
// snapped at Y=37, then could not mine, could not craft (wood is on the surface), and
// could not climb out. A tool about to break underground is a time-critical dependency
// exactly like nightfall — the window to act closes when the tool does.
test('a nearly-spent last pickaxe underground sends the agent up for wood', () => {
    const directive = survivalDirective({
        hasHome: false, placeableBlocks: 375, food: 20, hasEdible: true,
        hasPickaxe: true, underground: true, toolCritical: true
    });
    assert.equal(directive.action, 'gather_wood');
    assert.match(directive.reason, /break|spent|strand|replace/i);
});

test('a healthy pickaxe underground is left to get on with its work', () => {
    const directive = survivalDirective({
        hasHome: false, placeableBlocks: 375, food: 20, hasEdible: true,
        hasPickaxe: true, underground: true, toolCritical: false
    });
    assert.notEqual(directive?.action, 'gather_wood',
        'a healthy tool is not a reason to abandon the shaft');
});

// Acute survival still outranks equipment: starving with a worn tool means eat first.
test('starvation still outranks a failing tool', () => {
    const directive = survivalDirective({
        hasHome: false, placeableBlocks: 375, food: 3, hasEdible: false,
        hasPickaxe: true, underground: true, toolCritical: true
    });
    assert.equal(directive.action, 'hunt_food');
});

test('night cover still outranks a failing tool', () => {
    const directive = survivalDirective({
        hasHome: false, placeableBlocks: 375, food: 20, hasEdible: true,
        hasPickaxe: true, night: true, sheltered: false, toolCritical: true
    });
    assert.equal(directive.action, 'build_shelter');
});

// THE OVERNIGHT DESCENT. At 1 HP and 0 food, the night-sheltered branch kept issuing
// mine_tunnel ("widening the bunker, DESCENDING toward stone") — so the agent dug from
// Y:38 down to Y:13 while starving, and dawn found it deeper than it had ever been,
// with the surface and every animal on it 50 blocks up. Food cannot be fixed at night
// anyway; the cheapest thing a starving body can do with the dark hours is not make
// morning harder.
test('a starving body in night cover holds instead of digging deeper', () => {
    const directive = survivalDirective({
        hasHome: false, placeableBlocks: 40, food: 0, hasEdible: false,
        night: true, sheltered: true, hasPickaxe: true
    });
    assert.equal(directive.action, 'idle');
    assert.notEqual(directive.action, 'mine_tunnel', 'descending while starving digs the trap deeper');
});

test('a fed body in emergency night cover preserves the verified boundary', () => {
    const directive = survivalDirective({
        hasHome: false, placeableBlocks: 40, food: 18, hasEdible: true,
        night: true, sheltered: true, hasPickaxe: true
    });
    assert.equal(directive.action, 'idle', 'emergency cover remains physically unchanged through the night');
});

// Relocating to a new food sector is meaningless underground — the blocker is the
// ceiling, not the sector. hunt_food itself climbs first, so it IS the recovery.
test('a buried hunt cooldown hunts upward instead of relocating sideways', () => {
    const directive = survivalDirective({
        hasHome: false, placeableBlocks: 2, food: 4, hasEdible: false,
        huntCoolingDown: true, huntRecoveryTarget: { x: 200, z: -30 },
        underground: true
    });
    assert.equal(directive.action, 'hunt_food',
        'hunt_food surfaces first — that is the actual recovery underground');
});

test('an on-surface hunt cooldown still relocates to a fresh sector', () => {
    const directive = survivalDirective({
        hasHome: false, placeableBlocks: 2, food: 4, hasEdible: false,
        huntCoolingDown: true, huntRecoveryTarget: { x: 200, z: -30 },
        underground: false
    });
    assert.equal(directive.action, 'explore', 'on the surface the sector genuinely matters');
});

// FROM THE SECOND LIVE RUN. The agent died to a skeleton, respawned naked at 1 HP,
// and the spine immediately sent it on a "daylight corpse run" — at dusk, to a death
// site 40 blocks underground, with the killer still camped on the corpse. A run that
// STARTS in late dusk ARRIVES in the dark. The gate said "not night", which was true
// for exactly the walk over.
test('a corpse run is not started at dusk — it would arrive in the dark', () => {
    const directive = survivalDirective({
        hasHome: false, placeableBlocks: 2, food: 20, hasEdible: true,
        night: false, duskSoon: true, recentDeath: true, hasPickaxe: true
    });
    assert.notEqual(directive?.action, 'recover_items',
        'the walk over eats the remaining light; the fight happens at night');
});

test('a morning corpse run still happens — drops despawn', () => {
    const directive = survivalDirective({
        hasHome: false, placeableBlocks: 2, food: 20, hasEdible: true,
        night: false, duskSoon: false, recentDeath: true
    });
    assert.equal(directive.action, 'recover_items');
});

// Dead branches in the survival tree are worse than dead code elsewhere: the file
// reads as though the agent has an option it can never take. Two `mine_tunnel`
// branches sat behind guards identical to the `idle` branches immediately above
// them — the night one and the dusk one — so the tree documented night bunker work
// that had been superseded and could never run.
test('no branch of the survival decision tree is unreachable', async () => {
    const source = await fs.readFile(new URL('../lib/drives.js', import.meta.url), 'utf8');
    const lines = source.split(/\r?\n/);
    const unreachable = [];

    for (let i = 0; i < lines.length; i++) {
        const guard = lines[i].match(/^(\s*)if \((.+)\) \{$/);
        if (!guard) continue;
        const [, indent, condition] = guard;
        let returns = false;
        for (let j = i + 1; j < lines.length; j++) {
            const line = lines[j];
            if (!line.trim()) continue;
            const lineIndent = line.match(/^\s*/)[0];
            if (lineIndent.length < indent.length) break;        // scope closed
            if (lineIndent.length > indent.length) {
                if (/\breturn\b/.test(line)) returns = true;
                continue;
            }
            const sibling = line.match(/^(\s*)if \((.+)\) \{$/);
            if (sibling && sibling[2] === condition && returns) {
                unreachable.push(`line ${j + 1}: if (${condition}) can never be reached — `
                    + `line ${i + 1} shares its guard and always returns`);
            }
            if (!/^\s*\}/.test(line)) break;                      // no longer a sibling chain
        }
    }

    assert.deepEqual(unreachable, [], unreachable.join('\n'));
});
