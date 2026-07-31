// LLM transport for the LORE agent. Talks directly to the local Ollama REST API
// rather than through the `ollama` npm client, so the request shape, endpoint, and
// failure handling are all explicit and reviewable in one place.

// Both the Ollama endpoint and model tag stay overridable for controlled model
// comparisons and rollback. The v2 fine-tune is the production default.
const OLLAMA_HOST = process.env.OLLAMA_HOST || 'http://localhost:11434';
const CHAT_ENDPOINT = `${OLLAMA_HOST}/api/chat`;
export const MODEL_NAME = process.env.OLLAMA_MODEL || 'lore-agent-v2';

// temperature 0.2: game-state decisions need to be reproducible, not creative.
// num_ctx 4096: leaves room for runtime state and retrieved memories while keeping
//   the local inference footprint bounded. V2 training examples were capped lower,
//   so planner prompts should still stay focused rather than filling this window.
const BASE_OPTIONS = { temperature: 0.2, num_ctx: 4096 };

// Per-call ceiling. Node's fetch has no body timeout and a 300s headers timeout,
// so an unbounded request lets one GPU stall or mid-request model reload park the
// serial queue below for five minutes — freezing the planner, the chat companion,
// the Lab, and skill codegen all at once. Generous enough for a cold 700-token
// codegen call, tight enough that a stall is survivable.
const REQUEST_TIMEOUT_MS = Number(process.env.LORE_LLM_TIMEOUT_MS) || 90000;

// All LLM traffic goes through one serial queue: planner, reflections, chat, and skill
// codegen otherwise pile up on local inference until requests exceed fetch's 5-minute
// header timeout and get silently dropped.
let queue = Promise.resolve();

// Thrown instead of a bare Error so callers can tell "Ollama is unreachable / errored"
// apart from "the model replied with something we couldn't parse." Every current call
// site already wraps llm.chat() in try/catch (or .catch()) and logs-and-continues, so
// throwing this here is enough to keep the autonomous loop alive — the next planner
// tick naturally retries. token is a stable string a caller can branch on later
// without string-matching err.message.
export class LLMUnavailableError extends Error {
    constructor(message, { token = 'LLM_UNAVAILABLE', cause } = {}) {
        super(message);
        this.name = 'LLMUnavailableError';
        this.token = token;
        if (cause) this.cause = cause;
    }
}

// format: optional JSON schema — Ollama constrains decoding to it, so the model
// physically cannot wrap the JSON in prose or emit invalid syntax.
export function chat({ system, user, maxTokens = 200, format = null }) {
    const call = async () => {
        const messages = [];
        if (system) messages.push({ role: 'system', content: system });
        messages.push({ role: 'user', content: user });

        const body = {
            model: MODEL_NAME,
            messages,
            stream: false,
            ...(format ? { format } : {}),
            options: { ...BASE_OPTIONS, num_predict: maxTokens }
        };

        let res;
        const ac = new AbortController();
        const timer = setTimeout(() => ac.abort(), REQUEST_TIMEOUT_MS);
        try {
            res = await fetch(CHAT_ENDPOINT, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(body),
                signal: ac.signal
            });
        } catch (err) {
            if (err.name === 'AbortError') {
                // Reachable but not answering — a stall, not an outage. Distinct token
                // so a caller can back off differently from a hard connection failure.
                console.error(`⚠️  Ollama timed out after ${REQUEST_TIMEOUT_MS}ms — releasing the queue.`);
                throw new LLMUnavailableError(`Ollama timeout after ${REQUEST_TIMEOUT_MS}ms`,
                    { token: 'LLM_TIMEOUT', cause: err });
            }
            // Connection refused, DNS failure — Ollama isn't reachable at all.
            console.error(`⚠️  Ollama unreachable at ${CHAT_ENDPOINT}: ${err.message}`);
            throw new LLMUnavailableError(`Ollama unreachable: ${err.message}`, { cause: err });
        } finally {
            clearTimeout(timer);
        }

        if (!res.ok) {
            const detail = await res.text().catch(() => res.statusText);
            console.error(`⚠️  Ollama returned ${res.status} for model "${MODEL_NAME}": ${detail}`);
            throw new LLMUnavailableError(`Ollama HTTP ${res.status}: ${detail}`, { token: 'LLM_HTTP_ERROR' });
        }

        // Everything past this point must fail as LLMUnavailableError, never as a raw
        // TypeError: callers branch on err.name and the planner's backoff keys on it,
        // so an untyped throw silently skips the backoff entirely.
        let data;
        try {
            data = await res.json();
        } catch (err) {
            // A proxy or a partial body can return 200 with something that is not JSON.
            console.error(`⚠️  Ollama returned an unparseable body: ${err.message}`);
            throw new LLMUnavailableError(`Ollama sent a non-JSON response: ${err.message}`,
                { token: 'LLM_BAD_RESPONSE', cause: err });
        }

        // Ollama answers 200 with no message in real situations — `done_reason: "load"`
        // while the model is still being pulled into VRAM, or a JSON error object.
        const content = data?.message?.content;
        if (typeof content !== 'string' || content === '') {
            const detail = data?.error ? String(data.error) : `done_reason=${data?.done_reason ?? 'unknown'}`;
            console.error(`⚠️  Ollama returned no content for model "${MODEL_NAME}": ${detail}`);
            throw new LLMUnavailableError(`Ollama returned no message content (${detail})`,
                { token: 'LLM_EMPTY_RESPONSE' });
        }
        return content;
    };
    const p = queue.then(call, call);
    queue = p.catch(() => {});
    return p;
}
