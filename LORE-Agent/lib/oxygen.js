// Mineflayer 4.37.1's modern entity-metadata handler copies `air_supply` from
// every living entity into bot.oxygenLevel. A drowning zombie, fish, or squid can
// therefore make a dry LORE believe it cannot breathe. Keep a self-only reading
// keyed to LORE's entity id and make that the safety-critical source of truth.

const oxygenState = new WeakMap();
const FULL_AIR = 20;

function playerAirKey(bot) {
    const keys = bot.registry?.entitiesByName?.player?.metadataKeys;
    const index = Array.isArray(keys) ? keys.indexOf('air_supply') : -1;
    return index >= 0 ? index : 1;
}

export function oxygenFromMetadata(packet, airKey = 1) {
    const entry = packet?.metadata?.find?.(meta => meta?.key === airKey);
    if (!entry || typeof entry.value !== 'number' || !Number.isFinite(entry.value)) return null;
    return Math.round(entry.value / 15);
}

export function getSelfOxygen(bot) {
    return oxygenState.get(bot)?.oxygen ?? FULL_AIR;
}

// Mineflayer plugin: load through bot.loadPlugin so its metadata listener is
// registered after Mineflayer's internal entity plugin. A microtask repair also
// makes this safe if plugin registration order changes in a later dependency.
export function installSelfOxygenGuard(bot) {
    if (oxygenState.get(bot)?.installed) return;
    const state = { installed: true, oxygen: FULL_AIR, entityId: null };
    oxygenState.set(bot, state);

    const repairPublicReading = () => {
        bot.oxygenLevel = state.oxygen;
        queueMicrotask(() => { bot.oxygenLevel = state.oxygen; });
    };
    const reset = () => {
        state.oxygen = FULL_AIR;
        state.entityId = bot.entity?.id ?? null;
        repairPublicReading();
    };

    bot._client.on('entity_metadata', packet => {
        const selfId = bot.entity?.id;
        if (selfId == null) return;
        if (state.entityId !== selfId) {
            state.entityId = selfId;
            state.oxygen = FULL_AIR;
        }
        if (packet.entityId === selfId) {
            const reading = oxygenFromMetadata(packet, playerAirKey(bot));
            if (reading !== null) state.oxygen = reading;
        }
        // Foreign metadata may already have contaminated Mineflayer's public
        // property earlier in this same event dispatch. Put LORE's value back.
        repairPublicReading();
    });

    bot.on('spawn', reset);
    bot.on('respawn', reset);
    bot.on('death', reset);
    reset();
}
