// Safe cleanup for Project LORE's generated Minecraft server state.
//
// Preview: npm run reset:server
// Clean inactive worlds/logs: npm run reset:server -- --confirm
// Clean every world, including the configured next/current one:
//   npm run reset:server -- --confirm --include-current

import fs from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PROJECT_WORLD = /^(?:world|lore-world(?:-\d+)?)$/i;
const GENERATED_DIRS = new Set(['logs', 'crash-reports']);

function parseProperties(text) {
    const props = {};
    for (const raw of String(text).split(/\r?\n/)) {
        const line = raw.trim();
        if (!line || line.startsWith('#')) continue;
        const split = line.indexOf('=');
        if (split >= 0) props[line.slice(0, split)] = line.slice(split + 1);
    }
    return props;
}

function assertSafeChild(serverDir, target) {
    const root = path.resolve(serverDir);
    const resolved = path.resolve(target);
    const relative = path.relative(root, resolved);
    if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) {
        throw new Error(`Refusing to remove path outside minecraft-server: ${resolved}`);
    }
}

export async function planServerReset(serverDir, { includeCurrent = false } = {}) {
    const root = path.resolve(serverDir);
    const properties = parseProperties(await fs.readFile(path.join(root, 'server.properties'), 'utf8'));
    const currentLevel = properties['level-name'] || 'world';
    const entries = await fs.readdir(root, { withFileTypes: true });
    const targets = entries
        .filter(entry => entry.isDirectory())
        .filter(entry => GENERATED_DIRS.has(entry.name)
            || (PROJECT_WORLD.test(entry.name) && (includeCurrent || entry.name !== currentLevel)))
        .map(entry => path.join(root, entry.name));
    return { serverDir: root, currentLevel, includeCurrent, targets };
}

export async function performServerReset(serverDir, options = {}) {
    const plan = await planServerReset(serverDir, options);
    for (const target of plan.targets) {
        assertSafeChild(plan.serverDir, target);
        await fs.rm(target, { recursive: true, force: true });
    }
    // UUID/name history is runtime cache, not agent identity or social memory.
    await fs.writeFile(path.join(plan.serverDir, 'usercache.json'), '[]\n');
    return plan;
}

export function serverAcceptingConnections(port, host = '127.0.0.1', timeoutMs = 600) {
    return new Promise(resolve => {
        const socket = net.createConnection({ host, port });
        const finish = value => { socket.destroy(); resolve(value); };
        socket.setTimeout(timeoutMs);
        socket.once('connect', () => finish(true));
        socket.once('timeout', () => finish(false));
        socket.once('error', () => finish(false));
    });
}

const invokedDirectly = process.argv[1]
    && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (invokedDirectly) {
    const serverDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'minecraft-server');
    const includeCurrent = process.argv.includes('--include-current');
    try {
        const preview = await planServerReset(serverDir, { includeCurrent });
        if (!process.argv.includes('--confirm')) {
            console.log(`Preview only. Configured level: ${preview.currentLevel}`);
            console.log(preview.targets.length
                ? preview.targets.map(target => `- ${path.basename(target)}`).join('\n')
                : '- no generated runtime directories found');
            console.log('Re-run with --confirm to remove these targets. Add --include-current for a completely new world.');
            process.exit(0);
        }
        const props = parseProperties(await fs.readFile(path.join(serverDir, 'server.properties'), 'utf8'));
        const port = Number(props['server-port']) || 25565;
        if (await serverAcceptingConnections(port)) {
            throw new Error(`Minecraft is accepting connections on port ${port}; stop it before resetting its world.`);
        }
        const result = await performServerReset(serverDir, { includeCurrent });
        console.log(`Server runtime reset complete. Removed ${result.targets.length} director${result.targets.length === 1 ? 'y' : 'ies'}; user cache cleared.`);
    } catch (err) {
        console.error(`Server reset failed: ${err.message}`);
        process.exit(1);
    }
}
