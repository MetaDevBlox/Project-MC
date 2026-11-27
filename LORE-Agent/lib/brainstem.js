// The Brainstem: the deterministic reflex layer of the dual-core mind. It runs silent,
// low-level autonomic routines that never wait for the LLM. Priority order: Wall escape
// (suffocation) > Gasp (drowning) > Unstick (deadlock) > Flee (threat proximity). A thrashing guard stops
// the physical state from flickering. Reflexes resolve the hazard, then return control
// to the Cerebral Cortex's chosen goal.

import pathfinderPkg from 'mineflayer-pathfinder';
import { withTimeout } from './util.js';
import { getSelfOxygen } from './oxygen.js';
import { canSeeEntity } from './perception.js';
import {
    navigate, interruptNavigation, escapeConfinement, navigationSnapshot, NAV_PRIORITY
} from './navigation.js';
import {
    fleePoint, isPlaceable, invItem, equipBestWeapon,
    handLock, fluidNeighbour, isProtectedShelter, motorState,
    canHarvestBlock, isGravityBlockName, isNearPermanentHome
} from './actions.js';
import {
    isNightHoldActive, incrementControlMetric,
    currentStateRevision, recordHostileHotspot
} from './survival-control.js';
const { goals } = pathfinderPkg;

export const MIN_STATE_MS = 500;   // minimum cooldown between physical state changes
export const THRASH_TICKS = 10;    // no switch within this many ticks of the last
export const MS_PER_TICK = 50;     // Minecraft tick length
export const STUCK_DELTA = 0.5;    // blocks; displacement at or under this counts as stuck
export const STUCK_WINDOW_MS = 2000;
export const STUCK_MIN_MOVEMENT_COMMANDS = 6;
// A sub-navigation (walking to a furnace, goto-block while digging) legitimately runs
// longer than a body-owned move, so it gets a far longer rope — but not an infinite
// one. Live: 884 commanded moves to a furnace with zero displacement, never once
// examined, because a foreign owner used to end the evaluation outright.
export const STUCK_MIN_MOVEMENT_COMMANDS_FOREIGN = 60;
export const STUCK_DESTINATION_DELTA = 1.5;

export function evaluateUnstickEvidence({
    action, navigation, positionDelta = Infinity, verticalDelta = 0,
    now = Date.now(), activity = {}
} = {}) {
    const base = {
        event: 'UNSTICK_EVALUATION', action: action ?? '',
        navigationOwner: navigation?.owner ?? '',
        destination: navigation?.destination ?? null,
        positionDelta, movementCommands: navigation?.movementCommands ?? 0,
        pathStatus: navigation?.pathStatus ?? 'none',
        graceActive: !!navigation && now < (navigation.graceUntil ?? 0),
        foreignOwner: !!navigation && navigation.owner !== `body:${action}`,
        declaredStuck: false, reason: ''
    };
    const reject = reason => ({ ...base, reason });
    if (!action || action === 'idle') return reject('no_movement_action');
    if (!navigation) return reject('no_navigation_owner');
    if (!navigation.destination) return reject('no_destination');
    const p = activity.position;
    if (p && Number.isFinite(navigation.destination.x) && Number.isFinite(navigation.destination.z)
        && Math.hypot(navigation.destination.x - p.x, navigation.destination.z - p.z)
            < STUCK_DESTINATION_DELTA) return reject('destination_already_near');
    if (base.graceActive) return reject('grace_period');
    if (navigation.pathStatus === 'calculating' || navigation.pathStatus === 'partial') {
        return reject('path_calculation_active');
    }
    const exclusions = [
        ['digging', activity.digging], ['placing', activity.placing],
        ['crafting', activity.crafting], ['eating', activity.eating],
        ['attacking', activity.attacking], ['collecting', activity.collecting],
        ['knockback', activity.knockback], ['holding', activity.holding]
    ];
    const excluded = exclusions.find(([, active]) => active);
    if (excluded) return reject(`activity_${excluded[0]}`);
    if (Math.abs(verticalDelta) > STUCK_DELTA) return reject('vertical_progress');
    const minCommands = base.foreignOwner
        ? STUCK_MIN_MOVEMENT_COMMANDS_FOREIGN : STUCK_MIN_MOVEMENT_COMMANDS;
    if ((navigation.movementCommands ?? 0) < minCommands) {
        return reject('movement_commands_below_threshold');
    }
    if (positionDelta > STUCK_DELTA) return reject('position_progress');
    return { ...base, declaredStuck: true, reason: 'failed_commanded_movement' };
}

export function createMovementEvidenceTracker() {
    let anchor = null;
    return {
        sample(pos, now) {
            if (!anchor) {
                anchor = { pos: [...pos], at: now };
                return { ready: false, positionDelta: 0, verticalDelta: 0 };
            }
            const dx = pos[0] - anchor.pos[0];
            const dy = pos[1] - anchor.pos[1];
            const dz = pos[2] - anchor.pos[2];
            return {
                ready: now - anchor.at >= STUCK_WINDOW_MS,
                positionDelta: Math.hypot(dx, dy, dz),
                verticalDelta: dy
            };
        },
        reset() { anchor = null; }
    };
}

// Hard cap on how long the surfacing controls may be held. The prior session ended in
// "kicked for floating too long"; an uncapped jump-hold recreates that kick exactly.
export const GASP_MAX_MS = 8000;

// Is this body deadlocked, or legitimately holding still?
//
// Two failure modes had to be excluded, in opposite directions.
//
// Too narrow (original): gated on an allow-list of long-horizon intent NAMES
// (return_home/explore/recover_items/mine_tunnel/hunt_food). None of those matched
// the intents actually held during the 10-minute live freeze — gather_wood,
// smelt_iron, craft_tools, build_shelter — so the reflex was silently disabled for a
// whole session while the body did not move one block. (`explore` ran 74 times that
// session, but only ever as a DELEGATE; the intent name never said 'explore'.)
//
// Too broad (replacement): "has an intent and is not moving" swept up every
// stationary state the flags below do not name, and UNSTICK began firing during
// legitimate work — then interrupting navigation and, at its last rung, carving
// through the shelter it was in the middle of building.
//
// `travelling` is the load-bearing input: a body is only DEADLOCKED if it is
// currently trying to get somewhere and failing — the planner's deliberate 5s
// back-off between failed shelter sites, block placement, crafting and smelting all
// stand still on purpose. A travelling gather_wood is monitored; a paused one is not,
// and that distinction does not depend on the action's name.
export function shouldMonitorMovement({
    action,
    travelling = false,
    digging = false,
    fighting = false,
    collecting = false,
    climbing = false,
    sheltered = false,
    holding = false
} = {}) {
    if (!action || action === 'idle') return false;   // nothing was asked of the body
    if (!travelling) return false;                    // not trying to move — cannot be deadlocked
    if (digging || fighting || collecting || climbing) return false; // stationary on purpose
    if (sheltered || holding) return false;           // intentional cover is success, not a deadlock
    return true;
}

export const CREEPER_RANGE = 7;    // creepers get a wider trigger than melee mobs
export const SKELETON_RANGE = 15;  // skeletons out-range us; react early and seek cover
export const MELEE_RANGE = 8;      // zombies et al — 45% of last session's deaths

// `type: 'mob'` mixes hostiles (phantom, slime, magma_cube, ghast, shulker) with
// friendlies — never flee from or pick a fight with a golem or an allay.
const FRIENDLY_MOBS = new Set(['iron_golem', 'snow_golem', 'allay']);

// Creeper and skeleton get the specialised reactions the brief specifies; every other
// hostile keeps the generic melee flee that previously lived in reflex.js. Passive mobs
// (sheep, llama) are never threats — we only die to llamas by attacking them first.
export function classifyThreat(name, distance, type) {
    if (type !== 'hostile' && type !== 'mob') return null;
    if (FRIENDLY_MOBS.has(name)) return null;
    if (name === 'creeper') return distance <= CREEPER_RANGE ? 'creeper' : null;
    if (name === 'skeleton') return distance <= SKELETON_RANGE ? 'skeleton' : null;
    return distance <= MELEE_RANGE ? 'melee' : null;
}

// Sword combat is appropriate when it is a controlled one-on-one, not only after
// the bot has already been cornered. The allow-list keeps high-risk or ranged mobs
// (drowned, witches, endermen, etc.) on the flee path while covering the ordinary
// early-game attackers a wooden/stone sword is meant to handle.
const CONTROLLED_MELEE = new Set(['zombie', 'husk', 'spider']);
export function meleeThreatResponse({ name, distance, armed, health, wornArmor = 0, nearbyThreats = 1 }) {
    const healthyEnough = health >= 14 || (wornArmor >= 2 && health > 10);
    const controlledFight = CONTROLLED_MELEE.has(name)
        && distance <= MELEE_RANGE
        && nearbyThreats === 1
        && healthyEnough;
    const corneredFight = distance < 3.5
        && (health > 12 || (wornArmor >= 2 && health > 8));
    return armed && (controlledFight || corneredFight) ? 'fight' : 'flee';
}

// A solid occupying either body cell is the grounded signature of the captured
// "suffocated in a wall" death. Doors are excluded because an open door can share
// the player's cell while remaining a legitimate passage.
export function suffocatingBlock(bot) {
    if (!bot?.entity?.position || !bot?.blockAt) return null;
    const feet = bot.entity.position.floored();
    for (const dy of [0, 1]) {
        const block = bot.blockAt(feet.offset(0, dy, 0));
        if (isFullCollisionBlock(block)) return block;
    }
    return null;
}

export function isFullCollisionBlock(block) {
    if (!block || block.boundingBox !== 'block' || block.name?.endsWith('_door')) return false;
    // Some protocol/test blocks expose only the coarse bounding box. When precise
    // collision shapes exist, require a genuinely full cube so lily pads, snow
    // layers, slabs, and carpets never trigger destructive wall escape.
    if (!Array.isArray(block.shapes) || block.shapes.length === 0) return true;
    return block.shapes.some(shape => shape.length >= 6
        && shape[0] <= 0.001 && shape[1] <= 0.001 && shape[2] <= 0.001
        && shape[3] >= 0.999 && shape[4] >= 0.999 && shape[5] >= 0.999);
}

// Backward clearing vector: mineflayer yaw 0 faces -Z, so "behind" is +(sin,cos).
export function reverseVector(pos, yaw, blocks) {
    return [pos[0] + Math.sin(yaw) * blocks, pos[1], pos[2] + Math.cos(yaw) * blocks];
}

// Thrashing guard: re-affirming the current state is free; a genuine switch is allowed
// only once max(500ms, 10 ticks) has elapsed since the last switch.
export function createArbiter(now = () => Date.now()) {
    const cooldown = Math.max(MIN_STATE_MS, THRASH_TICKS * MS_PER_TICK);
    let lastState = null;
    let lastAt = -Infinity;
    return {
        request(state) {
            if (state === lastState) return true;
            const t = now();
            if (t - lastAt < cooldown) return false;
            lastState = state;
            lastAt = t;
            return true;
        },
        current: () => lastState
    };
}

// PHYSICALLY_STUCK when displacement stays <= STUCK_DELTA across a >= STUCK_WINDOW_MS
// window. Any real movement re-anchors and clears the timer.
export function createStuckDetector() {
    let anchor = null; // { pos:[x,y,z], at }
    return {
        sample(pos, now) {
            if (!anchor) { anchor = { pos, at: now }; return false; }
            const dx = pos[0] - anchor.pos[0], dy = pos[1] - anchor.pos[1], dz = pos[2] - anchor.pos[2];
            const disp = Math.sqrt(dx * dx + dy * dy + dz * dz);
            if (disp > STUCK_DELTA) { anchor = { pos, at: now }; return false; }
            return now - anchor.at >= STUCK_WINDOW_MS;
        },
        reset() { anchor = null; }
    };
}

// Drowning detection, decided by what is HAPPENING to the agent rather than by
// where the client thinks it is.
//
// Two position-based tests were tried and both proved unusable. Live diagnostic,
// 189 of 189 air-loss ticks across complete 20 -> 0 drownings:
//     o2=15 ... o2=0   inWater=false   +1.62:air
// Neither bot.entity.isInWater nor the block at eye height ever reported water.
// The client's world model does not agree that the agent is submerged, so any
// check built on it sleeps through the drowning.
//
// getSelfOxygen(bot) is filtered to LORE's own server entity metadata. Raw
// bot.oxygenLevel is unsafe in Mineflayer 4.37.1 because metadata from any living
// entity can overwrite it; that bug made a dry shaft echo a nearby mob's air loss.
//
// Danger margin (added 2026-07-20): "any fall" over-fired catastrophically. Mining
// beside an aquifer, the agent's head dipped to 19/20 and back constantly; each dip
// fired a full gasp episode that force-seized the legs and surfaced, interrupting
// EVERY action (gasp bypasses the intent-dwell timer). A live Peaceful run was an
// unbroken "oxygen 19/20 — surfacing" storm and the agent completed nothing. So only
// engage once air is genuinely low AND still falling: a real drowning falls past this
// margin and keeps going to 0 (the captured incident starts at 15 — still caught on
// its first tick), while a transient near-surface dip never crosses it.
export const GASP_ENGAGE_O2 = 15;
export const GASP_RELEASE_O2 = 20;
export function isDrowning(oxygenLevel, prevOxygen) {
    if (typeof oxygenLevel !== 'number' || typeof prevOxygen !== 'number') return false;
    if (oxygenLevel >= 20) return false;
    if (oxygenLevel > GASP_ENGAGE_O2) return false; // shallow dip near the surface — plenty of air, no emergency
    // Falling, or pinned at the bottom while taking drowning damage.
    return oxygenLevel <= prevOxygen;
}

// Anti-fly guard: stop holding jump if we are not actually ascending, or if the cap is hit.
// Wedged-under-a-ledge looks identical to swimming from the oxygen reading alone — only Y
// progress distinguishes them, and holding jump while wedged is what gets us kicked.
export function gaspShouldRelease(state, now) {
    if (now - state.startedAt >= GASP_MAX_MS) return true;
    return state.y <= state.lastY; // no upward progress since the last sample
}

// Pure per-tick gasp decision — no bot, no timers, no clock. Given the previous gasp
// state and current sensors, returns the next state plus the controls to apply. This is
// where the anti-fly invariants live, so they can be unit-tested without a live bot.
//   prev:    { active: bool, startedAt: number, lastY: number }
//   sensors: { needs: bool, y: number, now: number }
// returns:   { state, engage: bool, jump: bool, swim: bool, restored: bool }
export function gaspStep(prev, { needs, oxygen = needs ? 0 : 20, y, now }) {
    if (!needs) {
        if (prev.active && oxygen < GASP_RELEASE_O2) {
            // The meter merely ticking upward means the head touched air for one
            // sample; it does not mean the body is safely out. Keep the episode
            // active until the server confirms a full breath. If wedged/over-cap,
            // swim sideways instead of holding jump forever.
            const release = gaspShouldRelease({
                startedAt: prev.startedAt, lastY: prev.lastY, y
            }, now);
            return {
                state: { active: true, startedAt: prev.startedAt, lastY: y },
                engage: false,
                jump: !release,
                swim: release,
                restored: false
            };
        }
        if (prev.active) return { state: { active: false, startedAt: 0, lastY: 0 }, engage: false, jump: false, swim: false, restored: true };
        return { state: prev, engage: false, jump: false, swim: false, restored: false };
    }
    if (!prev.active) {
        // Episode start — hold jump and surface.
        return { state: { active: true, startedAt: now, lastY: y }, engage: true, jump: true, swim: false, restored: false };
    }
    // Ongoing episode: startedAt is PRESERVED so the GASP_MAX_MS cap is cumulative.
    const release = gaspShouldRelease({ startedAt: prev.startedAt, lastY: prev.lastY, y }, now);
    const state = { active: true, startedAt: prev.startedAt, lastY: y };
    if (release) return { state, engage: false, jump: false, swim: true, restored: false };
    return { state, engage: false, jump: true, swim: false, restored: false };
}

// The single reflex driver. A short tick evaluates hazards in strict priority order.
// Gasp is checked first and short-circuits everything below it.
export function startBrainstem(bot, mind) {
    const arbiter = createArbiter();
    let gasp = { active: false, startedAt: 0, lastY: 0 };
    let prevOxygen = 20;   // baseline for the falling-air test
    let gasping = false;          // mirror of gasp.active; read by the Unstick/Flee reflexes
    let forwardTimer = null;
    let escapingWall = false;

    const stuck = createMovementEvidenceTracker();
    let recovering = false;
    let fleeing = false;   // re-entrancy guard: a slow seekCover must not overlap the next tick
    let lastFleeGoalAt = 0;
    let lastFleeThreatId = null;

    // Displacement monitor: sample every 500ms, but only while a long-horizon action runs.
    // Guard yields to gasp (drowning is higher priority) and to itself (no re-entry mid-recovery).
    setInterval(async () => {
        if (!bot.entity || recovering || gasping || fleeing) return;
        const action = mind?.getIntent?.();
        const activeNavigation = navigationSnapshot(bot);
        const ordinaryMovement = shouldMonitorMovement({
            action,
            // The navigation executive owns every route, so an active ticket is the
            // authoritative "this body is trying to travel right now" signal.
            travelling: !!activeNavigation,
            digging: !!bot.targetDigBlock,
            fighting: !!bot.pvp?.target || motorState.combat,
            collecting: motorState.collecting,
            climbing: motorState.climbing,
            // Holding still inside deliberately sealed cover is success, not a
            // pathfinding deadlock. Do not tear open the shelter or cancel its plan.
            sheltered: isProtectedShelter(bot),
            holding: isNightHoldActive()
        });
        if (!ordinaryMovement) {
            if (isNightHoldActive() && activeNavigation) {
                incrementControlMetric('falseUnstickPrevented');
            }
            stuck.reset();
            return;
        }
        // return_home has its own doorway-specific recovery: once the route
        // reaches the apron, the action opens the door and performs a bounded
        // physical crossing.  A generic reverse reflex is counterproductive here
        // because it can pull the body sideways off the entrance before that
        // recovery gets control. Other long-horizon actions retain normal unstick.
        if (action === 'return_home') {
            stuck.reset();
            return;
        }
        // A home entry has a deliberately bounded, facing-controlled crossing
        // after the pathfinder opens the door.  The unstick reflex must not start
        // a reverse route in the middle of that crossing or it will take control
        // of the same movement keys and strand the body on the threshold.
        if (bot.__loreHomeCrossing) {
            stuck.reset();
            return;
        }
        const p = bot.entity.position;
        const now = Date.now();
        const movement = stuck.sample([p.x, p.y, p.z], now);
        if (!movement.ready) return;
        const evaluation = evaluateUnstickEvidence({
            action,
            navigation: activeNavigation,
            positionDelta: movement.positionDelta,
            verticalDelta: movement.verticalDelta,
            now,
            activity: {
                position: p,
                digging: !!bot.targetDigBlock,
                placing: motorState.placing,
                crafting: motorState.crafting,
                eating: motorState.eating,
                attacking: !!bot.pvp?.target || motorState.combat,
                collecting: motorState.collecting,
                knockback: motorState.knockback,
                holding: isNightHoldActive()
            }
        });
        console.log(JSON.stringify(evaluation));
        if (!evaluation.declaredStuck) {
            incrementControlMetric('falseUnstickPrevented');
            stuck.reset();
            return;
        }
        if (!arbiter.request('unstick')) return;

        recovering = true;
        stuck.reset();
        // A SNAPSHOT, not `p`. bot.entity.position is a live Vec3 that mineflayer
        // mutates in place, so holding the reference and comparing against it later
        // always measures zero displacement — the body could walk 20 blocks and still
        // look pinned.
        const pinnedAt = { x: p.x, y: p.y, z: p.z };
        console.warn(`🔓 UNSTICK reflex: PHYSICALLY_STUCK during ${action} — breaking free.`);
        try {
            interruptNavigation(bot, { requester: 'brainstem:unstick', priority: NAV_PRIORITY.UNSTICK, reason: 'physical deadlock' });
            // A bounded home crossing may have claimed the body after this tick
            // declared it stuck. Yield before issuing reverse/jump controls.
            if (bot.__loreHomeCrossing) return;
            // 1. Reverse 1.5 blocks to clear the wedge.
            if (gasping || !bot.entity) return;   // gasp took over — bow out
            const back = reverseVector([p.x, p.y, p.z], bot.entity.yaw, 1.5);
            try {
                await navigate(bot, new goals.GoalXZ(back[0], back[2]), {
                    owner: 'brainstem:unstick', priority: NAV_PRIORITY.UNSTICK,
                    timeoutMs: 8000, label: 'unstick-reverse'
                });
            } catch { /* best effort */ }
            // withTimeout doesn't cancel the underlying goto — a timed-out reverse would
            // otherwise keep driving the body through the jump pulse and mining below.
            interruptNavigation(bot, { requester: 'brainstem:unstick', priority: NAV_PRIORITY.UNSTICK, reason: 'reverse finished' });
            if (bot.__loreHomeCrossing) return;
            // 2. Jump + raycast for a blocking solid ahead.
            if (gasping || !bot.entity) return;   // gasp took over — bow out
            try {
                bot.setControlState('jump', true);
                await new Promise(r => setTimeout(r, 350));
            } finally {
                // Don't fight gasp if it took over during the pulse; otherwise always clear.
                if (!gasping) { try { bot.setControlState('jump', false); } catch { /* entity gone */ } }
            }
            // 3. Mine a low-tier obstruction directly ahead if a tool is available.
            if (gasping || !bot.entity) return;   // gasp took over — bow out
            await mineObstructionAhead(bot);
            // 4. Last rung: if the body STILL has not moved, ordinary travel rules are
            // what is holding it. Permit one bounded carve/tower/wade to get out.
            //
            // Measured against `pinnedAt` — a snapshot of where the deadlock was
            // detected — NOT via stuck.sample(). stuck.reset() runs above, and the
            // detector always returns false on its first sample after a reset, so
            // gating this on it made the whole rung unreachable.
            if (gasping || !bot.entity) return;
            const after = bot.entity.position;
            const recoveredDistance = Math.hypot(
                after.x - pinnedAt.x, after.y - pinnedAt.y, after.z - pinnedAt.z);
            if (recoveredDistance <= STUCK_DELTA) {
                if (isNearPermanentHome(bot)) {
                    console.warn('🏠 UNSTICK: refusing generic carving beside the permanent home; use the saved doorway.');
                    return;
                }
                console.warn('🔓 UNSTICK: still pinned after reverse, jump, and mining — carving out.');
                const escape = await escapeConfinement(bot, { owner: 'brainstem:unstick' });
                console.warn(escape.freed
                    ? `🔓 UNSTICK: broke free, moved ${escape.distance.toFixed(1)} blocks.`
                    : '🔓 UNSTICK: could not break free — the body is confined and every route is blocked.');
            }
        } catch (err) {
            console.warn('⚠️ reflex tick error:', err.message);
        } finally {
            recovering = false;
        }
    }, 500);

    setInterval(() => {
        if (!bot.entity) {
            // Lost the entity (death/respawn) — never leave surfacing controls held.
            if (gasping) { try { bot.setControlState('jump', false); } catch { /* ignore */ } }
            gasp = { active: false, startedAt: 0, lastY: 0 };
            gasping = false;
            return;
        }

        const wall = suffocatingBlock(bot);
        if (wall) {
            if (!escapingWall && bot.canDigBlock?.(wall)) {
                escapingWall = true;
                arbiter.request('wall_escape');
                console.warn(`⛏️ WALL ESCAPE: ${wall.name} occupies the body space — digging out before suffocation.`);
                interruptNavigation(bot, { requester: 'brainstem:wall', priority: NAV_PRIORITY.WALL_ESCAPE, reason: 'suffocation' });
                try { bot.setControlState('jump', false); } catch { /* ignore */ }
                withTimeout(bot.dig(wall), 3000, 'wall escape')
                    .catch(() => {})
                    .finally(() => { escapingWall = false; });
            }
            return;
        }

        const oxygen = getSelfOxygen(bot);
        const needs = isDrowning(oxygen, prevOxygen);
        prevOxygen = oxygen;
        const decision = gaspStep(gasp, {
            needs, oxygen, y: bot.entity.position.y, now: Date.now()
        });
        gasp = decision.state;
        gasping = gasp.active;


        if (decision.engage) {
            // Gasp is priority-1: record the transition but NEVER gate engagement on it.
            arbiter.request('gasp');
            console.warn(`🫧 GASP reflex: oxygen ${oxygen}/20 — surfacing.`);
            interruptNavigation(bot, { requester: 'brainstem:gasp', priority: NAV_PRIORITY.GASP, reason: 'drowning' });
            try { if (bot.pvp?.target) bot.pvp.stop()?.catch?.(() => {}); } catch { /* ignore */ }
            // Do not overwrite the chosen survival goal. The body reflex owns the
            // controls temporarily, then the planner can resume shore/shelter work.
            bot.look(bot.entity.yaw, -Math.PI / 2, true).catch(() => {}); // look straight up
        }
        if (decision.restored) {
            bot.setControlState('jump', false);
            clearTimeout(forwardTimer);
            try { bot.setControlState('forward', false); } catch { /* ignore */ }
            console.log('🫧 GASP reflex: air restored — control returned to the mind.');
        }
        if (decision.state.active) {
            // Apply this tick's controls. jump held only while ascending under the cap;
            // released (and swim sideways) when wedged or the cumulative cap is hit.
            bot.setControlState('jump', decision.jump);
            if (decision.swim) {
                bot.setControlState('forward', true);
                clearTimeout(forwardTimer);
                forwardTimer = setTimeout(() => { try { bot.setControlState('forward', false); } catch { /* ignore */ } }, 600);
            } else {
                clearTimeout(forwardTimer);
                try { bot.setControlState('forward', false); } catch { /* ignore */ }
            }
            return; // gasp owns the tick through full air recovery
        }

        // Lower-priority reflexes (Unstick, Flee) are added in later tasks, below here.
    }, 100);

    // Flee: lowest priority — yields to Gasp, Unstick, its own re-entrancy, and to a
    // sealed shelter (a bunkered bot shouldn't flee threats it's walled off from).
    setInterval(async () => {
        if (!bot.entity || gasping || recovering || fleeing) return;
        if (isProtectedShelter(bot)) return;

        // Hold ground during a committed fight — only a creeper may interrupt it.
        // (Gasp already stops pvp on engage, so drowning still preempts.)
        // Wrapped: this reads a live entity that can despawn, and an uncaught throw from
        // an async setInterval body is an unhandled rejection that kills the process.
        try {
            const fighting = bot.pvp?.target;
            if (fighting?.position) {
                const fd = bot.entity.position.distanceTo(fighting.position);
                if (classifyThreat(fighting.name, fd, fighting.type) !== 'creeper') return;
            }
        } catch (err) {
            console.warn('⚠️ flee hold-ground check failed:', err.message);
        }

        // Nearest threat in range. Creepers are unconditionally prioritized (any in-range creeper
        // handled before closer skeleton/melee) — they are the only threat that kills through a wall.
        let threat = null, kind = null, best = Infinity;
        for (const e of Object.values(bot.entities)) {
            if (!e?.position || !e.name) continue;
            const d = bot.entity.position.distanceTo(e.position);
            const k = classifyThreat(e.name, d, e.type);
            if (!k) continue;
            // A skeleton is only a threat along a clear arrow line. mineflayer reports
            // entities THROUGH WALLS (protocol data), and underground that turned a
            // skeleton in a neighbouring cave into total paralysis: the live agent
            // burned ~40 consecutive flee ticks "seeking cover" from a shooter that
            // already had no line of sight, preempting every escape climb it started,
            // and died at 1 HP mid-storm. If the line is broken, the cover is already
            // working — leaving it to go "seek cover" is how it stops working.
            // Melee mobs and creepers keep the distance-only trigger: they path toward
            // the body, so proximity is a real threat with or without line of sight.
            if (k === 'skeleton' && !canSeeEntity(bot, e)) continue;
            const priority = k === 'creeper' ? -100 : 0; // creepers jump the queue
            if (d + priority < best) { best = d + priority; threat = e; kind = k; }
        }
        if (!threat) return;
        const dist = bot.entity.position.distanceTo(threat.position);
        // If a secure home is already the active destination, ordinary mob panic
        // must not replace the doorway path with a random flee vector. That loop
        // repeatedly pulled LORE away from a house only a few blocks away. Creepers
        // remain exceptional because their blast can damage both body and home.
        if (kind !== 'creeper' && mind?.isReturningHome?.()) return;
        // A fresh empty-handed night spawn cannot win by repeatedly choosing a
        // new flee vector. Commit to the shallow emergency hide; ordinary melee
        // and arrows must not keep redirecting the pathfinder while it digs.
        if (kind !== 'creeper' && mind?.needsSpawnShelter?.()) {
            const changed = mind?.setIntent?.('build_shelter', {}, null, { force: true });
            if (changed) console.warn('🧱 SPAWN RECOVERY: hostile night spawn — digging immediate cover instead of flee-looping.');
            return;
        }
        // A closed cabin is cover. Reacting to mobs through its walls by running
        // outside would turn successful sheltering back into exposure.
        if (kind !== 'creeper' && mind?.isSecureAtHome?.()) return;
        const nearbyThreats = Object.values(bot.entities).filter(e => {
            if (!e?.position || !e.name) return false;
            const d = bot.entity.position.distanceTo(e.position);
            return !!classifyThreat(e.name, d, e.type);
        }).length;
        const wornArmor = bot.inventory.slots.slice(5, 9).filter(Boolean).length;
        const armed = !!invItem(bot, i => i.name.endsWith('_sword'));
        const response = kind === 'melee'
            ? meleeThreatResponse({
                name: threat.name, distance: dist, armed, health: bot.health,
                wornArmor, nearbyThreats
            })
            : 'flee';
        if (!arbiter.request(response)) return;

        // Threat detection contributes an intent, not a second movement command.
        // The body executor is the sole owner of flee/fight navigation; this removes
        // the live planner/body/brainstem goal-replacement triangle.
        recordHostileHotspot(threat.position, { threat: threat.name });
        const threatArgs = {
            threatId: threat.id ?? null,
            threatClass: kind,
            escapeObjective: kind === 'skeleton' ? 'break_line_of_sight' : 'gain_cover'
        };
        const action = response === 'fight' ? 'fight' : 'flee';
        const changed = mind?.setIntent?.(action, threatArgs, null, {
            force: true,
            source: `brainstem:${kind}`,
            stateRevision: currentStateRevision(),
            expiresAt: Date.now() + 6000,
            threatExists: true,
            tacticalTelemetry: {
                healthFell: response === 'flee' && bot.health < 14,
                outnumbered: response === 'flee' && nearbyThreats > 1,
                unarmed: response === 'flee' && !armed,
                creeperDanger: kind === 'creeper'
            }
        });
        if (changed) {
            console.warn(`🛡️ ${kind} threat ${threat.id ?? 'unknown'} delegated to body ${action}; navigation ownership remains singular.`);
        }
        if (mind?.legacyDirectThreatNavigation !== true) return;

        fleeing = true;
        try {
            if (kind === 'creeper') {
                mind?.setIntent?.('flee', {}, null, { force: true }); // reflex priority: bypass dwell
                console.warn(`💥 FLEE reflex: creeper at ${Math.round(dist)} blocks — backing off and walling up.`);
                try { if (bot.pvp?.target) bot.pvp.stop()?.catch?.(() => {}); } catch { /* ignore */ }
                if (gasping || !bot.entity) return;
                const away = fleePoint(bot, threat, 12);
                const now1 = Date.now();
                if (now1 - lastFleeGoalAt > 2500 || lastFleeThreatId !== threat.id) {
                    lastFleeGoalAt = now1;
                    lastFleeThreatId = threat.id;
                    await navigate(bot, new goals.GoalXZ(away.x, away.z), {
                        owner: 'brainstem:creeper', priority: NAV_PRIORITY.REFLEX,
                        timeoutMs: 6000, label: 'creeper escape'
                    }).catch(() => {});
                }
                if (gasping || !bot.entity) return;
                await placeBlastWall(bot, threat).catch(() => {});
            } else if (kind === 'skeleton') {
                mind?.setIntent?.('flee', {}, null, { force: true }); // reflex priority: bypass dwell
                console.warn(`🏹 FLEE reflex: skeleton at ${Math.round(dist)} blocks — seeking cover.`);
                if (gasping || !bot.entity) return;
                await seekCover(bot, threat).catch(async () => {
                    if (gasping || !bot.entity) return;
                    const away = fleePoint(bot, threat, 14);
                    const now2 = Date.now();
                    if (now2 - lastFleeGoalAt > 2500 || lastFleeThreatId !== threat.id) {
                        lastFleeGoalAt = now2;
                        lastFleeThreatId = threat.id;
                        await navigate(bot, new goals.GoalXZ(away.x, away.z), {
                            owner: 'brainstem:skeleton', priority: NAV_PRIORITY.REFLEX,
                            timeoutMs: 8000, label: 'skeleton escape'
                        }).catch(() => {});
                    }
                });
            } else {
                // Generic melee hostile (zombie/spider/drowned): the behavior absorbed from
                // reflex.js. Armed, healthy one-on-ones are fought deliberately;
                // outnumbered, wounded, or high-risk encounters still break away.
                if (response === 'fight' && bot.pvp && !bot.pvp.target) {
                    mind?.setIntent?.('fight', {}, null, { force: true });
                    console.log(`🗡️ COMBAT reflex: controlled engagement with ${threat.name}.`);
                    await withTimeout(equipBestWeapon(bot), 5000, 'flee-equip-weapon').then(() => bot.pvp.attack(threat)).catch(() => {});
                } else {
                    mind?.setIntent?.('flee', {}, null, { force: true }); // reflex priority: bypass dwell
                    console.warn(`🏃 FLEE reflex: ${threat.name} at ${Math.round(dist)} blocks — breaking away.`);
                    if (gasping || !bot.entity) return;
                    const away = fleePoint(bot, threat, 14);
                    const now3 = Date.now();
                    if (now3 - lastFleeGoalAt > 2500 || lastFleeThreatId !== threat.id) {
                        lastFleeGoalAt = now3;
                        lastFleeThreatId = threat.id;
                        await navigate(bot, new goals.GoalXZ(away.x, away.z), {
                            owner: 'brainstem:melee', priority: NAV_PRIORITY.REFLEX,
                            timeoutMs: 8000, label: 'melee escape'
                        }).catch(() => {});
                    }
                }
            }
        } catch (err) {
            console.warn('⚠️ reflex tick error:', err.message);
        } finally {
            fleeing = false;
        }
    }, 750);

    // Exposed so later tasks and tests can share the arbiter instance.
    return { arbiter };
}

const MINEABLE_LOW_TIER = ['dirt', 'grass_block', 'sand', 'gravel', 'cobblestone', 'stone'];

// Place a solid block on the line-of-sight to the creeper to eat the blast.
async function placeBlastWall(bot, creeper) {
    const block = invItem(bot, i => isPlaceable(i.name));
    if (!block) return;
    const dir = creeper.position.minus(bot.entity.position);
    dir.y = 0;
    if (dir.norm() < 0.1) return;
    const step = dir.normalize();
    const target = bot.entity.position.offset(step.x, 0, step.z).floored();
    const ref = bot.blockAt(target.offset(0, -1, 0));
    if (!ref) return;
    try {
        // One critical section: the body loop places blocks on its own schedule,
        // and a wall built with whatever IT equipped is not a blast wall.
        await handLock(async () => {
            await withTimeout(bot.equip(block, 'hand'), 8000, 'flee-equip-wall');
            await withTimeout(bot.placeBlock(ref, { x: 0, y: 1, z: 0 }), 8000, 'flee-place-wall');
        });
    } catch { /* placement can fail on uneven ground — the back-run still applies */ }
}

// Move to the nearest solid block that breaks line-of-sight to the shooter.
async function seekCover(bot, shooter) {
    const cover = bot.findBlock({
        matching: b => b && b.boundingBox === 'block',
        maxDistance: 16,
        count: 40,
        useExtraInfo: block => {
            // A cover block is useful only if it sits between us and the shooter.
            const toShooter = shooter.position.minus(block.position);
            const toSelf = bot.entity.position.minus(block.position);
            return toShooter.dot(toSelf) < 0; // opposite sides -> block is in the middle
        }
    });
    if (!cover) throw new Error('no cover found');
    await navigate(bot, new goals.GoalNear(cover.position.x, cover.position.y, cover.position.z, 1), {
        owner: 'brainstem:cover', priority: NAV_PRIORITY.REFLEX,
        timeoutMs: 8000, label: 'flee-seek-cover'
    });
}

async function mineObstructionAhead(bot) {
    const yaw = bot.entity.yaw;
    const dx = -Math.sin(yaw), dz = -Math.cos(yaw); // forward
    for (const dy of [0, 1]) {
        const ahead = bot.entity.position.offset(dx, dy, dz).floored();
        const blk = bot.blockAt(ahead);
        if (blk && blk.boundingBox === 'block' && MINEABLE_LOW_TIER.includes(blk.name)
            && bot.canDigBlock(blk) && canHarvestBlock(bot, blk)
            && !isGravityBlockName(blk.name)) {
            // Being stuck is not a reason to breach an aquifer — a flooded pocket
            // with the agent wedged in it is the exact drowning we are fixing.
            if (fluidNeighbour(bot, ahead)) {
                console.warn('🔓 UNSTICK: fluid behind the obstruction — not digging it out.');
                continue;
            }
            try { await withTimeout(bot.dig(blk), 8000, 'unstick-mine'); } catch { /* ignore */ }
            return;
        }
    }
}
