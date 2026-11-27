// The cognitive engine — a dual-process mind ("split personality"):
//   MIND: deliberates continuously (habits fire instantly, the LLM thinks slowly)
//   BODY: never stops executing the current intention; new thoughts redirect it mid-stride
// The two run concurrently, so LORE acts while it thinks — it never stands around
// waiting for its own brain.

import * as llm from './llm.js';
import { retrieveRelevant, logJournal, logBreakthrough } from './memory.js';
import { buildPersona, formatTelemetryPrompt } from './persona.js';
import { listSkills, isValidating, markBodyBusy } from './skills.js';
import {
    VALID_ACTIONS, executeAction, isSealedIn, isProtectedShelter, needsSurfaceRecovery, isPlaceable, invItem, invCount, isBlacklisted, shelterState,
    buildSkillContext, edibleCount, CONSTRUCTION_BATCH_BLOCKS, isDroppedItemEntity, isEdibleDropEntity, isEligibleFoodPreyNow,
    woodStarved,
    homeEntranceSecure, inspectHomeMaintenance, isSecureInsideHome, isPhysicallyInsideHome,
    isNearPermanentHome,
    selectProcessableMaterial, hasFurnaceFuel, bedRecipeFor,
    excludeFrontierCells
} from './actions.js';
import { isHostileTime, nearestHostile } from './telemetry.js';
import { status, pushMonologue } from './status.js';
import {
    getHome, getLastDeath, clearLastDeath, getTemporaryShelter, getDeathCount,
    getHomeOutstanding
} from './stats.js';
import { situationSignature, getHabit, recordOutcome, recordDeathOutcome, formatTrackRecord, HABITABLE } from './habits.js';
import * as ledger from './ledger.js';
import { topNeeds, survivalDirective, forwardPlanningLine, unmetNeedIds } from './drives.js';
import { harvestPassingOre } from './prospecting.js';
import { huntPassingAnimal } from './opportunistic-hunt.js';
import { dawnReview, experimentPromptLine } from './lab.js';
import { buildMatrix, validateMatrix, appendMatrix, readLatestMatrix } from './telemetry-matrix.js';
import { formatProjectPrompt, dawnProjectReview } from './projects.js';
import { observeNightShelter, recordPhysicalMilestone } from './survival-milestones.js';
import { formatPlacesPrompt } from './places.js';
import { recordDecision, resolveDecision, cancelDecision } from './flight-recorder.js';
import { DATA_DIR } from './runtime-paths.js';
import {
    formatPeopleLine, formatStandingOffers, verifyCommitmentsNear, verifiedHomeOffer
} from './people.js';
import {
    siteState, listBlueprints, isProvisionalHome, completionNear, siteEvidenceArea,
    buildStatusLine, homeStatusLine
} from './architecture.js';
import { isProperMaterial, buildableStock } from './materials.js';
import { FORAGE_SOURCES, FORAGE_RADIUS, ripeForageBlocks } from './forage.js';
import path from 'node:path';
import { shouldFlush, minimalSystemPrompt } from './stagnation.js';
import { createBackoff } from './util.js';
import { flushChatHistory } from './chat.js';
import { formatInheritedKnowledge } from './inherited-knowledge.js';
import { isDeepStrictEqual } from 'node:util';
import {
    interruptNavigation, escapeConfinement, navigationSnapshot, NAV_PRIORITY
} from './navigation.js';
import {
    assessLocalSite, classifyPosition, formatSiteAssessment, nearestVisibleEntity,
    reachableBlockCandidates, isStableSurfacePosition, POSITION_KIND
} from './perception.js';
import {
    assessLocalDanger, duskWindowStart, safeDaylightNow
} from './local-danger.js';
import { foodPolicy } from './food-policy.js';
import { createProgressMonitor } from './progress-monitor.js';
import { formatInfrastructurePrompt } from './infrastructure.js';
import { describeAffordances, formatAffordances, affordanceStateFromBot, actionAffordance } from './affordances.js';
import { validateActionObjective } from './action-compatibility.js';
import { worstToolCondition, formatToolCondition } from './tool-durability.js';
import { formatTrailPrompt } from './trail.js';
import { createOutcomeLog } from './recent-outcomes.js';
import { createProgressionMemory } from './progression.js';
import {
    ACTION_STATUS, inventorySnapshot, inventoryDeltas, gainedMatching,
    positionDelta, vitalSnapshot, vitalDeltas, entitySnapshot, entityDeltas,
    observeBlockChanges
} from './action-result.js';
import {
    INTENT_PRIORITY, SURVIVAL_THRESHOLDS, currentStateRevision, enterNightHold,
    reconcileSurfaceRecovery,
    refreshNightHold, exitNightHold, isNightHoldActive, getSurvivalControlState,
    intentSemanticKey, intentIsStale, incrementControlMetric,
    failedFoodSectors, recordFailedFoodSector, recordFoodForSector,
    priorityForController, survivalPhaseState, survivalActionAllowed,
    beginControlTransaction, endControlTransaction,
    getControlTransaction, TRANSACTION_MODE, advanceStateRevision,
    controlProposalAllowed, nightHoldReleaseReason, intentRefreshable,
    survivalReadiness, equivalentExploreIntent,
    trustedSameTierTacticalReplacement,
    siteEstablishmentPhase
} from './survival-control.js';

const MIND_INTERVAL = 2000; // pause between thoughts (LLM latency dominates anyway)
// Refresh the memory retrieval every N thoughts: a stable system prompt lets
// Ollama reuse its KV cache, cutting prompt evaluation time dramatically.
const MEMORY_REFRESH_CYCLES = 4;

// Actions the body keeps repeating until told otherwise; everything else runs
// once and then the body rests until the next thought. Journeys (return_home,
// recover_items) are repeatable so long walks resume leg-by-leg until arrival.
const REPEATABLE = new Set(['gather_wood', 'mine_stone', 'mine_iron', 'mine_tunnel',
    'explore', 'hunt_food', 'fight', 'flee', 'return_home', 'recover_items', 'build_shelter', 'build_blueprint']);

// Only steady work qualifies as the "busy hands" default between thoughts —
// never journeys or combat.
const FALLBACK_OK = new Set(['gather_wood', 'mine_stone', 'mine_iron', 'mine_tunnel',
    'explore', 'hunt_food']);

export function fallbackActionReady(action, items = []) {
    if (!action || !FALLBACK_OK.has(action)) return false;
    if (action === 'mine_stone' || action === 'mine_tunnel') {
        return items.some(item => item.name?.endsWith('_pickaxe'));
    }
    if (action === 'mine_iron') {
        return items.some(item => ['stone_pickaxe', 'iron_pickaxe',
            'diamond_pickaxe', 'netherite_pickaxe'].includes(item.name));
    }
    return true;
}

// Multi-step constructive actions that must run to COMPLETION before the mind may
// switch away. Without this the mind re-planned every ~2s and superseded build_house
// mid-build — it placed a partial platform and wandered off, every single time. A
// committed action still yields to a FORCED reflex (gasp / flee / self-preservation).
const COMMITTED = new Set([
    'build_house', 'build_blueprint', 'fortify_camp',
    'return_home', 'sleep_in_bed', 'smelt_iron', 'process_materials'
]);
export function isCommittedAction(action) { return COMMITTED.has(action); }

// Bring-up quiet: silence the Lab (junk-skill experiments), Projects (which invented a
// "Spawning Sanctuary" around a spawner that does not exist), and the dawn journal (an
// echo loop) so the agent has ONE clear job while we get the survival floor solid.
// Flip to false to restore full autonomy in Phase 3+.
const QUIET_MIND = true;

const sleep = ms => new Promise(r => setTimeout(r, ms));

// Wall time jumps while Windows sleeps. Sampling an active clock once per second
// and capping a single gap prevents suspension time from being charged to the
// action that happened to be awaiting a timeout when the machine went to sleep.
export function createActiveClock({ now = () => Date.now(), maxSampleGapMs = 5000 } = {}) {
    let lastWall = now();
    let activeMs = 0;
    function sample() {
        const current = now();
        const delta = Math.max(0, current - lastWall);
        activeMs += Math.min(delta, maxSampleGapMs);
        lastWall = current;
        return activeMs;
    }
    return {
        sample,
        mark() { sample(); return activeMs; },
        elapsedSince(mark) { sample(); return Math.max(0, activeMs - mark); }
    };
}

// Body-level backstop for "this agent is going nowhere".
//
// UNSTICK is a reflex that asks whether a body with a route in flight is physically
// wedged, and it correctly requires that route to exist. That leaves a blind spot:
// an action can fail WITHOUT ever attempting to navigate, and then no reflex is
// watching at all. Both live freezes lived in exactly that gap — 74 explore attempts
// resolving in ~63ms at distance 0.00, then 190+ "still underground" attempts that
// never requested a route. This measures the only thing that finally matters: across
// whole actions, is this agent actually getting anywhere?
export const IMMOBILITY_LIMIT = 4;

export function createImmobilityDetector({ limit = IMMOBILITY_LIMIT, minDistance = 1 } = {}) {
    let stalled = 0;
    return {
        // Returns true exactly once when the limit is reached, then rearms — the
        // caller escalates on that edge rather than on every subsequent action.
        record({ distance = 0, expectedStationary = false } = {}) {
            // A sealed night bunker or a deliberate idle is CORRECT stillness.
            // Carving out of chosen cover would be actively harmful.
            if (expectedStationary || distance >= minDistance) {
                stalled = 0;
                return false;
            }
            stalled++;
            if (stalled < limit) return false;
            stalled = 0;
            return true;
        },
        reset() { stalled = 0; },
        stalled: () => stalled
    };
}

export const HUNT_FAILURE_LIMIT = 3;
export function createHuntFailureCircuit({
    failureLimit = HUNT_FAILURE_LIMIT
} = {}) {
    let failures = 0;
    let recoveryOpen = false;
    return {
        record(success) {
            if (success) {
                failures = 0;
                recoveryOpen = false;
                return false;
            }
            failures++;
            if (failures >= failureLimit) recoveryOpen = true;
            return recoveryOpen;
        },
        // Recovery closes only after reaching its waypoint or actually seeing safe
        // prey. A timer cannot prove that the bot left the food-poor area.
        completeRecovery({ preyVisible = false } = {}) {
            recoveryOpen = false;
            failures = preyVisible ? 0 : Math.max(0, failureLimit - 1);
        },
        isOpen() { return recoveryOpen; },
        failures: () => failures
    };
}

export const FOOD_SEARCH_BASE_RADIUS = 96;
export const FOOD_SEARCH_RING_STEP = 48;
export const FOOD_ROUTE_COOLDOWN_MS = 2 * 60 * 1000;
export const FOOD_ROUTE_EQUIVALENT_SECTORS = 8;
const FOOD_SEARCH_DIRECTIONS = [
    [1, 0], [Math.SQRT1_2, Math.SQRT1_2], [0, 1], [-Math.SQRT1_2, Math.SQRT1_2],
    [-1, 0], [-Math.SQRT1_2, -Math.SQRT1_2], [0, -1], [Math.SQRT1_2, -Math.SQRT1_2]
];

export function foodSearchWaypoint(origin, index,
    baseRadius = FOOD_SEARCH_BASE_RADIUS, ringStep = FOOD_SEARCH_RING_STEP) {
    const sector = Math.max(0, Math.floor(index));
    const direction = FOOD_SEARCH_DIRECTIONS[sector % FOOD_SEARCH_DIRECTIONS.length];
    const ring = Math.floor(sector / FOOD_SEARCH_DIRECTIONS.length);
    const radius = baseRadius + ring * ringStep;
    return {
        x: Math.round(origin.x + direction[0] * radius),
        z: Math.round(origin.z + direction[1] * radius)
    };
}

export function createFoodSearchNavigator({
    baseRadius = FOOD_SEARCH_BASE_RADIUS,
    ringStep = FOOD_SEARCH_RING_STEP,
    cooldownMs = FOOD_ROUTE_COOLDOWN_MS,
    now = () => Date.now(),
    blockedSectors = [],
    onReject = null,
    onSuppress = null,
    onExhausted = null
} = {}) {
    let nextIndex = 0;
    let target = null;
    let anchor = null;
    // When every sector is cooling down there is nothing to rotate to. Rotating
    // anyway is what produced 424 blocked-sector suppressions and a null target the
    // callers then dereferenced.
    let exhaustedUntil = 0;
    const blocked = new Map();
    for (const entry of blockedSectors ?? []) {
        if (Number.isInteger(entry?.sector) && entry.until > now()) {
            blocked.set(entry.sector, entry.until);
        }
    }
    const sectorFor = (origin, destination) => {
        const angle = Math.atan2(destination.z - origin.z, destination.x - origin.x);
        return Math.round((angle < 0 ? angle + 2 * Math.PI : angle)
            / (2 * Math.PI / FOOD_ROUTE_EQUIVALENT_SECTORS))
            % FOOD_ROUTE_EQUIVALENT_SECTORS;
    };
    const sectorBlocked = (origin, destination) => {
        const sector = sectorFor(origin, destination);
        const until = blocked.get(sector) ?? 0;
        if (until <= now()) {
            blocked.delete(sector);
            return false;
        }
        onSuppress?.(sector);
        return true;
    };
    const earliestReopen = () => {
        const pending = [...blocked.values()].filter(until => until > now());
        return pending.length ? Math.min(...pending) : now();
    };
    const navigator = {
        begin(origin) {
            if (anchor && Math.hypot(anchor.x - origin.x, anchor.z - origin.z) > 32) {
                nextIndex = 0;
                target = null;
                exhaustedUntil = 0;      // new ground, fresh cycle
            }
            anchor = { x: origin.x, z: origin.z };
            if (!target) {
                // Stop rotating while the whole cycle is cooling down, rather than
                // rescanning eight blocked sectors on every call.
                if (now() < exhaustedUntil) return null;
                exhaustedUntil = 0;
                for (let attempt = 0; attempt < FOOD_ROUTE_EQUIVALENT_SECTORS; attempt++) {
                    const candidate = foodSearchWaypoint(origin, nextIndex++, baseRadius, ringStep);
                    if (!sectorBlocked(origin, candidate)) {
                        target = { ...candidate, sector: sectorFor(origin, candidate) };
                        break;
                    }
                }
                if (!target) {
                    exhaustedUntil = earliestReopen();
                    // One terminal event for the whole cycle, not one per attempt.
                    onExhausted?.({
                        reason: 'sector_cycle_exhausted',
                        retryAt: exhaustedUntil,
                        sectorsBlocked: [...blocked.keys()]
                    });
                }
            }
            return target ? { ...target } : null;
        },
        // Typed alternative to begin(): callers get a reason instead of a null they
        // have to remember to check. Every live crash was a forgotten null check.
        nextTarget(origin) {
            const found = navigator.begin(origin);
            if (found) return { ok: true, target: found, reason: null };
            return {
                ok: false,
                target: null,
                reason: navigator.exhausted() ? 'sector_cycle_exhausted' : 'no_reachable_sector',
                retryAt: exhaustedUntil || now()
            };
        },
        exhausted() { return !target && now() < exhaustedUntil; },
        retryAt() { return exhaustedUntil; },
        resetCycle() { exhaustedUntil = 0; nextIndex = 0; target = null; },
        current() { return target ? { ...target } : null; },
        reached(position, tolerance = 10) {
            return !!target && !!position
                && Math.hypot(position.x - target.x, position.z - target.z) <= tolerance;
        },
        rejectCurrent(reason = 'water_boundary') {
            if (!target || !anchor) return null;
            const sector = sectorFor(anchor, target);
            blocked.set(sector, now() + cooldownMs);
            const rejected = { ...target, sector, reason, until: blocked.get(sector) };
            onReject?.(rejected);
            target = null;
            return rejected;
        },
        isBlocked(destination) {
            return !!anchor && !!destination && sectorBlocked(anchor, destination);
        },
        blockedCount: () => [...blocked.values()].filter(until => until > now()).length,
        complete() { target = null; exhaustedUntil = 0; },
        index: () => nextIndex
    };
    return navigator;
}

// Can this command actually be carried out with the arguments it carries?
//
// An explore that was produced by food-sector rotation is a journey to a specific
// place; without coordinates there is nothing to execute, and the live agent spent
// eighteen minutes re-affirming exactly that. Free wandering and survival-recovery
// travel legitimately carry no destination, so they are not caught here.
export function intentArgsExecutable(action, args = {}) {
    if (action !== 'explore') return true;
    if (args?.sectorSearch !== true) return true;
    return Number.isFinite(args?.x) && Number.isFinite(args?.z);
}

// How many times the same intent may be re-affirmed without the body physically
// moving before it is declared stuck.
export const EQUIVALENT_REFRESH_LIMIT = 3;
export const EQUIVALENT_REFRESH_MIN_PROGRESS = 1;

// A refresh is only harmless while something is actually happening. Live, an explore
// intent with no destination was judged equivalent to itself 751 times: the control
// log filled up, the ledger recorded nothing for eighteen minutes, and no subsystem
// could tell the difference between "still walking there" and "wedged".
export function createEquivalentRefreshBudget({
    limit = EQUIVALENT_REFRESH_LIMIT,
    minProgress = EQUIVALENT_REFRESH_MIN_PROGRESS
} = {}) {
    let key = null;
    let count = 0;
    let anchor = null;
    return {
        record(semanticKey, position = null) {
            const moved = anchor && position
                ? Math.hypot(position.x - anchor.x, position.z - anchor.z)
                : Infinity;
            if (semanticKey !== key || moved >= minProgress) {
                key = semanticKey;
                count = 1;
                anchor = position ? { x: position.x, z: position.z } : null;
                return { exhausted: false, count };
            }
            count++;
            return { exhausted: count > limit, count };
        },
        reset() { key = null; count = 0; anchor = null; }
    };
}

// Why an intent switch was accepted. `force` only means "skip the dwell timer" — it
// says nothing about priority, so labelling every forced switch a preemption made
// routine food-sector rotation read like an emergency in the control log.
export function transitionReason({
    force = false,
    priority = 0,
    activePriority = 0,
    replanReason = null,
    sameTierTactical = null,
    protectedHoldRequest = false
} = {}) {
    if (sameTierTactical) return `same_tier_tactical_replacement:${sameTierTactical}`;
    if (protectedHoldRequest) return 'protected_mode_suspended_ordinary_survival';
    if (priority > activePriority) return 'higher_priority_preemption';
    if (replanReason) return String(replanReason);
    return force ? 'forced_replan' : 'accepted';
}

export function foodOutlook(sectorsSearched = 0) {
    if (sectorsSearched < 8) return '';
    return `${sectorsSearched} food-search sectors around home produced no reliable calories. `
        + 'This is evidence that the local region is food-poor: continue only daylight expeditions, '
        + 'and once supplied, decide for yourself whether this cabin remains a home or becomes an outpost.';
}

// At lethal hunger, a nearly finished cabin deserves one quick attempt because
// a chest may be seconds away. It must not monopolize survival forever: after the
// attempt, food wins until calories are actually recovered.
export function createEmergencyFixtureGate({ attemptLimit = 1 } = {}) {
    let attempts = 0;
    return {
        canAttempt: () => attempts < attemptLimit,
        begin() {
            if (attempts >= attemptLimit) return false;
            attempts++;
            return true;
        },
        reset() { attempts = 0; },
        attempts: () => attempts
    };
}

// A successful hunt may immediately consume its drop. Inventory-only scoring
// therefore misses the success; a rising hunger bar is equally strong evidence.
export function didGainFood(beforePortions, afterPortions, foodDelta) {
    return afterPortions > beforePortions || foodDelta > 0;
}

// Minimum gap between spoken plans. The monologue used to go to game chat every
// mind cycle; Paper/Spigot rate-limit chat and kick for spam, and the same text is
// already on the console and the HUD.
export const CHAT_MIN_GAP_MS = 15000;

// Speaking only on action-change meant a viewer watching it mine for three minutes
// straight saw nothing at all. Narrate periodically even when the task has not
// changed, so there is always an account of what it is doing.
export const NARRATION_MAX_GAP_MS = 30000;

// Minecraft's chat limit is 256; leave headroom for the client's own formatting.
export const CHAT_CHAR_LIMIT = 250;

// Trim spoken narration to the chat limit WITHOUT severing a word. A blunt
// slice(0,250) produced "...I can finally put up somethin" and "...a shelter c",
// which reads as broken to anyone watching. Prefer to land on a sentence; fall back
// to a word boundary; hard-cap only when the text has no breaks at all.
// Narration is SPOKEN to players, so it must not read like a machine reciting its own
// source. Live transcript: "I am going to mine_stone while keeping the route home
// clear", "I'm going to use the acacia_planks", "that gives me another capability
// batch" — internal identifiers and one invented jargon phrase the model fixated on.
//
// Cleaned deterministically rather than by instruction: a 3B cannot reliably be told
// out of a habit it has already formed, and this costs nothing at runtime.
const SPOKEN_JARGON = [
    [/\bcapability batch(es)?\b/gi, 'supplies'],
    [/\bcapability\b/gi, 'ability']
];

export function speakableNarration(text) {
    let spoken = String(text ?? '');
    if (!spoken) return '';
    for (const [pattern, plain] of SPOKEN_JARGON) spoken = spoken.replace(pattern, plain);
    // snake_case is always an internal identifier — no player types it, and every
    // action, item, and block name in this codebase is written that way.
    spoken = spoken.replace(/\b([a-z]+(?:_[a-z]+)+)\b/g, (_, id) => id.replace(/_/g, ' '));
    return spoken.replace(/\s+/g, ' ').trim();
}

export function trimForChat(text) {
    const s = String(text ?? '').replace(/\s+/g, ' ').trim();
    if (!s) return '';
    if (s.length <= CHAT_CHAR_LIMIT) return s;

    const window = s.slice(0, CHAT_CHAR_LIMIT);
    // A sentence end far enough in that we are not throwing most of it away.
    const sentence = Math.max(window.lastIndexOf('. '), window.lastIndexOf('! '), window.lastIndexOf('? '));
    if (sentence >= CHAT_CHAR_LIMIT * 0.5) return window.slice(0, sentence + 1).trim();

    // Reserve room for the suffix: ASCII '...' is three characters, so the cut has
    // to happen before the limit or the result overruns it.
    const ELLIPSIS = '...';
    const space = s.slice(0, CHAT_CHAR_LIMIT - ELLIPSIS.length).lastIndexOf(' ');
    if (space > 0) return s.slice(0, space).trim() + ELLIPSIS;
    return window; // one unbroken token — nothing to break on
}

// Speak when the plan CHANGED (throttled by the min gap so a flip-flop cannot
// flood chat and trip a spam kick), or when it has simply been quiet too long.
export function shouldSpeakPlan(action, lastSpokenAction, now, lastChatAt) {
    const since = now - lastChatAt;
    if (action !== lastSpokenAction) return since >= CHAT_MIN_GAP_MS;
    return since >= NARRATION_MAX_GAP_MS;
}

// Minimum time an intent holds before a DIFFERENT action may replace it.
//
// The two decision layers run at very different speeds, and without this the fast
// one always wins: the habit layer answers in ~0ms while an LLM plan takes 5-10s,
// so an LLM-chosen action was preempted by the next habit tick after a single
// MIND_INTERVAL. Measured on day 3: habit-chosen mine_stone ran a median of
// 11443ms (the sleep PLUS the LLM's thinking time) while LLM-chosen hunt_food ran
// 1758ms — one sleep. Navigation actions need 10-30s to reach anything, so the
// agent sat at one coordinate with no food, cancelling its own walk every 2s.
//
// 8s is derived from evidence: hunt_food's healthy median before the livelock was
// ~6.6s, so this gives a navigation action a fair chance while still letting the
// mind correct a bad choice within a cycle or two.
export const INTENT_DWELL_MS = 8000;

export function intentPriorityFor(action, source = 'planner') {
    return priorityForController(source, {
        committedConstruction: source === 'committed_construction'
            && (action === 'build_house' || action === 'build_blueprint')
    });
}

// Reflexes (gasp, creeper flee, self-preservation) pass force and are never held.
export function canSwitchIntent({ currentAction, nextAction, now, lastSwitchAt, force }) {
    if (force) return true;
    // Re-affirming the current action changes nothing and cancels no pathfinding.
    if (nextAction === currentAction) return true;
    // An idle body has no in-flight work to protect, so there is nothing to wait for.
    if (currentAction === 'idle') return true;
    return now - lastSwitchAt >= INTENT_DWELL_MS;
}

// An identical thought is an acknowledgement of the action already under way,
// not a new motor command. In particular it must not bump intent.version or steal
// the decision id from the run that is actually executing.
export function isSameIntent(currentAction, currentArgs, nextAction, nextArgs) {
    return currentAction === nextAction
        && isDeepStrictEqual(currentArgs ?? {}, nextArgs ?? {});
}

// An action cancelled by a new intent never got a fair trial. Recording it as a
// failure is what decayed a 95% habit to 65% — below the firing threshold —
// purely from self-inflicted interruptions.
export function shouldRecordOutcome(currentVersion, capturedVersion) {
    return currentVersion === capturedVersion;
}

// Structured-output schema for plans: constrained decoding means the model can
// only emit this object — no step-by-step prose burning the token budget first.
export const PLAN_SCHEMA = {
    type: 'object',
    properties: {
        state_assessment: { type: 'string' },
        lesson_applied: { type: 'string' },
        tactic: { type: 'string' },
        next_step: { type: 'string' },
        after_that: { type: 'string' },
        narration: { type: 'string' },
        goal: { type: 'string' },
        expected_outcome: { type: 'string' },
        action: { type: 'string', enum: VALID_ACTIONS },
        args: { type: 'object' }
    },
    required: ['state_assessment', 'lesson_applied', 'tactic', 'next_step', 'after_that',
        'narration', 'goal', 'expected_outcome', 'action', 'args']
};

const CONTRADICTORY_LESSON_PATTERNS = [
    /darkness (?:provides|creates|gives).*(?:light|safety)/i,
    /night (?:is|means) safe/i,
    /movement (?:means|proves).*(?:food|shelter).*(?:success|complete)/i,
    /water (?:is|means) dry/i,
    /standing near.*(?:wall|home).*(?:inside|sheltered)/i
];

export function validateGroundedLesson(lesson, {
    sourceAction = null,
    evidence = null
} = {}) {
    const text = String(lesson ?? '').replace(/\s+/g, ' ').trim();
    if (!text) return { accepted: false, reason: 'empty', text: '' };
    if (CONTRADICTORY_LESSON_PATTERNS.some(pattern => pattern.test(text))) {
        return { accepted: false, reason: 'mechanics_contradiction', text: '' };
    }
    return {
        accepted: true,
        text,
        tentative: true,
        confidence: evidence ? 0.5 : 0.25,
        sourceAction,
        evidence: evidence ?? 'model proposal awaiting repeated physical outcomes'
    };
}

// Pull one string field out of JSON that may be truncated mid-object.
function jsonField(raw, key) {
    const m = raw.match(new RegExp(`"${key}"\\s*:\\s*"((?:[^"\\\\]|\\\\.)*)"`));
    return m ? m[1].replace(/\\(["\\])/g, '$1') : '';
}

// What counts as SUCCESS, per action.
//
// This replaced `productive = grew || moved || sealed`, where `moved` meant simply
// travelling more than 5 blocks. Measured consequence of that rule: of 55 night
// hunt_food attempts scored "productive", only 13 actually gained anything — 42
// were credited purely for walking, because hunt_food falls through to explore
// when there are no animals. The habit tree therefore learned hunt_food at 84%
// and fired it every night, while build_shelter sat at 0% for the sole reason
// that sheltering does not move you 5 blocks.
//
// The agent was optimising the number it was given. This makes the number mean
// what the action was actually for. Note that BUILDING spends inventory, so
// `grew` can never be its success test — a shrinking inventory is the evidence.
const SUCCESS_BY_ACTION = {
    // movement genuinely IS the objective for these two
    explore: m => m.moved,
    flee: m => m.moved,

    // acquisition
    gather_wood: m => gainedMatching(m.itemDeltas, name => name.endsWith('_log')),
    mine_stone: m => gainedMatching(m.itemDeltas,
        name => ['stone', 'deepslate', 'cobblestone', 'cobbled_deepslate',
            'andesite', 'granite', 'diorite'].includes(name)),
    mine_iron: m => gainedMatching(m.itemDeltas,
        name => ['raw_iron', 'iron_ore', 'deepslate_iron_ore', 'coal'].includes(name)),
    mine_tunnel: m => gainedMatching(m.itemDeltas,
        name => ['stone', 'deepslate', 'cobblestone', 'cobbled_deepslate',
            'andesite', 'granite', 'diorite', 'raw_iron', 'coal'].includes(name)),
    smelt_iron: m => (m.itemDeltas?.iron_ingot ?? 0) > 0,
    recover_items: m => m.grew,
    collect_items: m => m.grew,
    craft_tools: m => gainedMatching(m.itemDeltas,
        name => /_(pickaxe|sword|axe|shovel|helmet|chestplate|leggings|boots)$/.test(name)
            || ['crafting_table', 'furnace', 'shield', 'white_bed', 'stick'].includes(name)
            || name.endsWith('_planks')),

    // the headline fix: hunting is about FOOD, not distance covered
    hunt_food: m => m.foodGained,

    // construction consumes materials
    build_shelter: m => m.sealed,
    fortify_camp: m => m.inventoryDropped,
    build_house: m => m.inventoryDropped
        || !!m.actionDetails?.homeVerified
        || !!m.actionDetails?.sitePrepared
        || !!m.actionDetails?.structureProgress,
    build_blueprint: m => m.inventoryDropped
        || !!m.actionDetails?.homeVerified
        || !!m.actionDetails?.fixtureProgress
        || !!m.actionDetails?.sitePrepared
        || !!m.actionDetails?.structureProgress
        || (!!m.actionDetails?.structureVerified && m.actionDetails?.homeRequired !== true),
    secure_home: m => !!m.actionDetails?.homeSecured,
    maintain_home: m => !!m.actionDetails?.homeMaintained
        || (m.actionDetails?.vegetationCleared ?? 0) > 0
        || (m.actionDetails?.groundFilled ?? 0) > 0,
    process_materials: m => !!m.actionDetails?.materialProcessed,
    // Its product is a saved design + locked site, verified by the executor result.
    design_blueprint: m => !!m.actionDetails?.blueprint,
    deposit_items: m => m.inventoryDropped,

    // arrival, not travel
    return_home: m => !!m.actionDetails?.insideHome,
    sleep_in_bed: m => m.slept,
    fight: m => m.threatCleared || m.grew,

    idle: () => false
};

// Health cost that cancels an achievement — 5hp is two and a half hearts, enough
// that the action clearly went badly rather than merely brushing something.
export const DAMAGE_FAIL_HP = 5;

// Whether an action counts as a WIN for learning purposes.
//
// recordOutcome() previously received only "did it achieve the goal", so the habit
// tree was blind to both damage and death: 35.2 hp were lost across 92 night hunts
// without a single one of them counting against hunt_food, and ledger.recordDeath()
// increments a counter the habit tree never reads. An action that walked the agent
// into a zombie scored the same as one that filled its inventory.
//
// Feeding harm in is what makes "hunting at night is dangerous" learnable from the
// agent's own body, rather than something we would have to hard-code.
export function scoreAction({ achieved, damage = 0, died = false }) {
    if (died) return false;
    if (!achieved) return false;
    return damage < DAMAGE_FAIL_HP;
}

// Does a REPEATABLE action still have something to do?
//
// Every anti-spin guard in the body loop keys off FAILURE — isNoOp() fires only on
// PRECONDITION_FAILED, and the repeat branch backs off only when `!productive`. An
// action that SUCCEEDS while changing nothing slips past all of them: build_shelter
// standing in finished cover returned COMPLETED with its success rule ("sealed")
// satisfied, so the body re-ran it ~3x/second forever and the habit tree credited a
// win each time. This is the missing case: satisfied means stop, not repeat.
export function repeatHasWorkLeft(details) {
    return !details?.alreadySatisfied;
}

export function judgeOutcome(action, metrics) {
    const rule = SUCCESS_BY_ACTION[action];
    // Unknown or LLM-generated actions (use_skill/write_skill): fall back to real
    // acquisition. Never to movement — that is the bug this function exists to fix.
    if (!rule) return !!metrics.grew;
    return !!rule(metrics);
}

// An action that returns in ~0ms did not execute — it bailed on an unmet precondition.
// 22% of last session's ledger records were ms<=1 (mine_tunnel 98%, recover_items 71%),
// and the body loop reported them as ordinary failures, so the mind kept re-picking them.
export function isNoOp(ms, productive, actionStatus = null) {
    if (actionStatus != null) {
        return actionStatus === ACTION_STATUS.PRECONDITION_FAILED && !productive;
    }
    // Compatibility for older/untyped executors. Real measured precondition bails
    // took 31-75ms, so the former <=1ms threshold missed almost all of them.
    return ms <= 100 && !productive;
}

export function physicalLedgerStatus(actionResult, {
    productive = false,
    executionProductive = productive
} = {}) {
    const status = actionResult?.status ?? ACTION_STATUS.COMPLETED;
    const details = actionResult?.details ?? {};
    if (details.abandoned) return ACTION_STATUS.ABANDONED;
    if (details.abortedSafety || details.capture?.abortedSafety) {
        return ACTION_STATUS.ABORTED_SAFETY;
    }
    if (status === ACTION_STATUS.PRECONDITION_FAILED) {
        return ACTION_STATUS.PRECONDITION_FAILED;
    }
    if (status === ACTION_STATUS.NO_PROGRESS) {
        return details.failedVerification
            ? ACTION_STATUS.FAILED_VERIFICATION
            : ACTION_STATUS.FAILED_NO_PROGRESS;
    }
    if (status === ACTION_STATUS.FAILED) return ACTION_STATUS.FAILED_VERIFICATION;
    if (status === ACTION_STATUS.COMPLETED) {
        if (productive || executionProductive) {
            return details.structureProgress
                || details.sitePrepared
                || (Number(details.blocksPlaced) > 0 && !details.structureVerified)
                ? ACTION_STATUS.PROGRESSED
                : ACTION_STATUS.COMPLETED;
        }
        return details.alreadySatisfied
            ? ACTION_STATUS.PRECONDITION_FAILED
            : ACTION_STATUS.FAILED_VERIFICATION;
    }
    return status;
}

export function isRegenerationEvidence({
    healthGained = 0,
    food = 0,
    deathsBefore = 0,
    deathsAfter = deathsBefore
} = {}) {
    return healthGained > 0
        && food >= SURVIVAL_THRESHOLDS.REGENERATION_FOOD
        && deathsAfter === deathsBefore;
}

export function noOpNote(action) {
    return `${action} returned immediately without running — a precondition was not met `
        + `(missing tool, no target in range, or nothing to act on). Picking it again now will `
        + `do nothing; choose a different action or satisfy the precondition first.`;
}

// One futile round = one increment, wherever it was noticed. The isNoOp branch and
// the repeatable-unproductive branch used to increment independently, so the
// "three futile rounds" bail actually fired after two.
export function nextFutileStreak(streak, productive) {
    return productive ? 0 : streak + 1;
}

// Emergency banner for the planning prompt. Observed live: the mind chose
// mine_tunnel at 1 HP / 0 food (habits correctly disabled below 10 health — this
// was a pure LLM choice), so the 3B core gets the emergency stated bluntly with
// the one move that fixes it. Evidence and urgency, not compulsion: the reflex
// layer is what actually forces recovery; this only makes sure the mind KNOWS.
export function crisisLine({ health, food, edibles }) {
    const hurt = health < 10;
    const starving = food <= 4;
    if (!hurt && !starving) return '';
    if (edibles > 0) {
        return `\nCRISIS: health ${health}/20, food ${food}/20 — you are CARRYING food. Eat and hole up `
            + `somewhere safe until you heal; no new projects while you are this weak.`;
    }
    return `\nCRISIS: health ${health}/20, food ${food}/20 and you carry NO food. You cannot heal without eating`
        + `${starving ? ', and starvation pins you at 1 health where ANY hit kills you' : ''}. `
        + `Nothing you mine or build matters if you die now — food comes FIRST (hunt_food: animals live `
        + `on the SURFACE, in daylight). Every other project waits.`;
}

export function parsePlan(raw) {
    const fallback = {
        state_assessment: '', lesson_applied: '', tactic: 'Unparseable plan; exploring.',
        next_step: '', after_that: '', expected_outcome: '',
        narration: 'My thoughts came out jumbled just then, so I am going to walk a while and look around until my head clears.',
        action: 'explore', args: {}, goal: ''
    };
    if (!raw) return fallback;
    const jsonMatch = raw.match(/\{[\s\S]*\}/);
    if (jsonMatch) {
        try {
            const parsed = JSON.parse(jsonMatch[0]);
            if (VALID_ACTIONS.includes(parsed.action)) {
                return {
                    state_assessment: parsed.state_assessment || '',
                    lesson_applied: parsed.lesson_applied || '',
                    tactic: parsed.tactic || '',
                    next_step: parsed.next_step || '',
                    after_that: parsed.after_that || '',
                    // What a viewer hears. Falls back to tactic so chat is never blank.
                    narration: parsed.narration || parsed.tactic || '',
                    expected_outcome: parsed.expected_outcome || '',
                    action: parsed.action,
                    args: parsed.args || {},
                    goal: typeof parsed.goal === 'string' ? parsed.goal : ''
                };
            }
        } catch { /* fall through */ }
    }
    // Truncated or malformed plan: salvage what fields survived, but NEVER put raw
    // model output into `tactic` — it gets spoken in chat verbatim.
    const salvagedAction = jsonField(raw, 'action');
    const action = VALID_ACTIONS.includes(salvagedAction) ? salvagedAction
        : VALID_ACTIONS.find(a => raw.toLowerCase().includes(a));
    if (!action) return fallback;
    const tactic = jsonField(raw, 'tactic')
        || `(my last thought got cut off — going with ${action} and regrouping)`;
    const narration = jsonField(raw, 'narration') || tactic;
    return {
        ...fallback, action, tactic, narration,
        next_step: jsonField(raw, 'next_step'),
        after_that: jsonField(raw, 'after_that'),
        goal: jsonField(raw, 'goal')
    };
}

// Dawn ritual: one short first-person journal entry per in-game day (the Chronicle),
// with the deterministic Telemetry Matrix appended to the same file.
async function writeDawnJournal(bot, systemPrompt) {
    const entry = await llm.chat({
        system: systemPrompt,
        user: 'A new day is dawning. Write a short first-person journal entry (4-7 sentences): what happened recently, what you learned, how you feel, and what YOU want to pursue next — your own ambitions, not orders. Plain prose, no headers.',
        maxTokens: 250
    });
    if (!entry?.trim()) return;
    const filename = await logJournal(`## 📓 Journal — day ${Math.floor((bot.time?.age ?? 0) / 24000)}\n${entry.trim()}`);
    try {
        const memDir = DATA_DIR;
        await appendMatrix(path.join(memDir, filename), memDir, buildMatrix(bot, status.currentGoal));
    } catch (err) {
        console.log('🧭 Telemetry Matrix write failed:', err.message);
    }
}

// Pure: does the immediate post-death danger window still apply? Deliberately NOT
// gated on inventory contents. Live log evidence: a fresh night respawn correctly
// forced build_shelter, but the moment its own digging produced a single dirt/stone
// block, `bot.inventory.items().length === 0` went false and the override vanished —
// while the agent was still naked and still being chased. The FLEE reflex then kept
// re-interrupting the same unfinished build_shelter attempt (~14 cycles in one
// session) because nothing was left telling it to commit to digging over fleeing.
// Picking up a block mid-dig does not make the body any less exposed, so the danger
// window is bounded only by real cover (sealed/secure) or daylight, not by pockets.
export function needsSpawnRecovery({ spawnRecovery, hostileTime, sealed, secureAtHome }) {
    return !!(spawnRecovery && hostileTime && !sealed && !secureAtHome);
}

// The condition of the last pickaxe standing. `onlyIfLast` is the point: a worn
// pickaxe with a healthy spare is not an emergency, and the strand that cost hours of
// live time was specifically about running out of the LAST one underground.
function lastPickaxeCondition(bot) {
    return worstToolCondition(
        bot.inventory?.items?.() ?? [],
        name => name.endsWith('_pickaxe'),
        { onlyIfLast: true }
    );
}

export function startPlanner(bot, deps) {
    let running = false;

    // The shared intention: what the body is currently doing.
    const intent = {
        action: 'idle', args: {}, sig: null, version: 0,
        meta: {
            action: 'idle', source: 'planner', priority: INTENT_PRIORITY.GENERAL,
            createdAt: Date.now(), createdRevision: currentStateRevision(),
            expiresAt: Date.now() + 30000,
            semanticKey: intentSemanticKey('idle', {})
        }
    };
    // What the body last did and how it went — injected into the mind's next prompt,
    // so decisions stop being made on minute-old assumptions with no result feedback.
    let lastOutcome = null;
    // ...and the last several, because ONE line of history made the agent's own loop
    // invisible to it: it chose smelt_iron ten times running, each attempt failing the
    // same precondition, with no way to perceive the repetition. Also the source of
    // the failure streaks the (pure) survival spine consumes.
    const outcomeLog = createOutcomeLog();
    // Last repeatable activity — the body's "keep the hands busy" default
    // between one-shot actions, so it never just stands there while thinking.
    let fallbackAction = null;
    // When the body last actually changed action, for the dwell gate. Starts at 0 so
    // the very first intent is never held.
    let lastSwitchAt = 0;
    // Raised by the body while it executes a COMMITTED action, so a multi-step build
    // runs to completion instead of being superseded by the next 2-second thought.
    let committed = false;
    let bodyExecuting = false;
    const actionClock = createActiveClock();
    const actionClockTimer = setInterval(() => actionClock.sample(), 1000);
    actionClockTimer.unref?.();
    const huntCircuit = createHuntFailureCircuit();
    // Bounds how long an unchanging intent may be re-affirmed without the body moving.
    const refreshBudget = createEquivalentRefreshBudget();
    const immobility = createImmobilityDetector();
    // Asks the question no single component was asking: is the AGENT getting
    // anywhere, as opposed to whether each action did what it said it would.
    const progressMonitor = createProgressMonitor();
    // Deduped so the line marks transitions, not every cycle.
    let lastBuildStatus = null;
    let lastHomeStatus = null;
    // How long the mind has been proposing something the world keeps refusing. Without
    // this the same refused plan returns every nine seconds forever and the body never
    // leaves idle — thirty-seven minutes of it, with an empty ledger to show for it.
    const refusedPlans = createProgressionMemory();
    const foodSearch = createFoodSearchNavigator({
        blockedSectors: failedFoodSectors(),
        onReject: rejected => recordFailedFoodSector(rejected),
        onSuppress: () => incrementControlMetric('failedSectorsSuppressed')
    });
    const mineCircuit = createHuntFailureCircuit();
    const terrainSearch = createFoodSearchNavigator({ baseRadius: 48, ringStep: 32 });
    const emergencyFixtures = createEmergencyFixtureGate();
    let spawnRecovery = true;

    function foodSearchOrigin() {
        const home = getHome();
        if (home && Number.isFinite(home.x) && Number.isFinite(home.z)) return home;
        const anchor = siteState()?.anchor;
        if (anchor && Number.isFinite(anchor.x) && Number.isFinite(anchor.z)) return anchor;
        const p = bot.entity?.position;
        return { x: p?.x ?? 0, z: p?.z ?? 0 };
    }

    function isSecureAtHome() {
        const home = getHome();
        return !!(home && bot.entity && homeEntranceSecure(bot)
            && isSecureInsideHome(bot));
    }

    function needsSpawnShelter() {
        if (!bot.entity) return false;
        if (isNightHoldActive()) return false;
        const sealed = isSealedIn(bot);
        const secureAtHome = isSecureAtHome();
        const home = getHome();
        const secureHomeReachable = !!(home && homeEntranceSecure(bot)
            && bot.entity.position.distanceTo(home) <= 48);
        if (secureHomeReachable) return false;
        if (sealed || secureAtHome) spawnRecovery = false;
        return needsSpawnRecovery({ spawnRecovery, hostileTime: isHostileTime(bot), sealed, secureAtHome });
    }

    function isReturningHome() {
        const home = getHome();
        return !!(intent.action === 'return_home' && home && bot.entity
            && homeEntranceSecure(bot)
            && bot.entity.position.distanceTo(home) <= 48);
    }

    // Never spreads a null sector into an intent. That spread is what produced an
    // explore command with no destination, which then refreshed itself forever.
    function huntRecoveryArgs() {
        const held = foodSearch.current() ?? foodSearch.nextTarget(foodSearchOrigin()).target;
        return held
            ? { x: held.x, z: held.z, sector: held.sector, safeGround: true }
            : { safeGround: true, sectorSearch: false };
    }

    // The single place a food sector becomes an intent. Either a real destination is
    // committed, or the cycle is declared exhausted once and the broken explore is
    // cleared so the spine can choose shelter, a hold, or a later retry.
    function rotateFoodSector(replanReason = 'target_invalidated') {
        const outcome = foodSearch.nextTarget(foodSearchOrigin());
        if (outcome.ok) {
            console.log(`🧭 Food search sector selected: X:${outcome.target.x} Z:${outcome.target.z}`);
            setIntent('explore', {
                x: outcome.target.x, z: outcome.target.z,
                sector: outcome.target.sector, safeGround: true, sectorSearch: true
            }, null, { force: true, source: 'survival_spine', replanReason });
            return outcome.target;
        }
        console.log(`SECTOR_EXHAUSTED ${JSON.stringify({
            reason: outcome.reason,
            retryAt: outcome.retryAt,
            retryInMs: Math.max(0, outcome.retryAt - Date.now())
        })}`);
        clearInvalidIntent(outcome.reason);
        // The hunt circuit must not stay open on a search that cannot continue,
        // or the spine keeps demanding the relocation this just abandoned.
        huntCircuit.completeRecovery({ preyVisible: false });
        return null;
    }

    // Terminate an intent that can no longer be executed: drop the arguments, release
    // navigation, and advance the revision so the next planner cycle recomputes from
    // the world rather than resuming a broken command.
    function clearInvalidIntent(reason = 'target_invalidated') {
        const cleared = intent.action;
        interruptNavigation(bot, {
            requester: 'planner:clear_invalid_intent',
            priority: NAV_PRIORITY.PLANNER,
            reason
        });
        intent.action = 'idle';
        intent.args = {};
        intent.sig = null;
        intent.decisionId = null;
        intent.version++;
        intent.meta = {
            action: 'idle', source: 'planner', priority: INTENT_PRIORITY.GENERAL,
            createdAt: Date.now(), createdRevision: currentStateRevision(),
            expiresAt: Date.now() + 30000,
            semanticKey: intentSemanticKey('idle', {})
        };
        refreshBudget.reset();
        lastSwitchAt = Date.now();
        advanceStateRevision(reason);
        console.log(`CONTROL ${JSON.stringify({
            from: cleared, to: 'idle', source: 'planner',
            accepted: true, reason
        })}`);
    }

    function shouldFinishHomeBeforeHunt() {
        if (!emergencyFixtures.canAttempt() || getHome() || !bot.entity
            || isHostileTime(bot) || nearestHostile(bot, 10)) return false;
        const site = siteState();
        if (!site?.blueprint || !site.anchor) return false;
        const readyForFixtures = site.phase === 'furnishing'
            || (Number.isFinite(site.total) && site.total > 0 && site.placed >= site.total);
        if (!readyForFixtures) return false;
        return Math.hypot(
            bot.entity.position.x - site.anchor.x,
            bot.entity.position.z - site.anchor.z
        ) <= 20;
    }

    function finishHomeNow() {
        return setIntent('build_house', {}, null, {
            force: true, source: 'survival_spine'
        });
    }

    function recoverFromFailedHunts() {
        if (shouldFinishHomeBeforeHunt()) return finishHomeNow();
        return setIntent('explore', huntRecoveryArgs(), null, { force: true });
    }

    // force: reflex-priority override (gasp, creeper flee, self-preservation). Those
    // must never be held off by the dwell timer — see canSwitchIntent.
    function setIntent(action, args, sig, {
        force = false,
        source = force ? 'reflex' : 'planner',
        createdAt = Date.now(),
        createdRevision = null,
        stateRevision = currentStateRevision(),
        expiresAt = action === 'flee' ? Date.now() + 6000 : Date.now() + 30000,
        threatExists = true,
        tacticalTelemetry = null,
        // Why the caller is replanning, when it knows. `force` alone only means
        // "skip the dwell timer" and must not be reported as a preemption.
        replanReason = null
    } = {}) {
        const nextArgs = args || {};
        const priority = intentPriorityFor(action, source);
        const intentRevision = Number.isFinite(createdRevision)
            ? createdRevision : stateRevision;
        const nextMeta = {
            action, source, priority, createdAt,
            createdRevision: intentRevision,
            expiresAt,
            semanticKey: intentSemanticKey(action, nextArgs)
        };
        const transition = {
            from: intent.action,
            to: action,
            fromSource: intent.meta?.source ?? 'unknown',
            toSource: source,
            priority,
            // Metadata can describe the action that just completed while body
            // outcome handling has already settled the actual body to idle. A key
            // match alone would then "refresh" explore forever without ever putting
            // explore back into intent.action. Equivalence requires the motor command
            // itself to still be active.
            semanticEquivalent: intent.action === action
                && (intent.meta?.semanticKey === nextMeta.semanticKey
                    || (action === 'explore' && equivalentExploreIntent(intent.args, nextArgs))),
            stateRevision: currentStateRevision(),
            navigationOwner: navigationSnapshot(bot)?.owner ?? null,
            reason: '',
            accepted: false
        };
        if (intentIsStale(nextMeta, {
            revision: currentStateRevision(), threatExists
        })) {
            transition.reason = 'stale_intent_discarded';
            incrementControlMetric('staleIntentsDiscarded');
            console.log(`CONTROL ${JSON.stringify(transition)}`);
            return false;
        }
        const activeTransaction = getControlTransaction();
        const controlPermission = controlProposalAllowed({
            source, priority, transaction: activeTransaction
        });
        if (!controlPermission.allowed) {
            transition.reason = controlPermission.reason;
            incrementControlMetric('equivalentIntentsSuppressed');
            if (controlPermission.reason === 'protected_night_hold') {
                console.log(`CONTROL ${JSON.stringify(transition)}`);
            }
            return false;
        }
        if (isNightHoldActive() && priority > INTENT_PRIORITY.NIGHT_HOLD) {
            exitNightHold(`higher_priority_emergency:${source}`);
        }
        if (transition.semanticEquivalent) {
            if (!intentRefreshable(nextMeta)) {
                incrementControlMetric('equivalentIntentsSuppressed');
                transition.reason = 'equivalent_intent_not_refreshable';
                return false;
            }
            // A sector search that lost its destination is not refreshable — the
            // command cannot be executed, so re-affirming it only hides that.
            if (!intentArgsExecutable(action, nextArgs)) {
                incrementControlMetric('equivalentIntentsSuppressed');
                transition.reason = 'equivalent_refresh_missing_required_args';
                console.log(`CONTROL ${JSON.stringify(transition)}`);
                clearInvalidIntent('target_invalidated');
                return false;
            }
            // ...and refreshing forever while the body has not moved is the soft-lock
            // itself: 751 suppressed refreshes, eighteen minutes, no action executed.
            const budget = refreshBudget.record(nextMeta.semanticKey, bot.entity?.position);
            if (budget.exhausted) {
                incrementControlMetric('equivalentIntentsSuppressed');
                transition.reason = 'failed_no_progress';
                console.log(`CONTROL ${JSON.stringify({ ...transition, refreshes: budget.count })}`);
                clearInvalidIntent('failed_no_progress');
                return false;
            }
            intent.meta = { ...intent.meta, ...nextMeta, createdAt: intent.meta.createdAt };
            intent.args = { ...intent.args, ...nextArgs };
            incrementControlMetric('equivalentIntentsSuppressed');
            transition.reason = 'equivalent_intent_refreshed';
            console.log(`CONTROL ${JSON.stringify(transition)}`);
            return false;
        }
        // Repeating the exact command is not a new intent. The running action keeps
        // its version and decision id, so its eventual result remains attributable.
        if (isSameIntent(intent.action, intent.args, action, nextArgs)) return false;
        // A forced cabin finish at lethal hunger is a single bounded opportunity,
        // not a permanent priority. Once claimed, the next survival cycle hunts.
        if (action === 'build_house' && force && shouldFinishHomeBeforeHunt()
            && !emergencyFixtures.begin()) return false;
        const switchTime = Date.now();
        // Body outcome handling can select a fallback directly without creating a
        // new command/version. Do not let metadata from the action that just ended
        // lend that fallback an unrelated (often emergency) priority.
        const activePriority = intent.meta?.action === intent.action
            ? (intent.meta?.priority ?? INTENT_PRIORITY.GENERAL)
            : intentPriorityFor(intent.action, 'body_outcome');
        const requestedTactic = action === 'build_shelter' && nextArgs.emergencyCover === true
            ? 'emergency_cover' : action;
        const sameTierTactical = bodyExecuting && priority === activePriority
            ? trustedSameTierTacticalReplacement({
                from: intent.action,
                to: requestedTactic,
                fromSource: intent.meta?.source,
                toSource: source,
                priority,
                telemetry: tacticalTelemetry ?? {}
            })
            : { allowed: false, reason: 'priority_not_equal' };
        const protectedHoldRequest = source === 'night_hold' && action === 'idle'
            && activePriority <= INTENT_PRIORITY.SURVIVAL_SPINE;
        if (bodyExecuting && intent.action !== 'idle' && priority <= activePriority
            && !sameTierTactical.allowed && !protectedHoldRequest) {
            transition.reason = 'priority_did_not_exceed_active_intent';
            console.log(`CONTROL ${JSON.stringify(transition)}`);
            return false;
        }
        // Same action with different arguments is a real retarget, so it receives
        // the same dwell protection as changing the action name.
        if (!force && intent.action === action && intent.action !== 'idle'
            && switchTime - lastSwitchAt < INTENT_DWELL_MS) {
            transition.reason = 'intent_dwell';
            console.log(`CONTROL ${JSON.stringify(transition)}`);
            return false;
        }
        // A committed multi-step build finishes before the mind can switch — only a
        // forced emergency reflex may interrupt it. This is what stops build_house from
        // being abandoned at 14 blocks while the mind re-plans underneath it.
        if (committed && !force) {
            if (!protectedHoldRequest) {
                transition.reason = 'committed_transaction';
                console.log(`CONTROL ${JSON.stringify(transition)}`);
                return false;
            }
        }
        if (!canSwitchIntent({
            currentAction: intent.action, nextAction: action,
            now: switchTime, lastSwitchAt, force
        })) {
            // Dropping the switch is the point: cancelling in-flight pathfinding every
            // 2s is what stopped navigation actions from ever reaching anything.
            transition.reason = 'intent_dwell';
            console.log(`CONTROL ${JSON.stringify(transition)}`);
            return false;
        }
        console.log(`🦾 Body switching to: ${action}`);
        if (activeTransaction && priority > activeTransaction.priority) {
            endControlTransaction(`higher_priority_emergency:${source}`);
        }
        lastSwitchAt = switchTime;
        // A changed argument can redirect an action just as surely as a changed
        // action name (for example explore toward a different place).
        interruptNavigation(bot, {
            requester: force ? 'planner:reflex-intent' : 'planner:intent',
            priority: force ? NAV_PRIORITY.REFLEX : NAV_PRIORITY.PLANNER,
            reason: `intent changed to ${action}`
        });
        // pvp.stop() is async: a sync catch cannot catch its rejection, and an
        // escaped rejection terminates the process on Node 26.
        try { if (bot.pvp?.target) bot.pvp.stop()?.catch?.(() => {}); } catch { /* ignore */ }
        if (fallbackActionReady(action, bot.inventory.items())) fallbackAction = action;
        intent.action = action;
        intent.args = nextArgs;
        intent.sig = sig;
        intent.meta = nextMeta;
        // Cleared on EVERY applied switch: a stale id here would attribute the next
        // outcome to the wrong prompt/reply pair in the training data. The mind
        // stamps the fresh id synchronously after an LLM-driven setIntent.
        intent.decisionId = null;
        intent.version++;
        refreshBudget.reset();
        transition.accepted = true;
        transition.reason = transitionReason({
            force, priority, activePriority, replanReason,
            sameTierTactical: sameTierTactical.allowed ? sameTierTactical.reason : null,
            protectedHoldRequest
        });
        if (force) incrementControlMetric('preemptionsBySource', source);
        console.log(`CONTROL ${JSON.stringify(transition)}`);
        return true;
    }

    // ---- THE BODY: acts continuously, never waits for thinking ----
    async function bodyLoop() {
        let futileStreak = 0;
        let lastVersion = -1;
        let lastAction = 'idle';

        while (true) {
            await sleep(300);
            if (!bot.entity) continue;
            if (isValidating()) continue; // park: dawn skill validation is driving the bot
            if (intent.action === 'idle') { await sleep(700); continue; }
            if (intent.version !== lastVersion) {
                // Only reset futile streak when the ACTION itself changed —
                // version bumps from drives/LLM that return to the SAME action
                // must NOT reset the stuck counter.
                if (intent.action !== lastAction) futileStreak = 0;
                lastAction = intent.action;
                lastVersion = intent.version;
            }

            const v = intent.version;
            const act = intent.action;
            const sig = intent.sig;
            const decId = intent.decisionId; // flight recorder: which LLM decision chose this run
            const itemsBefore = inventorySnapshot(bot.inventory.items());
            const invBefore = Object.values(itemsBefore).reduce((n, count) => n + count, 0);
            const foodBefore = edibleCount(bot); // hunt_food is judged on FOOD, not distance
            const posBefore = bot.entity.position.clone();
            const vitalsBefore = vitalSnapshot(bot);
            const deathsBefore = getDeathCount();
            const entitiesBefore = entitySnapshot(bot.entities);
            // The active build footprint is privileged evidence: a cabin cell going up
            // must never be evicted by unrelated world churn elsewhere in the chunks.
            const blockObserver = observeBlockChanges(bot, { area: siteEvidenceArea() });
            const startedAt = actionClock.mark();
            const argsUsed = intent.args; // snapshot like act/sig: a concurrent setIntent must not relabel this run

            let failNote = null;
            let actionResult = null;
            let blockChanges = [];
            // Bracket the action so dawn skill validation can WAIT for it to finish
            // instead of starting to drive the bot mid-action. Without this the two
            // fight over the pathfinder and each aborts the other's goto().
            // Arm the commitment lock for a constructive multi-step action so the mind
            // cannot switch the intent out from under an in-flight build.
            committed = COMMITTED.has(act);
            bodyExecuting = true;
            markBodyBusy(true);
            const transactionMode = act === 'write_skill'
                ? TRANSACTION_MODE.SKILL_AUTHORING
                : (act === 'build_house' || act === 'build_blueprint')
                    ? TRANSACTION_MODE.COMMITTED_BUILD
                    : null;
            if (transactionMode) {
                beginControlTransaction(transactionMode, {
                    owner: `body:${act}`,
                    timeoutMs: act === 'write_skill' ? 180000 : 120000
                });
            }
            try {
                actionResult = await executeAction(bot, act, argsUsed, {
                    ...deps,
                    // Injected rather than imported: actions.js importing prospecting.js
                    // would close an import cycle, since prospecting.js imports actions.js.
                    // mine_tunnel runs for tens of seconds, so without this checkpoint the
                    // agent would not look at what it just exposed until the whole tunnel
                    // finished.
                    prospect: target => harvestPassingOre(target, { unmetNeeds: unmetNeedIds() }),
                    // Surface food search has the same problem: one explore leg can
                    // last 30 seconds, long enough to walk into and then out of sight
                    // of an animal. Short route checkpoints preserve the trip while
                    // allowing a safe passing kill.
                    huntPassing: () => huntPassingAnimal(bot)
                });
            } catch (err) {
                failNote = err.message;
                actionResult = err.actionResult ?? null;
                console.log(`🦾 Body error during ${act}: ${err.message}`);
            } finally {
                // Stop before any planner-side bookkeeping can be attributed to the
                // action. Calling stop repeatedly is safe if cleanup paths converge.
                blockChanges = blockObserver.stop();
                markBodyBusy(false);
                committed = false;
                bodyExecuting = false;
                if (transactionMode) {
                    endControlTransaction(failNote
                        ? 'failure'
                        : (actionResult?.status ?? 'success'));
                }
            }
            if (!bot.entity) continue;

            const itemsAfter = inventorySnapshot(bot.inventory.items());
            const itemDeltas = inventoryDeltas(itemsBefore, itemsAfter);
            const invAfter = Object.values(itemsAfter).reduce((n, count) => n + count, 0);
            const grew = invAfter > invBefore;
            const movement = positionDelta(posBefore, bot.entity.position);
            const moved = movement.distance > 5;
            const vitalChanges = vitalDeltas(vitalsBefore, vitalSnapshot(bot));
            const entitiesChanged = entityDeltas(entitiesBefore, entitySnapshot(bot.entities));
            const sealed = act === 'build_shelter' && isSealedIn(bot);
            const homeNow = getHome();
            const damageTaken = Math.max(0, -vitalChanges.health);
            const revisionReasons = [];
            if (Object.keys(itemDeltas).length) revisionReasons.push('inventory_delta');
            if (vitalChanges.food !== 0) revisionReasons.push(
                vitalChanges.food > 0 ? 'food_consumed_or_gained' : 'hunger_changed'
            );
            if (entitiesChanged.appeared?.length || entitiesChanged.disappeared?.length) {
                revisionReasons.push('threat_or_entity_transition');
            }
            revisionReasons.push(failNote ? 'action_failed' : 'action_completed');
            advanceStateRevision(revisionReasons.join('+'));

            // Success is judged PER ACTION now. `moved` is no longer a universal
            // success: crediting travel is what taught the habit tree that hunting
            // at night works 84% of the time when it actually returned food 13
            // times in 55 "successes".
            const actualAction = actionResult?.actualAction ?? act;
            const actionCompleted = !actionResult || actionResult.status === ACTION_STATUS.COMPLETED;
            const actionRanToOutcome = !actionResult
                || actionResult.status === ACTION_STATUS.COMPLETED
                || actionResult.status === ACTION_STATUS.NO_PROGRESS;
            const metrics = {
                grew,
                moved,
                sealed,
                itemDeltas,
                foodGained: didGainFood(foodBefore, edibleCount(bot), vitalChanges.food),
                inventoryDropped: invAfter < invBefore,
                atHome: !!homeNow && bot.entity.position.distanceTo(homeNow) < 3,
                slept: !!bot.isSleeping,
                threatCleared: !nearestHostile(bot, 6),
                actionDetails: actionResult?.details ?? {}
            };
            const deathsAfter = getDeathCount();
            if (isRegenerationEvidence({
                healthGained: vitalChanges.health,
                food: bot.food ?? 0,
                deathsBefore,
                deathsAfter
            })) {
                recordPhysicalMilestone('regeneration_started', {
                    verified: true,
                    healthGained: vitalChanges.health,
                    food: bot.food ?? null,
                    deathsBefore,
                    deathsAfter,
                    action: actualAction
                }).catch(() => {});
            }
            if (metrics.foodGained || (bot.food ?? 0) >= 6 || edibleCount(bot) > 0) {
                emergencyFixtures.reset();
            }
            // The ledger learns what the body truly performed; the decision and
            // habit systems learn whether the originally requested objective worked.
            const executionProductive = actionCompleted && judgeOutcome(actualAction, metrics);
            const productive = actionCompleted && judgeOutcome(act, metrics);

            const elapsedMs = actionClock.elapsedSince(startedAt);
            if (act === 'hunt_food' && actionRanToOutcome) {
                const wasOpen = huntCircuit.isOpen();
                const isOpen = huntCircuit.record(productive);
                if (productive) {
                    const sector = foodSearch.current()?.sector;
                    if (Number.isInteger(sector)) {
                        recordFoodForSector(sector,
                            Math.max(1, Number(actionResult?.details?.foodGained) || 0));
                    }
                    foodSearch.complete();
                } else if (isOpen && !wasOpen) {
                    if (foodSearch.current()) {
                        foodSearch.rejectCurrent('empty_food_sector');
                    }
                    rotateFoodSector('empty_food_sector');
                }
            }
            if (act === 'mine_stone' && actualAction === 'mine_stone' && actionRanToOutcome) {
                const wasOpen = mineCircuit.isOpen();
                const isOpen = mineCircuit.record(productive);
                if (productive) {
                    terrainSearch.complete();
                } else if (isOpen && !wasOpen) {
                    const chosen = terrainSearch.nextTarget(foodSearchOrigin());
                    console.log(chosen.ok
                        ? `🧭 Dry-ground mining sector selected: X:${chosen.target.x} Z:${chosen.target.z}`
                        : `🧭 No dry-ground mining sector available (${chosen.reason}).`);
                }
            }
            if (act === 'explore' && huntCircuit.isOpen()) {
                if (actionResult?.details?.waterRouteRefused) {
                    const rejected = foodSearch.rejectCurrent(
                        actionResult.reason ?? 'water boundary'
                    );
                    console.log(`🧭 Water-blocked food sector ${rejected?.sector ?? 'unknown'} cooled down.`);
                    rotateFoodSector('target_invalidated');
                }
                const preyVisible = !needsSurfaceRecovery(bot) && !!nearestVisibleEntity(bot,
                    e => isEligibleFoodPreyNow(bot, e)
                        && Math.abs((e.position?.y ?? 0) - bot.entity.position.y) <= 8,
                    48);
                const reachedWaypoint = foodSearch.reached(bot.entity.position);
                if (preyVisible || reachedWaypoint) {
                    huntCircuit.completeRecovery({ preyVisible });
                    console.log(preyVisible
                        ? '🍖 Safe food prey detected in the new search sector — resuming the hunt.'
                        : '🧭 Food-search waypoint reached — probing this sector before expanding farther.');
                }
            }
            if (act === 'explore' && mineCircuit.isOpen()
                && argsUsed?.safeGround
                && actionResult?.details?.safeGroundReached
                && isStableSurfacePosition(bot) && !isSealedIn(bot)) {
                mineCircuit.completeRecovery();
                terrainSearch.complete();
                console.log('🧭 Stable dry ground reached — stone mining may be tried here now.');
            }
            let wasNoOp = false;
            // Order matters. A thrown error reports its OWN specific message first (so
            // mine_tunnel's "no solid rock face" reaches the mind, and a throw is never
            // mislabelled COMPLETE). The specific success/refusal branches come next, so
            // they are not shadowed — return_home-while-already-home is a SUCCESS, not a
            // failed precondition. isNoOp is the penultimate catch-all: it claims only the
            // genuinely silent, instant, unproductive returns nothing else explains.
            if (failNote) {
                lastOutcome = { action: act, note: `failed: ${failNote}` };
            } else if (actionResult?.status === ACTION_STATUS.PRECONDITION_FAILED) {
                wasNoOp = true;
                lastOutcome = { action: act, note: `could not start: ${actionResult.reason}` };
                console.log(`🦾 ${act} could not start — ${actionResult.reason}`);
                await sleep(1500);
            } else if (act === 'return_home' && homeNow && isSecureInsideHome(bot)) {
                lastOutcome = { action: act, note: 'COMPLETE — you are standing AT home right now. Going home again does nothing; deposit_items, craft_tools, or building upgrades are the useful moves here.' };
            } else if (act === 'recover_items' && !productive && isHostileTime(bot) && !invItem(bot, i => i.name.endsWith('_sword'))) {
                lastOutcome = { action: act, note: 'REFUSED — night corpse runs without a sword have killed you before; wait for dawn or arm yourself first.' };
            } else if (act === 'fight' && !productive) {
                lastOutcome = { action: act, note: 'no fightable hostile was in reach by the time you acted — threat info goes stale while you think.' };
            } else if (isNoOp(elapsedMs, productive, actionResult?.status)) {
                wasNoOp = true;
                lastOutcome = { action: act, note: noOpNote(act) };
                console.log(`🦾 ${act} returned in ${elapsedMs}ms without running — precondition unmet.`);
                // Back off so an instantly-bailing action cannot spin the loop at full speed.
                await sleep(1500);
            } else if (actualAction !== act) {
                lastOutcome = {
                    action: act,
                    note: `delegated to ${actualAction}; ${productive
                        ? 'the original goal was achieved'
                        : executionProductive
                            ? `${actualAction} made progress, but the original ${act} goal was not achieved`
                            : 'neither the delegated work nor the original goal made progress'}`
                };
            } else {
                lastOutcome = { action: act, note: productive ? 'made progress' : 'achieved nothing this round' };
            }
            // Opportunistic prospecting: the body has just finished an action and is
            // wherever that left it. Ore it can actually harvest, near enough to be
            // worth the detour, gets taken now rather than walked past forever — the
            // agent used to tunnel straight past exposed lapis because lapis was not
            // a word it knew. Never throws, so a failed detour cannot fail the action.
            // Standing at an accepted offer is what proves the words were true. This
            // records evidence and nothing else — it can make adopt_home AVAILABLE,
            // it can never make it happen.
            try { verifyCommitmentsNear(bot.entity.position); } catch { /* mid-respawn */ }

            const passing = await harvestPassingOre(bot, { unmetNeeds: unmetNeedIds() });
            if (passing.mined.length) {
                console.log(`⛏️ Picked up ${passing.mined.join(', ')} on the way.`);
            }

            // Food works the same way as ore: take what you are passing. Waiting until
            // hunger is low means hunting when weak, in whatever place you happen to be
            // standing — which is how four live days produced zero food and a death at
            // food 0. Meat banked while safe is the meal you do not have to find later.
            const caught = await huntPassingAnimal(bot);
            if (caught.killed.length) {
                console.log(`🍖 Took ${caught.killed.join(', ')} on the way — stocked for later.`);
            }

            // Body-level immobility net. The displacement is already measured for the
            // ledger; this asks the one question no per-action code path can answer
            // on its own — is this agent going anywhere at all?
            if (immobility.record({
                distance: movement.distance,
                // An action label alone is not proof that movement was commanded.
                // Only an executor result carrying failed movement evidence may arm
                // this slower fallback; the navigation-aware brainstem handles live
                // in-flight deadlocks.
                expectedStationary: actionResult?.details?.movementAttempted !== true
                    || actionResult?.details?.movementFailed !== true
                    || act === 'idle' || act === 'sleep_in_bed'
                    || !!bot.isSleeping || isProtectedShelter(bot)
                    || isNightHoldActive()
            })) {
                console.warn(`🧭 ${IMMOBILITY_LIMIT} actions in a row with no movement — the body is going nowhere; carving free.`);
                if (isNearPermanentHome(bot)) {
                    console.warn('🏠 Planner immobility recovery is suppressed beside the permanent home; the next decision must use its doorway.');
                } else {
                    const escape = await escapeConfinement(bot, { owner: 'planner:immobility' });
                    console.warn(escape.freed
                        ? `🧭 Freed — moved ${escape.distance.toFixed(1)} blocks.`
                        : '🧭 Could not carve free; this position may be genuinely sealed.');
                }
            }

            const outcomeStillCurrent = shouldRecordOutcome(intent.version, v);
            if (outcomeStillCurrent) {
                futileStreak = nextFutileStreak(futileStreak, productive);
                // A superseded action never got a fair trial, so it is evidence of
                // nothing — same rule the habit tree and flight recorder already use.
                outcomeLog.record({ action: act, note: lastOutcome?.note ?? '', productive });
            }

            // An action cancelled by a NEW intent never got a fair trial — it is
            // evidence of nothing. Recording those decayed a 95% mine_stone habit to
            // 65% (below the firing threshold) purely from self-inflicted
            // interruptions, and fed the same false failures to the Lab and Drives.
            // A superseded action is not evidence about the newer intent, but real
            // physical work still belongs in the execution ledger. This preserves
            // mined blocks and collected drops without teaching a false habit or
            // marking the original decision successful.
            if (outcomeStillCurrent || executionProductive) {
                const ledgerName = actualAction === 'use_skill' && argsUsed?.name
                    ? `skill:${argsUsed.name}`
                    : actualAction;
                const ledgerStatus = physicalLedgerStatus(actionResult, {
                    productive,
                    executionProductive
                });
                ledger.setDay(Math.floor((bot.time?.age ?? 0) / 24000));
                ledger.record({
                    action: ledgerName,
                    requestedAction: act,
                    status: ledgerStatus,
                    reason: actionResult?.reason ?? null,
                    trace: actionResult?.trace?.map(t => ({
                        action: t.action, status: t.status, delegatedTo: t.delegatedTo
                    })) ?? [{ action: act, status: ACTION_STATUS.COMPLETED }],
                    ms: elapsedMs,
                    yield: invAfter - invBefore,
                    itemDeltas,
                    positionDelta: movement,
                    vitalDeltas: vitalChanges,
                    entityDeltas: entitiesChanged,
                    blockChanges,
                    physicalStart: {
                        position: movement.from,
                        vitals: vitalsBefore,
                        inventory: itemsBefore
                    },
                    physicalEnd: {
                        position: movement.to,
                        vitals: vitalSnapshot(bot),
                        inventory: itemsAfter
                    },
                    verification: actionResult?.details ?? {},
                    successPredicate: {
                        passed: ledgerStatus === ACTION_STATUS.COMPLETED,
                        status: ledgerStatus
                    },
                    damage: damageTaken,
                    moved,
                    night: isHostileTime(bot),
                    productive: executionProductive,
                    // No-ops stay in the day file as diagnostics but are excluded from
                    // all aggregates — 54 reflex-flee instant returns had made 'flee'
                    // a fake "worst performer" the Lab kept trying to beat.
                    noop: wasNoOp
                }).catch(() => {});

                // Flight recorder: join the measured outcome to the LLM decision that
                // chose this run (null for habit/reflex-driven runs — those have no
                // prompt→reply pair to train on).
                if (outcomeStillCurrent) {
                    resolveDecision(decId, {
                        productive, ms: elapsedMs, yield: invAfter - invBefore,
                        damage: damageTaken, noop: wasNoOp,
                        requestedAction: act,
                        actualAction,
                        status: ledgerStatus,
                        reason: actionResult?.reason ?? null,
                        itemDeltas,
                        positionDelta: movement,
                        vitalDeltas: vitalChanges,
                        entityDeltas: entitiesChanged,
                        blockChanges,
                        trace: actionResult?.trace ?? []
                    }).catch(() => {});
                } else {
                    cancelDecision(decId,
                        'superseded by a newer intent; measured physical progress was retained in the ledger')
                        .catch(() => {});
                }

                // A skill only becomes a Breakthrough once it has measurably PRODUCED
                // something in the real ledger — writeSkill's "it ran without throwing"
                // is how a hallucinated mechanic once entered the vault as verified
                // fact. logBreakthrough's slug dedup makes this fire once per skill.
                if (actualAction === 'use_skill' && executionProductive && argsUsed?.name) {
                    logBreakthrough(`skill-${argsUsed.name}`,
                        `## 🏆 Breakthrough: skill "${argsUsed.name}" proved itself\n`
                        + `My self-written skill ${argsUsed.name} ran and measurably produced results `
                        + `(inventory ${invBefore} -> ${invAfter}). I can rely on it with use_skill.`).catch(() => {});
                }

                // Outcomes feed the habit tree — but a spinning failure only counts once,
                // so one bad night can't record hundreds of poisoned tries.
                // The habit tree learns from HARM as well as achievement: an action that
                // got what it wanted but cost real health is not a win, which is how
                // "hunting at night is dangerous" becomes learnable from experience.
                // `repeatHasWorkLeft` excluded: a run that changed nothing is not
                // evidence the action works. Crediting those is how an idle no-op
                // becomes the habit tree's favourite move.
                if (outcomeStillCurrent && HABITABLE.includes(act) && sig && futileStreak < 2
                    && repeatHasWorkLeft(actionResult?.details)) {
                    const worthIt = scoreAction({ achieved: productive, damage: damageTaken, died: false });
                    await recordOutcome(sig, act, worthIt).catch(() => {});
                }
                if (!outcomeStillCurrent) {
                    console.log(`🦾 ${act} was superseded mid-action — retained measured physical progress only.`);
                }
                // Is the AGENT getting anywhere? Every action above can succeed on its
                // own terms while the body walks a treadmill — live, 186 consecutive
                // "productive" explores between two cells nine blocks apart.
                const travel = progressMonitor.record(act, bot.entity?.position);
                if (travel.oscillating) {
                    console.log(`OSCILLATION ${JSON.stringify({
                        action: travel.action,
                        grossBlocks: Math.round(travel.gross),
                        netBlocks: Math.round(travel.net),
                        pinnedTo: travel.pinnedTo
                    })}`);
                    // Exclude the cells it has been bouncing between so the next
                    // frontier search cannot pick them, then force a fresh decision.
                    excludeFrontierCells(travel.pinnedTo);
                    progressMonitor.reset();
                    intent.action = 'idle';
                    intent.args = {};
                    intent.sig = null;
                    intent.version++;
                    advanceStateRevision('oscillation_broken');
                }
            } else {
                console.log(`🦾 ${act} was superseded mid-action — not recording it as an outcome.`);
                cancelDecision(decId, 'superseded by a newer intent before completion').catch(() => {});
            }

            const steadyFallback = fallbackActionReady(fallbackAction, bot.inventory.items()) ? fallbackAction : null;
            if (!steadyFallback) fallbackAction = null;

            if (!REPEATABLE.has(act) && intent.version === v) {
                // One-shot done: keep the hands busy with the last repeatable activity
                // while the mind thinks — unless we're sealed in or sleeping.
                if (!productive) {
                    console.log(`🦾 ${act} did not achieve its objective — clearing stale fallback work and rethinking the dependency.`);
                    intent.action = 'idle';
                    intent.args = {};
                    intent.sig = null;
                } else if (steadyFallback && !isProtectedShelter(bot) && act !== 'sleep_in_bed'
                    && !(act === 'idle' && isHostileTime(bot))) {
                    console.log(`🦾 ${act} done — staying busy with ${steadyFallback} while thinking.`);
                    intent.action = steadyFallback;
                    intent.args = {};
                    intent.sig = null;
                } else {
                    intent.action = 'idle';
                }
            } else if (REPEATABLE.has(act) && intent.version === v) {
                if (!repeatHasWorkLeft(actionResult?.details)) {
                    // Succeeded by having nothing to do. Repeating cannot change that,
                    // and re-running it at loop speed is what produced 41 identical
                    // 1ms build_shelter records in a single ledger.
                    console.log(`🦾 ${act} has nothing left to do — holding instead of repeating it.`);
                    intent.action = 'idle';
                    intent.args = {};
                    intent.sig = null;
                } else if (!productive) {
                    // Repeatable action achieving nothing: back off, and after three
                    // futile rounds stop entirely instead of spinning all night.
                    if (!wasNoOp) await sleep(1500); // the no-op branch already backed off
                    if (futileStreak >= 3) {
                        futileStreak = 0;
                        if (act === 'hunt_food' && huntCircuit.isOpen()) {
                            console.log('🦾 hunt_food failed repeatedly — relocating before selecting another safe prey target.');
                            recoverFromFailedHunts();
                            continue;
                        }
                        if (act === 'mine_stone' && mineCircuit.isOpen()) {
                            console.log('🦾 mine_stone failed repeatedly at these targets — stopping so the mind can reassess visible local evidence.');
                            intent.action = 'idle';
                            intent.args = {};
                            intent.sig = null;
                            continue;
                        }
                        if (act === 'explore' && huntCircuit.isOpen()) {
                            // Underground, the route is blocked by the ceiling, not the
                            // destination — rotating sectors just relabels a walk the body
                            // cannot start. The live log burned 25+ sectors hundreds of
                            // blocks out (X:203, X:-229...) without moving one block
                            // sideways. Each explore attempt already climbs a little via
                            // goToSurface, so staying on the SAME heading keeps that
                            // progress compounding instead of resetting it.
                            if (needsSurfaceRecovery(bot)) {
                                console.log('🧭 Blocked by the ceiling, not the destination — continuing upward instead of rotating food sectors.');
                                continue;
                            }
                            const previous = foodSearch.current();
                            foodSearch.rejectCurrent('navigation_no_progress');
                            console.log(`🧭 Food-search route blocked near X:${previous?.x ?? '?'} Z:${previous?.z ?? '?'}.`);
                            rotateFoodSector('target_invalidated');
                            continue;
                        }
                        if (act === 'build_shelter' && isHostileTime(bot)) {
                            console.log('🦾 Shelter sites failed — keeping the night-safety goal, pausing, then trying only blacklisted-safe alternatives.');
                            await sleep(5000);
                            continue;
                        }
                        // Never just stand there: dig in if it's a dangerous night,
                        // otherwise fall back to the last steady work.
                        const canShelter = !!invItem(bot, i => isPlaceable(i.name));
                        if (isHostileTime(bot) && !isProtectedShelter(bot) && canShelter && act !== 'build_shelter') {
                            console.log(`🦾 ${act} keeps accomplishing nothing — night outside, digging in instead of standing around.`);
                            intent.action = 'build_shelter';
                            intent.args = {};
                            intent.sig = null;
                        } else if (steadyFallback && steadyFallback !== act) {
                            console.log(`🦾 ${act} keeps accomplishing nothing — staying busy with ${steadyFallback} while rethinking.`);
                            intent.action = steadyFallback;
                            intent.args = {};
                            intent.sig = null;
                        } else {
                            console.log(`🦾 ${act} keeps accomplishing nothing here — stopping to rethink.`);
                            intent.action = 'idle';
                        }
                    }
                }
            }
        }
    }

    // ---- THE MIND: deliberates in parallel with the acting body ----
    async function mindLoop() {
        let cycle = 0;
        let cachedSystemPrompt = null;
        let lastJournalDay = null;
        let lastMatrix = null;    // previous day's Telemetry Matrix, for stagnation checks
        let flushNextPrompt = false;
        const llmBackoff = createBackoff({ first: 5000, max: 60000 });
        let lastSpokenAction = null;
        let lastChatAt = 0;
        let lastRecallKey = '';
        let lastRecallLogAt = 0;
        let lastDaylightSafe = null;
        let lastThreatKey;
        let lastHoldReasoningAt = 0;

        while (true) {
            await sleep(MIND_INTERVAL);
            if (!bot.entity) continue;
            if (getControlTransaction()) continue;

            try {
                const timeOfDay = bot.time?.timeOfDay ?? 0;
                const dayNumber = Math.floor((bot.time?.age ?? 0) / 24000);
                if (lastJournalDay === null) lastJournalDay = dayNumber;

                const situation = `Minecraft survival. Health ${bot.health}/20, food ${bot.food}/20, `
                    + `${isHostileTime(bot) ? 'night or dawn with hostile mobs' : 'safe daylight'}. `
                    + `Hostiles nearby: ${deps.state.nearbyEntities.join(', ') || 'none'}. `
                    + `Inventory: ${bot.inventory.items().map(i => i.name).join(', ') || 'empty'}.`;
                cycle++;

                // Recall is lazy: deterministic spine/habit cycles never call Ollama's
                // embedding model or inject literary journals into motor decisions.
                // Chat and reflection may still request journals through memory.js.
                const systemPromptForDeliberation = async () => {
                    if (!cachedSystemPrompt || cycle % MEMORY_REFRESH_CYCLES === 0) {
                        const memoryVault = await retrieveRelevant(situation, {
                            k: 2,
                            includeJournals: false
                        });
                        const recallKey = (memoryVault.recalled ?? []).join('|');
                        if (recallKey && (recallKey !== lastRecallKey
                            || Date.now() - lastRecallLogAt >= 5 * 60 * 1000)) {
                            console.log(`📚 Recalled: ${memoryVault.recalled.join(', ')}`);
                            lastRecallKey = recallKey;
                            lastRecallLogAt = Date.now();
                        }
                        const inheritedKnowledge = formatInheritedKnowledge(
                            `${situation} Current goal: ${status.currentGoal || 'choose a purpose'}. Current action: ${intent.action}.`,
                            { availableActions: VALID_ACTIONS, limit: 4 }
                        );
                        cachedSystemPrompt = buildPersona({ ...memoryVault, inheritedKnowledge });
                    }
                    let systemPrompt = cachedSystemPrompt;
                    if (flushNextPrompt) {
                        systemPrompt = minimalSystemPrompt(flushNextPrompt);
                        cachedSystemPrompt = null;
                        flushNextPrompt = false;
                    }
                    try {
                        systemPrompt += '\n\n' + formatTelemetryPrompt(
                            validateMatrix(buildMatrix(bot, status.currentGoal))
                        );
                    } catch (err) {
                        console.log('🧭 Telemetry prompt block skipped:', err.message);
                    }
                    return systemPrompt;
                };

                if (dayNumber > lastJournalDay) {
                    lastJournalDay = dayNumber;
                    // Bring-up quiet: the journal echo loop, the Projects that confabulate
                    // goals, and the Lab that spawns junk skills all pull the agent off its
                    // one job. Silence them until the survival floor is solid.
                    if (!QUIET_MIND) {
                        const systemPrompt = await systemPromptForDeliberation();
                        writeDawnJournal(bot, systemPrompt).catch(err => console.log('📓 Journal failed:', err.message));
                        // The agent's own multi-day ambition: verify proofs, review, propose.
                        dawnProjectReview(bot, dayNumber).catch(err => console.log('🏗️ Project review failed:', err.message));
                        dawnReview(bot, buildSkillContext(bot), dayNumber).catch(err => console.log('🧪 Lab failed:', err.message));
                    }

                    // Stagnation guard: compare today's matrix to yesterday's.
                    try {
                        const memDir = DATA_DIR;
                        const curr = await readLatestMatrix(memDir);
                        if (curr && lastMatrix && curr.day !== lastMatrix.day && shouldFlush(lastMatrix, curr)) {
                            console.warn('🧹 Stagnation detected (>=85% spatial+inventory over 2 days) — flushing stale context.');
                            cachedSystemPrompt = null;   // drop injected memory text
                            flushNextPrompt = curr;      // next prompt is minimal (coords+inv only)
                            flushChatHistory();
                        }
                        lastMatrix = curr;
                    } catch (err) {
                        // Silent is fine here (a missing matrix is normal on day 0);
                        // invisible is not — a bug in shouldFlush would hide forever.
                        console.log('🧹 Stagnation check skipped:', err.message);
                    }
                }

                const nightNow = isHostileTime(bot);
                if (!nightNow) spawnRecovery = false;
                const homeForSafety = getHome();
                const homeDistanceNow = homeForSafety
                    ? bot.entity.position.distanceTo(homeForSafety)
                    : null;
                const homeSecureNow = homeEntranceSecure(bot);
                const insideHomeNow = !!(homeSecureNow && isSecureInsideHome(bot));
                const homeInteriorPresentNow = !!isPhysicallyInsideHome(bot);
                const shelteredNow = isProtectedShelter(bot)
                    || insideHomeNow;
                const daylightSafe = !nightNow && !nearestHostile(bot, 8);
                if (lastDaylightSafe !== null && daylightSafe !== lastDaylightSafe) {
                    advanceStateRevision(`daylight_safety:${daylightSafe ? 'safe' : 'unsafe'}`);
                }
                lastDaylightSafe = daylightSafe;
                const threatNow = nearestHostile(bot, 12);
                const threatKey = threatNow ? `${threatNow.id ?? threatNow.name}` : null;
                if (lastThreatKey !== undefined && threatKey !== lastThreatKey) {
                    advanceStateRevision(threatKey ? 'threat_appeared_or_changed' : 'threat_disappeared');
                }
                lastThreatKey = threatKey;
                const holdInventoryKey = bot.inventory.items()
                    .map(item => `${item.name}:${item.count}`)
                    .sort()
                    .join('|');
                if (isNightHoldActive()) {
                    const hold = getSurvivalControlState().hold;
                    const cavityHold = hold?.kind === 'safest_available_cavity';
                    const cavityDistance = hold?.site
                        ? Math.hypot(
                            bot.entity.position.x - hold.site.x,
                            bot.entity.position.y - hold.site.y,
                            bot.entity.position.z - hold.site.z
                        )
                        : 0;
                    const cavityStillSafe = cavityHold
                        && needsSurfaceRecovery(bot)
                        && classifyPosition(bot) !== POSITION_KIND.WATER
                        && !nearestHostile(bot, 8)
                        && cavityDistance <= 1.75;
                    const damaged = Number.isFinite(hold?.health)
                        && (bot.health ?? 20) < hold.health;
                    const inventoryChanged = hold?.inventoryKey != null
                        && hold.inventoryKey !== holdInventoryKey;
                    const holdRelease = nightHoldReleaseReason({
                        safeDaylightExit: hold?.experiencedHostilePeriod === true && daylightSafe,
                        heldMs: hold?.enteredAt ? Date.now() - hold.enteredAt : 0,
                        night: nightNow,
                        breach: !shelteredNow && !cavityStillSafe,
                        damage: damaged,
                        waterIntrusion: classifyPosition(bot) === POSITION_KIND.WATER,
                        displacement: cavityHold && cavityDistance > 1.75,
                        inventoryChange: inventoryChanged
                    });
                    if (holdRelease) {
                        exitNightHold(holdRelease);
                    } else {
                        refreshNightHold({
                            site: shelterState.site
                                ?? shelterState.lastVerification?.feet
                                ?? getHome(),
                            health: bot.health,
                            inventoryKey: holdInventoryKey,
                            hostilePeriod: nightNow
                        });
                        // Refreshing the persisted interval is not a motor transition.
                        // Stamp the hold command once, then remain silent until a
                        // physical reevaluation trigger changes the state.
                        if (intent.action !== 'idle' || intent.meta?.source !== 'night_hold') {
                            setIntent('idle', {}, null, {
                                force: true,
                                source: 'night_hold'
                            });
                        }
                        status.lastPlan = {
                            action: 'idle',
                            tactic: cavityHold
                                ? 'NIGHT_HOLD - remaining in the safest available dry cavity'
                                : 'NIGHT_HOLD - remaining continuously inside verified cover',
                            lesson: '',
                            narration: cavityHold
                                ? 'Holding the safest available dry cavity until a physical reevaluation trigger occurs.'
                                : 'Holding verified shelter continuously until a physical reevaluation trigger occurs.',
                            goal: status.currentGoal || 'Survive and stay capable',
                            at: Date.now()
                        };
                        // NIGHT_HOLD owns the body, not cognition. A bounded,
                        // rate-limited reflection may prepare for daylight, but its
                        // text is never parsed into or applied as a motor command.
                        if (Date.now() - lastHoldReasoningAt >= 60000) {
                            lastHoldReasoningAt = Date.now();
                            const reflection = await llm.chat({
                                system: await systemPromptForDeliberation(),
                                user: 'NIGHT_HOLD owns the body. Briefly reason about one safe daylight priority from the current facts. Do not issue or execute an action.',
                                maxTokens: 80
                            });
                            console.log(`NIGHT_HOLD_REASON ${JSON.stringify({
                                applied: false,
                                reflection: String(reflection).slice(0, 300)
                            })}`);
                        }
                        continue;
                    }
                }
                observeNightShelter({
                    night: isHostileTime(bot),
                    sheltered: shelteredNow,
                    site: shelterState.site
                        ?? shelterState.lastVerification?.feet
                        ?? getHome(),
                    timeOfDay: bot.time?.timeOfDay ?? null
                }).catch(() => {});
                const constructionSite = siteState();
                // The mind must see the same material the executor will accept. This
                // counted cobblestone-or-non-dirt, so an agent carrying a full stack of
                // dirt was shown "Placeable Blocks Carried: 0" and told to go mine —
                // while standing on everything it needed. Once a site exists the count
                // pins to THAT house's material, because a cabin is one material.
                const constructionMaterials = new Set(
                    Object.values(constructionSite.palette ?? {}).filter(Boolean)
                );
                const blockCount = constructionMaterials.size
                    ? bot.inventory.items().reduce((sum, item) =>
                        sum + (constructionMaterials.has(item.name) ? item.count : 0), 0)
                    : buildableStock(bot.inventory.items(), constructionSite.material);
                // Ripe food growing within reach, measured from the world rather than
                // assumed. Scanned once per cycle and shared by the spine and the
                // action list so they can never disagree about whether food is there.
                // Must apply the SAME blacklist the executor does. Reporting food the
                // body has already failed to route to is what drove the oscillation:
                // the spine kept commanding forage, forage kept walking back down
                // toward unreachable vines, and hunt_food kept climbing out again.
                const forageNearby = ripeForageBlocks(
                    reachableBlockCandidates(bot, {
                        matching: candidate => !!FORAGE_SOURCES[candidate?.name],
                        maxDistance: FORAGE_RADIUS,
                        count: 32
                    }),
                    bot.entity.position,
                    { exclude: isBlacklisted }
                ).length > 0;
                const recentDeath = getLastDeath();
                const deathAgeMs = recentDeath?.atMs ? Date.now() - recentDeath.atMs : Infinity;
                const deathWorthRecovering = !!(recentDeath?.items?.length
                    && (recentDeath.recoveryRestored === true || deathAgeMs <= 4 * 60 * 1000));
                const localThreat = nearestHostile(bot, 10);
                // Snapshot this before inspectHomeMaintenance: an interior probe can
                // legitimately persist [] during the same cycle, but that must not
                // erase the already-required return_home pass before the directive
                // is chosen (especially after a restart in the cabin).
                const homeVerificationNeededNow = getHomeOutstanding() == null;
                let homeMaintenanceNeeded = false;
                if (homeForSafety && !nightNow && homeDistanceNow <= 20 && !localThreat) {
                    const maintenance = await inspectHomeMaintenance(bot).catch(() => null);
                    homeMaintenanceNeeded = !!maintenance?.needed;
                }
                const nearbyDrop = nearestVisibleEntity(bot, isDroppedItemEntity, 12);
                const nearbyEdibleDrop = nearestVisibleEntity(bot, isEdibleDropEntity, 20);
                const selfCollecting = new Set([
                    'gather_wood', 'mine_stone', 'mine_iron', 'mine_tunnel',
                    'hunt_food', 'fight', 'recover_items', 'collect_items'
                ]).has(intent.action);
                const hasPickaxeNow = !!invItem(bot, i => i.name.endsWith('_pickaxe'));
                const woodSupply = bot.inventory.items().reduce((acc, item) => {
                    if (item.name.endsWith('_log')) acc.logs += item.count;
                    else if (item.name.endsWith('_planks')) acc.planks += item.count;
                    else if (item.name === 'stick') acc.sticks += item.count;
                    return acc;
                }, { logs: 0, planks: 0, sticks: 0 });
                const canCraftPickaxeNow = !woodStarved(woodSupply);
                const itemsNow = bot.inventory.items();
                const plankPotentialNow = woodSupply.planks + woodSupply.logs * 4;
                const bedCarriedNow = !!invItem(bot, item => item.name.endsWith('_bed'));
                let bedNearHomeNow = false;
                let furnaceNearbyNow = false;
                try {
                    bedNearHomeNow = !!(homeForSafety && bot.findBlock({
                        point: homeForSafety,
                        matching: block => block?.name?.endsWith('_bed'),
                        maxDistance: 8
                    }));
                    furnaceNearbyNow = !!bot.findBlock({
                        matching: block => block?.name === 'furnace',
                        maxDistance: 6
                    });
                } catch { /* unloaded blocks simply are not available this cycle */ }
                const hasBedNow = bedCarriedNow || bedNearHomeNow;
                const canCraftBedNow = !hasBedNow
                    && !!bedRecipeFor(itemsNow)
                    && plankPotentialNow >= 3;
                const furnaceAvailableNow = furnaceNearbyNow
                    || !!invItem(bot, item => item.name === 'furnace');
                const rawIronReadyNow = furnaceAvailableNow
                    && invCount(bot, 'raw_iron') > 0
                    && hasFurnaceFuel(itemsNow);
                const processableReadyNow = furnaceAvailableNow
                    && hasFurnaceFuel(itemsNow)
                    && !!selectProcessableMaterial(itemsNow);
                const usefulCraftReadyNow = (
                    (!invItem(bot, item => item.name.endsWith('_pickaxe'))
                        && plankPotentialNow >= 3)
                    || (!invItem(bot, item => item.name.endsWith('_sword'))
                        && plankPotentialNow >= 2)
                    || (!furnaceAvailableNow && invCount(bot, 'cobblestone') >= 8)
                    || (!invItem(bot, item => item.name === 'shield')
                        && invCount(bot, 'iron_ingot') >= 1 && plankPotentialNow >= 6)
                    || (invCount(bot, 'iron_ingot') >= 4
                        && !itemsNow.some(item => /iron_(helmet|chestplate|leggings|boots)$/.test(item.name)))
                );
                // What the ground says, not just the clock. Under a dark-forest
                // canopy the light stays low enough for hostiles all day, so a
                // purely time-based dusk window opened far too late to finish cover.
                // Close a surface-recovery episode the world has already satisfied,
                // BEFORE the spine reads it. Its only exit used to live inside
                // goToSurface, which explore skips once the body is above ground —
                // so a persisted episode standing at its own goal forced explore on
                // every cycle from boot, forever, and survived restarts.
                const recoveryEnded = reconcileSurfaceRecovery({
                    needsRecovery: needsSurfaceRecovery(bot),
                    stableSurface: isStableSurfacePosition(bot)
                });
                if (recoveryEnded) {
                    console.log(`🧭 Surface recovery closed: ${recoveryEnded}.`);
                }
                const localDanger = assessLocalDanger(bot, {
                    night: nightNow, insideShelter: isProtectedShelter(bot)
                });
                const duskStart = duskWindowStart(localDanger);
                const daylightIsSafe = safeDaylightNow({ night: nightNow, danger: localDanger })
                    && !nearestHostile(bot, 10);
                const knownTemporaryShelter = shelterState.site ?? getTemporaryShelter();
                const temporaryShelterDistance = knownTemporaryShelter
                    ? Math.hypot(
                        bot.entity.position.x - knownTemporaryShelter.x,
                        bot.entity.position.y - knownTemporaryShelter.y,
                        bot.entity.position.z - knownTemporaryShelter.z
                    )
                    : null;
                const shelterSiteCoolingDown = getSurvivalControlState().failedShelterSites
                    .some(site => Math.hypot(
                        bot.entity.position.x - site.x,
                        bot.entity.position.y - site.y,
                        bot.entity.position.z - site.z
                    ) <= 3);
                const remainingHouseCells = constructionSite.blueprint
                    ? Math.max(0, constructionSite.total - constructionSite.placed)
                    : CONSTRUCTION_BATCH_BLOCKS;
                const readiness = survivalReadiness({
                    foodReserve: edibleCount(bot),
                    hunger: bot.food,
                    health: bot.health,
                    insideShelter: isProtectedShelter(bot),
                    safeDaylight: daylightIsSafe,
                    constructionBlocks: blockCount,
                    requiredConstructionBlocks: Math.min(
                        CONSTRUCTION_BATCH_BLOCKS, remainingHouseCells
                    )
                });
                const sig = situationSignature({
                    night: nightNow,
                    sheltered: shelteredNow,
                    hostiles: deps.state.nearbyEntities.length > 0,
                    hasPickaxe: hasPickaxeNow,
                    blocks: blockCount,
                    foodLow: bot.food < 10,
                    hasHome: !!getHome()
                });

                // THE SURVIVAL SPINE: acute safety and commitments already chosen
                // outrank deliberation. Ordinary daylight readiness is advisory, so
                // the model retains free choice of goal, site, route, and architecture.
                const buildStatus = buildStatusLine({
                    site: constructionSite, readiness
                });
                if (buildStatus !== lastBuildStatus) {
                    lastBuildStatus = buildStatus;
                    console.log(buildStatus);
                }
                // The build being finished is not the house being finished. Fixtures
                // are only observable within ~20 blocks, so this is the one way a body
                // far from home can know it still owes it a chest or a light.
                const homeStatus = homeStatusLine({
                    home: getHome(),
                    outstanding: getHomeOutstanding(),
                    position: bot.entity?.position ?? null
                });
                if (homeStatus && homeStatus !== lastHomeStatus) {
                    lastHomeStatus = homeStatus;
                    console.log(homeStatus);
                }
                const directive = survivalDirective({
                    hasHome: !!getHome(),
                    hasConstructionSite: !!constructionSite.blueprint,
                    // One batch from enclosing is close enough that finishing beats
                    // digging a bunker beside it.
                    forageNearby,
                    shellNearlyDone: !!constructionSite.blueprint
                        && Number.isFinite(constructionSite.total)
                        && (constructionSite.total - (constructionSite.placed ?? 0)) <= CONSTRUCTION_BATCH_BLOCKS,
                    remainingConstructionBlocks: constructionSite.blueprint
                        ? Math.max(0, constructionSite.total - constructionSite.placed)
                        : null,
                    placeableBlocks: blockCount,
                    food: bot.food,
                    health: bot.health,
                    hasEdible: edibleCount(bot) > 0,
                    night: nightNow,
                    sheltered: shelteredNow,
                    insideHome: insideHomeNow,
                    homeInteriorPresent: homeInteriorPresentNow,
                    hasBed: hasBedNow,
                    bedReady: bedCarriedNow || bedNearHomeNow,
                    canCraftBed: canCraftBedNow,
                    usefulCraftReady: usefulCraftReadyNow,
                    rawIronReady: rawIronReadyNow,
                    processableReady: processableReadyNow,
                    hasPickaxe: hasPickaxeNow,
                    canCraftPickaxe: canCraftPickaxeNow,
                    duskSoon: timeOfDay >= duskStart && timeOfDay < 12500,
                    temporaryShelterDistance,
                    recentDeath: deathWorthRecovering,
                    nearbyDrops: !!nearbyDrop && !localThreat && !selfCollecting,
                    nearbyEdibleDrop: !!nearbyEdibleDrop && !localThreat,
                    finishHomeNow: shouldFinishHomeBeforeHunt(),
                    huntCoolingDown: huntCircuit.isOpen(),
                    huntRecoveryTarget: huntCircuit.isOpen() ? huntRecoveryArgs() : null,
                    mineCoolingDown: mineCircuit.isOpen(),
                    homeDistance: homeDistanceNow,
                    homeSecure: homeSecureNow,
                    homeVerificationNeeded: homeVerificationNeededNow,
                    homeMaintenanceNeeded,
                    canSecureHome: !!invItem(bot, item => item.name.endsWith('_door') && item.name !== 'iron_door')
                        || bot.inventory.items().reduce((sum, item) => sum
                            + (item.name.endsWith('_planks') ? item.count : item.name.endsWith('_log') ? item.count * 4 : 0), 0) >= 6,
                    recentRespawn: needsSpawnShelter(),
                    underground: needsSurfaceRecovery(bot),
                    shelterSiteCoolingDown,
                    inWater: classifyPosition(bot) === POSITION_KIND.WATER,
                    surfaceRecoveryActive: !!getSurvivalControlState().recoveryMode,
                    // Only the LAST pickaxe counts: breaking one with a spare in the
                    // bag is an inconvenience, not the strand.
                    toolCritical: !!lastPickaxeCondition(bot)?.critical,
                    readiness,
                    // Whether the food policy will actually release a portion right
                    // now. Without this the readiness gate can answer hunger_low with
                    // "eat what you hold" while the policy protects the reserve, and
                    // the agent idles on a full pack — eighty live minutes of it.
                    canEatNow: foodPolicy({
                        food: bot.food, health: bot.health, edibles: edibleCount(bot)
                    }).eat,
                    // The spine stays pure; the history it needs is handed in.
                    failureStreaks: outcomeLog.streaks(),
                    refusalStreaks: outcomeLog.refusalStreaks()
                });
                if (directive && !directive.advisory) {
                    const directiveArgs = directive.args ?? {};
                    const safestAvailableCavity = directiveArgs.safestAvailableCavity === true
                        && needsSurfaceRecovery(bot)
                        && classifyPosition(bot) !== POSITION_KIND.WATER
                        && !nearestHostile(bot, 8);
                    const duskHoldNow = timeOfDay >= duskStart && timeOfDay < 12500;
                    if (directive.action === 'idle' && (nightNow || duskHoldNow)
                        && (shelteredNow || safestAvailableCavity)) {
                        const holdAccepted = setIntent('idle', {}, sig, {
                            force: true,
                            source: 'night_hold'
                        });
                        if (!holdAccepted) {
                            console.log(`MODE_REQUEST ${JSON.stringify({
                                mode: 'NIGHT_HOLD', accepted: false,
                                reason: 'arbiter_rejected_transition'
                            })}`);
                            continue;
                        }
                        const entered = enterNightHold({
                            site: safestAvailableCavity
                                ? bot.entity.position
                                : shelterState.site
                                    ?? shelterState.lastVerification?.feet
                                    ?? getHome()
                                    ?? bot.entity.position,
                            reason: directive.reason,
                            kind: safestAvailableCavity
                                ? 'safest_available_cavity'
                                : 'verified_shelter',
                            health: bot.health,
                            inventoryKey: holdInventoryKey,
                            hostilePeriod: nightNow
                        });
                        if (entered) console.log(`MODE_ENTERED ${JSON.stringify({
                            mode: 'NIGHT_HOLD', source: 'night_hold',
                            priority: INTENT_PRIORITY.NIGHT_HOLD,
                            kind: safestAvailableCavity
                                ? 'safest_available_cavity' : 'verified_shelter'
                        })}`);
                        status.lastPlan = {
                            action: 'idle',
                            tactic: `NIGHT_HOLD - ${directive.reason}`,
                            lesson: '',
                            narration: directive.reason,
                            goal: status.currentGoal || 'Survive and stay capable',
                            at: Date.now()
                        };
                        continue;
                    }
                    const alreadyApplied = isSameIntent(
                        intent.action, intent.args, directive.action, directiveArgs
                    );
                    const applied = alreadyApplied || setIntent(
                        directive.action,
                        directiveArgs,
                        sig,
                        {
                            force: directive.force === true,
                            source: 'survival_spine',
                            stateRevision: currentStateRevision()
                        }
                    );
                    if (!alreadyApplied && applied) {
                        console.log(`🧭 Spine: [${directive.action}] — ${directive.reason}`);
                    }
                    if (!applied) continue;
                    // Keep the HUD honest about what the deterministic spine is doing.
                    status.lastPlan = { action: directive.action, tactic: directive.reason,
                        lesson: '', narration: directive.reason,
                        goal: status.currentGoal || 'Survive and stay capable', at: Date.now() };
                    if (directive.action !== lastSpokenAction) {
                        lastSpokenAction = directive.action;
                        pushMonologue(directive.reason);
                    }
                    continue; // acute safety or an existing commitment outranks deliberation
                }
                const survivalOutlook = directive?.advisory
                    ? `\nSURVIVAL READINESS OPTION: ${directive.reason}. This is a possibility, not an order; choose the current action and personal goal yourself.`
                    : '';

                // Learned habit? Redirect the body instantly — the LLM still gets every
                // 4th thought so free will can override routine. Never below 10 health:
                // routine must not override the recovery reflex.
                const habit = (bot.health >= 10 && cycle % 4 !== 0) ? getHabit(sig) : null;
                if (habit) {
                    if (habit.action !== intent.action) {
                        console.log(`⚡ Habit: [${habit.action}] (${habit.tries} tries, ${Math.round(habit.rate * 100)}% success) — instant, no LLM`);
                        status.lastPlan = { action: habit.action, tactic: `Habit — ${habit.action} usually works here.`, lesson: '', goal: status.currentGoal, at: Date.now() };
                    }
                    setIntent(habit.action, {}, sig);
                    continue;
                }

                const systemPrompt = await systemPromptForDeliberation();
                const skills = await listSkills();
                const blueprints = await listBlueprints();
                const buildSite = siteState();
                const constructionLine = buildSite.blueprint
                    ? `\nConstruction: ${buildSite.blueprint} — ${buildSite.placed}/${buildSite.total} blocks placed at X:${buildSite.anchor.x} Y:${buildSite.anchor.y} Z:${buildSite.anchor.z}. build_blueprint continues it; a saved site survives anything.`
                    : '';
                const home = getHome();
                const homeDist = home ? Math.round(bot.entity.position.distanceTo(home)) : null;
                const homeCompletion = home ? completionNear(home) : null;
                const homePalette = homeCompletion?.palette
                    ?? (homeCompletion?.material
                        ? {
                            foundation: homeCompletion.material,
                            walls: homeCompletion.material,
                            roof: homeCompletion.material
                        }
                        : null);
                const homePaletteLine = homePalette
                    ? Object.entries(homePalette)
                        .filter(([, material]) => !!material)
                        .map(([role, material]) => `${role}=${material}`)
                        .join(', ')
                    : 'materials unknown';
                const outlook = foodOutlook(foodSearch.index());
                let deathNote = '';
                const lastDeath = recentDeath;
                if (lastDeath) {
                    const minAgo = Math.round((Date.now() - lastDeath.atMs) / 60000);
                    if (minAgo > 30) {
                        await clearLastDeath();
                    } else {
                        deathNote = `\nRecent Death: you died ${minAgo} min ago at X:${lastDeath.x} Y:${lastDeath.y} Z:${lastDeath.z} (${lastDeath.cause || 'unknown cause'}), carrying: ${lastDeath.items?.join(', ') || 'nothing'}. Your dropped items may still be there (recover_items goes back for them) — weigh what you know about drops, causes of death, and danger before deciding.${isHostileTime(bot) ? ' CAUTION: hostiles are still active — unarmed corpse runs have killed you repeatedly, and recover_items refuses them until the clearance period ends or you have a sword.' : ''}`;
                    }
                }

                const expLine = QUIET_MIND ? '' : experimentPromptLine(bot);
                // The agent's own measured outcomes for THIS situation. Free will is
                // preserved: this is evidence, not an instruction, and the model is
                // free to ignore it — but it can no longer claim it did not know.
                const trackRecord = formatTrackRecord(sig);
                // Long-horizon continuity: its own project (live proof progress) and
                // the places it has discovered, tagged for tag-based travel.
                const projectBlock = QUIET_MIND ? '' : formatProjectPrompt(bot, dayNumber);
                const placesBlock = QUIET_MIND ? '' : formatPlacesPrompt(bot.entity.position);
                const siteLine = formatSiteAssessment(assessLocalSite(bot));
                // Silent while the tool is healthy; the line appears exactly when wear
                // starts changing which decision is right.
                const toolWearLine = formatToolCondition(lastPickaxeCondition(bot));
                // Silent unless there is a usable route home; the line appears exactly
                // when knowing the way out should change the decision.
                const trailLine = formatTrailPrompt(bot.entity.position);
                const infrastructureLine = formatInfrastructurePrompt(bot.entity.position);
                // Real humans nearby, with the remembered relationship at a glance.
                const nearbyPlayers = Object.values(bot.entities)
                    .filter(e => e?.type === 'player' && e.username && e.username !== bot.username
                        && e.position && bot.entity.position.distanceTo(e.position) < 16)
                    .map(e => e.username);
                const peopleLine = formatPeopleLine(nearbyPlayers, dayNumber);
                // Independent of who is online: an offered house does not stop
                // existing when its owner logs off.
                const offersLine = formatStandingOffers();
                const crisis = crisisLine({ health: bot.health, food: bot.food, edibles: edibleCount(bot) });
                const foresight = forwardPlanningLine({
                    hasHome: !!home,
                    timeOfDay,
                    hasPickaxe: hasPickaxeNow,
                    canCraftPickaxe: canCraftPickaxeNow,
                    temporaryShelterDistance,
                    food: bot.food,
                    health: bot.health
                });
                // Live preconditions for every action, so "available" stops being a
                // static string that advertises smelt_iron identically whether or not
                // any iron exists. Read from the same world the executor checks.
                const affordanceState = affordanceStateFromBot(bot, {
                    // Facts this cycle already established — passed in so the action
                    // list can never contradict the rest of the same prompt.
                    placeableBlocks: blockCount,
                    houseBlocks: CONSTRUCTION_BATCH_BLOCKS,
                    hasHome: !!home,
                    hasConstructionSite: !!buildSite.blueprint,
                    foodReserve: edibleCount(bot),
                    insideShelter: isProtectedShelter(bot),
                    safeDaylight: daylightIsSafe,
                    readiness,
                    // The upgrade job, offered as an option and never as an order.
                    forageNearby,
                    homeIsProvisional: !!home && isProvisionalHome(home),
                    hasProperMaterial: bot.inventory.items()
                        .some(item => isProperMaterial(item.name) && item.count > 0),
                    hasRecoverableDeath: deathWorthRecovering,
                    dropNearby: !!nearbyDrop,
                    hostileInReach: !!nearestHostile(bot, 8),
                    underground: needsSurfaceRecovery(bot),
                    hasSkills: skills.length > 0,
                    survivalPhase: survivalPhaseState({
                        insideShelter: isProtectedShelter(bot),
                        foodReserve: edibleCount(bot),
                        health: bot.health,
                        hunger: bot.food,
                        activeRecovery: !!getSurvivalControlState().recoveryMode,
                        unsafeNight: nightNow && !shelteredNow
                    }),
                    // A chosen-but-unbuilt site closes the long-range options in the
                    // list the model is shown, so it is never invited to walk away
                    // from a commitment it just made.
                    siteEstablishment: siteEstablishmentPhase(),
                    // A player's offer it has accepted AND seen. Being READY is an
                    // invitation, not an instruction.
                    hasVerifiedHomeOffer: !!verifiedHomeOffer()
                });

                const statePrompt = `
--- CURRENT STATE ---
(Your exact position, health, food, inventory, and threats are declared in the PHYSICAL STATE MATRIX above — that block is the ground truth.)${crisis || (bot.food < 14 ? '\nHUNGER WARNING: wounds cannot heal until you eat up to 18+ food — getting food is urgent.' : '')}
Time: ${timeOfDay} ticks (${isHostileTime(bot) ? 'HOSTILE PERIOD — night or dawn mobs may be active' : 'safe daylight'})
Location: ${classifyPosition(bot).toUpperCase().replaceAll('_', ' ')}${needsSurfaceRecovery(bot)
        ? ' — return deliberately to dry surface before ordinary travel; do not descend farther without a harvest-capable pickaxe.'
        : ' — ordinary travel and visible resource scouting are available'}
${siteLine}
${infrastructureLine}${toolWearLine ? `\n${toolWearLine}` : ''}${trailLine ? `\n${trailLine}` : ''}
Currently Doing: ${intent.action} (your body is busy with this while you think — choose it again to continue, or something new to switch)
Last Action Result: ${lastOutcome ? `${lastOutcome.action} — ${lastOutcome.note}` : 'nothing attempted yet'}${outcomeLog.format() ? `\n\n${outcomeLog.format()}\n` : ''}
Previous Horizon: ${status.lastPlan?.nextStep
        ? `next ${status.lastPlan.nextStep}${status.lastPlan.afterThat ? `; after that ${status.lastPlan.afterThat}` : ''}`
        : 'none yet — form a short conditional sequence, not just one isolated move'}${survivalOutlook}
Placeable Blocks Carried: ${blockCount}${blockCount >= CONSTRUCTION_BATCH_BLOCKS ? ' — enough for another persistent construction pass' : ''}
Readiness: ${topNeeds().length ? 'GAPS —\n' + topNeeds().join('\n') : 'all survival standards met — good time for ambitious work'}
${foresight}
Sheltered: ${shelteredNow ? `YES - physically inside ${insideHomeNow ? 'the enclosed home' : 'a protected bunker'}; safe crafting, processing, and appropriate mining are available` : 'no - being beside an exterior wall is still exposed'}
Home Base: ${home ? `established at X:${home.x} Y:${home.y} Z:${home.z} (${homeDist} blocks away; entrance ${homeEntranceSecure(bot) ? 'SECURE' : 'OPEN AND UNSAFE'}; ${homePaletteLine})${isProvisionalHome(home) ? ' — some parts are still DIRT: a home in progress, not a finished house. upgrade_home can replace them one cell at a time without opening the shell' : ''}${insideHomeNow ? ' — YOU ARE HOME RIGHT NOW, physically inside with the door closed: return_home is complete; indoor crafting, processing, storage, and sleep are available' : ''}` : 'none yet — you have never built a permanent home'}${constructionLine}${outlook ? `\nFood Outlook: ${outlook}` : ''}
Your Current Personal Goal: ${status.currentGoal || 'none chosen yet — pick one that excites you'}${expLine ? `\n${expLine}` : ''}${deathNote}${trackRecord ? `\n\n${trackRecord}\n(Your own measured results here. Not orders — evidence. Weigh it as you see fit.)` : ''}${projectBlock ? `\n\n${projectBlock}` : ''}${placesBlock ? `\n\n${placesBlock}` : ''}${peopleLine ? `\n${peopleLine}` : ''}${offersLine ? `\n${offersLine}` : ''}

--- WHAT I CAN ACTUALLY DO RIGHT NOW ---
${formatAffordances(describeAffordances(affordanceState))}

What each one does: gather_wood (surface resource: climb out, then chop trees), craft_tools (walks the tech tree: planks/sticks/table/pickaxes/swords/furnace/iron gear),
mine_stone, mine_iron (iron+coal ore), mine_tunnel (the only deliberate underground expansion; expands a protected bunker room with walkable stairs), smelt_iron (furnace-smelt raw iron into ingots), process_materials (cook food or refine sand/cobblestone/deepslate in a furnace),
build_shelter (establish or return to a reusable bunker; new entries descend diagonally and only through blocks the held tools can harvest), fortify_camp (walled camp with doorway),
build_house (starts or continues the one starter cabin; it never makes a bed and cannot start a duplicate once home exists), secure_home (installs a wooden door on the verified cabin), maintain_home (clears interior plants and repairs blast holes around the home),
upgrade_home (no args upgrades remaining dirt when possible; or choose carried stable materials with args {"floor_material","wall_material","roof_material","accent_material"} so the same home can evolve role by role),
deposit_items (bank surplus items in your chest so death cannot take them),
return_home (travel back to your home base), recover_items (corpse run to your last death site), collect_items (sweep nearby dropped items),
sleep_in_bed (skips the whole night and sets respawn),
fight (nearest zombie/skeleton/spider; never creepers), hunt_food (kill animal and eat; sheep also drop wool for beds),
explore (args {"place":"p7"} to travel to a known place from PLACES I KNOW, or {"x":..,"z":..}; no args = wander; surface walking only), flee, idle.
Learned skills (invoke with use_skill): ${skills.length ? skills.join(', ') : 'none yet'}
Self-programming: write_skill creates a NEW reusable JavaScript skill when no builtin or learned
skill fits a need (args: {"name": "snake_case_name", "goal": "clear one-sentence behavior spec"}).
Architecture: design_blueprint (args {"name","purpose"}: invent a NEW building of your own,
or name a known design to site it — known: ${blueprints.join(', ')}), then build_blueprint
lays the blocks pass by pass until the structure stands (it survives interruptions and restarts).

Think in dependencies and time horizons, not isolated moves: prepare tools and cover before dusk, use protected night hours productively, and prepare tomorrow's supplies before leaving safety. These are possibilities, not a required life plan; choose goals, sites, routes, and architecture for yourself.

Reply with ONLY this JSON object — no prose before or after it:
{"state_assessment": "<one sentence: my situation, in my own casual words>",
 "lesson_applied": "<one sentence: which hard-earned lesson is on my mind right now>",
 "tactic": "<one short sentence to myself: the plan>",
 "next_step": "<what I expect to do after the current action succeeds, with a condition if reality may change>",
 "after_that": "<the preparation or outcome one step beyond next_step; keep it revisable, not a rigid script>",
 "narration": "<2-3 full sentences spoken ALOUD to people watching me. Say plainly WHAT I am about to do, WHY I am doing it now, and what I expect to happen. Talk like a person narrating their own work — 'I'm heading down the tunnel for another load of stone so I can continue the cabin walls before dawn.' NOT a cryptic one-liner, NOT an aphorism, NOT a slogan. Plain, warm, specific, and easy to follow if you just tuned in.>",
 "goal": "<my ongoing personal goal in a few words — keep it or change it as I wish>",
 "expected_outcome": "<one observable world, inventory, position, or vital change that proves this action worked>",
 "action": "<one action name>",
 "args": {}}
`;

                // 400 (was 300): the narration field adds ~60-80 output tokens, and a
                // truncated plan falls into parsePlan's salvage path.
                const planStateRevision = currentStateRevision();
                const raw = await llm.chat({ system: systemPrompt, user: statePrompt, maxTokens: 400, format: PLAN_SCHEMA });
                llmBackoff.reset(); // recovered — do not keep penalising a healthy agent
                const plan = parsePlan(raw);
                const lessonEvidence = validateGroundedLesson(plan.lesson_applied, {
                    sourceAction: lastOutcome?.action ?? null,
                    evidence: lastOutcome?.note ?? null
                });
                plan.lesson_applied = lessonEvidence.accepted
                    ? `${lessonEvidence.text} [tentative ${lessonEvidence.confidence}]`
                    : '';
                const compatibility = validateActionObjective({
                    action: plan.action,
                    args: plan.args,
                    objective: plan.goal,
                    expectedOutcome: plan.expected_outcome,
                    tactic: plan.tactic,
                    nextStep: plan.next_step,
                    afterThat: plan.after_that
                }, { builtInActions: VALID_ACTIONS });
                console.log(`ACTION_COMPAT ${JSON.stringify(compatibility)}`);
                if (!compatibility.compatible) continue;
                const survivalPermission = survivalActionAllowed(
                    plan.action, affordanceState.survivalPhase, plan.args ?? {},
                    // A site chosen but not yet built on is a commitment: the mind
                    // may not answer it with another 96-block expedition.
                    siteEstablishmentPhase()
                );
                if (!survivalPermission.allowed) {
                    console.log(`CONTROL ${JSON.stringify({
                        from: intent.action, to: plan.action, source: 'model',
                        accepted: false, reason: survivalPermission.reason
                    })}`);
                    // A refusal the mind cannot learn from. It re-proposed
                    // design_blueprint every nine seconds for THIRTY-SEVEN MINUTES,
                    // refused every time for "not_inside_shelter", while the body sat
                    // at idle — no action ran, so not one line reached the ledger and
                    // the run looked dead. Vitals were perfect, so the spine had
                    // nothing urgent to say and never intervened.
                    //
                    // Standing still is the single option that cannot change the
                    // condition being complained about. Once a plan is provably stuck,
                    // do available work instead: moving changes the world, and a
                    // changed world is what makes the next proposal different.
                    if (!refusedPlans.demand(plan.action, survivalPermission.reason)
                        && intent.action === 'idle') {
                        const busy = fallbackActionReady(fallbackAction, bot.inventory.items())
                            ? fallbackAction
                            : 'explore';
                        console.log(`⚠️ PROGRESSION: "${plan.action}" refused every time for `
                            + `${survivalPermission.reason} over ${Math.round(refusedPlans.heldMs() / 1000)}s `
                            + `— doing ${busy} instead of standing idle.`);
                        setIntent(busy, {}, sig, {
                            source: 'planner', stateRevision: planStateRevision
                        });
                        refusedPlans.reset();
                    }
                    continue;
                }
                const physicalAffordance = actionAffordance(affordanceState, plan.action);
                if (!physicalAffordance.ready) {
                    console.log(`ACTION_PREFLIGHT ${JSON.stringify({
                        action: plan.action,
                        accepted: false,
                        reason: physicalAffordance.blockedBy || 'unmet_physical_dependency'
                    })}`);
                    if (!refusedPlans.demand(plan.action, physicalAffordance.blockedBy)
                        && intent.action === 'idle') {
                        const busy = fallbackActionReady(fallbackAction, bot.inventory.items())
                            ? fallbackAction : 'explore';
                        // The existing console glyphs in this file are intentionally
                        // preserved; this diagnostic itself stays ASCII for logs.
                        // eslint-disable-next-line no-irregular-whitespace
                        console.log(`âš ï¸ PROGRESSION: "${plan.action}" failed physical preflight for `
                            + `${physicalAffordance.blockedBy} â€” doing ${busy} instead.`);
                        setIntent(busy, {}, sig, {
                            source: 'planner', stateRevision: planStateRevision
                        });
                        refusedPlans.reset();
                    }
                    continue;
                }
                // Only accepted motor commands become training records or spoken
                // promises. A dwell-held or identical plan did not cause behavior.
                if (!setIntent(plan.action, plan.args, sig, {
                    source: 'model',
                    stateRevision: planStateRevision
                })) {
                    console.log(`🧠 Plan ${plan.action} was not applied; current intent continues.`);
                    continue;
                }

                const decisionId = recordDecision({
                    day: dayNumber, sig, system: systemPrompt, state: statePrompt,
                    raw, action: plan.action, goal: status.currentGoal
                });
                // Stamped in the same synchronous section as the switch, so the body
                // can never observe a version/decisionId mismatch.
                intent.decisionId = decisionId;
                if (plan.goal) status.currentGoal = plan.goal.slice(0, 120);
                status.lastPlan = {
                    action: plan.action, tactic: plan.tactic,
                    nextStep: plan.next_step, afterThat: plan.after_that,
                    lesson: plan.lesson_applied, narration: plan.narration,
                    goal: status.currentGoal, at: Date.now()
                };

                const pos = bot.entity.position;
                console.log(`📍 X:${Math.round(pos.x)} Y:${Math.round(pos.y)} Z:${Math.round(pos.z)} HP:${bot.health.toFixed(1)} Food:${bot.food}`);
                console.log(`🤖 [${plan.action}] ${plan.tactic}`);
                if (plan.next_step || plan.after_that) {
                    console.log(`   🧭 horizon: next ${plan.next_step || 'reassess'}; then ${plan.after_that || 'reassess from new evidence'}`);
                }
                if (plan.lesson_applied) console.log(`   📖 lesson: ${plan.lesson_applied}`);
                // Speak only on a real change of plan, and never faster than the gap —
                // an every-cycle monologue is a spam-kick waiting to happen.
                if (shouldSpeakPlan(plan.action, lastSpokenAction, Date.now(), lastChatAt)) {
                    lastSpokenAction = plan.action;
                    lastChatAt = Date.now();
                    // Speak the audience-facing narration, not the terse inner tactic —
                    // and mirror it to the HUD monologue feed for web viewers.
                    const spoken = trimForChat(speakableNarration(plan.narration || plan.tactic));
                    bot.chat(spoken);
                    pushMonologue(spoken);
                }
            } catch (err) {
                console.error('Decision engine error:', err.message);
                // A refused connection fails in ~1ms, so without this the loop
                // hammers a dead Ollama every 2s and stampedes it on restart.
                if (err.name === 'LLMUnavailableError') {
                    const wait = llmBackoff.next();
                    console.warn(`🧠 LLM unavailable (${err.token}) — backing off ${wait / 1000}s before the next thought.`);
                    await sleep(wait);
                }
            }
        }
    }

    // Attribute a death to whatever the body was doing when it happened, so the
    // habit tree learns the aversion from its own experience.
    bot.on('death', () => {
        const dyingAction = intent.action;
        const dyingSig = intent.sig;
        console.warn(`💀 Died while doing [${dyingAction}] — recording that against this situation.`);
        recordDeathOutcome(dyingSig, dyingAction).catch(() => {});
        resolveDecision(intent.decisionId, {
            productive: false,
            requestedAction: dyingAction,
            actualAction: dyingAction,
            status: 'failed',
            reason: 'agent died before the action completed',
            damage: 20,
            noop: false,
            trace: []
        }).catch(() => {});
        intent.decisionId = null;
        intent.action = 'idle';
        intent.args = {};
        intent.sig = null;
        intent.version++;
        committed = false;
        fallbackAction = null;
        huntCircuit.record(true);
        foodSearch.complete();
        mineCircuit.record(true);
        terrainSearch.complete();
        spawnRecovery = true;
    });

    bot.on('spawn', () => {
        spawnRecovery = true;
        if (running) return;
        running = true;
        bodyLoop();
        mindLoop();
    });

    // Reflexes coordinate with the mind through intents instead of fighting the body
    return {
        setIntent,
        getIntent: () => intent.action,
        isHuntCoolingDown: () => huntCircuit.isOpen(),
        recoverFromFailedHunts,
        shouldFinishHomeBeforeHunt,
        finishHomeNow,
        needsSpawnShelter,
        isSecureAtHome,
        isReturningHome
    };
}
