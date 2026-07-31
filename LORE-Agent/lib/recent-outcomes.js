// A short rolling memory of what was just attempted and what came of it.
//
// The planner previously handed the mind a single line — `Last Action Result:` — so
// on the tenth consecutive smelt_iron the model had no way to know it had already
// tried and failed the same thing nine times. That is not stubbornness; it is
// structurally guaranteed amnesia. An agent cannot break out of a loop it cannot
// perceive, and one line of history makes the loop invisible by construction.
//
// Also the source of truth for repeated-failure streaks, which the survival spine
// uses to stop re-issuing a directive that keeps failing in this spot.

export const OUTCOME_WINDOW = 6;
const NOTE_LIMIT = 90;

export function createOutcomeLog({ capacity = OUTCOME_WINDOW } = {}) {
    let log = []; // newest first

    return {
        record({ action, note = '', productive = false } = {}) {
            if (!action) return;
            log.unshift({ action, note: String(note).slice(0, NOTE_LIMIT), productive });
            if (log.length > capacity) log = log.slice(0, capacity);
        },

        entries() { return log.map(entry => ({ ...entry })); },

        // How many times in a row this action has been attempted without success,
        // ignoring other actions in between. A single success clears it.
        consecutiveFailures(action) {
            let streak = 0;
            for (const entry of log) {
                if (entry.action !== action) continue;
                if (entry.productive) break;
                streak++;
            }
            return streak;
        },

        // Every current streak at once, for callers that are pure functions and so
        // must receive the whole history as one input (the survival spine).
        streaks() {
            const snapshot = {};
            for (const action of new Set(log.map(entry => entry.action))) {
                const streak = this.consecutiveFailures(action);
                if (streak > 0) snapshot[action] = streak;
            }
            return snapshot;
        },

        format() {
            if (!log.length) return '';
            const lines = ['--- MY LAST FEW ATTEMPTS (newest first) ---'];
            for (const entry of log) {
                lines.push(`${entry.action} — ${entry.productive ? 'WORKED' : 'no progress'}${entry.note ? `: ${entry.note}` : ''}`);
            }
            // Name the loop explicitly. Leaving the model to notice the repetition
            // itself is exactly the inference a 3B does not reliably make.
            const repeated = log[0] && this.consecutiveFailures(log[0].action);
            if (repeated >= 2) {
                lines.push(`You have now tried ${log[0].action} ${repeated} times in a row without progress. Doing it again will not work — the blocker above has to change first.`);
            }
            return lines.join('\n');
        }
    };
}
