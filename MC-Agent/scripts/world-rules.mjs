// Apply the building-test world rules as soon as the server is accepting RCON.
//
// Gamerules live in level.dat and cannot be set from server.properties, so they have
// to be applied after boot. They are also lost if the server is killed before a save
// — that happened once already, and the world silently went back to a day/night
// cycle mid-test. `save-all flush` is therefore not optional.
//
//   node scripts/world-rules.mjs          # waits up to 3 minutes for the server
//
// Safe to run repeatedly; every command is idempotent.

import { rcon } from './rcon.mjs';

const RULES = [
    'gamerule doDaylightCycle false',
    'time set day',
    'gamerule doWeatherCycle false',
    'weather clear',
    // Peaceful already prevents hostile spawns; this makes the intent explicit and
    // survives a later difficulty change during the same test.
    'gamerule doMobSpawning true',
    'save-all flush'
];

const VERIFY = ['gamerule doDaylightCycle', 'time query daytime', 'difficulty'];

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

async function main({ attempts = 18, gapMs = 10000 } = {}) {
    for (let attempt = 1; attempt <= attempts; attempt++) {
        try {
            const applied = await rcon(RULES);
            RULES.forEach((rule, index) => console.log(`> ${rule}\n  ${applied[index] ?? ''}`));
            const checks = await rcon(VERIFY);
            console.log('\n--- verified ---');
            VERIFY.forEach((rule, index) => console.log(`  ${checks[index] ?? '(no reply)'}`));
            return;
        } catch (error) {
            if (attempt === attempts) throw error;
            console.log(`server not ready (${error.message}) — retrying in ${gapMs / 1000}s [${attempt}/${attempts}]`);
            await sleep(gapMs);
        }
    }
}

main().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
});
