// Minimal RCON client for the local Minecraft server.
//
// The server runs with `nogui`, so there is no console to type into and no way to
// set a gamerule without one. RCON is the supported remote-console protocol and is
// enabled only on loopback with a local-only password.
//
//   node scripts/rcon.mjs "gamerule doDaylightCycle false" "time set day"
//
// Packet format (little-endian): int32 length, int32 request id, int32 type,
// null-terminated payload, null terminator. Type 3 = login, 2 = command.

import net from 'node:net';

const HOST = process.env.RCON_HOST || '127.0.0.1';
const PORT = Number(process.env.RCON_PORT) || 25575;
const PASSWORD = process.env.RCON_PASSWORD || 'lore-local-only';

const TYPE = { LOGIN: 3, COMMAND: 2 };

function encode(id, type, body) {
    const payload = Buffer.from(body, 'utf8');
    const packet = Buffer.alloc(14 + payload.length);
    packet.writeInt32LE(10 + payload.length, 0);
    packet.writeInt32LE(id, 4);
    packet.writeInt32LE(type, 8);
    payload.copy(packet, 12);
    return packet;
}

export function rcon(commands, { host = HOST, port = PORT, password = PASSWORD } = {}) {
    return new Promise((resolve, reject) => {
        const socket = net.createConnection({ host, port });
        const replies = [];
        let queue = [...commands];
        let buffer = Buffer.alloc(0);
        let authed = false;

        socket.setTimeout(10000, () => {
            socket.destroy();
            reject(new Error('RCON timed out — is enable-rcon=true and the server restarted?'));
        });
        socket.on('error', reject);
        socket.on('connect', () => socket.write(encode(1, TYPE.LOGIN, password)));

        socket.on('data', chunk => {
            buffer = Buffer.concat([buffer, chunk]);
            while (buffer.length >= 12) {
                const length = buffer.readInt32LE(0);
                if (buffer.length < length + 4) break;
                const id = buffer.readInt32LE(4);
                const body = buffer.subarray(12, length + 2).toString('utf8');
                buffer = buffer.subarray(length + 4);

                if (!authed) {
                    if (id === -1) {
                        socket.destroy();
                        reject(new Error('RCON authentication failed — check rcon.password'));
                        return;
                    }
                    authed = true;
                } else {
                    replies.push(body.trim());
                }
                const next = queue.shift();
                if (next) socket.write(encode(2, TYPE.COMMAND, next));
                else if (replies.length >= commands.length) {
                    socket.end();
                    resolve(replies);
                }
            }
        });
    });
}

const commands = process.argv.slice(2);
if (commands.length) {
    rcon(commands)
        .then(replies => {
            commands.forEach((command, index) =>
                console.log(`> ${command}\n  ${replies[index] ?? '(no reply)'}`));
        })
        .catch(error => {
            console.error(error.message);
            process.exitCode = 1;
        });
}
