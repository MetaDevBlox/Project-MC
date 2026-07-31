// The Controller's sensory layer: continuous world-state polling and death-cause capture.

export function initTelemetry(bot) {
    const state = {
        position: null,
        health: 20,
        food: 20,
        inventory: [],
        nearbyEntities: [],
        lastDeathMessage: null,
        lastDeathMessageAt: null
    };

    // physicsTick (not the removed pre-4.x 'physicTick') fires every game tick
    bot.on('physicsTick', () => {
        if (!bot.entity) return;
        state.position = bot.entity.position.clone();
        state.health = bot.health;
        state.food = bot.food;
        state.inventory = bot.inventory.items().map(i => `${i.count}x ${i.name}`);
        state.nearbyEntities = Object.values(bot.entities)
            .filter(e => (e.type === 'hostile' || e.type === 'mob') && e.position
                && bot.entity.position.distanceTo(e.position) < 16)
            .map(e => `${e.name} at ${Math.round(bot.entity.position.distanceTo(e.position))} blocks`);
    });

    // Server death broadcasts ("LORE was slain by Zombie") arrive as system
    // messages starting with our username — the authoritative cause of death.
    bot.on('messagestr', (message, messagePosition) => {
        if (messagePosition === 'system' && isDeathBroadcast(message, bot.username)) {
            state.lastDeathMessage = message;
            state.lastDeathMessageAt = Date.now();
        }
    });

    return state;
}

// "Starts with the username" also matched advancement and join/leave broadcasts —
// the next death reflection then solemnly analysed "LORE has made the advancement
// [Stone Age]" as a cause of death, and that fiction becomes permanent doctrine.
const NON_DEATH_BROADCAST = /( has made the advancement | has completed the challenge | has reached the goal |joined the game$|left the game$)/;

export function isDeathBroadcast(message, username) {
    return message.startsWith(username) && !NON_DEATH_BROADCAST.test(message);
}

export function nearestEntity(bot, pred, range) {
    if (!bot.entity) return null;
    let best = null;
    let bestDist = range;
    for (const e of Object.values(bot.entities ?? {})) {
        if (e.position && pred(e)) {
            const d = bot.entity.position.distanceTo(e.position);
            if (d < bestDist) { bestDist = d; best = e; }
        }
    }
    return best;
}

// Hostiles are type 'hostile' in modern minecraft-data (zombies, creepers, skeletons);
// 'mob' is kept for older mappings.
export function nearestHostile(bot, range) {
    return nearestEntity(bot, e => e.type === 'hostile' || e.type === 'mob', range);
}

// Deliberately ±500 wider than the 13000-23000 hostile-spawn window the prompts
// cite: the margin covers dusk/dawn, when yesterday's mobs are still lethal.
export function isNight(bot) {
    const t = bot.time?.timeOfDay ?? 0;
    return t > 12500 && t < 23500;
}

// Survival work needs a slightly wider window than Minecraft's sleep window.
// Hostiles do not disappear the instant dawn begins: the day-14 trial treated
// tick 23717 as safe and walked into a zombie that was still present. Preserve
// the normal night margin and add a short post-sunrise clearance period, except
// on a brand-new world's first morning (there was no preceding night to clear).
export function isHostileTime(bot) {
    const t = bot.time?.timeOfDay ?? 0;
    const age = bot.time?.age;
    const survivedANight = !Number.isFinite(age) || age >= 24000;
    return t > 12500 || (survivedANight && t < 1000);
}
