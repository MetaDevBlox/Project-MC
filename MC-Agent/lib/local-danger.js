// What the ground says about safety, as opposed to what the clock says.
//
// Every shelter, travel and construction timing decision used to key off world
// time: build cover at tick 9000, treat anything before 12500 as "safe daylight".
// On a dark-forest seed that is simply false. The canopy holds the light level low
// enough for hostiles all day, so the agent walked into creepers and skeletons at
// noon believing it had hours of safety, and started its shelter far too late to
// finish one. Both recent deaths were creepers standing under trees.
//
// The scoring half is pure so it can be reasoned about and tested; the probe half
// reads the world through bot.blockAt and hands the numbers in.

import { nearestEntity } from './telemetry.js';

export const DANGER = Object.freeze({
    CLEAR: 'clear',
    ELEVATED: 'elevated',
    DANGEROUS: 'dangerous'
});

// A dark oak canopy sits roughly six to ten blocks over the floor, so a scan that
// stops at head height (the old columnSeesSky ended at eight) reports open sky
// inside a closed forest.
export const CANOPY_SCAN_HEIGHT = 14;
export const CANOPY_SAMPLE_RADIUS = 1;
export const HOSTILE_DENSITY_RADIUS = 16;
export const ESCAPE_SECTOR_DEPTH = 3;

// Half the sampled columns roofed is enough to hold mob-spawning darkness.
export const CLOSED_CANOPY_COVER = 0.5;

export function localDangerLevel({
    night = false,
    canopyCover = 0,
    hostilesNearby = 0,
    escapeSectors = 4,
    // Inside verified cover, a roof overhead and no open sector are what the walls
    // are FOR. Reading them as hazards made a sealed cocoon score ELEVATED forever,
    // which pulled the dusk window from 9000 back to 7500 and put the agent straight
    // back into a hold — live, it sat in one spot for seven in-game days.
    insideShelter = false
} = {}) {
    const reasons = [];
    const closedCanopy = !insideShelter && canopyCover >= CLOSED_CANOPY_COVER;
    const exposedSectors = insideShelter ? 4 : escapeSectors;
    if (closedCanopy) reasons.push('closed_canopy');
    if (hostilesNearby >= 3) reasons.push('hostile_density');
    else if (hostilesNearby >= 1) reasons.push('hostile_nearby');
    if (exposedSectors <= 1) reasons.push('no_escape_route');
    else if (exposedSectors <= 2) reasons.push('few_escape_routes');
    if (night && !insideShelter) reasons.push('hostile_hours');

    // Cornered with something already hunting is the shape of a creeper death: the
    // blast radius covers every cell the body can still reach.
    const cornered = hostilesNearby >= 1 && exposedSectors <= 1;
    const dangerous = hostilesNearby >= 3 || cornered
        || (night && closedCanopy) || (night && exposedSectors === 0);
    const elevated = closedCanopy || hostilesNearby >= 1 || exposedSectors <= 2
        || (night && !insideShelter);

    return {
        level: dangerous ? DANGER.DANGEROUS : elevated ? DANGER.ELEVATED : DANGER.CLEAR,
        reasons,
        canopyCover,
        hostilesNearby,
        escapeSectors,
        night
    };
}

// When to stop what it is doing and secure cover. Hostiles emerge at 12500; under
// a canopy, or with something already circling, cover takes longer to make and the
// walk back is worse, so the window opens earlier.
export const DUSK_WINDOW = Object.freeze({
    [DANGER.CLEAR]: 9000,
    [DANGER.ELEVATED]: 7500,
    [DANGER.DANGEROUS]: 5500
});

export function duskWindowStart(danger = {}) {
    return DUSK_WINDOW[danger.level] ?? DUSK_WINDOW[DANGER.CLEAR];
}

// How far the agent may put itself from cover with the day it has left. Late-day
// displacement is what strands it: an expedition begun at 11000 ends in the dark
// wherever it happens to finish.
export function maxSafeDisplacement({ timeOfDay = 0, danger = {} } = {}) {
    const remaining = Math.max(0, duskWindowStart(danger) - timeOfDay);
    if (remaining === 0) return 0;
    const reach = Math.round(remaining / 12);       // ~ blocks coverable before dusk
    return danger.level === DANGER.DANGEROUS ? Math.min(32, reach) : Math.min(160, reach);
}

// The clock AND the ground must agree before a window counts as safe.
export function safeDaylightNow({ night = false, danger = {} } = {}) {
    return !night && danger.level !== DANGER.DANGEROUS;
}

function solidOverhead(block) {
    return !!block && block.boundingBox === 'block';
}

// Fraction of the sampled columns with something solid between the body and the sky.
export function canopyCoverAt(bot, feet, {
    radius = CANOPY_SAMPLE_RADIUS, height = CANOPY_SCAN_HEIGHT
} = {}) {
    let columns = 0;
    let roofed = 0;
    for (let dx = -radius; dx <= radius; dx++) {
        for (let dz = -radius; dz <= radius; dz++) {
            columns++;
            for (let dy = 2; dy <= height; dy++) {
                if (solidOverhead(bot.blockAt(feet.offset(dx, dy, dz)))) {
                    roofed++;
                    break;
                }
            }
        }
    }
    return columns ? roofed / columns : 0;
}

// Compass sectors the body could actually retreat along. A direction counts only
// when the whole run is walkable — a blocked retreat is not an escape route.
export function escapeSectorsAt(bot, feet, { depth = ESCAPE_SECTOR_DEPTH } = {}) {
    const directions = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]];
    let open = 0;
    for (const [dx, dz] of directions) {
        let clear = true;
        for (let step = 1; step <= depth && clear; step++) {
            const body = bot.blockAt(feet.offset(dx * step, 0, dz * step));
            const head = bot.blockAt(feet.offset(dx * step, 1, dz * step));
            if (solidOverhead(body) || solidOverhead(head)) clear = false;
        }
        if (clear) open++;
    }
    return open;
}

export function assessLocalDanger(bot, {
    night = false, hostileRadius = HOSTILE_DENSITY_RADIUS, insideShelter = false
} = {}) {
    const feet = bot?.entity?.position?.floored?.();
    if (!feet || typeof bot.blockAt !== 'function') {
        return localDangerLevel({ night, insideShelter });
    }
    let hostilesNearby = 0;
    try {
        hostilesNearby = Object.values(bot.entities ?? {}).filter(entity => {
            if (!entity?.position || !entity.name) return false;
            if (entity.type !== 'hostile' && entity.type !== 'mob') return false;
            const distance = bot.entity.position.distanceTo?.(entity.position);
            return Number.isFinite(distance) && distance <= hostileRadius;
        }).length;
    } catch {
        hostilesNearby = nearestEntity(bot, entity =>
            entity?.type === 'hostile', hostileRadius) ? 1 : 0;
    }

    return localDangerLevel({
        night,
        insideShelter,
        canopyCover: canopyCoverAt(bot, feet),
        hostilesNearby,
        escapeSectors: escapeSectorsAt(bot, feet)
    });
}
