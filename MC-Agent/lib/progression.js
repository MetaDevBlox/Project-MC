// Memory of the step a multi-stage goal is currently stuck on.
//
// THE DISEASE THIS TREATS. The planner re-derives its whole dependency chain every
// body tick and keeps no record of where it was. So a chain like
//
//     needs wood -> needs stone -> needs torch -> ...50 lines later... install door
//
// answers the same question ~30 times a minute, and any guard whose sub-action cannot
// succeed RETURNS every single time. Everything below it then never executes once. In
// this project that produced, among others: a finished cabin that was never entered
// for hours because a torch check sat above the door install and could not be
// satisfied; a quarry loop; and a shelter that re-sealed the door it had just opened.
//
// From the outside every one of them looks identical — a body pacing in a small area.
// None of them announced anything, because re-deriving the same answer is not an
// error; it is the design working as written.
//
// The remedy is not to make the chain smarter. It is to remember that the SAME
// dependency has been demanded over and over and to stop letting it hold the rest of
// the plan hostage: say so loudly, then proceed without it. A dependency nothing can
// satisfy is information, not a reason to stand still.

// Roughly a minute of body ticks: long enough that ordinary slow work (walking to a
// seam, waiting on a furnace) is never mistaken for a stall.
export const DEPENDENCY_ATTEMPT_LIMIT = 25;

export function createProgressionMemory({ limit = DEPENDENCY_ATTEMPT_LIMIT } = {}) {
    let step = null;

    return {
        // Record that `goal` owes `dependency` right now. Returns the dependency to
        // pursue, or null once it has been demanded past the limit without the goal
        // moving on — the caller should then proceed without it rather than return.
        demand(goal, dependency, now = Date.now()) {
            if (!dependency) { step = null; return null; }
            if (!step || step.goal !== goal || step.dependency !== dependency) {
                step = { goal, dependency, since: now, attempts: 0 };
            }
            step.attempts += 1;
            return step.attempts > limit ? null : dependency;
        },

        // The goal advanced, or now owes something else entirely.
        satisfied(goal, dependency) {
            if (step && step.goal === goal && step.dependency === dependency) step = null;
        },

        current() {
            return step ? { ...step } : null;
        },

        // True once the same dependency has outstayed the limit.
        stalled() {
            return !!step && step.attempts > limit;
        },

        // How long this step has been owed, for an honest log line.
        heldMs(now = Date.now()) {
            return step ? Math.max(0, now - step.since) : 0;
        },

        reset() { step = null; }
    };
}
