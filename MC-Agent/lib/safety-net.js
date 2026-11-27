// Process-level containment for the autonomous run.
//
// Node 15+ (this project runs 26) defaults to --unhandled-rejections=throw, so a
// single stray rejection anywhere in the agent terminates it. The codebase fires a
// lot of promises without awaiting them — ledger writes, reflex ticks, pvp.stop(),
// journal writes — and an overnight run has no operator to notice the exit.
//
// Containment is deliberately NOT silence: every contained failure is printed with
// its stack so morning logs show what happened. A net that hides bugs is worse than
// no net at all.

let installed = false;

// Transient socket breaks (the server rebooting or generating a fresh world,
// Ollama restarting) are known, recoverable events: one calm line that names the
// code, not a nine-line stack behind a siren. Everything else keeps the full
// loud treatment — a net that hides real bugs is worse than no net at all.
const TRANSIENT_NET_CODES = new Set(['ECONNRESET', 'ECONNREFUSED', 'EPIPE', 'ETIMEDOUT']);

function report(kind, fault) {
    if (fault && TRANSIENT_NET_CODES.has(fault.code)) {
        console.error(`🔌 ${fault.code} (${fault.syscall ?? 'socket'}) — transient connection break, contained; retry/supervisor handles it.`);
        return;
    }
    console.error(`🚨 ${kind} (contained, agent continues):`,
        fault?.stack || fault?.message || fault);
}

export function installSafetyNet() {
    if (installed) return; // idempotent: double-install would double-log every fault
    installed = true;

    process.on('unhandledRejection', (reason) => report('UNHANDLED REJECTION', reason));
    process.on('uncaughtException', (err) => report('UNCAUGHT EXCEPTION', err));
}
