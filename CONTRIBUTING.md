# Contributing to Project MC

Thank you for your interest in contributing to **Project MC**.

## Development Setup

1. **Prerequisites**
   - **Node.js** `>= 22`
   - **Ollama** (for live agent runs; unit tests run offline)
   - **Minecraft Java Edition Server** `1.20.1` (for live integration testing)

2. **Install Dependencies**
   ```bash
   cd MC-Agent
   npm install
   ```

3. **Configure Environment**
   ```bash
   cp .env.example .env
   ```

## Verification Before Opening a Pull Request

Run the full lint and unit test suite from `MC-Agent/`:

```bash
npm test
```

This runs:
- `npm run lint` (`eslint .`) — enforces correctness rules (`no-undef`, `no-unused-vars`, `no-fallthrough`, etc.)
- `node scripts/run-tests.mjs` — executes the full `node:test` suite against an isolated temporary data vault

## Guidelines

- **Keep changes scoped**: Avoid unrelated refactors or formatting churn.
- **No secrets or runtime state**: Never commit `.env`, API keys, logs, or generated `MC-Agent/memory/` state (other than authored `blueprints/*.json`).
- **Tests required**: Add or update unit tests in `MC-Agent/test/` for any behavioral change or bug fix.
- **Conventional Commits**: Use clear commit prefixes (`feat:`, `fix:`, `refactor:`, `docs:`, `chore:`).
