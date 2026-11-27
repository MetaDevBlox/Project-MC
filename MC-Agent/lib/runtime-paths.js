import path from 'node:path';

// All persistent runtime state lives below one injectable data root. Production
// defaults to the historical memory directory; tests and trial sandboxes can point
// at a disposable directory before importing the agent modules.
export const DATA_DIR = path.resolve(
    process.env.LORE_DATA_DIR || path.join(process.cwd(), 'memory')
);

export const BASE_DIR = path.dirname(DATA_DIR);

export const dataPath = (...parts) => path.join(DATA_DIR, ...parts);

export const LOG_DIR = path.resolve(
    process.env.LORE_LOG_DIR || path.join(process.cwd(), 'logs')
);

export const logPath = (...parts) => path.join(LOG_DIR, ...parts);
