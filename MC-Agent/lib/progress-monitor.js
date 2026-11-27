// Distance travelled is not progress.
//
// Every incident on 2026-08-01 shared one shape: an action that succeeded by its own
// measure, repeatedly, while the agent got nowhere. The clearest was explore:
//
//   (75.47,53.5) -> target (78,45) -> arrives (78.51,45.68)
//   (78.51,45.68) -> target (75,53) -> arrives (75.47,53.5)
//   ...186 consecutive explores, each "completed" and "productive"
//
// findReachableDryFrontier picks the furthest dry cell at least eight blocks away.
// On a small dry patch the only such cell is the far end — so from each end it
// selects the other, forever. The action completed. The outcome judge called it
// productive. The ledger recorded success. The habit learner was being taught that
// explore works here. Roughly 1.5km walked between two points nine blocks apart.
//
// No component was wrong. What was missing is anyone asking whether the AGENT was
// getting anywhere, as opposed to whether each action did what it said.
//
// Gross distance with near-zero NET displacement is that question, and it needs to
// know nothing about why — it catches frontier ping-pong, sector ping-pong, and
// whatever the next variant turns out to be.

export const OSCILLATION_WINDOW = 8;
// Gross must exceed net by this factor before it counts as going nowhere.
export const OSCILLATION_NET_RATIO = 4;
// Below this the body is barely moving at all: that is a stall, not oscillation,
// and it is a different fault with a different remedy.
export const OSCILLATION_MIN_GROSS = 12;

function distance(a, b) {
    return Math.hypot((a?.x ?? 0) - (b?.x ?? 0), (a?.z ?? 0) - (b?.z ?? 0));
}

export function createProgressMonitor({
    window = OSCILLATION_WINDOW,
    netRatio = OSCILLATION_NET_RATIO,
    minGross = OSCILLATION_MIN_GROSS
} = {}) {
    let action = null;
    let points = [];

    const verdict = extra => ({ oscillating: false, action, ...extra });

    return {
        record(nextAction, position) {
            if (!position || !Number.isFinite(position.x) || !Number.isFinite(position.z)) {
                return verdict({});
            }
            if (nextAction !== action) {
                action = nextAction;
                points = [];
            }
            points.push({ x: position.x, z: position.z });
            if (points.length > window + 1) points.shift();
            if (points.length <= window) return verdict({});

            let gross = 0;
            for (let i = 1; i < points.length; i++) gross += distance(points[i - 1], points[i]);
            const net = distance(points[0], points[points.length - 1]);

            const oscillating = gross >= minGross && gross > net * netRatio;
            if (!oscillating) return verdict({ gross, net });

            // The distinct cells the body has been bouncing between, so the caller
            // can exclude them rather than merely knowing it is stuck.
            const pinnedTo = [...new Map(points.map(point => [
                `${Math.round(point.x)},${Math.round(point.z)}`,
                { x: Math.round(point.x), z: Math.round(point.z) }
            ])).values()];

            return { oscillating: true, action, gross, net, pinnedTo };
        },
        reset() { action = null; points = []; }
    };
}
