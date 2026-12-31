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

GET `/deck.json` includes a server-computed `revision` fingerprint on each visible card. Submit only the displayed card ID, exact revision, deck ID and explicit answer:

```json
{"deckId":"deck-live","cardId":"email-abc123","revision":"<64 hex digits>","answer":"yes"}
```

Unexpected fields (including client-supplied type/payload), invalid answers, and stale cards are rejected. The gateway resolves the exact canonical card, reserves a unique receipt before dispatch, and deduplicates replay of the same revision; a contradictory repeat returns 409. A left swipe logs feedback only; it never dispatches an execution request. A right swipe sends one canonical `SIEVE_APPROVAL <JSON>` notification. A dispatch failure is `delivery_unknown`, not success or permission to retry. Receipt IDs are SHA-256 hashes of deck ID, card ID and revision.

The response contains `ok`, `receiptId`, `answer`, and `status` (`rejected`, `dispatch_pending`, `dispatched`, `delivery_unknown`, or an executor-reported terminal outcome). A notification only proves dispatch, never task completion. The authenticated `GET /swipe-deck/receipts/<receiptId>` reports the current receipt; the executor records the actual outcome with `scripts/receipt.mjs finish <id> <completed|failed|blocked|unknown> "non-sensitive evidence"`. Receipt files live under `~/.openclaw/workspace/memory/swipe-receipts`, outside the static canvas directory.

Older native user-action message paths must not bypass the canonical `/submit` route. The gateway still relies on the OpenClaw plugin's configured authentication; cross-process deck writers and exactly-once domain execution need further integration validation.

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

**Approved swipe event:**
```
SIEVE_APPROVAL {"receiptId":"...","deckId":"deck-live","cardId":"email-abc123","revision":"...","answer":"yes","card":{...}}
```
Left-swipes emit no execution event. The agent records an actual terminal outcome through `receipt.mjs` after checking the underlying action.

**Need-cards signal:**
```
Swipe deck buffer low: 3 cards remaining. Generate 22 new cards now and add them to deck-live.
```

The agent parses these messages and dispatches accordingly. See `skill/SKILL.md` for the full dispatch table.
