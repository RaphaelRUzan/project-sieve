#!/usr/bin/env node
/**
 * Preference Engine v2 — Thompson Sampling with Decay
 *
 * Each card pattern gets a Beta(α, β) distribution:
 *   α = decayed count of "yes" swipes
 *   β = decayed count of "no" swipes
 *
 * To decide whether to surface a card, sample from Beta(α, β).
 * High sample → show card. Low sample → suppress proposal.
 *
 * Decay: every day, α and β shrink by factor λ (half-life 7 days).
 * This means old preferences fade unless reinforced.
 *
 * Change detection: compare recent window (7 days) against lifetime.
 * KL divergence above threshold → changepoint → widen distribution (re-explore).
 *
 * Usage:
 *   node preference-engine.mjs analyze    — update model from swipe log
 *   node preference-engine.mjs should-card <patternKey>  — sample: should this become a card? (exit 0=yes, 1=no)
 *   node preference-engine.mjs evolve     — generate evolution cards for high-confidence patterns
 *   node preference-engine.mjs priorities — output uncertainty-boosted priority adjustments
 *   node preference-engine.mjs dump       — print current model
 */

import { readFileSync, writeFileSync, existsSync } from 'fs';
import { execSync } from 'child_process';
import { join } from 'path';

const SWIPE_LOG = join(process.env.HOME, '.openclaw/canvas/swipe-log.jsonl');
const MODEL_FILE = join(process.env.HOME, '.openclaw/workspace/memory/preferences.json');
const DECK_SCRIPT = join(process.env.HOME, '.openclaw/workspace/scripts/deck.mjs');

// --- Config ---
const HALF_LIFE_DAYS = 7;
const LAMBDA = Math.pow(0.5, 1 / HALF_LIFE_DAYS); // Daily decay factor ~0.905
const PRIOR_ALPHA = 1;           // Uninformative prior: Beta(1,1) = uniform
const PRIOR_BETA = 1;
const AUTO_HANDLE_THRESHOLD = 0.3;  // If sampled value < this, suppress proposal (don't card)
const EVOLVE_CONFIDENCE = 0.85;     // Propose autonomy rule when mean > this or < (1-this)
const MIN_SAMPLES = 3;              // Minimum total swipes before acting on a pattern
const RECENT_WINDOW_DAYS = 7;       // Window for change detection
const DRIFT_KL_THRESHOLD = 0.5;     // KL divergence threshold for changepoint
const MAX_EVOLUTION_CARDS = 3;

// --- Beta distribution utilities (no dependencies) ---

// Sample from Beta(a, b) using Jöhnk's algorithm for small params,
// or gamma-based method for larger ones
function gammaSample(shape) {
  // Marsaglia and Tsang's method
  if (shape < 1) {
    return gammaSample(shape + 1) * Math.pow(Math.random(), 1 / shape);
  }
  const d = shape - 1/3;
  const c = 1 / Math.sqrt(9 * d);
  while (true) {
    let x, v;
    do {
      x = randn();
      v = 1 + c * x;
    } while (v <= 0);
    v = v * v * v;
    const u = Math.random();
    if (u < 1 - 0.0331 * (x * x) * (x * x)) return d * v;
    if (Math.log(u) < 0.5 * x * x + d * (1 - v + Math.log(v))) return d * v;
  }
}

function randn() {
  // Box-Muller
  const u1 = Math.random();
  const u2 = Math.random();
  return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
}

function betaSample(alpha, beta) {
  const x = gammaSample(alpha);
  const y = gammaSample(beta);
  return x / (x + y);
}

function betaMean(alpha, beta) {
  return alpha / (alpha + beta);
}

function betaVariance(alpha, beta) {
  const ab = alpha + beta;
  return (alpha * beta) / (ab * ab * (ab + 1));
}

// Approximate KL divergence between two Beta distributions
// KL(P || Q) where P = Beta(a1,b1), Q = Beta(a2,b2)
function betaKL(a1, b1, a2, b2) {
  // Using digamma approximation: ψ(x) ≈ ln(x) - 1/(2x) for x > 1
  const psi = (x) => x > 1 ? Math.log(x) - 1/(2*x) : Math.log(x + 1) - 1/(2*(x+1)) - 1/(x*(x+1));
  const lnBeta = (a, b) => lgamma(a) + lgamma(b) - lgamma(a + b);

  return lnBeta(a2, b2) - lnBeta(a1, b1)
    + (a1 - a2) * psi(a1) + (b1 - b2) * psi(b1)
    + (a2 - a1 + b2 - b1) * psi(a1 + b1);
}

// Stirling's approximation for log-gamma
function lgamma(x) {
  if (x <= 0) return 0;
  return 0.5 * Math.log(2 * Math.PI / x) + x * (Math.log(x + 1/(12*x - 1/(10*x))) - 1);
}

// --- Pattern extraction ---
function extractPattern(entry) {
  const type = entry.type || 'unknown';
  const payload = entry.payload || {};
  const prompt = entry.prompt || '';

  if (type === 'email') {
    const from = payload.from || '';
    const domain = from.match(/@([\w.-]+)/)?.[1] || from.split('<')[0]?.trim() || from;
    return {
      domain: 'email',
      patternKey: `email:${domain}`,
      description: `emails from ${domain}`,
      hierarchy: ['email', `email:${domain}`],
    };
  }
  if (type === 'task') {
    // Extract category from prompt keywords
    const cats = ['insurance', 'dmv', 'health', 'finance', 'home', 'tax', 'maintenance'];
    const lower = prompt.toLowerCase();
    const cat = cats.find(c => lower.includes(c)) || 'general';
    return {
      domain: 'task',
      patternKey: `task:${cat}`,
      description: `${cat} tasks`,
      hierarchy: ['task', `task:${cat}`],
    };
  }
  if (type === 'finance') {
    const merchant = (payload.merchant || 'unknown').toLowerCase();
    return {
      domain: 'finance',
      patternKey: `finance:${merchant}`,
      description: `${merchant} transactions`,
      hierarchy: ['finance', `finance:${merchant}`],
    };
  }
  if (type === 'calendar') {
    const title = (payload.title || '').toLowerCase().replace(/[^a-z0-9 ]/g, '').trim();
    return {
      domain: 'calendar',
      patternKey: `calendar:${title}`,
      description: `"${title}" events`,
      hierarchy: ['calendar', `calendar:${title}`],
    };
  }
  if (type === 'reminder') {
    return {
      domain: 'reminder',
      patternKey: `reminder:general`,
      description: 'reminders',
      hierarchy: ['reminder'],
    };
  }
  return {
    domain: type,
    patternKey: `${type}:general`,
    description: `${type} cards`,
    hierarchy: [type],
  };
}

// --- Data I/O ---
function loadSwipes() {
  if (!existsSync(SWIPE_LOG)) return [];
  return readFileSync(SWIPE_LOG, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map(line => { try { return JSON.parse(line); } catch { return null; } })
    .filter(Boolean);
}

function loadModel() {
  if (!existsSync(MODEL_FILE)) {
    return { patterns: {}, lastAnalyzed: null, totalSwipes: 0, version: 2 };
  }
  const m = JSON.parse(readFileSync(MODEL_FILE, 'utf8'));
  if (m.version !== 2) {
    // Migrate from v1
    return { patterns: {}, lastAnalyzed: null, totalSwipes: 0, version: 2 };
  }
  return m;
}

function saveModel(model) {
  model.lastAnalyzed = new Date().toISOString();
  writeFileSync(MODEL_FILE, JSON.stringify(model, null, 2));
}

function daysSince(dateStr) {
  return Math.max(0, (Date.now() - new Date(dateStr).getTime()) / (1000 * 60 * 60 * 24));
}

// --- Commands ---

function analyze() {
  const swipes = loadSwipes();
  if (swipes.length === 0) {
    console.log('No swipes yet.');
    return;
  }

  const model = loadModel();
  // Reset all patterns and rebuild from scratch with decay
  const patterns = {};

  for (const swipe of swipes) {
    const { patternKey, description, domain, hierarchy } = extractPattern(swipe);
    const ts = swipe.timestamp || swipe.swipedAt || new Date().toISOString();
    const age = daysSince(ts);
    const weight = Math.pow(LAMBDA, age); // Exponential decay
    const isYes = (swipe.answer || swipe.direction || swipe.action) === 'yes';

    // Update all levels of hierarchy
    for (const key of hierarchy) {
      if (!patterns[key]) {
        patterns[key] = {
          patternKey: key,
          description: key === patternKey ? description : `${key} (category)`,
          domain,
          alpha: PRIOR_ALPHA,
          beta: PRIOR_BETA,
          totalSwipes: 0,
          recentYes: 0,
          recentNo: 0,
          lastSwipe: null,
          accepted: model.patterns[key]?.accepted || false,
          acceptedAt: model.patterns[key]?.acceptedAt || null,
        };
      }
      const p = patterns[key];
      if (isYes) p.alpha += weight;
      else p.beta += weight;
      p.totalSwipes++;

      // Track recent window
      if (age <= RECENT_WINDOW_DAYS) {
        if (isYes) p.recentYes++;
        else p.recentNo++;
      }
      if (!p.lastSwipe || ts > p.lastSwipe) p.lastSwipe = ts;
    }
  }

  // Change detection: compare recent window against lifetime
  for (const p of Object.values(patterns)) {
    if (p.totalSwipes < MIN_SAMPLES) continue;
    if (p.recentYes + p.recentNo < 2) continue; // Need recent data

    const recentAlpha = PRIOR_ALPHA + p.recentYes;
    const recentBeta = PRIOR_BETA + p.recentNo;
    const kl = Math.abs(betaKL(recentAlpha, recentBeta, p.alpha, p.beta));

    p.changeDetected = kl > DRIFT_KL_THRESHOLD;
    p.klDivergence = Math.round(kl * 1000) / 1000;

    // If changepoint detected, widen the distribution (reduce confidence, increase exploration)
    if (p.changeDetected) {
      // Shrink alpha and beta toward prior — effectively "forgetting" and re-exploring
      const shrink = 0.5;
      p.alpha = PRIOR_ALPHA + (p.alpha - PRIOR_ALPHA) * shrink;
      p.beta = PRIOR_BETA + (p.beta - PRIOR_BETA) * shrink;
      // But add recent data at full weight
      p.alpha += p.recentYes;
      p.beta += p.recentNo;
    }
  }

  model.patterns = patterns;
  model.totalSwipes = swipes.length;
  saveModel(model);

  const proposable = Object.values(patterns).filter(p =>
    p.totalSwipes >= MIN_SAMPLES && (betaMean(p.alpha, p.beta) > EVOLVE_CONFIDENCE || betaMean(p.alpha, p.beta) < (1 - EVOLVE_CONFIDENCE))
  );
  const drifting = Object.values(patterns).filter(p => p.changeDetected);

  console.log(`Analyzed ${swipes.length} swipes → ${Object.keys(patterns).length} patterns (${proposable.length} proposable, ${drifting.length} drifting)`);
}

function shouldCard(patternKey) {
  const model = loadModel();
  const p = model.patterns[patternKey];

  if (!p || p.totalSwipes < MIN_SAMPLES) {
    // Not enough data — always show card (explore)
    console.log(`SHOW (no data for ${patternKey})`);
    process.exit(0);
  }

  // If this pattern has an accepted autonomy rule and no drift, suppress proposal
  if (p.accepted && !p.changeDetected) {
    const mean = betaMean(p.alpha, p.beta);
    if (mean < (1 - EVOLVE_CONFIDENCE)) {
      // Strong no-pattern with accepted rule → suppress proposal
      console.log(`SUPPRESS (accepted rule, mean=${mean.toFixed(3)})`);
      process.exit(1);
    }
  }

  // Thompson sampling: draw from Beta(α, β)
  const sample = betaSample(p.alpha, p.beta);

  if (sample < AUTO_HANDLE_THRESHOLD) {
    console.log(`SUPPRESS (sample=${sample.toFixed(3)}, α=${p.alpha.toFixed(2)}, β=${p.beta.toFixed(2)})`);
    process.exit(1);
  } else {
    console.log(`SHOW (sample=${sample.toFixed(3)}, α=${p.alpha.toFixed(2)}, β=${p.beta.toFixed(2)})`);
    process.exit(0);
  }
}

function evolve() {
  const model = loadModel();
  const cards = [];

  for (const p of Object.values(model.patterns)) {
    if (p.totalSwipes < MIN_SAMPLES) continue;

    const mean = betaMean(p.alpha, p.beta);
    const variance = betaVariance(p.alpha, p.beta);

    // Propose autonomy for strong no-patterns (user almost always swipes no)
    if (mean < (1 - EVOLVE_CONFIDENCE) && !p.accepted && !p.changeDetected) {
      const noRate = Math.round((1 - mean) * 100);
      cards.push({
        id: `evo-${p.patternKey.replace(/[^a-z0-9]/gi, '-')}`,
        type: 'evolution',
        prompt: `I noticed you skip ${p.description} ${noRate}% of the time. Should I stop showing these?`,
        body: `Based on ${p.totalSwipes} swipes. This rule decays — if your behavior changes, I'll re-surface them.`,
        yes: 'Yes, show fewer of these',
        no: 'Keep asking me',
        priority: 5,
        payload: {
          mutationId: p.patternKey,
          action: `suppress proposal display for ${p.description}; no underlying action`,
          confidence: mean,
          totalSwipes: p.totalSwipes,
        },
      });
    }

    // Propose keeping high-engagement patterns prioritized
    if (mean > EVOLVE_CONFIDENCE && !p.accepted && !p.changeDetected && p.totalSwipes >= 5) {
      const yesRate = Math.round(mean * 100);
      cards.push({
        id: `evo-keep-${p.patternKey.replace(/[^a-z0-9]/gi, '-')}`,
        type: 'evolution',
        prompt: `You engage with ${p.description} ${yesRate}% of the time. Should I always prioritize these?`,
        body: `Based on ${p.totalSwipes} swipes. I'll boost their priority in the deck.`,
        yes: 'Yes, prioritize them',
        no: 'No, normal priority',
        priority: 5,
        payload: {
          mutationId: `boost:${p.patternKey}`,
          action: `boost priority for ${p.description}`,
          confidence: mean,
          totalSwipes: p.totalSwipes,
        },
      });
    }

    // Drift alert: accepted rule but behavior changing
    if (p.accepted && p.changeDetected) {
      cards.push({
        id: `drift-${p.patternKey.replace(/[^a-z0-9]/gi, '-')}`,
        type: 'evolution',
        prompt: `Your pattern on ${p.description} seems to be changing. Want me to start showing these again?`,
        body: `KL divergence: ${p.klDivergence}. Recent behavior differs from your historical pattern.`,
        yes: 'Yes, show them again',
        no: 'No, keep the rule',
        priority: 6,
        payload: {
          mutationId: `drift:${p.patternKey}`,
          action: `deactivate rule for ${p.description}`,
        },
      });
    }
  }

  if (cards.length === 0) {
    console.log('No evolution cards to generate.');
    return;
  }

  const capped = cards.slice(0, MAX_EVOLUTION_CARDS);
  const json = JSON.stringify(capped);
  try {
    execSync(`node ${DECK_SCRIPT} add '${json.replace(/'/g, "'\\''")}'`, { stdio: 'inherit' });
  } catch (e) {
    console.error('Failed to add evolution cards:', e.message);
  }
  console.log(`Generated ${capped.length} evolution card(s).`);
}

function priorities() {
  const model = loadModel();
  const boosts = {};

  for (const p of Object.values(model.patterns)) {
    if (p.totalSwipes < MIN_SAMPLES) continue;

    const variance = betaVariance(p.alpha, p.beta);
    const uncertainty = Math.sqrt(variance);

    // Uncertainty boost: cards we know least about should be shown more
    // Scale: 0 (very certain) to ~0.25 (completely uncertain)
    // Map to priority boost: 0 to +3
    const uncertaintyBoost = Math.round(uncertainty * 12);

    // Engagement boost: patterns with high yes-rate get +1-2
    const mean = betaMean(p.alpha, p.beta);
    const engagementBoost = mean > 0.7 ? 2 : mean > 0.5 ? 1 : 0;

    boosts[p.patternKey] = {
      uncertaintyBoost,
      engagementBoost,
      totalBoost: uncertaintyBoost + engagementBoost,
      mean: Math.round(mean * 100) / 100,
      uncertainty: Math.round(uncertainty * 1000) / 1000,
      totalSwipes: p.totalSwipes,
    };
  }

  console.log(JSON.stringify(boosts, null, 2));
}

function dump() {
  const model = loadModel();

  // Add computed stats
  for (const p of Object.values(model.patterns)) {
    p._mean = Math.round(betaMean(p.alpha, p.beta) * 1000) / 1000;
    p._variance = Math.round(betaVariance(p.alpha, p.beta) * 10000) / 10000;
    p._uncertainty = Math.round(Math.sqrt(betaVariance(p.alpha, p.beta)) * 1000) / 1000;
    p._sample = Math.round(betaSample(p.alpha, p.beta) * 1000) / 1000;
  }

  console.log(JSON.stringify(model, null, 2));
}

// --- Main ---
const cmd = process.argv[2];
const arg = process.argv[3];

if (cmd === 'analyze') analyze();
else if (cmd === 'should-card') {
  if (!arg) { console.error('Usage: should-card <patternKey>'); process.exit(2); }
  shouldCard(arg);
}
else if (cmd === 'evolve') evolve();
else if (cmd === 'priorities') priorities();
else if (cmd === 'dump') dump();
else {
  console.log('Usage: preference-engine.mjs <analyze|should-card|evolve|priorities|dump>');
  console.log('');
  console.log('Commands:');
  console.log('  analyze              Update model from swipe log (run every heartbeat)');
  console.log('  should-card <key>    Thompson sample: should this pattern become a card? (exit 0=yes, 1=no)');
  console.log('  evolve               Generate evolution cards for high-confidence or drifting patterns');
  console.log('  priorities           Output uncertainty-boosted priority adjustments as JSON');
  console.log('  dump                 Print full model with computed stats');
  process.exit(1);
}
