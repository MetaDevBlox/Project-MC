// Choosing ground, and making it fit to build on.
//
// The old rule took the FIRST candidate that passed:
//
//     if (ground === total && clear / volume >= 0.9) return anchor;
//
// For a 5x5x3 cabin that volume is 75 cells, so a tree trunk (~3 cells) reads as 96%
// clear and passes — while `ground === total` demands all 25 floor cells already be
// solid. Backwards from how a person plays: too fussy about finding pre-flat ground,
// too lax about what is standing on it. Live consequence: cobblestone flooring poured
// around a tree, the build abandoned, the blocks wasted.
//
// A person picks decent ground and FLATTENS it. So this module does two things:
// score candidates by how much work they need, and produce the earthworks plan for
// the winner. Import-free: geometry and arithmetic, testable without a world.

// Relative cost of each unit of work. Filling is dearer than cutting because it
// SPENDS blocks the agent would otherwise build with; an obstruction (a trunk) costs
// more than a hump because it must come down before anything else can start.
export const SITE_WEIGHTS = Object.freeze({
    fill: 3,
    cut: 2,
    obstruction: 4,
    distance: 0.5,
    elevation: 0.05
});

// Past this much total earthmoving the ground is simply the wrong ground — a cliff
// face or a lake bed. Walking further is cheaper than moving a hillside.
export const SITE_WORK_LIMIT = 40;

// Lower is better. Elevation is a mild preference, not a driver: high ground drains,
// sees further, and floods less, but it never justifies real digging.
export function scoreSite({
    fill = 0, cut = 0, obstructions = 0, distance = 0, elevation = 64
} = {}) {
    return fill * SITE_WEIGHTS.fill
        + cut * SITE_WEIGHTS.cut
        + obstructions * SITE_WEIGHTS.obstruction
        + distance * SITE_WEIGHTS.distance
        - (elevation - 64) * SITE_WEIGHTS.elevation;
}

// The cheapest viable candidate, or null when none is worth the earthworks.
export function bestSiteCandidate(candidates) {
    if (!Array.isArray(candidates) || !candidates.length) return null;
    let best = null;
    for (const candidate of candidates) {
        const work = (candidate.fill ?? 0) + (candidate.cut ?? 0) + (candidate.obstructions ?? 0);
        if (work > SITE_WORK_LIMIT) continue;
        const score = scoreSite(candidate);
        if (!best || score < best.score) best = { ...candidate, score, work };
    }
    return best;
}

// The earthworks for one pad: what to clear, what to cut down, what to fill in.
//
// `columns` is a survey — one entry per footprint column, carrying the height of its
// highest solid block and any obstruction standing above the intended floor.
export function terraformPlan({ targetY = 64, columns = [] } = {}) {
    const fill = [];
    const cut = [];
    const clear = [];
    if (!Array.isArray(columns)) return { fill, cut, clear, work: 0 };

    for (const column of columns) {
        if (!column) continue;
        const { x, z, groundY, obstruction } = column;
        // A player chops a trunk from the reachable base upward. Asking pathfinder
        // to stand beside the canopy first caused goto-block/unstick failures before
        // site preparation could move even one block.
        if (obstruction && Number.isFinite(obstruction.from) && Number.isFinite(obstruction.to)) {
            for (let y = obstruction.from; y <= obstruction.to; y++) clear.push({ x, y, z });
        }
        if (!Number.isFinite(groundY)) continue;
        // Low ground: stack blocks up to the floor level.
        for (let y = groundY + 1; y <= targetY; y++) fill.push({ x, y, z });
        // High ground: take the hump off, downward.
        for (let y = groundY; y > targetY; y--) cut.push({ x, y, z });
    }
    return { fill, cut, clear, work: fill.length + cut.length + clear.length };
}
