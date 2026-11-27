// The single owner of Mineflayer pathfinder state.
//
// Previously the mind, body, and three reflex loops could all replace the active
// pathfinder goal.  Mineflayer correctly reported "goal changed", but callers
// interpreted that cancellation as a physical failure and immediately retried.
// This executive makes preemption explicit, ordered, and observable.

import pathfinderPkg from 'mineflayer-pathfinder';
import { withTimeout } from './util.js';
import { advanceStateRevision } from './survival-control.js';
const { goals } = pathfinderPkg;

export const NAV_PRIORITY = Object.freeze({
    BODY: 10,
    PLANNER: 40,
    REFLEX: 70,
    UNSTICK: 80,
    WALL_ESCAPE: 90,
    GASP: 100
});

export class NavigationBusyError extends Error {
    constructor(message) { super(message); this.name = 'NavigationBusyError'; }
}

export class NavigationInterruptedError extends Error {
    constructor(message) { super(message); this.name = 'NavigationInterruptedError'; }
}

export class NavigationIncompleteError extends Error {
    constructor(message) { super(message); this.name = 'NavigationIncompleteError'; }
}

// Distinct from Incomplete: the route was not merely cut short, A* found NO legal
// move at all. mineflayer-pathfinder's goto() resolves an empty noPath result as
// success (lib/goto.js: `if (results.path.length === 0) cleanup()`), so without
// this the body cannot tell "my route was blocked" from "I am physically trapped".
// Live evidence: 74 consecutive explore attempts resolved in ~63ms having moved
// 0.00 blocks, and no subsystem ever concluded the agent could not move.
export class NavigationImpossibleError extends Error {
    constructor(message) { super(message); this.name = 'NavigationImpossibleError'; }
}

const states = new WeakMap();

function stateFor(bot) {
    let state = states.get(bot);
    if (!state) {
        state = { active: null, sequence: 0, installed: false };
        states.set(bot, state);
    }
    return state;
}

export function installNavigationExecutive(bot) {
    const state = stateFor(bot);
    if (state.installed) return state;
    state.installed = true;
    const grant = reason => {
        if (!state.active) return;
        state.active.graceUntil = Date.now() + NAVIGATION_ACTIVITY_GRACE_MS;
        state.active.graceReason = reason;
    };
    bot.on?.('blockUpdate', (oldBlock, newBlock) => {
        const p = newBlock?.position ?? oldBlock?.position;
        if (p && bot.entity?.position?.distanceTo?.(p) <= 5) grant('nearby_block_change');
    });
    bot.on?.('playerCollect', collector => {
        if (collector?.id === bot.entity?.id) grant('item_collection');
    });
    bot.on?.('entityHurt', entity => {
        if (entity?.id === bot.entity?.id) grant('combat_knockback');
    });
    return state;
}

// Last rung of the movement ladder: the body could not path anywhere under ordinary
// travel rules, so it is allowed — once, briefly, and only here — to carve, tower, or
// wade its way back into open terrain. Reports what happened instead of throwing:
// being unable to break out is a fact the caller must act on, not an exception to
// swallow. `goalFor` is injectable so the policy is testable without a live world.
export const ESCAPE_RADIUS = 6;
export const ESCAPE_FREED_DISTANCE = 1;

export async function escapeConfinement(bot, {
    owner = 'navigation:escape',
    timeoutMs = 15000,
    radius = ESCAPE_RADIUS,
    goalFor = null,
    minimumY = null
} = {}) {
    const start = currentNode(bot);
    const goal = goalFor
        ? goalFor(bot)
        : (() => {
            const angle = Math.random() * 2 * Math.PI;
            return new goals.GoalXZ(
                Math.round((start?.x ?? 0) + Math.cos(angle) * radius),
                Math.round((start?.z ?? 0) + Math.sin(angle) * radius)
            );
        })();
    try {
        await navigate(bot, goal, {
            owner,
            priority: NAV_PRIORITY.UNSTICK,
            timeoutMs,
            label: 'escape confinement',
            mode: 'escape',
            minimumY,
            // Getting OUT is the objective; the waypoint is only a bearing.
            verifyGoal: false
        });
    } catch { /* every failure mode is reported through `freed` below */ }
    const end = currentNode(bot);
    const distance = start && end
        ? Math.hypot(end.x - start.x, end.y - start.y, end.z - start.z)
        : 0;
    const descended = start && end && end.y < start.y;
    return {
        freed: distance >= ESCAPE_FREED_DISTANCE && !descended,
        distance,
        verticalGain: start && end ? end.y - start.y : 0,
        descended: !!descended
    };
}

function cancelRawGoal(bot) {
    try { bot.pathfinder?.setGoal?.(null); } catch { /* pathfinder may not be ready */ }
}

function restoreMovements(movements, prior) {
    if (!movements || !prior) return;
    for (const [key, value] of Object.entries(prior)) {
        // A setting the movements object never carried must be REMOVED, not written
        // back as undefined — restoring is meant to leave no trace of the route.
        if (value === undefined) delete movements[key];
        else movements[key] = value;
    }
}

// Below this the body walks. Sprinting costs roughly four times the hunger of
// walking, so once the meter is heading down, running is spending the very thing the
// agent will have to stop and hunt for.
export const SPRINT_FOOD_FLOOR = 12;
export const NAVIGATION_CALCULATION_ALLOWANCE_MS = 3000;
export const NAVIGATION_ACTIVITY_GRACE_MS = 1500;

// Run while well fed, walk when the meter drops — with one exception: getting out of
// danger is always worth the calories.
export function shouldSprint({ food, mode } = {}) {
    if (mode === 'escape') return true;
    if (!Number.isFinite(food)) return true;   // unknown telemetry must not cripple travel
    return food >= SPRINT_FOOD_FLOOR;
}

function configureMovements(bot, mode, { minimumY = null } = {}) {
    const movements = bot.pathfinder?.movements;
    if (!movements) return null;
    const prior = {
        canDig: movements.canDig,
        liquidCost: movements.liquidCost,
        allow1by1towers: movements.allow1by1towers,
        allowParkour: movements.allowParkour,
        allowSprinting: movements.allowSprinting,
        maxDropDown: movements.maxDropDown,
        scafoldingBlocks: movements.scafoldingBlocks,
        blocksToAvoid: movements.blocksToAvoid,
        exclusionAreasStep: movements.exclusionAreasStep,
        exclusionAreasBreak: movements.exclusionAreasBreak,
        exclusionAreasPlace: movements.exclusionAreasPlace
    };
    // pathfinder sprints by default. Live, that meant 519 blocks of sprinting in ten
    // minutes and a hunger bar draining about four times faster than walking would
    // have — food the agent then had to break off and hunt for.
    movements.allowSprinting = shouldSprint({ food: bot.food, mode });
    // 'escape' is the one bounded exception to "a navigation goal is not permission
    // to excavate". Every other mode leaves the body unable to carve, so ordinary
    // travel can never improvise a mine shaft.
    const escaping = mode === 'escape';
    movements.canDig = escaping;
    movements.allow1by1towers = escaping;
    movements.allowParkour = false;
    // Surface recovery must be monotonic. GoalY alone does not impose that rule:
    // A* may first dig/drop into a cheaper cavern and still consider the route a
    // path toward the higher goal. The live agent moved Y61 -> Y53 while its log
    // claimed it was carving toward the surface. Exclude every step, break, and
    // placement below the recovery floor and disallow drops for this route.
    if (Number.isFinite(minimumY)) {
        const belowRecoveryFloor = block =>
            (block?.position?.y ?? minimumY) < minimumY ? 100 : 0;
        movements.maxDropDown = 0;
        movements.exclusionAreasStep = [
            ...(prior.exclusionAreasStep ?? []), belowRecoveryFloor
        ];
        movements.exclusionAreasBreak = [
            ...(prior.exclusionAreasBreak ?? []), belowRecoveryFloor
        ];
        movements.exclusionAreasPlace = [
            ...(prior.exclusionAreasPlace ?? []), belowRecoveryFloor
        ];
    }
    // mineflayer-pathfinder defaults scafoldingBlocks to dirt + cobblestone, so it
    // will happily spend the agent's building stock bridging terrain. Combined with
    // our high liquidCost, a stone causeway across a lake looked cheaper than
    // swimming — the live agent arrived on the far side starving with its cobble
    // gone, having built a bridge nobody asked for. Ordinary travel gets no blocks:
    // swim, walk round, or fail honestly. Escaping confinement keeps them, because
    // there the alternative is staying trapped.
    movements.scafoldingBlocks = escaping ? (prior.scafoldingBlocks ?? []) : [];
    // A high liquid cost is only a preference. Live, a blind 96-block food-search
    // coordinate landed in deep ocean, so A* accepted the expensive swim and kept
    // going until the body had lost fourteen health. Ordinary land travel now treats
    // water as a hard boundary. A deliberate shoreline recovery uses `mode: swim`,
    // which leaves water traversable and names a verified dry destination first.
    if (mode === 'land' && prior.blocksToAvoid instanceof Set) {
        movements.blocksToAvoid = new Set(prior.blocksToAvoid);
        const waterId = bot.registry?.blocksByName?.water?.id;
        if (waterId != null) movements.blocksToAvoid.add(waterId);
    }
    // Land travel treats water as a last resort. A deliberate swim action opts in,
    // and a trapped body accepts water as a legitimate way out.
    movements.liquidCost = mode === 'swim' ? 1
        : escaping ? 8
            : Math.max(80, movements.liquidCost ?? 0);
    return { movements, prior };
}

function currentNode(bot) {
    const p = bot.entity?.position;
    if (!p) return null;
    return typeof p.floored === 'function' ? p.floored() : {
        x: Math.floor(p.x), y: Math.floor(p.y), z: Math.floor(p.z)
    };
}

function reached(bot, goal) {
    if (typeof goal?.isEnd !== 'function') return true;
    const node = currentNode(bot);
    return !!node && goal.isEnd(node);
}

function goalDestination(goal) {
    if (!goal) return null;
    const x = Number.isFinite(goal.x) ? goal.x : null;
    const y = Number.isFinite(goal.y) ? goal.y : null;
    const z = Number.isFinite(goal.z) ? goal.z : null;
    return x == null && z == null ? null : { x, y, z };
}

function shortYield() {
    return new Promise(resolve => {
        const timer = setTimeout(resolve, 350);
        timer.unref?.();
    });
}

export function navigationSnapshot(bot) {
    const ticket = stateFor(bot).active;
    return ticket ? {
        id: ticket.id,
        owner: ticket.owner,
        priority: ticket.priority,
        label: ticket.label,
        startedAt: ticket.startedAt,
        destination: ticket.destination,
        pathStatus: ticket.pathStatus,
        pathUpdatedAt: ticket.pathUpdatedAt,
        movementCommands: ticket.movementCommands,
        pathSteps: ticket.pathSteps,
        graceUntil: ticket.graceUntil,
        graceReason: ticket.graceReason ?? null,
        interruptedBy: ticket.interruptedBy ?? null
    } : null;
}

// Narrow diagnostic hook used by pathfinder adapters and deterministic tests.
// It cannot create or seize a ticket; it only records evidence on the current
// navigation owner.
export function updateNavigationEvidence(bot, {
    pathStatus, movementCommands = 0, pathSteps = 0, graceUntil
} = {}) {
    const ticket = stateFor(bot).active;
    if (!ticket) return false;
    if (pathStatus) ticket.pathStatus = pathStatus;
    ticket.movementCommands = Math.max(ticket.movementCommands, movementCommands);
    ticket.pathSteps = Math.max(ticket.pathSteps, pathSteps);
    if (Number.isFinite(graceUntil)) ticket.graceUntil = graceUntil;
    return true;
}

export function interruptNavigation(bot, {
    requester = 'unknown', priority = NAV_PRIORITY.PLANNER, reason = 'intent changed', onlyOwner = null
} = {}) {
    const ticket = stateFor(bot).active;
    if (!ticket) return false;
    if (onlyOwner && ticket.owner !== onlyOwner) return false;
    if (priority < ticket.priority) return false;
    ticket.interruptedBy = { requester, priority, reason };
    advanceStateRevision(`navigation_owner_interrupted:${ticket.owner}->${requester}`);
    cancelRawGoal(bot);
    return true;
}

export async function navigate(bot, goal, {
    owner = 'body',
    priority = NAV_PRIORITY.BODY,
    timeoutMs = 30000,
    label = 'navigation',
    mode = 'land',
    verifyGoal = true,
    minimumY = null
} = {}) {
    if (!bot?.pathfinder?.goto) throw new Error(`${label}: pathfinder is unavailable`);
    const state = stateFor(bot);
    const current = state.active;
    if (current) {
        if (priority <= current.priority) {
            throw new NavigationBusyError(`${label}: ${current.owner} owns navigation for ${current.label}`);
        }
        current.interruptedBy = { requester: owner, priority, reason: label };
        cancelRawGoal(bot);
        await Promise.race([current.finished, shortYield()]);
        if (state.active === current) {
            throw new NavigationBusyError(`${label}: prior navigation did not release control`);
        }
    }

    let finish;
    const ticket = {
        id: ++state.sequence,
        owner,
        priority,
        label,
        startedAt: Date.now(),
        destination: goalDestination(goal),
        pathStatus: 'calculating',
        pathUpdatedAt: Date.now(),
        movementCommands: 0,
        pathSteps: 0,
        graceUntil: Date.now() + NAVIGATION_CALCULATION_ALLOWANCE_MS,
        interruptedBy: null,
        finished: new Promise(resolve => { finish = resolve; })
    };
    const policy = configureMovements(bot, mode, { minimumY });
    state.active = ticket;
    advanceStateRevision(`navigation_owner_acquired:${owner}`);
    const start = currentNode(bot);

    // A* reports its verdict through 'path_update' BEFORE goto() resolves. Capturing
    // it here is the only way to distinguish an unsolvable route from a completed
    // one, because goto() collapses both into a resolved promise.
    let noRoute = false;
    const watchPath = results => {
        ticket.pathStatus = results?.status ?? 'updated';
        ticket.pathUpdatedAt = Date.now();
        ticket.pathSteps = Math.max(ticket.pathSteps, results?.path?.length ?? 0);
        ticket.graceUntil = Date.now() + NAVIGATION_ACTIVITY_GRACE_MS;
        if (results?.status === 'noPath') noRoute = true;
    };
    const watchPhysics = () => {
        const controls = bot.controlState ?? {};
        if (controls.forward || controls.back || controls.left || controls.right || controls.jump) {
            ticket.movementCommands++;
        }
    };
    bot.on?.('path_update', watchPath);
    bot.on?.('physicsTick', watchPhysics);

    try {
        await withTimeout(bot.pathfinder.goto(goal), timeoutMs, label);
        if (ticket.interruptedBy) {
            throw new NavigationInterruptedError(
                `${label}: interrupted by ${ticket.interruptedBy.requester} (${ticket.interruptedBy.reason})`
            );
        }
        // Checked ahead of verifyGoal: callers that opt out of arrival verification
        // (explore walks a leg at a time) still must not be told a trapped body moved.
        if (noRoute && !reached(bot, goal)) {
            throw new NavigationImpossibleError(
                `${label}: no legal route exists from this position — the body cannot move toward the goal`
            );
        }
        if (verifyGoal && !reached(bot, goal)) {
            throw new NavigationIncompleteError(`${label}: pathfinder stopped before reaching the goal`);
        }
        const end = currentNode(bot);
        return {
            reached: true,
            distance: start && end ? Math.hypot(end.x - start.x, end.y - start.y, end.z - start.z) : 0
        };
    } catch (err) {
        if (ticket.interruptedBy && !(err instanceof NavigationInterruptedError)) {
            throw new NavigationInterruptedError(
                `${label}: interrupted by ${ticket.interruptedBy.requester} (${ticket.interruptedBy.reason})`
            );
        }
        // pathfinder reports "A* found no route" in TWO shapes (its lib/goto.js): it
        // RESOLVES after a noPath update carrying an empty path — handled above — or it
        // REJECTS with err.name === 'NoPath' when the path is non-empty. Only the first
        // was ever classified, so the rejection reached callers as a generic Error and
        // every recovery gated on NavigationImpossibleError was skipped for precisely
        // the condition it exists for.
        //
        // Live cost: the agent dug a 40-block staircase, ended up inside it, failed 51
        // consecutive explores with "No path to the goal!", never moved from
        // (10,71,24), and starved at food 0 / hp 1 while carrying 222 cobblestone. A
        // TIMEOUT is deliberately excluded — a slow search is not a wall, and treating
        // it as one would hand ordinary travel a digging budget.
        if (err?.name === 'NoPath' || (noRoute && !reached(bot, goal))) {
            throw new NavigationImpossibleError(
                `${label}: no legal route exists from this position — the body cannot move toward the goal`
            );
        }
        if (err?.message?.includes('timed out')) cancelRawGoal(bot);
        throw err;
    } finally {
        bot.removeListener?.('path_update', watchPath);
        bot.removeListener?.('physicsTick', watchPhysics);
        if (state.active === ticket) {
            state.active = null;
            advanceStateRevision(`navigation_owner_released:${owner}`);
        }
        restoreMovements(policy?.movements, policy?.prior);
        finish();
    }
}
