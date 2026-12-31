# Preference Engine

## Overview

The preference engine learns Raph's decision patterns from swipe data and uses them to:
1. **Filter** — suppress card patterns that consistently get left-swiped
2. **Prioritize** — boost cards the agent knows least about (active learning)
3. **Evolve** — propose autonomy rules when confidence is high
4. **Adapt** — detect preference drift and re-explore when behavior changes

The goal: the deck converges toward zero cards. Early on, the agent surfaces everything and learns fast. Over time, only novel or ambiguous items make it through.

## Algorithm: Thompson Sampling with Exponential Decay

### Model

Each card pattern gets a Beta(α, β) distribution:

- **α** = decayed sum of yes-swipe weights
- **β** = decayed sum of left-swipe weights
- **Prior:** Beta(1, 1) = uniform (no assumptions about any new pattern)

### Decay

Every swipe's contribution decays exponentially:

```
weight = λ^(age_in_days)
λ = 0.5^(1/7) ≈ 0.905
```

Half-life: 7 days. A swipe from 7 days ago contributes half as much as today's. A swipe from 14 days ago contributes 25%. Old preferences fade unless reinforced by new swipes.

This makes preferences non-stationary — like YouTube recommendations, the model continuously adapts to changing behavior.

### Decision: Should This Become a Card?

```
sample = Beta(α, β).sample()
if sample > 0.3: SHOW card
if sample ≤ 0.3: SUPPRESS (don't surface)
```

Thompson sampling naturally balances exploration and exploitation:
- **Uncertain patterns** (wide distributions, few swipes) sometimes sample high → shown to gather more data
- **Confident yes-patterns** (α >> β) almost always sample high → consistently shown
- **Confident no-patterns** (β >> α) almost always sample low → suppressed
- **Medium patterns** are shown with probability proportional to their yes-rate

### Pattern Hierarchy

Patterns are hierarchical, learning at multiple levels simultaneously:

```
email                    → general email preference
email:statefarm.com      → State Farm emails specifically
email:noreply@github.com → GitHub notification emails

task                     → general task preference
task:insurance           → insurance-related tasks
task:maintenance         → home maintenance tasks
```

A swipe on a State Farm email updates both `email` and `email:statefarm.com`.

### Change Detection

Every analysis run compares the **recent window** (last 7 days) against the **lifetime model**:

```
recent_dist = Beta(prior + recent_yes, prior + recent_no)
lifetime_dist = Beta(α, β)
kl = KL_divergence(recent_dist, lifetime_dist)
if kl > 0.5: DRIFT DETECTED
```

When drift is detected:
1. Distribution is widened (α, β shrunk toward prior + recent data)
2. Pattern is re-explored (will start appearing in the deck again)
3. If the pattern had an accepted autonomy rule, an evolution card is generated asking whether to revoke it

## Commands

### `analyze`

Rebuilds the entire model from `swipe-log.jsonl`. Run every heartbeat.

```bash
node preference-engine.mjs analyze
# Output: "Analyzed 64 swipes → 16 patterns (2 proposable, 0 drifting)"
```

### `should-card <key>`

Samples from the pattern's Beta distribution. Exit code indicates decision.

```bash
node preference-engine.mjs should-card "email:noreply.github.com"
# Output: "SUPPRESS (sample=0.142, α=1.23, β=8.47)"
# Exit 1 = don't card it

node preference-engine.mjs should-card "email:statefarm.com"
# Output: "SHOW (sample=0.783, α=5.62, β=1.89)"
# Exit 0 = card it
```

### `evolve`

Generates evolution cards for patterns with high confidence (>85% mean) that don't already have accepted rules. Also generates drift alerts for patterns where behavior is changing.

```bash
node preference-engine.mjs evolve
# Output: "Generated 2 evolution card(s)."
```

Card types generated:
- **Suppress proposal proposal** — pattern mean < 0.15 (85%+ rejection rate)
- **Auto-prioritize proposal** — pattern mean > 0.85 (85%+ acceptance rate)
- **Drift alert** — accepted rule but recent behavior diverging

Max 3 evolution cards per cycle to prevent spam.

### `priorities`

Returns uncertainty-boosted priority adjustments as JSON. Cards the model knows least about get boosted priority — active learning.

```bash
node preference-engine.mjs priorities
# {
#   "email:github.com": { "uncertaintyBoost": 3, "engagementBoost": 0, "totalBoost": 3 },
#   "task:insurance": { "uncertaintyBoost": 1, "engagementBoost": 2, "totalBoost": 3 }
# }
```

### `dump`

Prints the full model with computed statistics.

```bash
node preference-engine.mjs dump
# Full JSON with α, β, mean, variance, uncertainty, sample for each pattern
```

## Model File

Location: `~/.openclaw/workspace/memory/preferences.json`

```json
{
  "version": 2,
  "lastAnalyzed": "2026-03-27T05:00:00.000Z",
  "totalSwipes": 64,
  "patterns": {
    "email:statefarm.com": {
      "patternKey": "email:statefarm.com",
      "description": "emails from statefarm.com",
      "domain": "email",
      "alpha": 5.62,
      "beta": 1.89,
      "totalSwipes": 8,
      "recentYes": 3,
      "recentNo": 0,
      "lastSwipe": "2026-03-27T04:30:00.000Z",
      "accepted": false,
      "acceptedAt": null,
      "changeDetected": false,
      "klDivergence": 0.12
    }
  }
}
```

## Integration with Card Generation

During heartbeat card generation, the agent should:

1. For each potential card, extract its pattern key
2. Run `should-card <key>` — if exit 1, skip displaying the proposal only; do not execute an underlying action
3. Run `priorities` — apply uncertainty/engagement boosts to card priority
4. Generate the card with adjusted priority

This means:
- New, unknown patterns always get through (exploration)
- Patterns Raph consistently rejects stop appearing
- Patterns Raph consistently accepts get higher priority
- The deck gets leaner and more relevant over time

**Authorization boundary:** a preference score is not approval to archive, decline, send, pay, or perform any other action. Suppression affects only presentation; any standing permission needs a separately reviewed, explicitly scoped rule.
