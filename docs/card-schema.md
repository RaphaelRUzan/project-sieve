# Card Schema

## Structure

```json
{
  "id": "email-abc123",
  "type": "email",
  "prompt": "Reply to State Farm about the claim update?",
  "body": "Optional — draft text, details, or preview content",
  "meta": "Optional context line (shown small at bottom)",
  "yes": "Reply",
  "priority": 8,
  "payload": {
    "threadId": "19abc...",
    "subject": "Claim Update",
    "from": "hayley@statefarm.com"
  }
}
```

## Fields

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `id` | string | ✅ | Unique identifier. Format: `<type>-<unique>`. Used for deduplication. |
| `type` | string | ✅ | Card type. Determines dispatch behavior. See types below. |
| `prompt` | string | ✅ | The proposal — always a question. Max 120 characters. |
| `body` | string | ❌ | Extended content — draft text, details, previews. Rendered in a scrollable area. |
| `meta` | string | ❌ | Context line shown at the bottom in small text. |
| `yes` | string | ✅ | Right-swipe action label. Must be an executable verb ("Reply", "Send", "Flag"). |
| `priority` | number | ✅ | 1–10. Determines sort order in deck. |
| `payload` | object | ✅ | Type-specific data the agent needs to execute the action. |

### Priority Scale

| Range | Meaning | Examples |
|-------|---------|---------|
| 9–10 | Time-sensitive, urgent | Bill due tomorrow, fraud alert, breaking decision |
| 6–8 | Actionable today | Email needing reply, task with deadline |
| 3–5 | Queue for later | Research ideas, optimization suggestions |
| 1–2 | Low-signal / nice-to-know | Capability proposals, minor cleanups |

## Card Types

### `email`
Surface unread emails requiring human judgment.

```json
{
  "id": "email-threadid123",
  "type": "email",
  "prompt": "Reply to Wells Fargo fraud alert?",
  "body": "Charge of $47.99 at unknown merchant flagged as suspicious",
  "yes": "Reply",
  "priority": 9,
  "payload": { "threadId": "19abc...", "subject": "Fraud Alert", "from": "alerts@wellsfargo.com" }
}
```

**Yes dispatch:** Draft reply → add `preview` card with `yes=Send`
**Left swipe (✕):** Learn to stop surfacing this sender/pattern

### `discord`
Unread Discord messages needing a response.

```json
{
  "id": "discord-msgid456",
  "type": "discord",
  "prompt": "Reply to question in #manager?",
  "yes": "Reply",
  "priority": 7,
  "payload": { "channelId": "123...", "messageId": "456...", "channel": "#manager", "author": "user123" }
}
```

**Yes dispatch:** Draft reply → add `preview` card
**Left swipe (✕):** Learn to stop surfacing this channel/pattern

### `calendar`
Events needing confirmation or action.

```json
{
  "id": "calendar-eventid789",
  "type": "calendar",
  "prompt": "Confirm Jesse visiting at 5pm tomorrow?",
  "yes": "Confirm",
  "priority": 8,
  "payload": { "eventId": "abc...", "title": "Jesse visiting", "time": "2026-03-29T17:00:00-07:00" }
}
```

**Yes dispatch:** Accept event via gog calendar
**Left swipe (✕):** Learn to stop surfacing this event type

### `task`
Overdue or actionable items from TODO.md.

```json
{
  "id": "task-insurance-quotes",
  "type": "task",
  "prompt": "Research insurance quotes from 3 carriers?",
  "yes": "Do it",
  "priority": 6,
  "payload": { "description": "Get insurance quotes from Progressive, Geico, State Farm" }
}
```

**Yes dispatch:** Execute task, update TODO.md
**Left swipe (✕):** Learn this task type isn't worth asking about

### `finance`
Unusual transactions, bills due, or charge changes.

```json
{
  "id": "finance-merchant-amt",
  "type": "finance",
  "prompt": "Flag $249.99 charge from unknown merchant?",
  "yes": "Flag",
  "priority": 8,
  "payload": { "amount": 249.99, "merchant": "UNKNOWN-MERCH", "category": "retail", "date": "2026-03-28" }
}
```

**Yes dispatch:** Append flag to `finance/flags.json`
**Left swipe (✕):** Learn about proposal relevance only; do not deem the transaction fine

### `reminder`
Overdue or due-today items from iOS Reminders.

```json
{
  "id": "reminder-abc",
  "type": "reminder",
  "prompt": "Mark 'Call dentist' as done?",
  "yes": "Done",
  "priority": 9,
  "payload": { "reminderId": "abc", "title": "Call dentist", "originalDue": "2026-03-27" }
}
```

**Yes dispatch:** Mark complete via create-reminder.sh
**Left swipe (✕):** Learn — bad reminder

### `question`
Agent needs a binary answer to proceed.

```json
{
  "id": "question-travel-dates",
  "type": "question",
  "prompt": "Should I book Guatemala flights for April 15-22?",
  "yes": "Yes",
  "priority": 7,
  "payload": { "context": "Dayana's visit planning" }
}
```

**Yes dispatch:** Record affirmative, proceed with pending action
**Left swipe (✕):** Learn — bad question

### `suggestion`
Agent proposes a proactive action or capability.

```json
{
  "id": "suggestion-package-tracking",
  "type": "suggestion",
  "prompt": "Build a pipeline for automatic package tracking?",
  "yes": "Build it",
  "priority": 3,
  "payload": { "action": "research-package-tracking", "context": "No current capability for tracking shipments" }
}
```

**Yes dispatch:** Execute `payload.action`
**Left swipe (✕):** Learn — stop suggesting this

### `decision`
Binary decision needed to unblock something.

```json
{
  "id": "decision-framework-choice",
  "type": "decision",
  "prompt": "Use React for the new dashboard?",
  "yes": "Approve",
  "priority": 7,
  "payload": { "context": "Dashboard rebuild", "options": ["React", "vanilla JS"] }
}
```

**Yes dispatch:** Approve, update relevant file
**Left swipe (✕):** Learn — bad framing

### `evolution`
Preference engine proposes a new autonomy rule.

```json
{
  "id": "evo-email-noreply",
  "type": "evolution",
  "prompt": "Show fewer no-reply email proposals? (94% rejection rate)",
  "body": "Based on 32 swipes. Rule decays if behavior changes.",
  "yes": "Show fewer",
  "priority": 5,
  "payload": { "mutationId": "email:noreply.com", "action": "reduce display of proposals from noreply domains; do not archive", "confidence": 0.94 }
}
```

**Yes dispatch:** Apply mutation — add standing rule
**Left swipe (✕):** Keep current behavior

### `preview`
Draft content awaiting approval before execution.

```json
{
  "id": "preview-email-reply-abc",
  "type": "preview",
  "prompt": "Send this reply to State Farm?",
  "body": "Got it. I'll send the title via UPS today. - Raphael Uzan",
  "yes": "Send",
  "priority": 8,
  "payload": { "action": "send-email", "threadId": "19abc...", "draftId": "draft-123" }
}
```

**Yes dispatch:** Execute the proposed action (send email, post message, etc.)
**Left swipe (✕):** Record feedback; keep draft unchanged and unsent.

## Card Quality Rules

A card must pass these checks before being added to the deck:

1. **Requires judgment** — The agent cannot answer this itself. If it can → don't card it, just do it.
2. **Fully executable** — After a yes-swipe, the agent can complete the action with no further human input. If it can't → make it a `suggestion` card to build the capability first.
3. **Prompt is a question** — Always phrased as a proposal. Yes confirms.
4. **Prompt ≤ 120 chars** — Use `body` for anything longer.
5. **Has payload** — The dispatch handler needs data to execute.
6. **Not a reminder or status check** — "Are you aware X?" or "Don't forget Y" are not cards. If it's information, the agent should act on it directly.

**Left swipe:** dismissal and preference learning only. Never use it as authority for the opposite action. Every side effect requires its own explicit approval.
