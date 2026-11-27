// Light, and why it matters.
//
// LORE had no representation of this at all: it could not craft a torch, place one,
// or know why it would want to. Every tunnel it dug was dark, and darkness is the
// single condition hostile mobs need — so its own mine was a spawner it built by
// hand, and it kept meeting the mobs it had made room for.
//
// Minecraft Java 1.20.1 facts:
//   hostile mobs require BLOCK light 0 to spawn (this changed in 1.18 — the old
//     "light 7" rule is from an earlier game and would waste coal lighting cells
//     that were never spawnable)
//   a torch emits light level 14, falling by 1 per block of distance
//   therefore a torch suppresses spawning out to 13 blocks, and torches placed 12
//     apart leave no dark cell between them
//
// Knowing this is basic survival. Whether to spend coal on it — and where — is
// LORE's own call; nothing here places anything.

export const TORCH_LIGHT_LEVEL = 14;
// Spawning needs block light AT OR BELOW this. Zero, in this version.
export const HOSTILE_SPAWN_MAX_LIGHT = 0;
// The furthest a torch still contributes any light at all.
export const TORCH_REACH = TORCH_LIGHT_LEVEL - 1;
// Spacing that guarantees no spawnable cell between two torches on a straight run.
export const TORCH_SAFE_SPACING = 12;

export const TORCH_RECIPE = Object.freeze({
    fuel: Object.freeze(['coal', 'charcoal']),
    stick: 1,
    yield: 4
});

export function lightFromTorchAt(distance) {
    const away = Math.max(0, Math.floor(Number(distance) || 0));
    return Math.max(0, TORCH_LIGHT_LEVEL - away);
}

// A cell is safe from spawning while ANY light reaches it.
export function torchSuppressesSpawnAt(distance) {
    return lightFromTorchAt(distance) > HOSTILE_SPAWN_MAX_LIGHT;
}

// What lighting a run of tunnel will cost, so the agent can weigh it against the
// coal it holds rather than starting and running out halfway.
export function torchesNeededForRun(length, spacing = TORCH_SAFE_SPACING) {
    const run = Math.max(0, Math.floor(Number(length) || 0));
    return run === 0 ? 0 : Math.ceil(run / Math.max(1, spacing));
}

function distanceBetween(a, b) {
    return Math.hypot((a.x ?? 0) - (b.x ?? 0), (a.y ?? 0) - (b.y ?? 0), (a.z ?? 0) - (b.z ?? 0));
}

// Which candidate cells are still dark enough to be worth a torch. Cells already
// within reach of one are left alone — coal is not free, and a second torch beside
// the first buys nothing.
export function cellsNeedingTorch(candidates = [], existingTorches = [], {
    reach = TORCH_REACH
} = {}) {
    const placed = [...existingTorches];
    const needed = [];
    for (const cell of candidates) {
        if (placed.some(torch => distanceBetween(cell, torch) <= reach)) continue;
        needed.push(cell);
        // Count it as placed so the plan spaces itself out instead of clustering.
        placed.push(cell);
    }
    return needed;
}
