// Ground-truth execution records shared by the action layer and the planner.
//
// A requested action is not always the action the body ultimately performs:
// mine_stone may need to craft tools, and hunt_food may range out by exploring.
// Keeping that delegation trace prevents the learning systems from crediting the
// requested action for work performed by a different primitive.

import { getSelfOxygen } from './oxygen.js';

export const ACTION_STATUS = Object.freeze({
    COMPLETED: 'completed',
    NO_PROGRESS: 'no_progress',
    PRECONDITION_FAILED: 'precondition_failed',
    FAILED: 'failed',
    ACCEPTED: 'accepted',
    STARTED: 'started',
    PROGRESSED: 'progressed',
    FAILED_NO_PROGRESS: 'failed_no_progress',
    FAILED_VERIFICATION: 'failed_verification',
    ABORTED_SAFETY: 'aborted_safety',
    INTERRUPTED: 'interrupted',
    SUPERSEDED: 'superseded',
    ABANDONED: 'abandoned'
});

export function beginActionRun(requestedAction) {
    return {
        requestedAction,
        startedAt: Date.now(),
        trace: []
    };
}

export function beginActionStep(run, action) {
    const parent = run.trace.at(-1);
    if (parent?.status === 'running') {
        parent.status = 'delegated';
        parent.delegatedTo = action;
        parent.endedAt = Date.now();
    }
    const step = { action, status: 'running', startedAt: Date.now() };
    run.trace.push(step);
    return step;
}

function snapshot(run, status, actualAction, reason = null, details = {}) {
    return {
        requestedAction: run.requestedAction,
        actualAction,
        status,
        reason,
        startedAt: run.startedAt,
        endedAt: Date.now(),
        trace: run.trace.map(step => ({ ...step })),
        details: { ...details }
    };
}

export function completeActionStep(run, step, details = {}) {
    step.status = ACTION_STATUS.COMPLETED;
    step.endedAt = Date.now();
    return snapshot(run, ACTION_STATUS.COMPLETED, step.action, null, details);
}

// The action genuinely ran but did not achieve its objective. This is distinct
// from both a precondition refusal (nothing ran) and an unexpected failure.
export function noProgressActionStep(run, step, reason, details = {}) {
    step.status = ACTION_STATUS.NO_PROGRESS;
    step.reason = String(reason);
    step.endedAt = Date.now();
    return snapshot(run, ACTION_STATUS.NO_PROGRESS, step.action, step.reason, details);
}

export function failPrecondition(run, step, reason, details = {}) {
    step.status = ACTION_STATUS.PRECONDITION_FAILED;
    step.reason = String(reason);
    step.endedAt = Date.now();
    return snapshot(run, ACTION_STATUS.PRECONDITION_FAILED, step.action, step.reason, details);
}

export function failActionStep(run, step, error) {
    step.status = ACTION_STATUS.FAILED;
    step.reason = error?.message || String(error);
    step.endedAt = Date.now();
    return snapshot(run, ACTION_STATUS.FAILED, step.action, step.reason);
}

export function isActionResult(value) {
    return !!value
        && typeof value === 'object'
        && typeof value.requestedAction === 'string'
        && typeof value.actualAction === 'string'
        && Object.values(ACTION_STATUS).includes(value.status)
        && Array.isArray(value.trace);
}

export function inventorySnapshot(items = []) {
    const counts = {};
    for (const item of items) {
        if (!item?.name) continue;
        counts[item.name] = (counts[item.name] ?? 0) + (Number(item.count) || 0);
    }
    return counts;
}

export function inventoryDeltas(before = {}, after = {}) {
    const deltas = {};
    for (const name of new Set([...Object.keys(before), ...Object.keys(after)])) {
        const delta = (after[name] ?? 0) - (before[name] ?? 0);
        if (delta !== 0) deltas[name] = delta;
    }
    return deltas;
}

export function gainedMatching(deltas, predicate) {
    return Object.entries(deltas ?? {}).some(([name, delta]) => delta > 0 && predicate(name, delta));
}

function finite(value, fallback = 0) {
    return Number.isFinite(value) ? value : fallback;
}

function rounded(value) {
    return Math.round(finite(value) * 100) / 100;
}

export function positionSnapshot(position) {
    return {
        x: rounded(position?.x),
        y: rounded(position?.y),
        z: rounded(position?.z)
    };
}

export function positionDelta(before, after) {
    const a = positionSnapshot(before);
    const b = positionSnapshot(after);
    const dx = rounded(b.x - a.x);
    const dy = rounded(b.y - a.y);
    const dz = rounded(b.z - a.z);
    return {
        from: a,
        to: b,
        dx,
        dy,
        dz,
        distance: rounded(Math.hypot(dx, dy, dz))
    };
}

export function vitalSnapshot(bot = {}) {
    return {
        health: rounded(bot.health),
        food: rounded(bot.food),
        oxygen: rounded(getSelfOxygen(bot))
    };
}

export function vitalDeltas(before = {}, after = {}) {
    return {
        health: rounded(finite(after.health) - finite(before.health)),
        food: rounded(finite(after.food) - finite(before.food)),
        oxygen: rounded(finite(after.oxygen) - finite(before.oxygen))
    };
}

export function entitySnapshot(entities = {}) {
    const snapshot = {};
    for (const entity of Object.values(entities ?? {})) {
        if (entity?.id == null) continue;
        snapshot[String(entity.id)] = {
            id: entity.id,
            name: entity.username || entity.name || entity.displayName || 'unknown',
            type: entity.type || 'unknown',
            position: positionSnapshot(entity.position)
        };
    }
    return snapshot;
}

export function entityDeltas(before = {}, after = {}) {
    const appeared = [];
    const disappeared = [];
    for (const [id, entity] of Object.entries(after)) {
        if (!before[id]) appeared.push(entity);
    }
    for (const [id, entity] of Object.entries(before)) {
        if (!after[id]) disappeared.push(entity);
    }
    return { appeared, disappeared };
}

// Observe block changes only for the duration of one action. The cap prevents a
// large environmental update from bloating a ledger row. These are observations,
// not automatic claims that LORE caused every change.
export function observeBlockChanges(bot, cap = 64) {
    const changes = [];
    const onBlockUpdate = (oldBlock, newBlock) => {
        if (changes.length >= cap) return;
        const pos = newBlock?.position ?? oldBlock?.position;
        changes.push({
            position: positionSnapshot(pos),
            from: oldBlock?.name ?? null,
            to: newBlock?.name ?? null
        });
    };
    bot?.on?.('blockUpdate', onBlockUpdate);
    let stopped = false;
    return {
        stop() {
            if (!stopped) bot?.off?.('blockUpdate', onBlockUpdate);
            stopped = true;
            return changes.map(change => ({ ...change, position: { ...change.position } }));
        }
    };
}
