// Mirror everything the agent prints into a rotating file.
//
// The agent's stdout goes to whichever console launched it, so anyone debugging after
// the fact — including a session that was not watching at the time — had to be handed
// the console text by hand. Over an eight-hour run that is neither practical nor
// affordable, and three separate stalls in this project were only ever settled because
// some line happened to still be on screen.
//
// Installed as a side effect at import so it must be the FIRST import in bot.js:
// anything imported earlier would print before the mirror exists.
import fs from 'node:fs';
import path from 'node:path';
import util from 'node:util';
import { LOG_DIR as RUNTIME_LOG_DIR } from './runtime-paths.js';

export const LOG_DIR = RUNTIME_LOG_DIR;
export const LOG_FILE = path.join(LOG_DIR, 'agent.log');
const MAX_BYTES = 16 * 1024 * 1024;   // ~a day of ordinary chatter
const KEEP = 3;                        // agent.log + .1 + .2
const SIZE_CHECK_EVERY = 500;          // writes between size checks

let stream = null;
let sinceCheck = 0;

function rotate() {
    try {
        for (let i = KEEP - 1; i >= 1; i--) {
            const older = `${LOG_FILE}.${i}`;
            const newer = i === 1 ? LOG_FILE : `${LOG_FILE}.${i - 1}`;
            if (fs.existsSync(newer)) fs.renameSync(newer, older);
        }
    } catch { /* rotation must never take the agent down */ }
}

function openStream() {
    stream = fs.createWriteStream(LOG_FILE, { flags: 'a' });
    // A broken pipe or full disk must never become an agent crash.
    stream.on('error', () => { stream = null; });
}

function write(line) {
    try {
        if (!stream) return;
        stream.write(line);
        if (++sinceCheck < SIZE_CHECK_EVERY) return;
        sinceCheck = 0;
        if ((fs.statSync(LOG_FILE).size ?? 0) < MAX_BYTES) return;
        stream.end();
        rotate();
        openStream();
    } catch { /* diagnostics must never break the body */ }
}

export function installConsoleLog() {
    try {
        fs.mkdirSync(LOG_DIR, { recursive: true });
        if (fs.existsSync(LOG_FILE) && fs.statSync(LOG_FILE).size >= MAX_BYTES) rotate();
        openStream();
    } catch { return; }

    for (const level of ['log', 'warn', 'error']) {
        const original = console[level].bind(console);
        console[level] = (...args) => {
            original(...args);
            write(`${new Date().toISOString()} ${util.format(...args)}\n`);
        };
    }
    write(`\n=== run started ${new Date().toISOString()} (pid ${process.pid}) ===\n`);
}

installConsoleLog();
