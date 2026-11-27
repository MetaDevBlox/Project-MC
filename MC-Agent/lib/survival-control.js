// Persistent short-horizon survival control state.
//
// This is deliberately not another decision-maker. It records the facts every
// controller must agree on: whether intentional night holding is active, which
// temporary recovery targets recently failed, and the current world-state
// revision used to reject stale intents after conditions change.

import fs from 'node:fs/promises';
import path from 'node:path';
import { atomicWriteJSON } from './util.js';
import { BASE_DIR } from './runtime-paths.js';

export const CONTROL_MODE = Object.freeze({
    NORMAL: 'NORMAL',
    NIGHT_HOLD: 'NIGHT_HOLD',
    SURFACE_RECOVERY: 'SURFACE_RECOVERY'
});

export const SURFACE_RECOVERY_MIN_GAIN = 1;

export const INTENT_PRIORITY = Object.freeze({
    MODEL: 20,
    GENERAL: 20,
    // Between deliberation and the survival floor: a freshly chosen site must not be
    // wandered away from by the next thought, and must still yield instantly to
    // hunger, nightfall or a creeper.
    SITE_ESTABLISHMENT: 30,
    COMMITTED_CONSTRUCTION: 35,
    // A full inventory is a competence floor: it may interrupt ordinary model
    // work to make room, but it must not tear down a committed construction or
    // outrank night/emergency survival responses.
    INVENTORY_SAFETY: 34,
    NIGHT_HOLD: 50,
    SURVIVAL_SPINE: 60,
    FOOD_RECOVERY: 60,
    SHELTER_BREACH: 60,
    COMBAT_FLEE: 70,
    IMMEDIATE_THREAT: 70,
    DROWNING: 100
});

// What it actually takes to interrupt a night hold. The table above says 50, which
// invites the reading that the survival spine at 60 can pull the body out of cover
// to go hunting — it cannot, and should not: food is not fixable at night. The gate
// has always demanded COMBAT_FLEE; naming it stops the number from lying.
export const NIGHT_HOLD_INTERRUPT_FLOOR = 70;

export const TRANSACTION_MODE = Object.freeze({
    SKILL_AUTHORING: 'SKILL_AUTHORING',
    SKILL_VALIDATING: 'SKILL_VALIDATING',
    COMMITTED_BUILD: 'COMMITTED_BUILD'
});

export const SURVIVAL_THRESHOLDS = Object.freeze({
    FOOD_RESERVE: 3,
    SAFE_HEALTH: 16,
    REGENERATION_FOOD: 18,
    // Deliberately below the hunger the eating policy drives at. When the two were
    // both 18 the body sat exactly on the boundary and the construction gate opened
    // and shut on every bite — two different refusal reasons seconds apart in the
    // live log. A working body builds; a hungry one eats first.
    CONSTRUCTION_HUNGER: 14
});

// One shared construction readiness contract. The spine, prompt affordances and
// executor all consume this object so an action cannot be advertised, selected,
// and then rejected from three subtly different views of the same body.
export function survivalReadiness({
    foodReserve = 0,
    hunger = 20,
    health = 20,
    insideShelter = false,
    safeDaylight = true,
    constructionBlocks = 0,
    requiredConstructionBlocks = 24
} = {}) {
    const buildHouseBlockedBy = [];
    if (foodReserve < SURVIVAL_THRESHOLDS.FOOD_RESERVE) {
        buildHouseBlockedBy.push('food_reserve_low');
    }
    if (hunger < SURVIVAL_THRESHOLDS.CONSTRUCTION_HUNGER) {
        buildHouseBlockedBy.push('hunger_low');
    }
    if (health < SURVIVAL_THRESHOLDS.SAFE_HEALTH) {
        buildHouseBlockedBy.push('health_low');
    }
    if (!safeDaylight) buildHouseBlockedBy.push('unsafe_daylight');
    if (constructionBlocks < requiredConstructionBlocks) {
        buildHouseBlockedBy.push('construction_materials_low');
    }
    return {
        foodReserve,
        hunger,
        health,
        insideShelter: insideShelter === true,
        safeDaylight: safeDaylight === true,
        constructionBlocks,
        requiredConstructionBlocks,
        canBuildHouse: buildHouseBlockedBy.length === 0,
        buildHouseBlockedBy
    };
}

// `canEatNow` is the food policy's verdict, passed in rather than assumed. Live, the
// gate answered hunger_low with "idle and eat what you hold" while the policy was
// protecting the reserve and refusing to eat — the agent idled for eighty minutes
// with three steaks in its pack. If the food cannot be spent, the answer is to go
// and get more, which terminates.
export function readinessDependencyAction(readiness = {}, { canEatNow = true } = {}) {
    const reasons = new Set(readiness.buildHouseBlockedBy ?? []);
    if (reasons.has('unsafe_daylight')) {
        return { action: 'idle', args: { survivalDependency: 'wait_for_safe_exit' }, reason: 'waiting for a safe daylight construction window' };
    }
    if (reasons.has('hunger_low') && (readiness.foodReserve ?? 0) > 0 && canEatNow) {
        return { action: 'idle', args: { survivalDependency: 'eat_existing_food' }, reason: 'eating held food before beginning committed construction' };
    }
    if (reasons.has('food_reserve_low') || reasons.has('hunger_low')) {
        return { action: 'hunt_food', args: { survivalDependency: 'acquire_food_reserve' }, reason: 'securing a food reserve before beginning committed construction' };
    }
    if (reasons.has('health_low')) {
        return { action: 'idle', args: { survivalDependency: 'regenerate_health' }, reason: 'regenerating to a safe health threshold before construction' };
    }
    if (reasons.has('construction_materials_low')) {
        return { action: 'mine_stone', args: { survivalDependency: 'gather_construction_materials' }, reason: 'gathering the missing construction batch' };
    }
    return null;
}

// Held back by the whole survival floor. build_blueprint deliberately is NOT here:
// survivalActionAllowed answers for it from CONSTRUCTION_GATED_ACTIONS first, so an
// entry here could never fire and would only suggest a rule that does not exist.
export const SURVIVAL_GATED_ACTIONS = Object.freeze([
    'write_skill', 'use_skill', 'design_blueprint', 'explore'
]);

// While a chosen site has not yet received its first block, these are the journeys
// that take the body away and never bring it back. Live: three cabins sited, none
// ever built, each abandoned for being 69-160 blocks away by the time anything got
// around to building it.
export const SITE_ESTABLISHMENT_GATED_ACTIONS = Object.freeze([
    'explore', 'write_skill', 'use_skill', 'design_blueprint'
]);

// How many genuine, failed attempts to get back to the site before the plan is
// judged unreachable. Distance is not evidence; a route that cannot be found three
// times running is.
export const SITE_RETURN_ATTEMPT_LIMIT = 3;

const TRUSTED_SOURCES = Object.freeze({
    MODEL: new Set(['model', 'planner', 'habit', 'drive']),
    NIGHT_HOLD: new Set(['night_hold']),
    SURVIVAL: new Set(['survival_spine', 'self-preservation:spawn', 'reflex:shelter']),
    COMBAT: new Set([
        'brainstem:creeper', 'brainstem:hostile', 'reflex:creeper',
        'reflex:damage', 'self-preservation:health'
    ]),
    INVENTORY: new Set(['inventory_safety']),
    DROWNING: new Set(['brainstem:gasp', 'reflex:gasp']),
    SUFFOCATION: new Set(['brainstem:wall', 'reflex:wall'])
});

export const FOOD_SECTOR_COOLDOWN_MS = 2 * 60 * 1000;
export const SHELTER_SITE_COOLDOWN_MS = 5 * 60 * 1000;
export const HOSTILE_HOTSPOT_COOLDOWN_MS = 90 * 1000;

const FRESH = () => ({
    mode: CONTROL_MODE.NORMAL,
    revision: 0,
    hold: null,
    transaction: null,
    recoveryMode: null,
    siteEstablishment: null,
    knownShelter: null,
    lastStableSurface: null,
    failedFoodSectors: [],
    failedShelterSites: [],
    hostileHotspots: [],
    metrics: {
        equivalentIntentsSuppressed: 0,
        staleIntentsDiscarded: 0,
        falseUnstickPrevented: 0,
        shelterExitBlocked: 0,
        failedSectorsSuppressed: 0,
        preemptionsBySource: {},
        shelteredMs: 0,
        foodBySector: {}
    }
});

let state = FRESH();
let stateFile = null;
let writeChain = Promise.resolve();

function finitePoint(point) {
    return point && [point.x, point.y, point.z].every(Number.isFinite)
        ? { x: Math.round(point.x), y: Math.round(point.y), z: Math.round(point.z) }
        : null;
}

function prune(now = Date.now()) {
    state.failedFoodSectors = state.failedFoodSectors.filter(x => x.until > now);
    state.failedShelterSites = state.failedShelterSites.filter(x => x.until > now);
    state.hostileHotspots = state.hostileHotspots.filter(x => x.until > now);
}

function persist() {
    if (!stateFile) return Promise.resolve();
    const snapshot = JSON.parse(JSON.stringify(state));
    writeChain = writeChain.then(() => atomicWriteJSON(stateFile, snapshot)).catch(() => {});
    return writeChain;
}

export async function initSurvivalControl(baseDir = BASE_DIR) {
    stateFile = path.join(baseDir, 'memory', '.survival-control.json');
    state = FRESH();
    await fs.mkdir(path.dirname(stateFile), { recursive: true }).catch(() => {});
    try {
        const loaded = JSON.parse(await fs.readFile(stateFile, 'utf8'));
        state = {
            ...FRESH(),
            ...loaded,
            metrics: {
                ...FRESH().metrics,
                ...(loaded.metrics ?? {}),
                preemptionsBySource: { ...(loaded.metrics?.preemptionsBySource ?? {}) },
                foodBySector: { ...(loaded.metrics?.foodBySector ?? {}) }
            }
        };
        // Migration: this record used to be called verifiedShelter and was read as
        // though it described the body. It describes a place, so it keeps its
        // contents under the honest name rather than being thrown away.
        if (loaded.verifiedShelter && !loaded.knownShelter) {
            state.knownShelter = loaded.verifiedShelter;
        }
        delete state.verifiedShelter;
        // A process-local body/navigation owner cannot survive a process restart.
        // Persist the terminal audit, but never resurrect a phantom exclusive lease.
        if (state.transaction) {
            state.lastTransaction = {
                ...state.transaction,
                endedAt: Date.now(),
                reason: 'process_restart'
            };
            state.transaction = null;
            state.revision = Math.max(0, Number(state.revision) || 0) + 1;
            state.lastRevisionReason = 'transaction_exit:process_restart';
            state.lastRevisionAt = Date.now();
        }
    } catch { /* first run */ }
    prune();
    await persist();
    return getSurvivalControlState();
}

export function getSurvivalControlState() {
    prune();
    return JSON.parse(JSON.stringify(state));
}

export async function flushSurvivalControl() {
    await writeChain;
}

export function currentStateRevision() {
    return Math.max(0, Number(state.revision) || 0);
}

export function advanceStateRevision(reason = 'world_state_changed') {
    state.revision = currentStateRevision() + 1;
    state.lastRevisionReason = String(reason);
    state.lastRevisionAt = Date.now();
    persist();
    return state.revision;
}

export function priorityForController(source = 'model', {
    committedConstruction = false
} = {}) {
    const trusted = String(source);
    if (TRUSTED_SOURCES.DROWNING.has(trusted) || TRUSTED_SOURCES.SUFFOCATION.has(trusted)
        || trusted.includes('gasp') || trusted.includes('wall')) {
        return INTENT_PRIORITY.DROWNING;
    }
    if (TRUSTED_SOURCES.COMBAT.has(trusted) || trusted.startsWith('brainstem:')
        || trusted === 'reflex:damage') return INTENT_PRIORITY.COMBAT_FLEE;
    if (TRUSTED_SOURCES.SURVIVAL.has(trusted) || trusted === 'survival_spine'
        || trusted.startsWith('self-preservation:')) return INTENT_PRIORITY.SURVIVAL_SPINE;
    if (TRUSTED_SOURCES.NIGHT_HOLD.has(trusted)) return INTENT_PRIORITY.NIGHT_HOLD;
    if (committedConstruction && trusted === 'committed_construction') {
        return INTENT_PRIORITY.COMMITTED_CONSTRUCTION;
    }
    if (TRUSTED_SOURCES.INVENTORY.has(trusted)) return INTENT_PRIORITY.INVENTORY_SAFETY;
    if (trusted === 'site_establishment') return INTENT_PRIORITY.SITE_ESTABLISHMENT;
    return INTENT_PRIORITY.MODEL;
}

// Not every unmet need is an emergency, and treating them alike is what kept the
// cabin at 0/80. Acute reasons are conditions under which working is dangerous or
// impossible. Everything else is unpreparedness — real, worth reporting, and not a
// reason to refuse a build step whose own readiness contract already weighed it.
export const ACUTE_PHASE_REASONS = Object.freeze([
    'health_low', 'unsafe_night', 'survival_recovery_active'
]);

// Thriving waits for the whole floor.
export const CREATIVE_GATED_ACTIONS = Object.freeze([
    'write_skill', 'use_skill', 'design_blueprint'
]);
// Construction waits only for acute danger: build_house evaluates food, materials,
// health and daylight through survivalReadiness before it ever delegates here.
export const CONSTRUCTION_GATED_ACTIONS = Object.freeze(['build_blueprint']);

export function survivalPhaseState({
    // Whether the body is physically inside verified cover RIGHT NOW. A remembered
    // shelter elsewhere is not an answer to this question.
    insideShelter = false,
    foodReserve = 0,
    health = 20,
    hunger = 20,
    activeRecovery = false,
    unsafeNight = false
} = {}) {
    const reasons = [];
    if (!insideShelter) reasons.push('not_inside_shelter');
    if (foodReserve < SURVIVAL_THRESHOLDS.FOOD_RESERVE) reasons.push('food_reserve_low');
    if (health < SURVIVAL_THRESHOLDS.SAFE_HEALTH) reasons.push('health_low');
    if (hunger < SURVIVAL_THRESHOLDS.REGENERATION_FOOD) reasons.push('hunger_below_regeneration');
    if (activeRecovery) reasons.push('survival_recovery_active');
    if (unsafeNight) reasons.push('unsafe_night');
    const acuteReasons = reasons.filter(reason => ACUTE_PHASE_REASONS.includes(reason));
    return {
        active: reasons.length > 0,
        reasons,
        acute: acuteReasons.length > 0,
        acuteReasons
    };
}

export function survivalActionAllowed(action, phase = {}, args = {}, establishing = null) {
    const essentialRecoveryTravel = action === 'explore'
        && (args.safeGround === true || args.survivalRecovery === true);
    // Construction is held back only by acute danger. Blocking it on an unbanked
    // reserve refused nine of eleven build_blueprint attempts for a condition
    // build_house had already checked through survivalReadiness.
    if (CONSTRUCTION_GATED_ACTIONS.includes(action)) {
        return phase.acute === true
            ? {
                allowed: false,
                reason: `survival_phase_acute:${(phase.acuteReasons ?? []).join(',')}`
            }
            : { allowed: true, reason: null };
    }
    const blocked = phase.active === true && SURVIVAL_GATED_ACTIONS.includes(action)
        && !essentialRecoveryTravel;
    if (blocked) {
        return { allowed: false, reason: `survival_phase:${(phase.reasons ?? []).join(',')}` };
    }
    // The trip back to the site is the one journey establishment exists to protect;
    // everything else long-range is what carried the body off the last three sites.
    if (establishing?.active === true
        && SITE_ESTABLISHMENT_GATED_ACTIONS.includes(action)
        && args.siteReturn !== true) {
        return { allowed: false, reason: 'site_establishment_in_progress' };
    }
    return { allowed: true, reason: null };
}

// A hold exists to sit out the dark. Release needs a SAFE daylight exit — no hostile
// within eight blocks — and live that never came: a mob parked outside the cocoon
// kept the flag false through a whole day-night cycle, and the agent sat sealed and
// idle for over half an hour at full health, producing no actions at all.
//
// Past this, daylight alone is enough. assessShelterExit still governs whether the
// walls actually open and re-checks hostiles itself, so this only releases the outer
// mode lock and lets the agent reconsider instead of waiting on a mob to wander off.
// A Minecraft night is roughly nine real minutes; a full cycle about twenty.
export const NIGHT_HOLD_MAX_MS = 12 * 60 * 1000;

export function nightHoldReleaseReason({
    safeDaylightExit = false,
    breach = false,
    damage = false,
    waterIntrusion = false,
    displacement = false,
    inventoryChange = false,
    higherPriorityEmergency = false,
    heldMs = 0,
    night = true
} = {}) {
    if (higherPriorityEmergency) return 'higher_priority_emergency';
    if (damage) return 'damage_during_hold';
    if (waterIntrusion) return 'water_intrusion';
    if (safeDaylightExit) return 'verified_safe_daylight_exit';
    // Still dark? Then the hold is doing its job however long it has run.
    if (!night && heldMs > NIGHT_HOLD_MAX_MS) return 'hold_outlasted_night';
    if (breach || displacement) return 'shelter_breach_or_displacement';
    if (inventoryChange) return 'inventory_changed';
    return null;
}

export function beginControlTransaction(mode, {
    owner = 'body',
    timeoutMs = 120000
} = {}) {
    if (!Object.values(TRANSACTION_MODE).includes(mode)) {
        throw new Error(`unknown control transaction: ${mode}`);
    }
    const now = Date.now();
    state.transaction = {
        mode, owner, priority: mode === TRANSACTION_MODE.COMMITTED_BUILD
            ? INTENT_PRIORITY.COMMITTED_CONSTRUCTION
            : INTENT_PRIORITY.MODEL,
        enteredAt: now,
        expiresAt: now + Math.max(1000, timeoutMs)
    };
    advanceStateRevision(`transaction_enter:${mode}`);
    persist();
    return getControlTransaction();
}

export function transitionControlTransaction(mode) {
    if (!state.transaction) return false;
    state.transaction.mode = mode;
    state.transaction.changedAt = Date.now();
    advanceStateRevision(`transaction_phase:${mode}`);
    persist();
    return true;
}

export function endControlTransaction(reason = 'terminal') {
    if (!state.transaction) return false;
    const mode = state.transaction.mode;
    state.lastTransaction = { ...state.transaction, endedAt: Date.now(), reason };
    state.transaction = null;
    advanceStateRevision(`transaction_exit:${mode}:${reason}`);
    persist();
    return true;
}

export function getControlTransaction(now = Date.now()) {
    if (state.transaction?.expiresAt <= now) {
        endControlTransaction('timeout');
        return null;
    }
    return state.transaction ? { ...state.transaction } : null;
}

export function controlProposalAllowed({
    nightHoldActive = isNightHoldActive(),
    transaction = getControlTransaction(),
    source = 'model',
    priority = priorityForController(source)
} = {}) {
    const shelterBreachResponse = source === 'reflex:shelter'
        || source === 'self-preservation:shelter';
    if (nightHoldActive && source !== 'night_hold'
        && priority < NIGHT_HOLD_INTERRUPT_FLOOR && !shelterBreachResponse) {
        return { allowed: false, reason: 'protected_night_hold' };
    }
    if (transaction && priority <= transaction.priority) {
        return { allowed: false, reason: `exclusive_transaction:${transaction.mode}` };
    }
    return { allowed: true, reason: priority > INTENT_PRIORITY.NIGHT_HOLD
        ? 'higher_priority_emergency' : 'allowed' };
}

export function trustedSameTierTacticalReplacement({
    from, to, fromSource = '', toSource = '', priority = 0,
    telemetry = {}
} = {}) {
    const combatSource = source => TRUSTED_SOURCES.COMBAT.has(String(source))
        || String(source).startsWith('brainstem:')
        || String(source).startsWith('reflex:')
        || String(source).startsWith('self-preservation:');
    const allowedPair = new Set([
        'fight->flee', 'flee->fight', 'flee->emergency_cover',
        'fight->emergency_cover'
    ]).has(`${from}->${to}`);
    if (priority !== INTENT_PRIORITY.COMBAT_FLEE || !allowedPair
        || !combatSource(fromSource) || !combatSource(toSource)) {
        return { allowed: false, reason: 'not_trusted_same_tier_tactical_transition' };
    }
    const reason = to === 'flee'
        ? telemetry.healthFell ? 'health_fell'
            : telemetry.outnumbered ? 'outnumbered'
                : telemetry.unarmed ? 'weapon_absent'
                    : telemetry.creeperDanger ? 'creeper_danger_radius'
                        : null
        : to === 'fight'
            ? telemetry.escapeImpossible && telemetry.combatSafer ? 'escape_impossible_combat_safer' : null
            : telemetry.escapeImpossible ? 'escape_impossible_emergency_cover' : null;
    return reason ? { allowed: true, reason } : {
        allowed: false, reason: 'tactical_predicate_not_satisfied'
    };
}

export function enterNightHold({
    site,
    reason = 'verified shelter hold',
    kind = 'verified_shelter',
    health,
    inventoryKey,
    hostilePeriod = false
} = {}) {
    const now = Date.now();
    if (state.mode === CONTROL_MODE.NIGHT_HOLD && state.hold) {
        state.hold.lastVerifiedAt = now;
        state.hold.reason = reason;
        state.hold.kind = kind;
        persist();
        return false;
    }
    state.mode = CONTROL_MODE.NIGHT_HOLD;
    state.hold = {
        enteredAt: now,
        lastVerifiedAt: now,
        site: finitePoint(site),
        reason,
        kind,
        health: Number.isFinite(health) ? health : null,
        inventoryKey: inventoryKey ?? null,
        experiencedHostilePeriod: hostilePeriod === true,
        revision: advanceStateRevision('night_hold_entered')
    };
    persist();
    return true;
}

export function refreshNightHold({ site, health, inventoryKey, hostilePeriod = false } = {}) {
    if (state.mode !== CONTROL_MODE.NIGHT_HOLD || !state.hold) return false;
    state.hold.lastVerifiedAt = Date.now();
    state.hold.site = finitePoint(site) ?? state.hold.site;
    if (Number.isFinite(health)) state.hold.health = health;
    if (inventoryKey != null) state.hold.inventoryKey = inventoryKey;
    if (hostilePeriod) state.hold.experiencedHostilePeriod = true;
    persist();
    return true;
}

export function exitNightHold(reason = 'hold_condition_changed') {
    if (state.mode !== CONTROL_MODE.NIGHT_HOLD || !state.hold) return false;
    const now = Date.now();
    state.metrics.shelteredMs += Math.max(0, now - state.hold.enteredAt);
    state.lastHold = { ...state.hold, endedAt: now, exitReason: reason };
    state.hold = null;
    state.mode = CONTROL_MODE.NORMAL;
    advanceStateRevision(reason);
    persist();
    return true;
}

export function isNightHoldActive() {
    return state.mode === CONTROL_MODE.NIGHT_HOLD && !!state.hold;
}

// A REMEMBERED PLACE, not a claim about the body.
//
// This record used to be called verifiedShelter, was written once on success, was
// never cleared, and persisted across restarts — and survivalPhaseState consulted it
// to decide whether the agent was safe. Live, the file still claimed a verified
// shelter at -213,56,262 hours later while the body stood eighty blocks away with no
// idea whether those walls survived. "I built cover somewhere" and "I am inside
// cover" are different facts, and only the second one keeps mobs off.
//
// So this is knowledge about a location: useful for going back to, never a substitute
// for looking around. isProtectedShelter(bot) answers the other question, live.
export const KNOWN_SHELTER_MAX_DISTANCE = 64;
export const KNOWN_SHELTER_MAX_AGE_MS = 20 * 60 * 1000;

export function recordKnownShelter(site, verification = null, now = Date.now()) {
    const prior = JSON.stringify(state.knownShelter?.site ?? null);
    state.knownShelter = {
        site: finitePoint(site),
        verifiedAt: now,
        verification
    };
    if (prior !== JSON.stringify(state.knownShelter.site)) {
        advanceStateRevision('shelter_verified');
    }
    persist();
    return getKnownShelter();
}

export function getKnownShelter() {
    return state.knownShelter ? JSON.parse(JSON.stringify(state.knownShelter)) : null;
}

// Worth walking back to? Close enough to matter, recent enough to still believe.
// Neither condition makes it safe — arriving and verifying does.
export function knownShelterUsable({
    position = null,
    now = Date.now(),
    maxDistance = KNOWN_SHELTER_MAX_DISTANCE,
    maxAgeMs = KNOWN_SHELTER_MAX_AGE_MS
} = {}) {
    const known = state.knownShelter;
    if (!known?.site) return false;
    if (now - (known.verifiedAt ?? 0) > maxAgeMs) return false;
    if (!position) return true;
    const distance = Math.hypot(
        position.x - known.site.x,
        (position.y ?? known.site.y) - known.site.y,
        position.z - known.site.z
    );
    return distance <= maxDistance;
}

export function clearKnownShelter(reason = 'shelter_invalidated') {
    if (!state.knownShelter) return false;
    state.lastKnownShelter = {
        ...state.knownShelter, clearedAt: Date.now(), reason
    };
    state.knownShelter = null;
    advanceStateRevision(`shelter_forgotten:${reason}`);
    persist();
    return true;
}

// Surface recovery is a control episode, not one call to goToSurface(). The floor
// follows the highest Y physically reached so a later planner cycle cannot erase a
// successful climb by choosing a cheaper route back through the cave.
export function beginSurfaceRecovery(point, reason = 'below_stable_surface') {
    const site = finitePoint(point);
    if (!site) return null;
    if (state.recoveryMode?.name === CONTROL_MODE.SURFACE_RECOVERY) {
        updateSurfaceRecovery(site);
        return getSurfaceRecovery();
    }
    const now = Date.now();
    state.recoveryMode = {
        name: CONTROL_MODE.SURFACE_RECOVERY,
        at: now,
        reason: String(reason),
        origin: site,
        best: site,
        floorY: site.y,
        lastProgressAt: now
    };
    advanceStateRevision('surface_recovery_enter');
    persist();
    return getSurfaceRecovery();
}

export function updateSurfaceRecovery(point) {
    const site = finitePoint(point);
    const recovery = state.recoveryMode;
    if (!site || recovery?.name !== CONTROL_MODE.SURFACE_RECOVERY) return false;
    const priorFloor = Number(recovery.floorY);
    const nextFloor = Math.max(Number.isFinite(priorFloor) ? priorFloor : site.y, site.y);
    recovery.best = nextFloor > priorFloor ? site : (recovery.best ?? site);
    recovery.floorY = nextFloor;
    recovery.lastObservedAt = Date.now();
    if (nextFloor >= priorFloor + SURFACE_RECOVERY_MIN_GAIN) {
        recovery.lastProgressAt = recovery.lastObservedAt;
        advanceStateRevision('surface_recovery_height_gain');
    }
    persist();
    return true;
}

export function getSurfaceRecovery() {
    return state.recoveryMode?.name === CONTROL_MODE.SURFACE_RECOVERY
        ? JSON.parse(JSON.stringify(state.recoveryMode))
        : null;
}

// A climb that has gained no height for this long is not a climb.
export const SURFACE_RECOVERY_STALL_MS = 90 * 1000;

// The episode's goal, stated as a fact about the world rather than as a place in
// the code. endSurfaceRecovery used to be reachable ONLY from inside goToSurface,
// and explore only calls goToSurface when needsSurfaceRecovery(bot) is true — so the
// single exit was skipped exactly when the goal had been reached. Live, a persisted
// episode whose `best` was the body's own position forced explore on every planner
// cycle from boot, forever.
export function surfaceRecoverySatisfied({
    needsRecovery = false, stableSurface = false
} = {}) {
    return needsRecovery === false && stableSurface === true;
}

export function surfaceRecoveryStalled({ now = Date.now() } = {}) {
    const recovery = state.recoveryMode;
    if (recovery?.name !== CONTROL_MODE.SURFACE_RECOVERY) return false;
    const last = recovery.lastProgressAt ?? recovery.at ?? now;
    return now - last > SURFACE_RECOVERY_STALL_MS;
}

// Close the episode against observed reality, from anywhere. Returns the reason it
// ended, or null if the climb is genuinely still in progress.
export function reconcileSurfaceRecovery(world = {}, { now = Date.now() } = {}) {
    if (state.recoveryMode?.name !== CONTROL_MODE.SURFACE_RECOVERY) return null;
    if (surfaceRecoverySatisfied(world)) {
        endSurfaceRecovery('already_on_stable_surface');
        return 'already_on_stable_surface';
    }
    if (surfaceRecoveryStalled({ now })) {
        endSurfaceRecovery('stalled_no_height_gain');
        return 'stalled_no_height_gain';
    }
    return null;
}

export function endSurfaceRecovery(reason = 'verified_stable_surface') {
    if (state.recoveryMode?.name !== CONTROL_MODE.SURFACE_RECOVERY) return false;
    state.lastRecovery = { ...state.recoveryMode, endedAt: Date.now(), reason };
    state.recoveryMode = null;
    advanceStateRevision(`surface_recovery_exit:${reason}`);
    persist();
    return true;
}

// SITE ESTABLISHMENT — from choosing a site to the first block physically in it.
//
// That window used to be defenceless. A site was recorded, then a night hold, a
// flee, a death or a surface recovery moved the body, and the next build_house
// abandoned the plan for being more than 64 blocks away. Three cabins in one run
// were abandoned that way at 0/80, each replaced by another site that met the same
// end. Distance is the SYMPTOM of displacement, not evidence that a site is bad.
//
// So the episode persists, survives restarts, and can only be exhausted by bounded,
// repeated failure to actually get back — never by being far away.
export function beginSiteEstablishment(anchor, blueprint = null, reason = 'site_selected') {
    const site = finitePoint(anchor);
    if (!site) return null;
    const existing = state.siteEstablishment;
    if (existing && existing.anchor
        && existing.anchor.x === site.x && existing.anchor.y === site.y
        && existing.anchor.z === site.z) {
        return getSiteEstablishment();
    }
    state.siteEstablishment = {
        anchor: site,
        blueprint: blueprint ? String(blueprint) : null,
        enteredAt: Date.now(),
        reason: String(reason),
        returnAttempts: 0,
        lastAttemptReason: null,
        lastReachedAt: Date.now()
    };
    advanceStateRevision('site_establishment_enter');
    persist();
    return getSiteEstablishment();
}

export function getSiteEstablishment() {
    return state.siteEstablishment
        ? JSON.parse(JSON.stringify(state.siteEstablishment))
        : null;
}

// One genuine attempt to stand at the site again. Reaching it clears the budget:
// the body proved the site is reachable, so the next displacement starts fresh.
export function recordSiteReturnAttempt({ reached = false, reason = null } = {}) {
    const episode = state.siteEstablishment;
    if (!episode) return false;
    if (reached) {
        episode.returnAttempts = 0;
        episode.lastAttemptReason = null;
        episode.lastReachedAt = Date.now();
    } else {
        episode.returnAttempts = (episode.returnAttempts ?? 0) + 1;
        episode.lastAttemptReason = reason ? String(reason) : 'unreachable';
        episode.lastAttemptAt = Date.now();
    }
    persist();
    return true;
}

// The gate-facing view: active, plus where the commitment is.
export function siteEstablishmentPhase() {
    const episode = state.siteEstablishment;
    return episode
        ? { active: true, anchor: { ...episode.anchor }, blueprint: episode.blueprint }
        : { active: false };
}

export function siteEstablishmentExhausted() {
    const episode = state.siteEstablishment;
    return !!episode && (episode.returnAttempts ?? 0) >= SITE_RETURN_ATTEMPT_LIMIT;
}

export function endSiteEstablishment(reason = 'first_verified_placement') {
    if (!state.siteEstablishment) return false;
    state.lastSiteEstablishment = {
        ...state.siteEstablishment, endedAt: Date.now(), reason
    };
    state.siteEstablishment = null;
    advanceStateRevision(`site_establishment_exit:${reason}`);
    persist();
    return true;
}

export function setLastStableSurface(point, evidence = null) {
    const site = finitePoint(point);
    if (!site) return false;
    state.lastStableSurface = { ...site, at: Date.now(), evidence };
    persist();
    return true;
}

export function recordFailedFoodSector({
    sector, until = Date.now() + FOOD_SECTOR_COOLDOWN_MS, reason, target
} = {}) {
    if (!Number.isInteger(sector)) return false;
    prune();
    state.failedFoodSectors = state.failedFoodSectors.filter(x => x.sector !== sector);
    state.failedFoodSectors.push({ sector, until, reason: reason ?? 'empty', target: finitePoint(target) });
    persist();
    return true;
}

export function failedFoodSectors(now = Date.now()) {
    prune(now);
    return state.failedFoodSectors.map(x => ({ ...x }));
}

export function recordFailedShelterSite(point, {
    until = Date.now() + SHELTER_SITE_COOLDOWN_MS, reason = 'failed_verification'
} = {}) {
    const site = finitePoint(point);
    if (!site) return false;
    const key = `${site.x},${site.y},${site.z}`;
    prune();
    state.failedShelterSites = state.failedShelterSites.filter(x => x.key !== key);
    state.failedShelterSites.push({ ...site, key, until, reason });
    persist();
    return true;
}

export function failedShelterSite(point, now = Date.now()) {
    const site = finitePoint(point);
    if (!site) return false;
    prune(now);
    const key = `${site.x},${site.y},${site.z}`;
    return state.failedShelterSites.some(x => x.key === key && x.until > now);
}

export function recordHostileHotspot(point, {
    until = Date.now() + HOSTILE_HOTSPOT_COOLDOWN_MS, threat = 'hostile'
} = {}) {
    const site = finitePoint(point);
    if (!site) return false;
    state.hostileHotspots.push({ ...site, until, threat });
    prune();
    persist();
    return true;
}

export function incrementControlMetric(name, detail = null) {
    if (!(name in state.metrics)) state.metrics[name] = 0;
    if (name === 'preemptionsBySource') {
        const source = String(detail ?? 'unknown');
        state.metrics.preemptionsBySource[source] =
            (state.metrics.preemptionsBySource[source] ?? 0) + 1;
    } else {
        state.metrics[name] = (Number(state.metrics[name]) || 0) + 1;
    }
    persist();
}

export function recordFoodForSector(sector, amount) {
    if (!Number.isInteger(sector) || !(amount > 0)) return;
    state.metrics.foodBySector[sector] =
        (state.metrics.foodBySector[sector] ?? 0) + amount;
    persist();
}

export function intentSemanticKey(action, args = {}) {
    if (action === 'flee') {
        return `flee:${args.threatId ?? args.threatClass ?? 'hostile'}:${args.escapeObjective ?? 'gain_cover'}`;
    }
    if (action === 'build_shelter') {
        const site = args.site;
        return `build_shelter:${site ? `${Math.round(site.x)},${Math.round(site.y)},${Math.round(site.z)}` : 'local'}:${args.reuse === true}`;
    }
    if (action === 'hunt_food') {
        return `hunt_food:${args.sourceType ?? args.prey ?? 'best'}:${args.sector ?? 'local'}`;
    }
    if (action === 'explore') {
        const sector = Number.isInteger(args.sector)
            ? `sector:${args.sector}`
            : Number.isFinite(args.x) && Number.isFinite(args.z)
                ? `cell:${Math.floor(args.x / 16)},${Math.floor(args.z / 16)}`
                : 'local';
        return `explore:${args.objectiveType ?? 'relocate'}:${sector}:${args.relocationReason ?? 'unspecified'}:${args.safetyMode ?? (args.safeGround ? 'safe_ground' : 'ordinary')}:rev:${args.worldStateRevision ?? 'current'}`;
    }
    return `${action}:${JSON.stringify(args ?? {})}`;
}

export function intentRefreshable(meta = {}) {
    const source = String(meta.source ?? '');
    if (meta.action === 'idle' && source === 'night_hold') return true;
    if (meta.action === 'flee') {
        return source.startsWith('brainstem:') || source.startsWith('reflex:')
            || source === 'self-preservation:health';
    }
    if (meta.action === 'build_shelter') {
        return source === 'survival_spine' || source.startsWith('self-preservation:')
            || source === 'reflex:shelter';
    }
    if (meta.action === 'explore') return true;
    return false;
}

export function equivalentExploreIntent(current = {}, next = {}) {
    const samePurpose = (current.objectiveType ?? 'relocate') === (next.objectiveType ?? 'relocate')
        && (current.relocationReason ?? 'unspecified') === (next.relocationReason ?? 'unspecified')
        && (current.safetyMode ?? (current.safeGround ? 'safe_ground' : 'ordinary'))
            === (next.safetyMode ?? (next.safeGround ? 'safe_ground' : 'ordinary'));
    if (!samePurpose || next.routeInvalid === true || next.safetyChanged === true
        || next.retryBudgetExpired === true) return false;
    if (Number.isInteger(current.sector) && Number.isInteger(next.sector)) {
        return Math.abs(current.sector - next.sector) <= 1;
    }
    if ([current.x, current.z, next.x, next.z].every(Number.isFinite)) {
        const overlap = Math.max(8, Math.min(current.radius ?? 16, next.radius ?? 16));
        return Math.hypot(current.x - next.x, current.z - next.z) <= overlap;
    }
    return current.safeGround === true && next.safeGround === true;
}

export function intentIsStale(meta, {
    now = Date.now(), revision = currentStateRevision(), threatExists = true
} = {}) {
    if (!meta) return false;
    if (Number.isFinite(meta.expiresAt) && meta.expiresAt <= now) return true;
    const createdRevision = Number.isFinite(meta.createdRevision)
        ? meta.createdRevision : meta.stateRevision;
    if (Number.isFinite(createdRevision) && createdRevision < revision) return true;
    if (meta.action === 'flee' && !threatExists) return true;
    return false;
}
