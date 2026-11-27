// Where a shelter block can actually be placed from.
//
// Minecraft places a block against the FACE of an existing solid block: the new
// block lands at reference + face. Any of the six face-adjacent neighbours will do.
// The emergency cocoon used to name exactly one reference per cell and give up when
// that single neighbour was not solid — which is fine on flat grass, where the
// hard-coded choice is the ground, and useless in forest terrain, where a root
// hollow or a one-block step leaves it as air. Live cost: 56 shelter failures, 51 of
// them while carrying nine or more placeable blocks, 50 of them placing nothing at
// all, each followed by a stationary night backoff among hostiles.
//
// Import-free by design: geometry and arithmetic, testable without a world. The
// caller injects `solidAt`, so the same function serves the live bot and a fixture.

// Ordered by how reliable the placement is. Below first: standing a block on the
// ground is the placement least likely to be refused. Sides next, ceiling last.
export const NEIGHBOUR_OFFSETS = Object.freeze([
    [0, -1, 0],
    [1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1],
    [0, 1, 0]
]);

// Negating 0 yields -0, which is === 0 but not deepEqual to it. Face vectors end up
// in logs, ledger rows and assertions, so keep them plain integers.
const invert = value => (value === 0 ? 0 : -value);

function faceAdjacent(target, reference) {
    const dx = reference.x - target.x;
    const dy = reference.y - target.y;
    const dz = reference.z - target.z;
    return Math.abs(dx) + Math.abs(dy) + Math.abs(dz) === 1
        ? { x: invert(dx), y: invert(dy), z: invert(dz) }
        : null;
}

// The reference block and face vector to place `target` from, or null when the cell
// has no solid neighbour at all — which is a genuine "no support face", as opposed
// to the old report, which only ever meant "the one cell I looked at was air".
//
// `preferred` is a hint, not a instruction: it is used when it is genuinely solid
// and face-adjacent, and quietly replaced when it is not.
export function placementReference(target, options = {}) {
    return placementReferences(target, options)[0] ?? null;
}

// Every usable support face, best first. A single choice is not enough in practice:
// a reference can be solid and the placement still refused (the server rejects the
// face, the body is in the way, the block is a sapling the client thought was solid).
// Offering the alternatives is what turns one refusal into a different face rather
// than an abandoned wall.
export function placementReferences(target, { solidAt, preferred = null } = {}) {
    if (!target || typeof solidAt !== 'function') return [];

    const choices = [];
    const seen = new Set();
    const add = (reference, face) => {
        const key = `${reference.x},${reference.y},${reference.z}`;
        if (seen.has(key)) return;
        seen.add(key);
        choices.push({ reference: { x: reference.x, y: reference.y, z: reference.z }, face });
    };

    if (preferred) {
        const face = faceAdjacent(target, preferred);
        if (face && solidAt(preferred)) add(preferred, face);
    }
    for (const [dx, dy, dz] of NEIGHBOUR_OFFSETS) {
        const reference = { x: target.x + dx, y: target.y + dy, z: target.z + dz };
        if (!solidAt(reference)) continue;
        add(reference, { x: invert(dx), y: invert(dy), z: invert(dz) });
    }
    return choices;
}
