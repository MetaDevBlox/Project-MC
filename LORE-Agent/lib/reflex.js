// Reflexes: sub-second survival behaviors that never wait for the LLM.

import { nearestHostile, isHostileTime } from './telemetry.js';
import {
    eatForRecovery, invItem, EDIBLE,
    isSealedIn, isProtectedShelter, needsSurfaceRecovery
} from './actions.js';
import {
    INTENT_PRIORITY, currentStateRevision, isNightHoldActive
} from './survival-control.js';

// Pure per-tick emergency decision for the low-health recovery program.
//
// The 1HP/0-food mining livelock this replaces: mine_tunnel raises shelterState
// (+120s) while tunneling, and the old health timer early-returned whenever
// shelterState was active ("already safe inside") — parking the ONLY system that
// could force hunt_food for the entire mining session. Walls do not feed you.
// And with a mob pacing at 12-24 blocks, the old check always chose flee over
// hunt, so a starving agent circled forever instead of getting food.
//
//   'none'        healthy enough — no emergency
//   'eat'         sheltered with food in the pack: eat where it is safe
//   'shelter-eat' in the open with food: wall in, then eat
//   'flee'        a threat is genuinely close — break away first
//   'hunt'        no food held: nothing else matters, go get calories
//   'hold'        sheltered, foodless, threat right outside: breaching = death
export function emergencyPlan({ health, hasFood, sheltered, threatDist, starving, night = false }) {
    if (health >= 10) return 'none';
    // Starving + foodless: only an actually-imminent threat outranks food — a
    // distant lurker must not keep vetoing the hunt (that WAS the livelock).
    const fleeRange = starving && !hasFood ? 10 : 24;
    const threatNear = threatDist != null && threatDist < fleeRange;
    if (night) {
        if (sheltered) return hasFood ? 'eat' : 'hold';
        if (threatNear) return 'flee';
        return hasFood ? 'shelter-eat' : 'shelter';
    }
    if (sheltered) {
        if (hasFood) return 'eat';
        return threatNear ? 'hold' : 'hunt';
    }
    if (threatNear) return 'flee';
    if (hasFood) return 'shelter-eat';
    return 'hunt';
}

export function startReflexes(bot, mind) {
    let lastEmergencyAt = 0;

    // Auto-eat on the tiered policy's terms. This used to carry its own copy of the
    // "< 18" threshold, which made it a second opinion on hunger; foodPolicy is now
    // the only one, so the reflex simply offers the chance and tryEat decides.
    const eatTimer = setInterval(() => {
        if (bot.entity) eatForRecovery(bot).catch(() => {});
    }, 10000);

    // Self-preservation: below 10 health, run a coherent recovery program by
    // steering the mind's intent — not by yanking the pathfinder every second
    // (that fought the body and froze all progress).
    const healthTimer = setInterval(() => {
        if (!bot.entity) return;
        const threat = nearestHostile(bot, 24);
        // World-probe tolerance: blockAt is absent mid-respawn (and on minimal test
        // bots) — a throw here would escape the timer, and the block check is only
        // an optimisation on top of the shelterState claim anyway.
        let sealedNow = false;
        let protectedNow = false;
        let secureHomeNow = false;
        try { sealedNow = isSealedIn(bot); } catch { /* world not ready */ }
        try { protectedNow = isProtectedShelter(bot); } catch { /* world not ready */ }
        try { secureHomeNow = !!mind?.isSecureAtHome?.(); } catch { /* world not ready */ }
        const plan = emergencyPlan({
            health: bot.health,
            hasFood: !!invItem(bot, i => EDIBLE.includes(i.name)),
            sheltered: protectedNow || sealedNow || secureHomeNow,
            threatDist: threat ? bot.entity.position.distanceTo(threat.position) : null,
            starving: bot.food <= 4,
            night: isHostileTime(bot)
        });
        if (mind?.needsSpawnShelter?.()) {
            mind?.setIntent('build_shelter', {}, null, {
                force: true,
                source: 'self-preservation:spawn',
                priority: INTENT_PRIORITY.SHELTER_BREACH,
                stateRevision: currentStateRevision()
            });
            return;
        }
        if (plan === 'none' || plan === 'hold' || isNightHoldActive()) return;
        if (plan === 'eat') { eatForRecovery(bot).catch(() => {}); return; } // free: no intent change, no cooldown burned
        if (Date.now() - lastEmergencyAt < 15000) return;
        lastEmergencyAt = Date.now();
        // pvp.stop() is async: a sync catch cannot catch its rejection, and an
        // escaped rejection terminates the process on Node 26.
        try { if (bot.pvp && bot.pvp.target) bot.pvp.stop()?.catch?.(() => {}); } catch { /* ignore */ }
        if (plan === 'flee') {
            if (mind?.isReturningHome?.()) return;
            const changed = mind?.setIntent('flee', {
                threatId: threat?.id ?? null,
                threatClass: threat?.name ?? 'hostile',
                escapeObjective: 'gain_cover'
            }, null, {
                force: true,
                source: 'self-preservation:health',
                priority: INTENT_PRIORITY.IMMEDIATE_THREAT,
                stateRevision: currentStateRevision(),
                expiresAt: Date.now() + 6000,
                threatExists: !!threat,
                tacticalTelemetry: {
                    healthFell: true,
                    outnumbered: false,
                    unarmed: !invItem(bot, i => i.name.endsWith('_sword')),
                    creeperDanger: threat?.name === 'creeper'
                }
            });
            if (!changed) return;
            console.warn(`🚨 SELF-PRESERVATION: health ${bot.health.toFixed(1)} — breaking away from ${threat.name}.`);
            // The forced intent lets the body start a bounded flee. Navigation has
            // one owner, so this reflex does not replace its goal behind its back.
        } else if (plan === 'shelter-eat' || plan === 'shelter') {
            if (plan === 'shelter-eat') eatForRecovery(bot).catch(() => {});
            const changed = mind?.setIntent('build_shelter', {}, null, {
                force: true,
                source: 'self-preservation:shelter',
                priority: INTENT_PRIORITY.SHELTER_BREACH,
                stateRevision: currentStateRevision()
            });
            if (changed) console.warn(`🚨 SELF-PRESERVATION: health ${bot.health.toFixed(1)} — sheltering to eat and heal.`);
        } else {
            if (mind?.shouldFinishHomeBeforeHunt?.()) {
                const changed = mind?.finishHomeNow?.();
                if (changed) console.warn('🚨 SELF-PRESERVATION: the completed cabin is underfoot — finishing its fixtures before leaving.');
                return;
            }
            // Buried, "relocate before another food attempt" is the ceiling's problem
            // wearing the sector's clothes — and this branch fired every 15s in the
            // live run, force-preempting the in-flight climb (the only thing making
            // progress) with a sideways walk that could never start. hunt_food climbs
            // to the surface FIRST, so underground it IS the relocation; and when the
            // intent is already hunt_food, setIntent is a no-op, so nothing thrashes.
            let buried = false;
            try { buried = needsSurfaceRecovery(bot); } catch { /* world not ready */ }
            if (mind?.isHuntCoolingDown?.() && !buried) {
                const changed = mind?.recoverFromFailedHunts?.();
                if (changed) console.warn('🚨 SELF-PRESERVATION: repeated hunts failed — relocating before another food attempt.');
                return;
            }
            const changed = mind?.setIntent('hunt_food', {}, null, {
                force: true,
                source: 'self-preservation:food',
                priority: INTENT_PRIORITY.FOOD_RECOVERY,
                stateRevision: currentStateRevision()
            });
            if (changed) console.warn(`🚨 SELF-PRESERVATION: health ${bot.health.toFixed(1)} and no food — hunting is the priority.`);
        }
    }, 2000);

    // Handle so the reflex layer can actually be shut down — without it these
    // intervals outlive everything and hold the event loop open forever.
    return { stop() { clearInterval(eatTimer); clearInterval(healthTimer); } };
}
