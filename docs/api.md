# API Reference

## Gateway Plugin Routes

All routes are under `/swipe-deck/` and require OpenClaw plugin auth.

Base URL: `http://127.0.0.1:18789/swipe-deck/`

---

### `GET /swipe-deck/`

Serves the UI. Returns `canvas/index.html`.

### `GET /swipe-deck/deck.json`

Returns the live deck state. Polled by the UI at 600ms intervals.

**Response:**
```json
{
  "id": "deck-live",
  "title": "Inbox",
  "cards": [
    {
      "id": "email-abc123",
      "type": "email",
      "prompt": "Reply to State Farm?",
      "yes": "Reply",
      "priority": 8,
      "payload": { "threadId": "..." }
    }
  ]
}
```

Cards are sorted by `priority` descending.

---

### `POST /swipe-deck/submit`

Receives a swipe event from the UI.

**Request body:**
```json
{
  "deckId": "deck-live",
  "cardId": "email-abc123",
  "type": "email",
  "answer": "yes",
  "payload": { "threadId": "..." },
  "ts": 1711612800000
}
```

| Field | Type | Description |
|-------|------|-------------|
| `deckId` | string | Deck identifier (always `"deck-live"`) |
| `cardId` | string | Card that was swiped |
| `type` | string | Card type |
| `answer` | string | `"yes"` (right swipe) or `"no"` (left swipe) |
| `payload` | object | Card's payload, passed through for dispatch |
| `ts` | number | Client-side timestamp (epoch ms) |

**Side effects:**
1. Appends swipe to `~/.openclaw/canvas/swipe-log.jsonl`
2. Removes card from `deck.json`
3. Sends message to agent session: `Swipe [type]: "<cardId>" → yes/no (deck: deck-live) payload:{...}`

**Response:**
```json
{ "ok": true }
```

---

### `POST /swipe-deck/need-cards`

UI signals that the card buffer is running low.

**Request body:**
```json
{
  "remaining": 3,
  "target": 25
}
```

| Field | Type | Description |
|-------|------|-------------|
| `remaining` | number | Cards currently in the UI queue |
| `target` | number | How many cards the UI wants buffered |

**Side effects:**
1. Writes `lastRefillRequest` timestamp to `memory/heartbeat-state.json` (debounce)
2. Sends message to agent: `"Swipe deck buffer low: N cards remaining. Generate X new cards now and add them to deck-live."`

**Response:**
```json
{ "ok": true }
```

---

## Swipe Log Format

Location: `~/.openclaw/canvas/swipe-log.jsonl`

Each line is a JSON object:

```json
{"deckId":"deck-live","cardId":"email-abc123","type":"email","answer":"yes","payload":{"threadId":"..."},"ts":1711612800000,"receivedAt":"2026-03-28T12:00:00.000Z"}
```

The `receivedAt` field is added server-side. The `ts` field is the client-side timestamp.

---

## CLI Tools

### deck.mjs

```bash
# Replace all cards of a type
node deck.mjs refresh <type> '<json-array>'

# Add cards (deduplicates by id)
node deck.mjs add '<json-array>'

# Remove all cards of a type
node deck.mjs remove <type>

# List current deck
node deck.mjs list
```

**Exit codes:** 0 = success, 1 = error

**Examples:**
```bash
# Add two email cards
node deck.mjs add '[{"id":"email-1","type":"email","prompt":"Reply?","yes":"Reply","priority":8,"payload":{"threadId":"abc"}}]'

# Replace all task cards
node deck.mjs refresh task '[{"id":"task-1","type":"task","prompt":"Do the thing?","yes":"Do it","priority":6,"payload":{"description":"thing"}}]'

# Clear finance cards
node deck.mjs remove finance
```

### preference-engine.mjs

```bash
node preference-engine.mjs analyze              # Rebuild model from swipe log
node preference-engine.mjs should-card <key>     # Sample: show card? (exit 0=yes, 1=no)
node preference-engine.mjs evolve                # Generate evolution cards
node preference-engine.mjs priorities            # JSON priority adjustments
node preference-engine.mjs dump                  # Full model dump
```

### reservoir.mjs

```bash
node reservoir.mjs fill [--target 20]    # Top up reservoir
node reservoir.mjs draw [--count 5]      # Draw cards (returns JSON array)
node reservoir.mjs list                  # Show reservoir contents
node reservoir.mjs count                 # Print count
```

`draw` outputs a JSON array to stdout — pipe to `deck.mjs add`:
```bash
node reservoir.mjs draw --count 5 | xargs -0 node deck.mjs add
```

---

## Agent Message Format

The plugin sends messages to the configured agent session (`agent:main:main` by default) in these formats:

**Swipe event:**
```
Swipe [email]: "email-abc123" → yes (deck: deck-live) payload:{"threadId":"..."}
```

**Need-cards signal:**
```
Swipe deck buffer low: 3 cards remaining. Generate 22 new cards now and add them to deck-live.
```

The agent parses these messages and dispatches accordingly. See `skill/SKILL.md` for the full dispatch table.
