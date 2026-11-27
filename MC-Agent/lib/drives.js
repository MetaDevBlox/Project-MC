// Readiness Drives: the agent's standing desire to be prepared. Code-only standards
// checked every 10s — gaps become "Need:" lines in the mind's prompt, and gaps that
// are closable by crafting alone trigger craft_tools directly when it's safe.
// Never overrides combat, flight, or emergencies.

import { nearestHostile } from './telemetry.js';
import {
    invItem, invCount, armorOwnedCount, edibleCount, bedRecipeFor,
    CONSTRUCTION_BATCH_BLOCKS
} from './actions.js';
import { buildableStock } from './materials.js';
import { getHome } from './stats.js';
import {
    readinessDependencyAction, SURVIVAL_THRESHOLDS, currentStateRevision
} from './survival-control.js';
import { inventoryFull } from './inventory-policy.js';

const TICK_MS = 10000;
// Minimum stock for one persistent construction pass. This is not the cost of a
// whole house; the locked site records honest material shortfalls across passes.
export const HOUSE_BLOCKS = CONSTRUCTION_BATCH_BLOCKS;

// THE SURVIVAL SPINE — the deterministic decision that outranks habits and the flaky
// LLM chooser. A 3B model polled every 2s does not reliably execute a multi-step goal:
// across a whole session it carried 1196 placeable blocks and never once built a home,
// oscillating between mining actions and reciting survival aphorisms. So code drives the
// survival FLOOR; the LLM keeps its free will for everything ABOVE it. It also handles
// time-sensitive body competence (night safety, corpse recovery, loose-item pickup),
// then returns null so the mind's LLM takes the wheel.
//
// Pure and side-effect free so it is trivially testable. Acute emergencies (drowning,
// low health, fleeing) are handled by the reflex layer ABOVE this with force:true, so
// the spine does not duplicate them.
// How many times a deterministic directive may fail in a row before the spine stops
// demanding it. The spine is pure and stateless by design — which meant it could not
// know that the directive it was about to issue had already failed 25 times in this
// exact spot. Live log, repeating until the session ended:
//   Spine: [build_shelter] -> "build_shelter keeps accomplishing nothing"
//   -> body falls back to gather_wood -> Spine: [build_shelter] -> ...
// Purity was the right instinct; the fix is to pass the history in as an input
// rather than to make the function remember things itself.
export const DIRECTIVE_FAILURE_LIMIT = 3;
// Acute safety earns far more patience than ordinary work — but not infinite.
//
// Forced directives used to be exempt from exhaustion entirely, and every unbounded
// loop in the 2026-08-01 audit was a forced one: surface recovery demanding explore,
// night demanding build_shelter. `force` bypasses the DWELL TIMER; it cannot
// overcome a precondition the executor refuses on, so forcing such an action simply
// repeats it at loop speed with no path out.
export const FORCED_DIRECTIVE_FAILURE_LIMIT = 8;

export function survivalDirective(state) {
    const directive = chooseDirective(state);
    if (!directive) return null;
    if (directive.advisory) return directive;
    const streak = state.failureStreaks?.[directive.action] ?? 0;
    // A body outside at night must keep trying to make cover — standing among mobs
    // is strictly worse than a shelter attempt that might fail again. So forced work
    // is retried well past the ordinary limit, and only then reconsidered.
    if (directive.force) {
        // Retrying a shelter attempt that FAILED is right — conditions change, and
        // standing among mobs is worse. But an executor that REFUSED to start cannot
        // be forced past its precondition, so those alone exhaust a forced directive.
        const refused = state.refusalStreaks?.[directive.action] ?? 0;
        if (refused < FORCED_DIRECTIVE_FAILURE_LIMIT) return directive;
    } else if (streak < DIRECTIVE_FAILURE_LIMIT) return directive;
    // Exhausted here. Relocating is the honest response: the evidence is about THIS
    // spot, not about the action being wrong everywhere.
    //
    // But only if relocating is actually working. explore shares its first step with
    // most resource actions (both surface-recover before doing anything), so when the
    // real blocker is "buried underground" the substitute fails identically. Handing
    // out a co-failing action produced a permanent two-stroke loop, because the
    // 6-entry outcome window let the original streak decay and the spine handed it
    // straight back:  gather_wood x3 -> explore x3 -> gather_wood x3 -> ...
    const substitute = 'explore';
    const substituteStreak = state.failureStreaks?.[substitute] ?? 0;
    if (directive.action === substitute || substituteStreak >= DIRECTIVE_FAILURE_LIMIT) {
        // Nothing deterministic is left to try. Hand the wheel to the mind rather
        // than cycling two actions that are both already failing.
        return null;
    }
    return {
        action: substitute,
        args: { safeGround: true },
        reason: `${directive.action} has failed ${streak} times in a row here — relocating instead of demanding it again`
    };
}

function chooseDirective({
    hasHome,
    hasConstructionSite = false,
    shellNearlyDone = false,
    forageNearby = false,
    remainingConstructionBlocks = null,
    placeableBlocks,
    food,
    health = 20,
    hasEdible,
    night = false,
    sheltered = false,
    insideHome = false,
    homeInteriorPresent = false,
    hasBed = true,
    bedReady = false,
    canCraftBed = false,
    usefulCraftReady = false,
    rawIronReady = false,
    processableReady = false,
    hasPickaxe = false,
    canCraftPickaxe = false,
    duskSoon = false,
    temporaryShelterDistance = null,
    recentDeath = false,
    nearbyDrops = false,
    nearbyEdibleDrop = false,
    finishHomeNow = false,
    huntCoolingDown = false,
    huntRecoveryTarget = null,
    mineCoolingDown = false,
    // NOTE: there is deliberately no mineRecoveryTarget. Unlike failed hunts, repeated
    // local mining failures are advisory evidence rather than a forced regional
    // relocation — see the named regression in recovery-regressions.test.mjs. A
    // vestigial parameter was still being computed and passed here long after that
    // decision; the linter found it unused and it has been removed rather than wired
    // in, which would have silently reversed the design.
    homeDistance = null,
    homeSecure = false,
    // A persisted home is not proof that its fixtures were ever inspected. Once
    // the body is safely in daylight and far away, one deterministic return is
    // required to turn that unknown into physical evidence.
    homeVerificationNeeded = false,
    canSecureHome = false,
    homeMaintenanceNeeded = false,
    recentRespawn = false,
    underground = false,
    shelterSiteCoolingDown = false,
    toolCritical = false,
    inWater = false,
    surfaceRecoveryActive = false,
    readiness = null,
    // The food policy's verdict on whether held food may be spent right now. Without
    // it the readiness gate can demand an impossible meal — see the eighty-minute
    // idle deadlock in test/eat-reserve-deadlock.test.mjs.
    canEatNow = true,
    // Consumed by survivalDirective's exhaustion gate above, not by the choice itself.
    // (refusalStreaks is read there too, straight off `state`, and is deliberately
    // not destructured here — chooseDirective has no use for it.)
    failureStreaks = {}
}) {
    // On Normal difficulty starvation has already bottomed out at 1 HP. If the
    // physically complete cabin is under our feet, daylight is clear, and only
    // fixtures remain, finish that short safe job before leaving shelter behind.
    if (!hasHome && finishHomeNow) {
        if (readiness?.canBuildHouse === false) return readinessDependencyAction(readiness, { canEatNow });
        return {
            action: 'build_house',
            reason: 'standing safely at the finished cabin in daylight — installing its final home fixtures',
            force: true
        };
    }
    // Night is a state transition, not just prompt flavor. The first live trial
    // continued an unfinished cabin until mobs arrived, then spent the whole night
    // in flee loops. A verified home is the destination; before one exists, a tiny
    // sealed bivouac is the survival floor. Once sealed, stay enclosed until dawn.
    if (night) {
        if (sheltered) {
            // A verified room plus a bed is the safest and most productive night:
            // sleeping removes the hostile window and establishes the respawn point.
            if (insideHome && bedReady) {
                return {
                    action: 'sleep_in_bed',
                    reason: 'inside the secure home with a bed available - sleeping through the hostile hours',
                    force: true
                };
            }
            if (canCraftBed || usefulCraftReady) {
                return {
                    action: 'craft_tools',
                    reason: canCraftBed
                        ? 'safe indoors with wool and planks ready - crafting the bed that will skip future nights'
                        : 'safe under cover with useful equipment recipes ready - using the night for workshop tasks'
                };
            }
            if (rawIronReady) {
                return {
                    action: 'smelt_iron',
                    reason: 'safe under cover with raw iron, fuel, and a furnace - processing ore during the night'
                };
            }
            if (processableReady) {
                return {
                    action: 'process_materials',
                    reason: 'safe under cover with furnace work ready - cooking food or refining building material during the night'
                };
            }
            // Starving in night cover: HOLD. mine_tunnel is the only other sheltered
            // night job and it DESCENDS — the live overnight run dug from Y:38 to
            // Y:13 at 0 food and 1 HP, so dawn found the body deeper than it had
            // ever been, with the surface (and every animal on it) 50 blocks up.
            // Food cannot be fixed at night; the cheapest use of the dark hours is
            // not making morning harder.
            if (food < 10 && !hasEdible) {
                return {
                    action: 'idle',
                    reason: 'starving inside night cover — holding position so dawn starts as close to the surface as possible'
                };
            }
            // Night bunker mining USED to live here, and it is deliberately gone: a
            // sealed cocoon is only as safe as its boundary, and mine_tunnel's job is
            // to open that boundary and descend. Holding replaced it (see the
            // starvation note above), which left the mine_tunnel branch behind an
            // identical guard and therefore unreachable — the tree advertised an
            // option the agent could never take. Stone is a daylight errand.
            if (!insideHome && hasPickaxe && !recentRespawn) {
                return {
                    action: 'idle',
                    reason: 'verified emergency cover is complete - holding its boundary intact until daylight'
                };
            }
            if (!insideHome && canCraftPickaxe && !recentRespawn) {
                return {
                    action: 'craft_tools',
                    reason: 'safe in the bunker with enough wood — preparing the pickaxe needed for productive night excavation'
                };
            }
            return { action: 'idle', reason: 'night cover is secure but useful enclosed work is not yet possible — conserving health until daylight' };
        }
        // `underground` (needsSurfaceRecovery) is also true while actually submerged,
        // so the sealing-blocks rule below used to force a drowning agent to hold
        // perfectly still. Walling in does not help here — the danger is water already
        // in the cell, not open rock — so this must be checked first and unconditionally:
        // even a well-stocked agent cannot block-place its way out of drowning.
        if (inWater) {
            return {
                action: 'explore',
                args: { safeGround: true },
                reason: 'submerged with no dry ground here — swimming and carving toward the surface instead of holding position',
                force: true
            };
        }
        // A dry below-surface cavity is not the same as a verified shelter, but after
        // the bounded construction attempts have physically failed it can still be
        // the safest available cover. Reissuing forced build_shelter forever recreates
        // the exact build_shelter -> idle loop this spine exists to prevent.
        if (underground
            && ((failureStreaks.build_shelter ?? 0) >= DIRECTIVE_FAILURE_LIMIT
                || shelterSiteCoolingDown)) {
            const failedAttempts = Math.max(
                failureStreaks.build_shelter ?? 0,
                shelterSiteCoolingDown ? DIRECTIVE_FAILURE_LIMIT : 0
            );
            return {
                action: 'idle',
                args: { safestAvailableCavity: true },
                reason: `shelter construction failed ${failedAttempts} times; holding the safest available dry cavity until a physical reevaluation trigger`,
                force: true
            };
        }
        if (underground && placeableBlocks === 0) {
            return {
                action: 'idle',
                reason: 'already below the surface without stable sealing blocks - refusing to dig deeper and holding the cavity until daylight recovery',
                force: true
            };
        }
        if (hasHome && homeSecure && (!Number.isFinite(homeDistance) || homeDistance <= 48)) {
            return { action: 'return_home', reason: 'night has fallen — returning to the verified home', force: true };
        }
        if (recentRespawn) {
            return {
                action: 'build_shelter',
                reason: 'fresh empty-handed night spawn — cutting immediate cover instead of running through mobs',
                force: true
            };
        }
        return {
            action: 'build_shelter',
            reason: hasHome && !homeSecure
                ? 'the cabin entrance is not mob-secure — making sealed cover before attempting repairs in daylight'
                : 'too far from home after dark — making a temporary shelter instead of a lethal night crossing',
            force: true
        };
    }
    // Once an upward escape has begun, retain it across action boundaries until the
    // body verifies stable open terrain. Food and exploration targets remain waiting;
    // accepting either in the cave recreated the live Y75 -> Y34 oscillation.
    if (surfaceRecoveryActive) {
        return {
            action: 'explore',
            args: { safeGround: true, survivalRecovery: true },
            reason: 'surface recovery is in progress - preserving every gained level until stable grass is verified',
            force: true
        };
    }
    if (nearbyEdibleDrop) {
        return {
            action: 'collect_items',
            reason: 'edible food is already on the ground nearby — recovering it is safer than starting another hunt'
        };
    }
    // Once the dusk window opens, beginning or continuing a regional food search is
    // no longer a survival action: it spends the remaining light and strands the
    // body wherever the search ends. Secure a reusable site first; hunger recovery
    // resumes at dawn. A loose edible already underfoot remains the one bounded
    // exception above.
    if (!hasHome && duskSoon && !sheltered
        && underground
        && ((failureStreaks.build_shelter ?? 0) >= DIRECTIVE_FAILURE_LIMIT
            || shelterSiteCoolingDown)) {
        const failedAttempts = Math.max(
            failureStreaks.build_shelter ?? 0,
            shelterSiteCoolingDown ? DIRECTIVE_FAILURE_LIMIT : 0
        );
        return {
            action: 'idle',
            args: { safestAvailableCavity: true },
            reason: `dusk shelter attempts failed ${failedAttempts} times; remaining in the safest available dry cavity instead of relocating into darkness`,
            force: true
        };
    }
    if (!hasHome && duskSoon && !sheltered) {
        if (Number.isFinite(temporaryShelterDistance) && temporaryShelterDistance <= 64) {
            return {
                action: 'build_shelter',
                args: { reuse: true },
                reason: `dusk is approaching - returning to the prepared bunker ${Math.round(temporaryShelterDistance)} blocks away before hostiles emerge`
            };
        }
        if (hasConstructionSite && shellNearlyDone && placeableBlocks > 0) {
            if (readiness?.canBuildHouse === false) return readinessDependencyAction(readiness, { canEatNow });
            return {
                action: 'build_house',
                reason: 'the shell is nearly closed - finishing it is faster than digging, and the house itself is tonight\'s cover'
            };
        }
        if (!hasPickaxe) {
            return canCraftPickaxe
                ? { action: 'craft_tools', reason: 'dusk is approaching - turning held wood into a pickaxe before entering the night bunker' }
                : { action: 'gather_wood', reason: 'dusk is approaching and the tool chain lacks wood - securing the minimum supply before sheltering' };
        }
        return {
            action: 'build_shelter',
            reason: 'dusk is approaching with tools ready - establishing a reusable underground bunker before hostiles emerge'
        };
    }
    if (!hasHome && duskSoon && sheltered) {
        // Once the dusk bunker is secured, do not resume a surface quarry or start a
        // food expedition. The live loop was: mine_stone steps outside ->
        // build_shelter returns inside -> repeat, burning three hunger points without
        // gaining the cabin batch. Keep the same productive enclosed work used after
        // night fully arrives.
        if (food < 10 && !hasEdible) {
            return {
                action: 'idle',
                reason: 'hungry inside dusk cover — conserving energy until daylight food recovery'
            };
        }
        // Same supersession as the night branch: holding the sealed boundary replaced
        // enclosed dusk mining, leaving an unreachable mine_tunnel behind an identical
        // guard. Removed rather than left as documentation of a path that cannot run.
        if (hasPickaxe && !recentRespawn) {
            return {
                action: 'idle',
                reason: 'verified dusk cover is complete - holding its boundary intact until daylight'
            };
        }
        if (canCraftPickaxe && !recentRespawn) {
            return {
                action: 'craft_tools',
                reason: 'dusk cover is secured and the pickaxe ingredients are held — preparing for enclosed excavation'
            };
        }
        return {
            action: 'idle',
            reason: 'dusk cover is secured but no safe enclosed work is available — conserving energy until daylight'
        };
    }
    // Food is also recovery medicine: below 18 hunger the body cannot regenerate.
    // A badly injured agent must secure calories before construction even when it
    // is not yet conventionally "starving". Night cover still wins above.
    const needsHealingCalories = health < 10 && food < 18;
    if ((food < 10 || needsHealingCalories) && !hasEdible) {
        // Food that stands still beats food that runs away, and unlike hunting it
        // still works when no animal exists at all — the case that actually killed
        // the agent: 59 hunt_food attempts, "no prey within 48 blocks" every time,
        // zero food obtained, dead at food 0 holding 222 cobblestone.
        if (forageNearby) {
            return {
                action: 'forage',
                reason: needsHealingCalories
                    ? 'badly injured and short of calories — taking the ripe food growing within reach'
                    : 'starving, and there is ripe food growing within reach — picking it'
            };
        }
        // Underground, "relocate to a fresh food sector" is a lie: the blocker is the
        // ceiling, not the sector. The live run rotated through 25+ sectors hundreds
        // of blocks out (X:203, X:-229...) while the body could not move one block
        // sideways. hunt_food climbs to the surface FIRST, so underground it IS the
        // relocation — let it run instead of preempting it.
        if (huntCoolingDown && !underground) {
            const target = huntRecoveryTarget
                && Number.isFinite(huntRecoveryTarget.x)
                && Number.isFinite(huntRecoveryTarget.z)
                ? { x: huntRecoveryTarget.x, z: huntRecoveryTarget.z, safeGround: true }
                : { safeGround: true };
            return {
                action: 'explore',
                args: target,
                reason: 'recent hunts repeatedly failed — relocating in daylight before trying a different safe food target'
            };
        }
        return {
            action: 'hunt_food',
            reason: needsHealingCalories
                ? 'badly injured without enough hunger reserve to regenerate — finding food in daylight'
                : 'starving with no food — hunting in daylight'
        };
    }
    // Drops at a recent death are time-sensitive, but an exposed night corpse run
    // is not worth another death — and neither is one STARTED at dusk, which is the
    // same run wearing a daylight label: the walk over eats the remaining light and
    // the fight over the corpse happens in the dark. Live evidence: a fresh 1 HP
    // respawn was sent on a "daylight corpse run" to a site 40 blocks underground at
    // dusk, with the killer skeleton still camped on the drop.
    if (!night && !duskSoon && recentDeath) {
        return { action: 'recover_items', reason: 'daylight corpse run — recovering the items from my recent death' };
    }
    // Once surface recovery has released the body, a permanent home that has never
    // been physically rechecked outranks ordinary tool errands. This remains true
    // when the body is already nearby: being beside the wall (or inside a different
    // temporary bunker) is not proof, and letting the model choose upgrade/gather
    // work there erased the only return attempt indefinitely. If another action has
    // already carried the body through the doorway, issue one return_home pass too:
    // the executor closes the door, inspects fixtures, and records the physical
    // cabin-entry milestone. Without this sibling branch, an accidental but valid
    // entry could leave the persisted verification state unknown forever.
    if (hasHome && homeVerificationNeeded && (insideHome || homeInteriorPresent)) {
        return {
            action: 'return_home',
            reason: 'already standing inside the unverified permanent home - closing the door and recording physical fixture evidence',
            force: true
        };
    }
    if (hasHome && homeVerificationNeeded
        && Number.isFinite(homeDistance) && !insideHome
        // Surface-recovery classification can remain true under a completed
        // roof/raised apron even after the body is already beside the doorway.
        // A nearby permanent home is the safe, bounded way out of that state;
        // do not let the classification suppress the only verification pass.
        && (!underground || homeDistance <= 8)) {
        return {
            action: 'return_home',
            reason: 'the permanent home has never been physically rechecked - returning in daylight to verify its shell and fixtures',
            force: true
        };
    }
    // A tool about to break underground is a closing window, exactly like nightfall.
    // The live strand: the agent mined until its only pickaxe snapped at Y=37, and was
    // then unable to mine, unable to craft a replacement (wood is on the SURFACE), and
    // unable to climb out. It sat there for hours holding 375 cobblestone. Ordered
    // BELOW starvation and night cover — both kill faster — but above ordinary work,
    // because once the tool is gone the option to fix it goes with it.
    if (toolCritical && underground) {
        return {
            action: 'gather_wood',
            reason: 'the last pickaxe is nearly spent and breaking it down here would strand me — surfacing for wood to replace it'
        };
    }
    // Nearby loose items are already-earned resources (including creeper blast
    // drops). Picking them up is body competence, not a creative goal for the SLM —
    // but only once night cover is not the pressing question.
    if (!night && nearbyDrops) {
        return { action: 'collect_items', reason: 'useful dropped items are nearby and the area is clear — collecting them' };
    }
    if (hasHome && !homeSecure) {
        return canSecureHome
            ? { action: 'secure_home', reason: 'the cabin is built but its open entrance is unsafe — installing a wooden door' }
            : { action: 'gather_wood', reason: 'the cabin needs a wooden door before it is safe at night — gathering two logs' };
    }
    if (hasHome && !hasBed) {
        if (canCraftBed) {
            return {
                action: 'craft_tools',
                reason: 'the secure home has no bed, and three wool plus planks are held - crafting one before the next night'
            };
        }
        return {
            action: 'hunt_food',
            args: { prey: 'sheep' },
            reason: 'the secure home still needs a bed - seeking sheep for wool while daylight makes travel safe'
        };
    }
    if (hasHome && homeMaintenanceNeeded) {
        return {
            action: 'maintain_home',
            reason: 'the home grounds or interior are damaged — clearing vegetation and levelling blast holes'
        };
    }
    if (!hasHome && mineCoolingDown) {
        return {
            action: 'explore',
            advisory: true,
            reason: 'the current stone targets failed repeatedly; reconsider the local approach using visible evidence, without assuming the whole region is poor'
        };
    }
    // In safe daylight, gathering toward a home is still a readiness option — the
    // model may pursue a different goal, site, route, or architecture while below
    // the material threshold. But once enough blocks are actually in hand, leaving
    // the trigger itself advisory was the bug: a 3B model polled every 2s carried
    // 1196 placeable blocks and 215 blocks across five days without spending them,
    // because "you may want to build a house" competed with everything else it
    // could say instead and never won. Crossing the threshold is a command, same
    // as the tool-dependency steps above it; the model keeps its free will over
    // site, route, and architecture, just not over whether to start at all.
    if (!hasHome) {
        const remaining = Number.isFinite(remainingConstructionBlocks)
            ? Math.max(0, remainingConstructionBlocks)
            : null;
        const target = hasConstructionSite && remaining !== null
            ? Math.min(HOUSE_BLOCKS, remaining)
            : HOUSE_BLOCKS;
        const ready = target === 0 || placeableBlocks >= target;
        if (ready) {
            if (readiness?.canBuildHouse === false) return readinessDependencyAction(readiness, { canEatNow });
            return { action: 'build_house', reason: hasConstructionSite
                ? `construction batch ready (${placeableBlocks} blocks; ${remaining ?? 'unknown'} cabin cells remain)`
                : `I have ${placeableBlocks} blocks — establishing a persistent home site` };
        }
        if (!hasPickaxe) {
            return canCraftPickaxe
                ? { action: 'craft_tools', reason: 'the next material step needs a pickaxe and the required wood is already held — crafting before mining' }
                : { action: 'gather_wood', reason: 'the material plan depends on a pickaxe, so securing the wood tool chain comes before mining' };
        }
        return { action: 'mine_stone', advisory: !hasConstructionSite, reason: hasConstructionSite
            ? `gathering a useful construction batch (${placeableBlocks}/${target}; ${remaining} cabin cells remain)`
            : `gathering material for a home (${placeableBlocks}/${HOUSE_BLOCKS}) — dirt underfoot counts and needs no pickaxe` };
    }
    // Survival floor met and no time-sensitive recovery work — hand the wheel
    // back to the LLM (free will).
    return null;
}

export function forwardPlanningLine({
    hasHome = false,
    timeOfDay = 0,
    hasPickaxe = false,
    canCraftPickaxe = false,
    temporaryShelterDistance = null,
    food = 20,
    health = 20
} = {}) {
    if (hasHome) return 'FORESIGHT: A verified home exists; choose the next goal freely while maintaining food, tools, and a safe return before night.';
    const untilHostile = timeOfDay < 12500 ? Math.max(0, 12500 - timeOfDay) : 0;
    const shelter = Number.isFinite(temporaryShelterDistance)
        ? `A reusable bunker is ${Math.round(temporaryShelterDistance)} blocks away.`
        : 'No reusable bunker is currently known.';
    const tools = hasPickaxe
        ? 'A pickaxe is ready for a descending bunker workshop.'
        : canCraftPickaxe
            ? 'Held wood can become a pickaxe before sheltering.'
            : 'The wood-to-pickaxe dependency is still open.';
    return `FORESIGHT: ${untilHostile} ticks remain before the hostile period. ${shelter} ${tools} `
        + `Vitals are health ${health}/20 and food ${food}/20. Consider dependencies and the next day, `
        + 'then choose the sequence; the bunker may remain an outpost rather than becoming the permanent home.';
}
const AUTO_ACT_COOLDOWN_MS = 60000;
// Mirrors planner.js FALLBACK_OK plus idle: the only states drives may interrupt.
const INTERRUPTIBLE = new Set(['idle', 'gather_wood', 'mine_stone', 'mine_iron',
    'mine_tunnel', 'explore', 'hunt_food']);

// What the MIND may count as a wall. This must agree with what the executor will
// actually accept, or the agent is told it has nothing while standing on a stack of
// building material. It counted isConstructionMaterial — which excludes dirt by name —
// so a full stack of hand-dug dirt reported as 0 and the spine sent it mining for
// stone it had no pickaxe for. That single disagreement cost the whole first trial.
function placeableCount(bot) {
    return buildableStock(bot.inventory.items());
}
// Planks in hand plus planks craftable from held logs (1 log -> 4 planks).
function plankishCount(bot) {
    return bot.inventory.items().reduce((n, i) =>
        n + (i.name.endsWith('_planks') ? i.count : i.name.endsWith('_log') ? i.count * 4 : 0), 0);
}
function bedNearHome(bot) {
    const home = getHome();
    if (!home) return false;
    try {
        return !!bot.findBlock({ point: home, matching: b => b && b.name.endsWith('_bed'), maxDistance: 8 });
    } catch { return false; }
}

// Ordered by priority. met() = satisfied; canCloseNow() = closable by crafting alone
// with materials already held (craft_tools knows the recipes).
const STANDARDS = [
    {
        id: 'weapon',
        met: b => !!invItem(b, i => i.name.endsWith('_sword')),
        needLine: 'Need: NO SWORD — craft_tools makes one from wood or cobblestone.',
        canCloseNow: b => plankishCount(b) >= 4 || (invCount(b, 'cobblestone') >= 2 && plankishCount(b) >= 2)
    },
    {
        // Reserves OR current satiation. Requiring reserves alone made this gap
        // permanent: the agent carried 0 edibles for days at food 18-20/20, so
        // "food stock low" went into EVERY prompt and it kept choosing hunt_food —
        // an action that cannot succeed underground, where there are no animals.
        // Its objective froze at "Stock food for a night" across two whole days.
        // Tying the standard to real risk makes the need reactive: it returns the
        // moment satiation actually drops.
        id: 'food',
        met: b => edibleCount(b) >= SURVIVAL_THRESHOLDS.FOOD_RESERVE
            || (b.food ?? 0) >= SURVIVAL_THRESHOLDS.REGENERATION_FOOD,
        needLine: 'Need: food stock low and getting hungry — hunt_food while it is safe (animals are on the SURFACE; if you are underground you must go up first).',
        canCloseNow: () => false
    },
    {
        id: 'blocks',
        met: b => placeableCount(b) >= 16,
        needLine: 'Need: building blocks low (under 16) — gather_wood or mine_stone.',
        canCloseNow: () => false
    },
    {
        // Nothing ever told the agent that having no permanent home was a gap. Over
        // five days it attempted build_house ONCE and build_shelter 28 times, while
        // carrying 215 placeable blocks — seven times what a house needs. Surfacing
        // it as a standing need is what puts building into the deliberation at all.
        // Deliberately NOT in CORE: a home is an ambition, not a survival minimum,
        // so it must not gate allGreen() (which gates the Lab).
        id: 'home',
        met: () => !!getHome(),
        // Function form: the line reports the live block count against the threshold,
        // so the agent can see it already has the materials instead of being told
        // to build in the abstract.
        needLine: (b) => {
            const blocks = placeableCount(b);
            return blocks >= HOUSE_BLOCKS
                ? `Need: NO PERMANENT HOME — you carry ${blocks} placeable blocks and build_house needs ${HOUSE_BLOCKS}. You have the materials RIGHT NOW; a house needs open sky, so surface first if you are underground.`
                : `Need: NO PERMANENT HOME — build_house needs ${HOUSE_BLOCKS} placeable blocks and you carry ${blocks}. DIRT counts and needs no pickaxe: dig it from the ground underfoot for a starter home you can upgrade later, or use mine_stone or gather_wood if you prefer stone or planks.`;
        },
        // Never craftable: build_house is not craft_tools, and routing this into the
        // auto-act path would spin crafting forever.
        canCloseNow: () => false
    },
    {
        id: 'armor',
        met: b => armorOwnedCount(b) >= 2,
        needLine: 'Need: armor — craft_tools forges iron or leather pieces when materials allow.',
        canCloseNow: b => invCount(b, 'iron_ingot') >= 4 || invCount(b, 'leather') >= 4
    },
    {
        id: 'bed',
        met: b => bedNearHome(b) || !!invItem(b, i => i.name.endsWith('_bed')),
        needLine: 'Need: a bed for home — wool from sheep (hunt_food) plus planks, then craft_tools.',
        canCloseNow: b => !!bedRecipeFor(b.inventory.items()) && plankishCount(b) >= 3
    },
    {
        id: 'shield',
        met: b => !!invItem(b, i => i.name === 'shield') || b.inventory.slots.some(s => s && s.name === 'shield'),
        needLine: 'Need: a shield — craft_tools (1 iron ingot + 6 planks).',
        canCloseNow: b => invCount(b, 'iron_ingot') >= 1 && plankishCount(b) >= 6
    }
];

const CORE = new Set(['weapon', 'food', 'blocks']);

let cached = { needs: [], ids: [], green: false, closable: false };

// Pure evaluation of all standards — exported for tests.
export function computeNeeds(bot) {
    const unmet = STANDARDS.filter(s => { try { return !s.met(bot); } catch { return true; } });
    return {
        // needLine may be a plain string or a function of the bot, so a need can
        // report live numbers (e.g. blocks carried vs blocks required).
        needs: unmet.map(s => {
            try {
                return typeof s.needLine === 'function' ? s.needLine(bot) : s.needLine;
            } catch { return s.id ? `Need: ${s.id} (unavailable)` : 'Need: unknown'; }
        }),
        // Machine-readable form of the same list. The prose above is for the prompt;
        // this is for code that has to reason about WHICH need is open.
        ids: unmet.map(s => s.id),
        green: !unmet.some(s => CORE.has(s.id)),
        closable: unmet.some(s => { try { return s.canCloseNow(bot); } catch { return false; } })
    };
}

export function topNeeds() { return cached.needs.slice(0, 3); }
export function allGreen() { return cached.green; }
// The unmet standards as ids, for code that must reason about which need is open
// (prospecting decides whether an ore is worth a detour from exactly this list).
export function unmetNeedIds() { return [...(cached.ids ?? [])]; }

export function startDrives(bot, mind) {
    let lastAutoAct = 0;
    // Evaluate immediately at spawn: the pre-tick default is empty needs, and the
    // first prompts must never claim readiness while a fresh (naked) spawn waits
    // out the first 10s tick.
    bot.on('spawn', () => {
        try { cached = computeNeeds(bot); } catch { /* world not ready yet */ }
    });
    setInterval(() => {
        if (!bot.entity) return;
        cached = computeNeeds(bot);
        // Safe auto-act: close a craftable gap without bothering the mind.
        if (nearestHostile(bot, 16)) return;
        if (bot.health < 14) return;
        if (!INTERRUPTIBLE.has(mind.getIntent())) return;
        if (Date.now() - lastAutoAct < AUTO_ACT_COOLDOWN_MS) return;
        // A full bag halts mining, foraging, hunting and prospecting simultaneously
        // while every one of them still reports success — the agent ran all 36 slots
        // full and kept "gathering" nothing. Making room is a floor, not a preference:
        // WHICH things to keep or bank stays the agent's call, being able to pick
        // anything up at all does not.
        if (inventoryFull(bot.inventory.items())) {
            lastAutoAct = Date.now();
            console.log('🎒 Drive: the bag is full — nothing can be picked up until room is made.');
            mind.setIntent('deposit_items', {}, null, {
                source: 'inventory_safety',
                stateRevision: currentStateRevision()
            });
            return;
        }
        if (!cached.closable) return;
        lastAutoAct = Date.now();
        console.log('🛡️ Drive: a readiness gap is closable right now — crafting.');
        mind.setIntent('craft_tools', {}, null);
    }, TICK_MS);
}
