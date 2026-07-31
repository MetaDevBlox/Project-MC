// Agent-cam: a custom prismarine-viewer server with a live-toggleable camera.
// Both modes use server-computed camera poses. The browser client adds animated
// entity models and identifiable dropped-item sprites.

import prismarineViewerPkg from 'prismarine-viewer';
const { WorldView } = prismarineViewerPkg.viewer;
import commonPkg from 'prismarine-viewer/lib/common.js';
const { setupRoutes } = commonPkg;
import express from 'express';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Server as SocketServer } from 'socket.io';
import { status } from './status.js';
import { stepCinematicCamera } from './cinematic-camera.js';
import { attachAgentCamWorldView } from './agentcam-entities.js';

const PLAYER_HEIGHT = 1.6; // client adds this to every camera position packet
const CLIENT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../public/agentcam');

function meshTelemetry(bot, position) {
    const velocity = bot.entity.velocity || { x: 0, y: 0, z: 0 };
    return {
        pos: { x: position.x, y: position.y, z: position.z },
        yaw: bot.entity.yaw,
        addMesh: true,
        velocity: { x: velocity.x || 0, y: velocity.y || 0, z: velocity.z || 0 },
        onGround: bot.entity.onGround === true,
        action: bot.targetDigBlock ? 'mine' : (bot.pvp?.target ? 'attack' : null)
    };
}

export function startAgentCam(bot, { port = 3007, viewDistance = 6 } = {}) {
    const app = express();
    const server = http.createServer(app);
    const io = new SocketServer(server, { path: '/socket.io' });

    // Override only the viewer shell and bundle. Prismarine-viewer still serves
    // its chunk worker and versioned Minecraft texture library underneath it.
    app.use(express.static(CLIENT_DIR, {
        setHeaders(response) { response.setHeader('Cache-Control', 'no-store'); }
    }));
    setupRoutes(app, '');

    io.on('connection', (socket) => {
        if (!bot.entity) { socket.disconnect(); return; }
        socket.emit('version', bot.version);

        const worldView = new WorldView(bot.world, viewDistance, bot.entity.position, socket);
        worldView.init(bot.entity.position);
        attachAgentCamWorldView(bot, worldView, socket);

        // Prime the mesh path before a camera-only packet. The client uses this
        // packet to create the visible LORE body in cinematic mode.
        const p0 = bot.entity.position;
        socket.emit('position', meshTelemetry(bot, p0));

        let cinematic = null;
        let meshParked = false;

        const timer = setInterval(() => {
            if (!bot.entity) return;
            const pos = bot.entity.position;
            let packet;

            if (status.camera.mode === 'first') {
                cinematic = null;
                if (!meshParked) {
                    // The stock entity API cannot remove the local player mesh,
                    // so hide it safely below the world while in first person.
                    socket.emit('position', {
                        ...meshTelemetry(bot, { x: pos.x, y: -500, z: pos.z }),
                        yaw: 0
                    });
                    socket.emit('primitive', { id: 'agent' });
                    for (let slot = 0; slot < 12; slot++) {
                        socket.emit('primitive', { id: 'ent' + slot });
                    }
                    meshParked = true;
                }
                packet = {
                    pos: { x: pos.x, y: pos.y, z: pos.z },
                    yaw: bot.entity.yaw,
                    pitch: bot.entity.pitch,
                    addMesh: false
                };
            } else {
                meshParked = false;
                socket.emit('position', meshTelemetry(bot, pos));

                const { distance, orbitYaw, orbitPitch } = status.camera;
                cinematic = stepCinematicCamera(cinematic, {
                    position: pos,
                    onGround: bot.entity.onGround === true,
                    orbit: { distance, orbitYaw, orbitPitch },
                    dtMs: 50,
                    playerHeight: PLAYER_HEIGHT
                });
                const chase = cinematic.camera;
                const focus = cinematic.look;
                const dx = focus.x - chase.x;
                const dy = focus.y - chase.y;
                const dz = focus.z - chase.z;
                const yaw = Math.atan2(-dx, -dz);
                const pitch = Math.atan2(dy, Math.sqrt(dx * dx + dz * dz));
                packet = { pos: chase, yaw, pitch, addMesh: false };
            }

            socket.emit('position', packet);
            worldView.updatePosition(pos);
        }, 50);

        socket.on('disconnect', () => {
            clearInterval(timer);
            worldView.removeListenersFromBot(bot);
        });
    });

    server.on('error', error => console.error('Agent-cam error:', error.message));
    server.listen(port, () => console.log(`Agent-cam (animated cinematic view) at http://localhost:${port}`));
}
