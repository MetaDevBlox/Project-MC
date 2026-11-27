// Standalone visual-QA body for agent-cam. It intentionally starts none of the
// autonomy or memory systems, so renderer testing cannot pollute LORE's history.
import mineflayer from 'mineflayer';
import { startAgentCam } from '../lib/agentcam.js';

const serverPort = Number(process.argv[2]) || 55556;
const viewerPort = Number(process.argv[3]) || 3017;
const username = process.argv[4] || 'LORE_QA';

const bot = mineflayer.createBot({
    host: '127.0.0.1',
    port: serverPort,
    username,
    version: '1.20.1',
    logErrors: false
});

bot.once('spawn', () => {
    startAgentCam(bot, { port: viewerPort, viewDistance: 4 });

    // These commands are accepted only when this disposable QA account is op.
    // They create a small representative scene: two animated mobs and real loot.
    setTimeout(() => {
        bot.chat('/time set day');
        bot.chat('/weather clear');
        bot.chat('/summon minecraft:cow ~4 ~ ~ {PersistenceRequired:1b}');
        bot.chat('/summon minecraft:zombie ~-4 ~ ~ {PersistenceRequired:1b}');
        bot.chat('/summon minecraft:item ~2 ~1 ~ {Item:{id:"minecraft:diamond",Count:3b}}');
        bot.chat('/summon minecraft:item ~-2 ~1 ~ {Item:{id:"minecraft:oak_log",Count:5b}}');
    }, 1500);

    let heading = 0;
    bot.setControlState('forward', true);
    setInterval(() => {
        heading += Math.PI / 5;
        bot.look(heading, 0, true).catch(() => {});
    }, 1200).unref();

    console.log(`Viewer smoke scene ready at http://localhost:${viewerPort}`);
});

bot.on('error', error => console.error('Viewer smoke bot:', error.message));
