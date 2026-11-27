// Project LORE — orchestrator.
// Wires the Controller (mineflayer body), the Experience Vault (episodic memory),
// and the Skill Registry (procedural memory) into one autonomous agent.

// FIRST: mirrors every console line into logs/agent.log so a run can be read back
// after the fact instead of being copied out of a terminal by hand.
import './lib/console-log.js';

import mineflayer from 'mineflayer';
import pathfinderPkg from 'mineflayer-pathfinder';
const { pathfinder, Movements } = pathfinderPkg;
import pvpPkg from 'mineflayer-pvp';
const pvpPlugin = pvpPkg.plugin;

import { installSafetyNet } from './lib/safety-net.js';
import * as memory from './lib/memory.js';
import * as skills from './lib/skills.js';
import { initTelemetry } from './lib/telemetry.js';
import { initHabits } from './lib/habits.js';
import { startReflexes } from './lib/reflex.js';
import { startBrainstem } from './lib/brainstem.js';
import { startPlanner } from './lib/planner.js';
import { initChat } from './lib/chat.js';
import { startDashboard } from './lib/dashboard.js';
import { startAgentCam } from './lib/agentcam.js';
import { initStats, recordDeath, noteLastDeath, installBlockMinedCounter } from './lib/stats.js';
import { initLedger, recordDeath as ledgerRecordDeath } from './lib/ledger.js';
import { equipArmor } from './lib/actions.js';
import { startDrives } from './lib/drives.js';
import { initLab } from './lib/lab.js';
import { initProjects } from './lib/projects.js';
import { initPlaces, startPlacesScanner } from './lib/places.js';
import { initTrail, recordCrumb, clearTrail } from './lib/trail.js';
import { initFlightRecorder } from './lib/flight-recorder.js';
import { initPeople, startPeopleWatcher, parseKiller, noteKilledBy, recordGift, recordEvent } from './lib/people.js';
import { initPlayerMemory, rebuildHeader } from './lib/player-memory.js';
import { createGiftTagger } from './lib/social-signals.js';
import { initArchitecture } from './lib/architecture.js';
import { buildMatrix, appendMatrix, readLatestMatrix, journalSeq } from './lib/telemetry-matrix.js';
import { status, pushMonologue } from './lib/status.js';
import { installSelfOxygenGuard } from './lib/oxygen.js';
import { installNavigationExecutive } from './lib/navigation.js';
import { initInfrastructure, startInfrastructureScanner } from './lib/infrastructure.js';
import { initSurvivalMilestones } from './lib/survival-milestones.js';
import {
    initSurvivalControl, advanceStateRevision, endSurfaceRecovery
} from './lib/survival-control.js';
import path from 'node:path';
import { DATA_DIR } from './lib/runtime-paths.js';
import fs from 'node:fs/promises';

// First statement in the body: an overnight run must survive a stray rejection
// from any un-awaited promise rather than exiting silently at 3am.
installSafetyNet();

await memory.initMemory();
await skills.initSkills();
await initHabits();
await initLedger();
await initLab();
await initPlaces();
await initTrail(); // the way out of wherever it currently is, restored before it moves
await initProjects(); // after initPlaces: project proofs may reference known places
await initFlightRecorder(); // training-data engine: every LLM decision + outcome
await initPeople(); // relationships with real humans persist across restarts
await initPlayerMemory(); // ...and so does every word they said
await initArchitecture(); // blueprints + the build site (a half-built house survives restarts)
await initInfrastructure(); // placed workstations survive distance, respawn, and restart
await initSurvivalMilestones(); // physical early-survival acceptance evidence
await initSurvivalControl(); // short-lived shelter/food failures and hold state survive restarts

// Server endpoint for the fresh world run — supplied at launch, not hardcoded, so a
// new server instance needs only new env vars. Defaults keep the local dev flow working.
const bot = mineflayer.createBot({
    host: process.env.LORE_HOST || '127.0.0.1',
    port: Number(process.env.LORE_PORT) || 55555,
    username: process.env.LORE_NAME || 'LORE',
    // Pinned: skips the auto-detect ping (a second socket that printed a second
    // raw ECONNRESET during server boot) and shaves the connect handshake.
    // 1.20.1: the one version the WHOLE stack supports natively — 1.20.4 fell in
    // prismarine-viewer's support gap (…1.20.1, 1.21.1…) and the palette mismatch
    // rendered the world as psychedelic glass.
    version: process.env.LORE_VERSION || '1.20.1',
    // Our 'error' handler below is the single voice for connection errors —
    // mineflayer's default logErrors dumps the raw error object alongside it,
    // which made a routine boot-race reset look like a crash.
    logErrors: false
});

bot.loadPlugin(installSelfOxygenGuard);
bot.loadPlugin(pathfinder);
bot.loadPlugin(pvpPlugin);
installNavigationExecutive(bot);

// Twelve subsystems legitimately hook 'spawn' (armor, movements, cam, dashboard,
// matrix bootstrap, watchdog, stats, drives, planner, scanner, people watcher...).
// The count is static per process — raise Node's warning threshold rather than
// letting a benign MaxListenersExceededWarning look like a leak at 3am.
bot.setMaxListeners(24);

// --- CONTROLLER: telemetry + movement ---

const state = initTelemetry(bot);
await initStats(bot);
// Exact operator-facing metric: unlike the broad world block-update observer,
// this event means LORE itself completed the dig. Installed through stats.js
// because Mineflayer strips the listener on death and it has to be re-armed.
installBlockMinedCounter(bot);
let revisionHealth = 20;
let revisionFood = 20;
bot.on('health', () => {
    if (bot.health !== revisionHealth) {
        advanceStateRevision(bot.health < revisionHealth ? 'damage_taken' : 'health_gained');
    }
    if (bot.food > revisionFood) advanceStateRevision('food_consumed');
    revisionHealth = bot.health;
    revisionFood = bot.food;
});

bot.once('spawn', () => {
    try {
        startAgentCam(bot, { port: 3007 });
    } catch (err) {
        console.error('Viewer failed to start:', err);
    }
    startDashboard(bot, 3008);
});

// Movements builds block-id sets from the full registry, so rebuilding it on every
// respawn is pure waste — the registry cannot change within a session. Build once,
// reuse on each spawn.
let movements = null;
bot.on('spawn', () => {
    if (!movements) {
        movements = new Movements(bot);
        // Generic GoalY otherwise climbs by jumping and placing a scaffold block
        // directly underneath itself every step. Prefer walkable/diggable routes;
        // the surface action can carve a staircase without wasting cabin material.
        movements.allow1by1towers = false;
        movements.allowParkour = false;
        // Normal travel strongly prefers land. Deliberate swimming actions can
        // temporarily lower this through the navigation executive.
        movements.liquidCost = 80;
        // A navigation goal is not permission to excavate. All intentional block
        // breaking lives in tool-aware action primitives; pathfinding only walks.
        movements.canDig = false;
        // Mature sweet-berry bushes are food, but they are also damaging path cells.
        // Foraging approaches to radius two and activates them from beside the bush;
        // all other travel must route around the thorns.
        const sweetBerryId = bot.registry.blocksByName?.sweet_berry_bush?.id;
        if (sweetBerryId != null) movements.blocksToAvoid.add(sweetBerryId);
    }
    bot.pathfinder.setMovements(movements);
});
bot.on('spawn', () => { equipArmor(bot).catch(() => {}); });
// The Atlas: passive place discovery (one cheap world probe per tick, throw-proof).
bot.once('spawn', () => startPlacesScanner(bot));
// The escape trail: one cheap position sample per second, throw-proof. Every crumb is
// somewhere the body actually stood, which is what makes the route back walkable.
bot.once('spawn', () => {
    const sampler = setInterval(() => {
        try { recordCrumb(bot); } catch { /* world mid-load — skip this tick */ }
    }, 1000);
    sampler.unref?.();
});
bot.once('spawn', () => startInfrastructureScanner(bot));
// The people layer: sightings of real players build shared-time history.
bot.once('spawn', () => startPeopleWatcher(bot));

// Gifts are DETECTED, never claimed. An item that appears beside a player and ends
// up in LORE's inventory is a gift from them; a player saying "take this" is
// corroboration, not evidence. Both listeners are throw-proof: they fire for every
// entity the protocol mentions, and an escaped error here would kill the process.
bot.once('spawn', () => {
    const tagger = createGiftTagger();
    const day = () => Math.floor((bot.time?.age ?? 0) / 24000);

    bot.on('entitySpawn', entity => {
        try {
            if (entity?.name !== 'item') return;
            const players = Object.values(bot.entities).filter(e => e?.type === 'player'
                && e.username && e.username !== bot.username && e.position);
            tagger.noteItemSpawn(entity, players);
        } catch { /* world probe mid-load — skip */ }
    });

    bot.on('playerCollect', (collector, collected) => {
        try {
            if (collector?.id !== bot.entity?.id) return;
            advanceStateRevision('inventory_item_collected');
            const owner = tagger.ownerOf(collected?.id);
            if (!owner) return;
            recordGift(owner, 'item', 1, day());
            rebuildHeader(owner).catch(() => {});
        } catch { /* attribution is best-effort */ }
    });

    // A hit while a player stands in arm's reach and no mob does. Weighted far below
    // a confirmed kill (-8 vs -25) precisely because this attribution is heuristic:
    // it should colour a relationship, never define it on its own.
    bot.on('entityHurt', entity => {
        try {
            if (entity?.id !== bot.entity?.id) return;
            const near = Object.values(bot.entities).filter(e => e?.position
                && bot.entity.position.distanceTo(e.position) <= 4);
            if (near.some(e => e.type === 'hostile' || e.type === 'mob')) return;
            const player = near.find(e => e.type === 'player' && e.username && e.username !== bot.username);
            if (!player) return;
            recordEvent(player.username, 'suspected_attack', day());
            console.warn(`🧑 Took a hit with only ${player.username} in reach — remembering it as a suspected attack.`);
            rebuildHeader(player.username).catch(() => {});
        } catch { /* world probe mid-load — skip */ }
    });
});

// Bootstrap the deterministic starting state from the last Telemetry Matrix, then
// stamp a fresh one from real spawn telemetry so the current day's JSON is accurate.
const SPAWN_STAMP_DELAY_MS = 4000; // inventory/position keep streaming in for a few seconds after spawn
const SPAWN_STAMP_RETRIES = 5;

bot.once('spawn', async () => {
    const memDir = DATA_DIR;
    try {
        const prior = await readLatestMatrix(memDir);
        if (prior?.active_objective) {
            status.currentGoal = prior.active_objective.slice(0, 120);
            console.log(`🧭 Resumed objective from Telemetry Matrix: ${status.currentGoal}`);
        }
        scheduleSpawnStamp(bot, memDir);
    } catch (err) {
        console.log('🧭 Matrix bootstrap skipped:', err.message);
    }
});

// A cold boot mid-chunk-load can miss world-state packets. Contain that here: retry on a
// timer instead of letting a throw reach the socket, and never stamp before the entity
// exists — buildMatrix would happily serialize a fake [0,0,0]/default-vitals snapshot
// that the firewall would then trust as authentic.
function scheduleSpawnStamp(bot, memDir, attempt = 0) {
    setTimeout(async () => {
        try {
            if (!bot.entity) throw new Error('entity not loaded yet');
            await appendMatrixOnSpawn(bot, memDir);
        } catch (err) {
            if (attempt + 1 < SPAWN_STAMP_RETRIES) {
                console.warn('⚠️ Telemetry Bootstrap Delayed — Retrying...');
                scheduleSpawnStamp(bot, memDir, attempt + 1);
            } else {
                console.log('🧭 Matrix spawn-stamp failed:', err.message);
            }
        }
    }, SPAWN_STAMP_DELAY_MS);
}

async function appendMatrixOnSpawn(bot, memDir) {
    // Stamp into the newest journal if one exists this run; otherwise a synthetic
    // mirror is still written by appendMatrix via a synthetic boot journal.
    const files = (await fs.readdir(memDir).catch(() => []))
        .filter(f => f.startsWith('journal_') && f.endsWith('.md')).sort((a, b) => journalSeq(a) - journalSeq(b));
    const journalPath = files.length
        ? path.join(memDir, files[files.length - 1])
        : path.join(memDir, `journal_${Date.now()}.md`);
    if (!files.length) await fs.writeFile(journalPath, `## 📓 Journal — boot\nA fresh start.\n`);
    await appendMatrix(journalPath, memDir, buildMatrix(bot, status.currentGoal));
}

// --- EXPERIENCE VAULT: grounded death incident records ---

let reflectionInFlight = false;
let deathsWhileReflecting = 0;

bot.on('death', async () => {
    // Respawn teleports the body somewhere unconnected to where it died. Retracing a
    // trail from before the death would walk toward a place it can no longer reach.
    clearTrail();
    endSurfaceRecovery('death_respawn_relocated');
    recordDeath(bot); // resets the survival-streak day counter
    ledgerRecordDeath().catch(() => {});
    const stateAtDeath = { ...state, inventory: [...state.inventory], nearbyEntities: [...state.nearbyEntities] };
    const timeOfDay = bot.time?.timeOfDay ?? 'unknown';

    if (reflectionInFlight) {
        deathsWhileReflecting++;
        console.warn(`⚠️ Died again while a death record is in progress (${deathsWhileReflecting} repeat deaths queued into the next record).`);
        if (stateAtDeath.position) {
            noteLastDeath({
                x: Math.round(stateAtDeath.position.x), y: Math.round(stateAtDeath.position.y), z: Math.round(stateAtDeath.position.z),
                cause: state.lastDeathMessageAt && Date.now() - state.lastDeathMessageAt < 5000
                    ? state.lastDeathMessage : null,
                items: stateAtDeath.inventory, atMs: Date.now()
            });
        }
        return;
    }
    reflectionInFlight = true;
    console.warn('⚠️ Death event captured. Writing a grounded incident record...');

    // Give the server a moment to broadcast the death message before reading it
    await new Promise(resolve => setTimeout(resolve, 1500));
    const capturedCause = state.lastDeathMessageAt
        && Date.now() - state.lastDeathMessageAt < 5000
        ? state.lastDeathMessage
        : null;

    const repeatDeaths = deathsWhileReflecting;
    deathsWhileReflecting = 0;

    // If a real player did this, the relationship remembers it — mobs share the
    // same broadcast shape, so the parser only accepts known player names.
    try {
        const killer = parseKiller(capturedCause, bot.username, Object.keys(bot.players ?? {}));
        if (killer) noteKilledBy(killer, Math.floor((bot.time?.age ?? 0) / 24000));
    } catch { /* attribution is best-effort */ }

    if (stateAtDeath.position) {
        noteLastDeath({
            x: Math.round(stateAtDeath.position.x), y: Math.round(stateAtDeath.position.y), z: Math.round(stateAtDeath.position.z),
            cause: capturedCause, items: stateAtDeath.inventory, atMs: Date.now()
        });
    }

    try {
        const record = memory.formatGroundedDeathRecord({
            cause: capturedCause,
            timeOfDay,
            position: stateAtDeath.position,
            inventory: stateAtDeath.inventory,
            nearbyEntities: stateAtDeath.nearbyEntities,
            repeatDeaths
        });
        await memory.logTragedy(record);
        bot.chat('I died. I am recording exactly what happened before I decide what it means.');
        pushMonologue('💀 I died. I am recording exactly what happened before I decide what it means.');
    } catch (err) {
        console.error('Death record system failure:', err.message);
    } finally {
        reflectionInFlight = false;
    }
});

// --- COGNITIVE ENGINE + REFLEXES + COMPANIONSHIP ---

const mind = startPlanner(bot, { state, skills });
startReflexes(bot, mind);
startBrainstem(bot, mind);
startDrives(bot, mind);
initChat(bot);

bot.on('kicked', reason => console.error('Kicked:', reason));
bot.on('error', err => {
    // First boot of a fresh world: the server binds its port early (so the
    // launcher proceeds) but drops connections until spawn chunks finish
    // generating. The supervisor relaunches every 3s — this is a wait, not a bug.
    if (err.code === 'ECONNRESET' || err.code === 'ECONNREFUSED') {
        console.error(`🔌 ${err.code}: the server closed/refused the connection — it is likely still booting or generating the world. Retrying via the supervisor is the fix; check the Server window if this repeats for minutes.`);
    } else {
        console.error('Bot error:', err.message);
    }
});

// Watchdog: a force-killed predecessor can leave a ghost session on the server
// that jams the next same-name login before 'spawn'. Exit loudly instead of
// hanging silently — a clean relaunch clears it.
const spawnWatchdog = setTimeout(() => {
    console.error('🚨 No spawn within 45s — likely a stale ghost session on the server. Exiting; restart me.');
    process.exit(2);
}, 45000);
bot.once('spawn', () => clearTimeout(spawnWatchdog));
bot.once('spawn', () => console.log('🌍 LORE is alive (Project LORE). Planning begins shortly.'));
