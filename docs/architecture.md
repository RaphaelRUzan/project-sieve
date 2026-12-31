# Architecture

## System Overview

Project Sieve is a closed-loop human-agent interaction system. The agent generates proposals as swipeable cards. The human swipes. The agent executes or learns. Repeat.

```
┌─────────────────────────────────────────────────────────────────┐
│                        OpenClaw Agent                           │
│                                                                 │
│  Domain Generators    Preference Engine    Reservoir             │
│  (email, calendar,    (Thompson sampling,  (TODO scan, swipe     │
│   tasks, finance,     decay, drift         history, self-audit,  │
│   reminders)          detection)           research ideas)       │
│       │                    │                    │                │
│       └──────────┬─────────┘────────────────────┘                │
│                  │                                               │
│           deck.mjs (add/refresh/remove)                          │
│                  │                                               │
│           deck.json ← live card state                            │
└──────────────────┼──────────────────────────────────────────────┘
                   │
           ┌───────┴───────┐
           │  Gateway       │
           │  Plugin        │  ← serves UI, receives swipes,
           │  (index.ts)    │     notifies agent, writes logs
           └───────┬───────┘
                   │
           ┌───────┴───────┐
           │  Browser UI    │  ← polls deck.json @ 600ms
           │  (index.html)  │     drag-to-swipe interaction
           └───────────────┘
```

## Data Flow

### Card Generation → Display

1. **Heartbeat** fires every 30 minutes (or `need-cards` fires when deck < 3)
2. Agent runs domain generators (email, calendar, tasks, etc.)
3. Each generator produces cards and calls `deck.mjs refresh <type> <json>`
4. If deck still low → `reservoir.mjs draw` → `deck.mjs add`
5. Preference engine filters: `should-card <key>` determines if a pattern should surface
6. `deck.mjs` writes to `deck.json`, sorted by priority descending
7. UI polls `deck.json` at 600ms intervals, renders new cards into the stack

### Swipe → Execution

1. User drags card past threshold (80px) or uses arrow keys
2. UI submits deck ID, card ID, server revision and yes/no only.
3. Gateway validates canonical card and reserves a durable receipt; logs the decision once.
4. Left is feedback only, right emits a single canonical approval event.
5. Agent executes only the exact approved action and records actual outcome with `receipt.mjs`; unknown delivery is not an automatic retry.
6. Browser displays receipt status.

### Learning Loop

1. Every heartbeat: `preference-engine.mjs analyze` rebuilds model from all swipes
2. Each card pattern gets a Beta(α, β) distribution with exponential decay
3. `preference-engine.mjs evolve` generates evolution cards when confidence is high
4. Evolution card yes → explicitly scoped preference rule; a score alone never authorizes actions.
5. Drift detection (KL divergence) re-opens patterns when behavior changes
6. Over time: deck volume trends toward zero

## Components

### UI (`canvas/index.html`)

Single-file vanilla JS application. No framework, no build step.

- **Rendering:** Card stack with 8 peek cards behind the active card, each progressively blurred and scaled
- **Interaction:** Touch + mouse drag with tilt indicators. Swipe threshold: 80px.
- **Polling:** Constant 600ms interval against `deck.json`
- **Refill signal:** When queue < 10 cards, sends `POST /swipe-deck/need-cards`
- **Visual:** Liquid glass aesthetic — dark background with radial gradients, frosted glass cards via `backdrop-filter: blur(28px)`

### Gateway Plugin (`plugin/index.ts`)

OpenClaw plugin that registers HTTP routes under `/swipe-deck/`.

- **Static serving:** Serves `canvas/` directory files (index.html, etc.)
- **Swipe submission:** `POST /submit` — appends to swipe log, removes card from deck, notifies agent
- **Need-cards:** `POST /need-cards` — writes `lastRefillRequest` timestamp for heartbeat debounce, sends message to agent session
- **Security:** Uses plugin auth (OpenClaw gateway handles authentication)

### Deck CLI (`scripts/deck.mjs`)

Atomic deck operations. All writes are priority-sorted.

- `refresh <type> <json>` — replace all cards of a type (idempotent domain updates)
- `add <json>` — append cards, skip duplicates by ID
- `remove <type>` — clear all cards of a type
- `list` — dump current deck

### Preference Engine (`scripts/preference-engine.mjs`)

Thompson Sampling with exponential decay over Beta distributions.

- **Model:** `memory/preferences.json` — one Beta(α, β) per pattern key
- **Decay:** Half-life 7 days (λ ≈ 0.905/day). Old preferences fade unless reinforced.
- **Hierarchy:** Patterns are hierarchical (email → email:domain, task → task:category)
- **Change detection:** KL divergence between recent (7-day) and lifetime distributions
- **Evolution:** Proposes autonomy rules at >85% confidence. Max 3 per heartbeat cycle.
- **Active learning:** Uncertain patterns get priority boost (+1-3) to accelerate learning

### Reservoir (`scripts/reservoir.mjs`)

Infinite card buffer that ensures the deck never runs dry.

Four sources:
1. **Workspace scan** — TODO.md Someday items → decomposition proposals; pending follow-ups → nudges
2. **Swipe history** — patterns with extreme acceptance/rejection → evolution cards
3. **Self-audit** — hallucination log → guardrail proposals
4. **Research ideas** — 15 shuffled templates for tool/API/integration research

## Heartbeat Integration

The agent's heartbeat (every 30 min) drives the system:

1. Run domain generators → email, calendar, task, finance, reminder cards
2. Run `preference-engine.mjs analyze` → update model
3. Run `preference-engine.mjs evolve` → generate evolution cards
4. Run `reservoir.mjs fill --target 20` → restock buffer
5. If deck < target → `reservoir.mjs draw` → `deck.mjs add`

**Debounce:** If `lastRefillRequest` (set by need-cards handler) is within 2 minutes of heartbeat start, skip card generation for that domain to prevent duplicates.

**Quiet hours:** 23:00–08:00 PST — skip low-priority domains unless priority ≥ 9.
