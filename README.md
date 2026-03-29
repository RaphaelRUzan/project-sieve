# Project Sieve

Tinder-style binary swipe deck — the exclusive interaction surface between Raph and his OpenClaw agent. Everything decomposes into yes/no.

## Structure

```
canvas/          → UI (vanilla JS, liquid glass CSS)
plugin/          → OpenClaw gateway plugin (swipe handler, deck server)
skill/           → Agent skill (card generation, dispatch rules)
scripts/         → CLI tools
  deck.mjs       → Deck management (add, refresh, remove cards)
  preference-engine.mjs → Thompson sampling preference learner
  reservoir.mjs  → Infinite card reservoir (never run dry)
```

## How it works

1. Agent generates cards from domains (email, calendar, tasks, finance, reminders)
2. Cards surface in the swipe UI at `localhost:18789/swipe-deck/`
3. Right swipe = "do it" → agent executes autonomously
4. Left swipe = "bad card" → preference engine learns to stop generating that pattern
5. Over time, deck trends toward zero as agent absorbs judgment patterns

## Key concepts

- **Cards are proposals.** The agent proposes; the swipe decides.
- **Yes = mandate to execute.** Agent must be able to fully handle it after swipe.
- **Left swipe = training signal.** Not "no" — "you shouldn't have asked."
- **Thompson sampling** with exponential decay learns preferences that evolve over time.
- **Reservoir** keeps the deck stocked from TODO decomposition, swipe pattern analysis, self-audit, and research ideas.
