// Spatial memory for resources the agent has actually observed.
//
// Perception was purely instantaneous: every tick re-derived the world from a fresh
// raycast, so the moment a tree left line of sight it stopped existing. A person who
// walks into a hut still knows there are trees outside; LORE did not. In the live
// 10-minute run this turned "I cannot currently see a trunk" into "there is no wood
// within 48 blocks", which the prompt then reported to the mind as ground truth.
//
// This is deliberately a memory of SIGHTINGS, not a claim about the present. Every
// recalled entry carries how stale it is, entries expire, and going somewhere and
// finding nothing deletes the record — evidence beats recollection.

export const RESOURCE_TTL_MS = 10 * 60 * 1000;  // a sighting older than this is not worth acting on
export const RESOURCE_RECALL_RADIUS = 256;
export const RESOURCE_CAP_PER_KIND = 64;

const key = pos => `${Math.floor(pos.x)},${Math.floor(pos.y)},${Math.floor(pos.z)}`;

export function createResourceMemory({
    now = () => Date.now(),
    ttlMs = RESOURCE_TTL_MS,
    capPerKind = RESOURCE_CAP_PER_KIND
} = {}) {
    const kinds = new Map(); // kind -> Map<key, { position, at }>

    function bucket(kind) {
        let found = kinds.get(kind);
        if (!found) {
            found = new Map();
            kinds.set(kind, found);
        }
        return found;
    }

    return {
        remember(kind, positions = []) {
            const store = bucket(kind);
            const at = now();
            for (const position of positions) {
                if (!position) continue;
                const id = key(position);
                // Delete before set so re-seeing moves the entry to the end of the
                // Map's insertion order — that ordering is what the cap prunes by.
                store.delete(id);
                store.set(id, {
                    position: {
                        x: Math.floor(position.x), y: Math.floor(position.y), z: Math.floor(position.z)
                    },
                    at
                });
            }
            // Bounded: keep the freshest sightings, drop the stalest.
            while (store.size > capPerKind) store.delete(store.keys().next().value);
        },

        recall(kind, origin, { radius = RESOURCE_RECALL_RADIUS, maxAgeMs = ttlMs } = {}) {
            const store = kinds.get(kind);
            if (!store || !origin) return [];
            const at = now();
            const results = [];
            for (const [id, entry] of store) {
                const ageMs = at - entry.at;
                if (ageMs > maxAgeMs) { store.delete(id); continue; }
                const distance = Math.hypot(
                    entry.position.x - origin.x,
                    entry.position.y - origin.y,
                    entry.position.z - origin.z
                );
                if (distance > radius) continue;
                results.push({ position: { ...entry.position }, ageMs, distance });
            }
            return results.sort((a, b) => a.distance - b.distance);
        },

        // Went there, found nothing. Direct evidence outranks the earlier sighting.
        forget(kind, position) {
            kinds.get(kind)?.delete(key(position));
        },

        size(kind) { return kinds.get(kind)?.size ?? 0; }
    };
}
