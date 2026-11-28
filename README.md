# Project MC (MC-Agent)

[![Status](https://img.shields.io/badge/status-active%20development-brightgreen.svg)](#roadmap)
[![Node.js](https://img.shields.io/badge/node-%3E%3D22-339933.svg?logo=node.js&logoColor=white)](https://nodejs.org/)
[![Minecraft](https://img.shields.io/badge/minecraft-1.20.1-62B47A.svg)](https://www.minecraft.net/)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

**Project MC** is a lightweight, single-agent autonomous survival and social framework for Minecraft. Built around a dual-process cognitive loop, it combines deterministic motor reflexes with local LLM deliberation, semantic episodic memory, automated dawn journaling, and persistent player relationships.

---

## Overview

Most LLM-driven game agents stall between inference calls or hallucinate impossible actions. Project MC separates fast physical survival from slow strategic reasoning:

- **Dual-Process Mind & Body**: A continuous brainstem/reflex loop handles immediate threats, oxygen, navigation unsticking, and survival arbitration while the LLM planner deliberates asynchronously over a constrained, affordance-verified action space.
- **Long-Horizon Task Planning**: Tracks multi-step survival milestones, infrastructure placement, resource prospecting, permanent home construction, and self-chosen projects across server restarts.
- **Dynamic Memory & Dawn Journaling**: Stores grounded death records, breakthroughs, habit track records, and first-person dawn journals on disk, indexed with `nomic-embed-text` embeddings for relevant context retrieval within a strict `4096`-token window.
- **Real-Time Social Play**: Maintains persistent per-player memory (`player-memory.js`), trust/goodwill scoring (`trust.js`), standing offers, and grounded chat responses (`chat.js`).
- **Local Brain Fine-Tuning (`Agent-Brain/`)**: Includes a reproducible QLoRA SFT/DPO curriculum for `Llama-3.2-3B-Instruct` alongside flight-recorder training exports.

---

## Core Mechanics

### 1. Perception–Action Loop
1. **Telemetry & Affordances (`perception.js`, `affordances.js`, `telemetry-matrix.js`)**: Captures live vitals, inventory, nearby entities, local danger, and physical world state, computing exact preconditions for every action so the planner only chooses from grounded affordances.
2. **Fast Brainstem & Reflexes (`brainstem.js`, `reflex.js`, `survival-control.js`)**: Executes immediate hazard avoidance, oxygen recovery, underground escape trails (`trail.js`), and navigation timeouts without waiting for LLM inference.
3. **Deliberative Planner (`planner.js`, `llm.js`)**: Queries local Ollama (`lore-agent-v2` by default) through a serialized request queue with JSON-schema decoding and hard timeouts.

### 2. Memory & Reflection Pipeline
- **Experience Vault (`memory.js`)**: Persists structured death records, breakthroughs, and dawn journals as Markdown files, capping injected excerpts (`MAX_INJECT_CHARS = 900`) to prevent context-window truncation.
- **Procedural & Habit Memory (`skills.js`, `habits.js`, `ledger.js`)**: Records action outcomes by situation signature so repeated failures are surfaced as track-record evidence.
- **Social Memory (`people.js`, `player-memory.js`, `social-signals.js`)**: Logs player conversations, gifts, and betrayals across sessions.

### 3. Minecraft Integration & Live Observability
- **Mineflayer Body (`bot.js`, `actions.js`, `navigation.js`)**: Connects to Minecraft `1.20.1` via `mineflayer`, `mineflayer-pathfinder`, and `mineflayer-pvp`.
- **Agent Cam & HUD (`agentcam.js`, `dashboard.js`)**: Serves a live `prismarine-viewer` stream on port `3007` and a real-time vitals/plan/project HUD overlay on port `3008`.

---

## Architecture

```mermaid
flowchart LR
    MC["Minecraft 1.20.1 Server"] <-->|"Mineflayer / Pathfinder / PvP"| Body["bot.js & actions.js"]
    Body -->|"Telemetry & World State"| Brainstem["brainstem.js / reflex.js"]
    Brainstem -->|"Affordances & State Matrix"| Planner["planner.js"]
    Planner <-->|"Serial Queue / JSON Schema"| Ollama["Local Ollama (lore-agent-v2)"]
    Planner <-->|"Embeddings & Dawn Journals"| Memory["memory.js / habits.js / people.js"]
    Body -->|"WorldView & Vitals"| HUD["AgentCam (:3007) & Dashboard (:3008)"]
```

### Repository Layout

```text
Project MC/
├── MC-Agent/                   # Autonomous Minecraft agent (Node.js ESM)
│   ├── bot.js                  # Main orchestrator and Mineflayer entry point
│   ├── eslint.config.js        # Correctness-focused ESLint configuration
│   ├── package.json            # Dependencies and test/lint/build scripts
│   ├── lib/                    # Core agent subsystems
│   │   ├── brainstem.js        # Fast survival loop & arbitration
│   │   ├── planner.js          # Dual-process deliberative engine
│   │   ├── reflex.js           # Immediate hazard & unstick reflexes
│   │   ├── survival-control.js # Phase tiers, night hold, state revisions
│   │   ├── actions.js          # Grounded Mineflayer action executor
│   │   ├── affordances.js      # Precondition & dependency evaluator
│   │   ├── perception.js       # Local site & entity assessment
│   │   ├── navigation.js       # Pathfinding executive & confinement escape
│   │   ├── memory.js           # Episodic vault, journals & embeddings
│   │   ├── habits.js           # Situation-outcome habit tracking
│   │   ├── people.js           # Social trust, offers & relationship state
│   │   ├── chat.js             # Grounded player chat handler
│   │   ├── llm.js              # Serialized Ollama REST client
│   │   ├── dashboard.js        # Live HUD server (http://localhost:3008)
│   │   └── agentcam.js         # Prismarine viewer server (http://localhost:3007)
│   ├── scripts/                # Test runner, digest, trial eval & training export
│   ├── test/                   # Unit & integration test suite (node:test)
│   └── viewer/                 # Webpack-bundled browser client for AgentCam
├── Agent-Brain/                # QLoRA fine-tuning & evaluation pipeline (Python)
│   ├── train_colab_qlora.py    # 4-bit NF4 QLoRA SFT trainer for Llama-3.2-3B
│   ├── evaluate_adapter.py     # Held-out JSON/decision evaluation script
│   ├── requirements-colab.txt  # Python training dependencies
│   └── scripts/                # Deterministic SFT/DPO dataset generators
├── docs/                       # Architecture specs, audits & roadmaps
├── .env.example                # Environment variable template
├── .gitignore                  # Runtime state, logs & binary exclusions
├── LICENSE                     # MIT License
└── start.bat                   # Full-stack Windows launcher (Server + Agent + Proxies)
```

---

## Quickstart

### Prerequisites
- **Node.js** `>= 22`
- **Minecraft Java Edition Server** `1.20.1` (default port `55555`, offline-mode for local bot auth)
- **Ollama** running locally with `lore-agent-v2` (or your chosen model) and `nomic-embed-text` pulled

### 1. Install Dependencies
```bash
cd MC-Agent
npm install
```
`postinstall` automatically builds the AgentCam browser bundle via `npm run build:viewer`.

### 2. Configure Environment
Copy `.env.example` to `.env` (or export variables in your shell):
```bash
cp .env.example .env
```
Key variables:
- `LORE_HOST` / `LORE_PORT` — Target Minecraft server (`127.0.0.1:55555` by default)
- `LORE_NAME` — In-game bot username (`LORE` by default)
- `OLLAMA_HOST` / `OLLAMA_MODEL` — Local Ollama endpoint and model tag (`lore-agent-v2`)

### 3. Run the Agent
```bash
cd MC-Agent
npm start
```
Once connected, open the live HUD at `http://localhost:3008` (raw camera at `http://localhost:3007`).

### 4. Run Lint & Tests
```bash
cd MC-Agent
npm test
```
(`npm test` runs `npm run lint` followed by the sandboxed `node:test` suite. You can also run `npm run lint` or `npm run test:only` individually.)

---

## Roadmap

- **Multi-Agent Scaling**: Shared world coordination, role specialization, and inter-agent communication protocols.
- **Pluggable Vector Backends**: Optional external vector stores (e.g., Qdrant / pgvector) for multi-week episodic recall beyond local JSON embeddings.
- **Flight-Recorder DPO Loop**: Automated preference-pair curation from live `flight-recorder.js` outcomes to continuously refine `Agent-Brain` adapters.
- **Expanded Architectural Grammar**: Multi-room blueprints, automated redstone/storage sorting, and community build projects.

---

## License

Released under the [MIT License](LICENSE).
