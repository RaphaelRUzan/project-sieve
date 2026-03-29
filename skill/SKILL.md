---
name: swipe-deck
description: >
  The swipe deck is Raph's exclusive interaction surface. Generate, prioritize, and
  dispatch cards for all domains: email, Discord, calendar, finance, tasks, decisions,
  evolution, reminders, and agent questions. Use for any interaction requiring Raph's
  attention or a yes/no response. NOT for: internal agent operations Raph doesn't need to see.
user-invocable: true
---

# Swipe Deck — Primary Interface

The deck at http://127.0.0.1:18789/swipe-deck/ is how Raph governs everything.
Keep it stocked. Prioritize ruthlessly. Every swipe is a signal.

---

## The Prime Rule: Everything Is Binary

The deck is Raph's only interface. There is no chat, no Discord fallback, no text input.
**Every interaction must decompose into yes/no choices.**

Never ask an open question. Instead:
1. Make a specific proposal
2. Surface it as a `preview` card for approval
3. If rejected → add binary revision cards ("Make it shorter?", "Change tone?")
4. Each yes on a revision → regenerate → new preview card

```
agent drafts email
  → preview card: "Reply: 'Got it, following up Friday.'"  yes=Send / no=Revise
  → if no: question cards for each possible revision
  → each yes → regenerate → new preview card
```

---

## Card Schema

```json
{
  "id": "<type>-<unique-id>",
  "type": "<see types below>",
  "prompt": "One clear question or statement",
  "body": "optional — draft text, details, or preview content",
  "meta": "optional context line",
  "yes": "Action label",
  "no": "Action label",
  "priority": 1-10,
  "payload": { ...type-specific data for dispatch }
}
```

Use `body` for any content Raph needs to read before deciding — email drafts, event details, finance summaries.

**Priority scale:**
- 9–10: Time-sensitive (bill due, urgent message, breaking decision)
- 6–8:  Actionable today
- 3–5:  Queue for later
- 1–2:  Low-signal / nice-to-know

---

## Card Types & Dispatch

### `email`
```
yes: "Reply"      → draft and send a reply
no:  "Archive"    → mark read and archive
payload: { threadId, subject, from }
```

### `discord`
```
yes: "Reply"      → draft a reply to the message
no:  "Skip"       → acknowledge, no action
payload: { channelId, messageId, channel }
```

### `calendar`
```
yes: "Accept"     → confirm/add the event
no:  "Decline"    → decline or remove
payload: { eventId, time, title }
```

### `finance`
```
yes: "Flag"       → mark for review / investigate
no:  "OK"         → mark as expected, no action
payload: { amount, merchant, category }
```

### `task`
```
yes: "Do it"      → schedule or execute the task
no:  "Drop"       → remove from queue
payload: { taskId, description }
```

### `decision`
```
yes: "Approve"    → proceed with the proposal
no:  "Reject"     → drop or revisit later
payload: { context, options }
```

### `evolution`
```
yes: "Apply"      → apply the genome mutation
no:  "Reject"     → discard the mutation
payload: { mutationId, description, fitnessScore }
```

### `reminder`
```
yes: "Done"       → mark complete
no:  "Snooze"     → push back 24h
payload: { reminderId, originalDue }
```

### `question`
```
yes: "Yes"        → affirmative answer
no:  "No"         → negative answer
payload: { context }
```

### `suggestion`
```
yes: "Do it"      → agent proceeds with the suggestion
no:  "Skip"       → agent drops it
payload: { action, context }
```

### `preview`
```
yes: "Send" / "Approve" / "Confirm"  → execute the proposed action
no:  "Revise"                        → add binary revision cards to the deck
body: the draft or content to review
payload: { action, context, draftId }
```
Used any time the agent has produced something that needs approval before executing.
On "no": add 2–4 specific `question` cards targeting likely revisions — never ask "what do you want changed?"

---

## Writing Cards

Write to `~/.openclaw/canvas/deck.json`. New cards appear within 4 seconds.
The UI sorts by `priority` descending — highest priority always on top.

```bash
cat > ~/.openclaw/canvas/deck.json << 'EOF'
{
  "id": "deck-live",
  "title": "Inbox",
  "cards": [...]
}
EOF
```

**Always use `"id": "deck-live"`** — this is the persistent live deck.
Add new cards by reading the current file, appending to the array, and writing it back.
Remove cards that have been swiped (they're in seenIds client-side, but clean up the file too).

---

## Card Generation — When to Surface What

### On heartbeat
- Check Gmail for unread threads needing response → `email` cards
- Check Discord #manager for unread messages → `discord` cards
- Check calendar for events in next 24h needing confirmation → `calendar` cards
- Check for overdue reminders → `reminder` cards

### On finance signals
- Unusual transactions → `finance` cards (priority 8)
- Bills due within 3 days → `finance` cards (priority 9)

### Proactively
- Surface pending tasks when deck runs low → `task` cards
- Propose evolution mutations after fitness scoring → `evolution` cards
- Ask clarifying questions when context is needed → `question` cards
- Make suggestions when agent identifies an opportunity → `suggestion` cards

---

## Dispatch on Swipe

Every swipe arrives as:
```
Swipe [type]: "<cardId>" → yes/no (deck: deck-live) payload:{...}
```

**"no" is a real signal.** It means one of two things — interpret from context:
1. **Negative assertion** — the thing is false or won't happen. Act on that reality. ("Is the car accessible?" → no → the car is NOT accessible, generate an action card.)
2. **Bad card** — the card was irrelevant or wrong. Note it, stop generating similar cards.

**React within seconds.** Add follow-up cards immediately after receiving a swipe. Don't wait for the next heartbeat.

**Buffer signal:** When you receive `"Swipe deck buffer low: N cards remaining. Generate X new cards now"` — drop everything and write a batch of X cards immediately using `deck.mjs add`. Pull from all domains. Priority-sort them. The deck must never run dry.

**Dispatch table:**

| type | yes | no |
|------|-----|----|
| email | Draft + send reply to `payload.threadId` | Archive thread |
| discord | Draft + send reply to `payload.messageId` in `payload.channelId` | No action |
| calendar | Accept event `payload.eventId` | Decline event |
| finance | Write flag to finance log | Mark OK in finance log |
| task | Schedule or execute `payload.taskId` | Remove from task queue |
| decision | Proceed with proposal | Log rejection, revisit criteria |
| evolution | Apply mutation `payload.mutationId` | Discard mutation |
| reminder | Mark `payload.reminderId` complete | Snooze 24h |
| question | Record yes answer with context | Record no answer with context |
| suggestion | Execute `payload.action` | Log skip |

---

## Learning from Swipes

After every 20 swipes, read `~/.openclaw/canvas/swipe-log.jsonl` and extract patterns:
- Which types get yes vs no most often
- Which senders/sources Raph prioritizes
- Time-of-day patterns
- Topics that consistently get archived/dropped

Write insights to memory as preference signals, not raw data. Use them to:
- Generate fewer low-signal cards
- Prioritize cards Raph is likely to engage with
- Pre-draft better replies for email/discord cards
