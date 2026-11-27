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

// How near a change has to be to count as part of what the agent was doing.
export const NEARBY_EVIDENCE_RADIUS = 24;
// A ceiling on confirmed self-changes, purely so a pathological run cannot grow the
// row without bound. Far above any real batch (construction places 24 at a time).
export const SELF_EVIDENCE_CEILING = 512;

// Ordered weakest-last: eviction always takes from the end of this list.
export const BLOCK_EVIDENCE_TIERS = Object.freeze(['self', 'target', 'nearby', 'distant']);

function blockKey(position) {
    return position && [position.x, position.y, position.z].every(Number.isFinite)
        ? `${Math.floor(position.x)},${Math.floor(position.y)},${Math.floor(position.z)}`
        : null;
}

export function insideEvidenceArea(position, area) {
    if (!area?.min || !area?.max || !position) return false;
    return ['x', 'y', 'z'].every(axis => {
        const value = position[axis];
        return Number.isFinite(value)
            && value >= Math.min(area.min[axis], area.max[axis])
            && value <= Math.max(area.min[axis], area.max[axis]);
    });
}

// `self` is reserved for changes Mineflayer CONFIRMED this bot caused —
// diggingCompleted and blockPlaced. Proximity is suggestive, never proof, so a
// change beside the body that nothing confirmed is only ever `nearby`.
export function classifyBlockChange(position, {
    confirmedSelf = new Set(), distance = null, area = null
} = {}) {
    if (confirmedSelf.has(blockKey(position))) return 'self';
    if (insideEvidenceArea(position, area)) return 'target';
    if (Number.isFinite(distance) && distance <= NEARBY_EVIDENCE_RADIUS) return 'nearby';
    return 'distant';
}

// Observe block changes only for the duration of one action.
//
// 'blockUpdate' fires for the WHOLE loaded world, so a plain first-N cap filled a
// ledger row with cave vines growing at Y-30 four hundred blocks away while evicting
// the three digs the action was actually judged on — a live gather_wood row carried
// ~60 changes of which 3 were LORE's. That pollutes outcome attribution, habits, and
// every flight-recorder export downstream.
//
// So changes are ranked, not truncated in arrival order: confirmed digs and
// placements are never evicted, the active build footprint comes next, then the
// immediate surroundings, and unrelated distant churn is dropped first. Retained rows
// stay in chronological order and carry the tier that kept them.
export function observeBlockChanges(bot, options = {}) {
    // Historic call shape: observeBlockChanges(bot, 64).
    const { cap = 64, area = null } = typeof options === 'number' ? { cap: options } : options;
    const observed = [];
    const confirmedSelf = new Set();
    // Confirmed events carry no `from` name (diggingCompleted reports only the new
    // block), so they are held here and paired with the matching world update. When
    // no update arrives at all, the confirmed event is still recorded on its own.
    const confirmed = new Map();

    const distanceFromBody = position => {
        const body = bot?.entity?.position;
        if (!body || !position) return null;
        return Math.hypot(body.x - position.x, body.y - position.y, body.z - position.z);
    };

    const onBlockUpdate = (oldBlock, newBlock) => {
        const position = newBlock?.position ?? oldBlock?.position;
        observed.push({
            position: positionSnapshot(position),
            from: oldBlock?.name ?? null,
            to: newBlock?.name ?? null,
            key: blockKey(position),
            distance: distanceFromBody(position)
        });
    };
    const confirm = (position, from, to) => {
        const key = blockKey(position);
        if (!key || confirmedSelf.size >= SELF_EVIDENCE_CEILING) return;
        confirmedSelf.add(key);
        confirmed.set(key, { position: positionSnapshot(position), from, to });
    };
    const onDiggingCompleted = block => confirm(block?.position, null, block?.name ?? 'air');
    const onBlockPlaced = (oldBlock, newBlock) => confirm(
        newBlock?.position ?? oldBlock?.position,
        oldBlock?.name ?? null,
        newBlock?.name ?? null
    );

    bot?.on?.('blockUpdate', onBlockUpdate);
    bot?.on?.('diggingCompleted', onDiggingCompleted);
    bot?.on?.('blockPlaced', onBlockPlaced);

    let stopped = false;
    return {
        stop() {
            if (!stopped) {
                bot?.off?.('blockUpdate', onBlockUpdate);
                bot?.off?.('diggingCompleted', onDiggingCompleted);
                bot?.off?.('blockPlaced', onBlockPlaced);
            }
            stopped = true;

            const rows = observed.map((change, order) => ({
                position: { ...change.position },
                from: change.from,
                to: change.to,
                evidence: classifyBlockChange(change.position, {
                    confirmedSelf, distance: change.distance, area
                }),
                key: change.key,
                order
            }));
            // A confirmed dig or placement whose world update never arrived inside the
            // window still happened, and is the most important row of all.
            const seen = new Set(rows.filter(row => row.evidence === 'self').map(row => row.key));
            let order = rows.length;
            for (const [key, change] of confirmed) {
                if (seen.has(key)) continue;
                rows.push({
                    position: { ...change.position },
                    from: change.from,
                    to: change.to,
                    evidence: 'self',
                    key,
                    order: order++
                });
            }

            const retained = [];
            for (const tier of BLOCK_EVIDENCE_TIERS) {
                for (const row of rows) {
                    if (row.evidence !== tier) continue;
                    // Confirmed self-evidence ignores the cap by design: the record of
                    // what LORE physically did is the point of the row.
                    if (tier !== 'self' && retained.length >= cap) break;
                    retained.push(row);
                }
            }
            return retained
                .sort((a, b) => a.order - b.order)
                .map(({ position, from, to, evidence }) => ({ position, from, to, evidence }));
        }
    };
}
