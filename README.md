# Project Sieve

Tinder-style binary swipe deck — the exclusive interaction surface between a human and an autonomous OpenClaw agent. Everything decomposes into yes/no.

**North star:** Open deck. Swipe 5 cards in 60 seconds. Entire life moves forward. Everything else handled silently.

## How It Works

```
Agent generates proposals → Cards appear in deck → Human swipes → Agent executes or learns
```

1. Agent monitors email, calendar, tasks, finance, reminders, Discord
2. Actionable items surface as swipeable cards, sorted by priority
3. **Right swipe** = approve the exact displayed action; agent executes within applicable permissions and records an outcome
4. **Left swipe** = "bad card" — preference feedback only; no archive, decline, send, or other underlying action
5. Over time, deck trends toward zero as agent absorbs judgment patterns

## Structure

```
canvas/          → UI (vanilla JS, liquid glass CSS)
plugin/          → OpenClaw gateway plugin (swipe handler, deck server)
skill/           → Agent skill (card generation rules, dispatch table)
scripts/
  deck.mjs       → Deck management (add, refresh, remove cards)
  preference-engine.mjs → Thompson sampling preference learner
  reservoir.mjs  → Infinite card buffer (never run dry)
docs/
  architecture.md    → System design, data flow, component overview
  card-schema.md     → Card types, fields, dispatch rules, quality checks
  preference-engine.md → Algorithm details, commands, model format
  api.md             → HTTP routes, CLI usage, message formats
```

## Quick Start

### Prerequisites
- [OpenClaw](https://github.com/openclaw/openclaw) gateway running
- Node.js 18+
- Plugin installed at `~/.openclaw/extensions/swipe-deck/`

### Deploy

```bash
# Copy files to runtime locations
cp canvas/index.html ~/.openclaw/canvas/
cp plugin/* ~/.openclaw/extensions/swipe-deck/
cp skill/SKILL.md ~/.openclaw/skills/swipe-deck/
cp scripts/*.mjs ~/.openclaw/workspace/scripts/

# Restart gateway to pick up plugin
openclaw gateway restart
```

### Use

Open `http://127.0.0.1:18789/swipe-deck/` in a browser. Swipe right or press → to approve. Swipe left or press ← to reject.

### Manage the deck

```bash
# List current cards
node scripts/deck.mjs list

# Add cards manually
node scripts/deck.mjs add '[{"id":"test-1","type":"question","prompt":"Is this working?","yes":"Yes","priority":5,"payload":{}}]'

# Analyze swipe preferences
node scripts/preference-engine.mjs analyze
node scripts/preference-engine.mjs dump

# Fill and draw from reservoir
node scripts/reservoir.mjs fill --target 20
node scripts/reservoir.mjs draw --count 5
```

## Key Concepts

| Concept | Detail |
|---------|--------|
| **Cards are proposals** | Agent proposes; swipe decides. Prompt is always a question. |
| **Yes = scoped approval** | Only the exact displayed action is approved; if blocked, record a truthful receipt. |
| **Left swipe = training signal** | Not "no." Means "you shouldn't have asked." |
| **Thompson Sampling** | Beta(α,β) per pattern, exponential decay (7-day half-life). Preferences evolve. |
| **Three-layer supply** | Domain cards → proactive cards → reservoir. Deck never empties. |
| **Evolution cards** | When confidence is high, agent proposes scoped display rules. Learned scores never grant permission. |

## Card Types

`email` · `discord` · `calendar` · `task` · `finance` · `reminder` · `question` · `suggestion` · `decision` · `evolution` · `preview`

See [docs/card-schema.md](docs/card-schema.md) for full specifications.

## Documentation

- **[Architecture](docs/architecture.md)** — system design, data flow, components
- **[Card Schema](docs/card-schema.md)** — types, fields, dispatch, quality rules
- **[Preference Engine](docs/preference-engine.md)** — Thompson sampling algorithm, commands, model format
- **[API Reference](docs/api.md)** — HTTP routes, CLI tools, agent message formats
- **[CLAUDE.md](CLAUDE.md)** — development context for AI coding agents

## License

Private. Not for redistribution.

## Consent and receipt regression checks

The live gateway returns a revision fingerprint for each canonical card. All new swipes use `/swipe-deck/submit`; a stale revision or client-supplied payload is rejected. Left swipes only log feedback. Right swipes reserve a durable receipt before dispatch, and the executor records an actual outcome with `scripts/receipt.mjs`. Dispatch is not completion. The receipt store is private to the workspace; do not place it in the static canvas directory.

Run the offline regression suite with Node.js 24 (the gateway registration test imports the TypeScript entry point):

```sh
node --test tests/*.test.mjs
```

The suite uses temporary synthetic data and a fake execution agent. Live OpenClaw authentication, native embedded-browser transport, concurrent external deck writers, and real provider outcomes require separately authorized staging validation. No production deployment is implied.
