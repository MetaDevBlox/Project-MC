// Stagnation detection: consecutive Telemetry Matrix snapshots that barely differ
// mean the agent is stuck in a state loop. When both spatial AND inventory similarity
// cross the threshold across two game days, the mind flushes stale conversational
// context, keeping only raw coordinates and inventory counts.

export const FLUSH_THRESHOLD = 0.85;
export const SPATIAL_SCALE = 64; // blocks of displacement that maps to 0% similarity

export function spatialSimilarity(a, b) {
    const dx = a[0] - b[0], dy = a[1] - b[1], dz = a[2] - b[2];
    const dist = Math.sqrt(dx * dx + dy * dy + dz * dz);
    return Math.max(0, 1 - dist / SPATIAL_SCALE);
}

// Weighted Jaccard: sum(min) / sum(max) over the union of item names.
export function inventorySimilarity(a, b) {
    const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
    if (keys.size === 0) return 1;
    let inter = 0, uni = 0;
    for (const k of keys) {
        const va = a[k] || 0, vb = b[k] || 0;
        inter += Math.min(va, vb);
        uni += Math.max(va, vb);
    }
    return uni === 0 ? 1 : inter / uni;
}

export function shouldFlush(prev, curr) {
    if (!prev || !curr) return false;
    return spatialSimilarity(prev.last_known_gps, curr.last_known_gps) >= FLUSH_THRESHOLD
        && inventorySimilarity(prev.actual_inventory, curr.actual_inventory) >= FLUSH_THRESHOLD;
}

// The post-flush system prompt: no accumulated memory text — only the raw physical
// state the wrapper trusts, so a stuck agent restarts reasoning from ground truth.
export function minimalSystemPrompt(matrix) {
    const [x, y, z] = matrix.last_known_gps;
    const inv = Object.entries(matrix.actual_inventory).map(([n, c]) => `${c} ${n}`).join(', ') || 'nothing';
    return `You are LORE. Context was flushed after a stagnation loop — reason only from ground truth now.\n`
        + `Position: X:${x} Y:${y} Z:${z}. Inventory: ${inv}.\n`
        + `Pick a genuinely different action to break the loop.`;
}
