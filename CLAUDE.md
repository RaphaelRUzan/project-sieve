# CLAUDE.md — Project Sieve

## What This Is

Project Sieve is a Tinder-style binary swipe deck — the exclusive interaction surface between Raph and his OpenClaw autonomous agent. No chat, no text input. Everything decomposes into yes/no swipes. Right swipe = "do it" (mandate to execute). Left swipe = "bad card" (training signal — you shouldn't have asked).

## Architecture

```
project-sieve/
├── canvas/index.html          # UI — vanilla JS, liquid glass CSS, no framework
├── plugin/                    # OpenClaw gateway plugin
│   ├── index.ts               # HTTP routes: static serving, swipe submit, need-cards
│   ├── openclaw.plugin.json   # Plugin manifest
│   └── package.json
├── scripts/
│   ├── deck.mjs               # CLI: add/refresh/remove/list cards in deck.json
│   ├── preference-engine.mjs  # Thompson sampling preference learner
│   └── reservoir.mjs          # Infinite card buffer (never run dry)
├── skill/SKILL.md             # Agent skill — card generation rules + dispatch table
└── docs/                      # Full documentation
    ├── architecture.md
    ├── card-schema.md
    ├── preference-engine.md
    └── api.md
```

### Live file locations (on Mothership)

These files are deployed to their runtime locations, not in this repo:

| Repo path | Runtime location |
|-----------|-----------------|
| `canvas/index.html` | `~/.openclaw/canvas/index.html` |
| `plugin/*` | `~/.openclaw/extensions/swipe-deck/` |
| `skill/SKILL.md` | `~/.openclaw/skills/swipe-deck/SKILL.md` |
| `scripts/*` | `~/.openclaw/workspace/scripts/` |

Runtime data (not in repo):
- `~/.openclaw/canvas/deck.json` — live deck state
- `~/.openclaw/canvas/swipe-log.jsonl` — all swipe events
- `~/.openclaw/workspace/memory/preferences.json` — preference model
- `~/.openclaw/workspace/memory/reservoir.json` — pre-generated card buffer

## Key Concepts

### Cards are proposals
The agent proposes; the swipe decides. Every card must pass two tests:
1. **Requires Raph's judgment** — the agent can't answer it itself
2. **Agent can fully execute after yes** — if it can't, make it a `suggestion` card to build the capability first

### Left swipe = "bad card"
Not "no." Not "do the alternative." It means "you shouldn't have asked me this." Pure training signal for the preference engine. The UI shows ✕ only — no alternative action label.

### Thompson Sampling
Each card pattern gets a Beta(α, β) distribution. To decide whether to surface a card, sample from the distribution. High sample → show. Low sample → suppress proposal. Exponential decay (7-day half-life) means preferences evolve over time. The deck converges toward zero cards as the agent absorbs judgment patterns.

### Three-layer card supply
1. **Domain cards** — email, calendar, tasks, finance (finite, runs dry when life is quiet)
2. **Proactive cards** — TODO decomposition, optimization opportunities (infinite supply)
3. **Reservoir** — pre-generated buffer at 20+ cards, drawn when other layers empty

## Running the scripts

```bash
# Deck management
node scripts/deck.mjs list                          # Show current deck
node scripts/deck.mjs add '<cards-json>'             # Add cards (dedupes by id)
node scripts/deck.mjs refresh <type> '<cards-json>'  # Replace all cards of a type
node scripts/deck.mjs remove <type>                  # Remove all cards of a type

# Preference engine
node scripts/preference-engine.mjs analyze           # Update model from swipe log
node scripts/preference-engine.mjs should-card <key> # Sample: show this card? (exit 0=yes, 1=no)
node scripts/preference-engine.mjs evolve            # Generate evolution cards
node scripts/preference-engine.mjs priorities        # Output priority adjustments as JSON
node scripts/preference-engine.mjs dump              # Print full model with stats

# Reservoir
node scripts/reservoir.mjs fill --target 20          # Top up reservoir
node scripts/reservoir.mjs draw --count 5            # Pull cards from reservoir
node scripts/reservoir.mjs list                      # Show reservoir contents
node scripts/reservoir.mjs count                     # Count only
```

## Card types

`email`, `discord`, `calendar`, `task`, `finance`, `reminder`, `question`, `suggestion`, `decision`, `evolution`, `preview`

See `docs/card-schema.md` for the full schema and `skill/SKILL.md` for the dispatch table.

## Plugin routes

| Method | Path | Purpose |
|--------|------|---------|
| GET | `/swipe-deck/` | Serve UI (static files from canvas/) |
| POST | `/swipe-deck/submit` | Receive swipe events, log, notify agent |
| POST | `/swipe-deck/need-cards` | UI signals low buffer, triggers agent refill |

## Development notes

- **No build step.** UI is vanilla JS. Plugin is TypeScript loaded by OpenClaw gateway directly.
- **Gateway restart required** after plugin changes: `openclaw gateway restart`
- **Polling is constant** at 600ms. No idle/fast modes.
- **Card IDs** use format `<type>-<unique>` (e.g., `email-abc123`, `task-xyz789`)
- **Priority sort** happens in both deck.mjs (on write) and the UI (on render)
- **seenIds** are session-only (in-memory) — server removes swiped cards from deck.json immediately
