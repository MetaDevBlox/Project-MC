// Tool wear, and the warning that has to arrive before the tool snaps.
//
// A wooden pickaxe is 59 uses. The live agent mined for hours, broke its only pickaxe
// somewhere around Y=37, and was then in an unrecoverable position: it could not mine
// (no tool), could not craft a replacement (that needs wood, and wood is on the
// surface), and could not reach the surface. It sat there with 375 cobblestone.
//
// The trap was set long before it sprang, and nothing in the agent could see it
// coming — durability was tracked nowhere. This module makes wear legible while there
// is still time to act on it, which is the only point at which the information is
// worth anything.
//
// Pure: takes plain item-shaped objects, returns plain data.

// Fractions of remaining durability. Wooden pickaxe (59): worn at ~15 uses left,
// critical at ~6. Those are enough for a deliberate climb to the surface, which is
// the whole purpose of the warning.
export const TOOL_WORN_FRACTION = 0.25;
export const TOOL_CRITICAL_FRACTION = 0.10;

export function toolCondition(item) {
    const max = item?.maxDurability;
    if (!max || !Number.isFinite(max)) return null;   // not a tool that wears out
    const used = Number.isFinite(item.durabilityUsed) ? item.durabilityUsed : 0;
    const remaining = Math.max(0, max - used);
    const fraction = remaining / max;
    return {
        name: item.name,
        remaining,
        max,
        fraction,
        // critical is the more urgent band of the same axis, never a separate state.
        worn: fraction <= TOOL_WORN_FRACTION,
        critical: fraction <= TOOL_CRITICAL_FRACTION
    };
}

// The condition that should drive a decision, given every tool of one kind carried.
//
// `onlyIfLast` is what makes this about the TRAP rather than about wear: snapping a
// pickaxe with a healthy spare in the bag is an inconvenience. Snapping the last one
// underground is the thing that stranded the agent. With the flag set, a healthy
// spare means there is no emergency to report.
export function worstToolCondition(items, matches, { onlyIfLast = false } = {}) {
    const conditions = (items ?? [])
        .filter(item => item?.name && matches(item.name))
        .map(toolCondition)
        .filter(Boolean);
    if (!conditions.length) return null;
    if (onlyIfLast) {
        // The best tool is the one that will still be there after the others break.
        const best = conditions.reduce((a, b) => (b.fraction > a.fraction ? b : a));
        return best.worn ? best : null;
    }
    return conditions.reduce((a, b) => (b.fraction < a.fraction ? b : a));
}

// A prompt line, or nothing at all. Silence for a healthy tool keeps the prompt from
// carrying noise the model has to filter — the line appears exactly when it changes
// what the right decision is.
export function formatToolCondition(condition) {
    if (!condition?.worn) return '';
    if (condition.critical) {
        return `TOOL NEARLY SPENT: your ${condition.name} has about ${condition.remaining} uses left. `
            + 'If it breaks underground you cannot mine, cannot craft a replacement (that needs wood, '
            + 'which is on the SURFACE), and may be stranded down here. Head up and restock wood NOW.';
    }
    return `TOOL WEARING OUT: your ${condition.name} has about ${condition.remaining} uses left. `
        + 'Plan a trip to the surface for wood to replace it before it breaks.';
}
