function plainVector(vector) {
    if (!vector) return undefined;
    return {
        x: Number(vector.x) || 0,
        y: Number(vector.y) || 0,
        z: Number(vector.z) || 0
    };
}

/**
 * Convert a Mineflayer entity into the richer, renderer-facing shape used by
 * agent-cam. In particular, dropped-item metadata is not included by stock
 * prismarine-viewer, which is why it normally renders every drop as magenta.
 */
export function serializeViewerEntity(entity) {
    const packet = {
        id: entity.id,
        name: entity.name,
        type: entity.type,
        pos: plainVector(entity.position),
        velocity: plainVector(entity.velocity),
        width: entity.width,
        height: entity.height,
        username: entity.username,
        yaw: entity.yaw,
        pitch: entity.pitch,
        onGround: entity.onGround === true
    };

    if (typeof entity.getDroppedItem === 'function') {
        try {
            const dropped = entity.getDroppedItem();
            if (dropped) {
                packet.item = {
                    name: dropped.name,
                    displayName: dropped.displayName || dropped.name,
                    count: dropped.count || 1
                };
            }
        } catch {
            // Item metadata often arrives a packet after the entity spawns.
            // entityUpdate will call this again once that metadata is present.
        }
    }

    return packet;
}

/** Attach world/chunk and enriched entity events without prismarine-viewer's
 * lossy entity adapter. The listener map remains compatible with
 * WorldView.removeListenersFromBot(). */
export function attachAgentCamWorldView(bot, worldView, socket) {
    const emitEntity = (entity) => {
        if (entity && entity !== bot.entity) {
            socket.emit('entity', serializeViewerEntity(entity));
        }
    };

    const listeners = {
        entitySpawn: emitEntity,
        entityMoved: emitEntity,
        entityUpdate: emitEntity,
        entityGone(entity) {
            socket.emit('entity', { id: entity.id, delete: true });
        },
        chunkColumnLoad(pos) {
            worldView.loadChunk(pos);
        },
        blockUpdate(oldBlock, newBlock) {
            const stateId = newBlock.stateId
                ? newBlock.stateId
                : ((newBlock.type << 4) | newBlock.metadata);
            socket.emit('blockUpdate', { pos: oldBlock.position, stateId });
        }
    };

    worldView.listeners[bot.username] = listeners;
    for (const [event, listener] of Object.entries(listeners)) {
        bot.on(event, listener);
    }

    for (const entity of Object.values(bot.entities)) emitEntity(entity);
}
