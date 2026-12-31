#!/usr/bin/env node
/**
 * reservoir.mjs — Infinite card reservoir for the swipe deck
 *
 * Generates candidate cards from four sources:
 *   1. Workspace scan — TODO items, stale configs, optimization opportunities
 *   2. Swipe history — capability gaps, patterns worth evolving
 *   3. Self-audit — past failures, hallucinations, missing capabilities
 *   4. Internet research — new tools, APIs, integrations (requires agent LLM call)
 *
 * Usage:
 *   node reservoir.mjs fill [--target 20]   — top up reservoir to target count
 *   node reservoir.mjs draw [--count 5]     — pull cards from reservoir, remove them
 *   node reservoir.mjs list                 — print current reservoir
 *   node reservoir.mjs count                — print count only
 *
 * Reservoir file: memory/reservoir.json
 * Cards are pre-generated and wait to be drawn into the live deck.
 */

import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

const WORKSPACE = join(process.env.HOME, '.openclaw/workspace');
const RESERVOIR_PATH = join(WORKSPACE, 'memory/reservoir.json');
const TODO_PATH = join(WORKSPACE, 'TODO.md');
const SWIPE_LOG = join(process.env.HOME, '.openclaw/canvas/swipe-log.jsonl');
const HALLUCINATION_LOG = join(WORKSPACE, 'memory/hallucination-log.jsonl');
const PREFERENCES_PATH = join(WORKSPACE, 'memory/preferences.json');

function loadReservoir() {
  if (!existsSync(RESERVOIR_PATH)) return { cards: [], lastFilled: null };
  try { return JSON.parse(readFileSync(RESERVOIR_PATH, 'utf8')); }
  catch { return { cards: [], lastFilled: null }; }
}

function saveReservoir(r) {
  r.lastFilled = new Date().toISOString();
  writeFileSync(RESERVOIR_PATH, JSON.stringify(r, null, 2));
}

function loadTodo() {
  if (!existsSync(TODO_PATH)) return '';
  return readFileSync(TODO_PATH, 'utf8');
}

function loadSwipes() {
  if (!existsSync(SWIPE_LOG)) return [];
  return readFileSync(SWIPE_LOG, 'utf8')
    .split('\n').filter(Boolean)
    .map(l => { try { return JSON.parse(l); } catch { return null; } })
    .filter(Boolean);
}

function loadHallucinations() {
  if (!existsSync(HALLUCINATION_LOG)) return [];
  return readFileSync(HALLUCINATION_LOG, 'utf8')
    .split('\n').filter(Boolean)
    .map(l => { try { return JSON.parse(l); } catch { return null; } })
    .filter(Boolean);
}

function loadPreferences() {
  if (!existsSync(PREFERENCES_PATH)) return { patterns: {} };
  try { return JSON.parse(readFileSync(PREFERENCES_PATH, 'utf8')); }
  catch { return { patterns: {} }; }
}

function uid() {
  return 'res-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 7);
}

// --- Source 1: Workspace scan ---
function scanWorkspace() {
  const cards = [];
  const todo = loadTodo();

  // Find incomplete TODO items in Someday that could be broken down
  const somedayMatch = todo.match(/## Someday\n([\s\S]*?)(?=\n## |$)/);
  if (somedayMatch) {
    const items = somedayMatch[1].match(/^- \[ \] .+$/gm) || [];
    for (const item of items) {
      const text = item.replace(/^- \[ \] /, '').replace(/ — .+$/, '').slice(0, 100);
      cards.push({
        id: uid(),
        type: 'suggestion',
        prompt: `Break down "${text}" into actionable next steps?`,
        yes: 'Break down',
        priority: 3,
        payload: { action: `decompose-todo`, description: text, source: 'workspace-scan' },
      });
    }
  }

  // Pending follow-ups that might be stale
  const followups = todo.match(/## Pending Follow-ups\n([\s\S]*?)(?=\n## |$)/);
  if (followups) {
    const items = followups[1].match(/^- \[ \] .+$/gm) || [];
    for (const item of items) {
      const text = item.replace(/^- \[ \] /, '').slice(0, 100);
      cards.push({
        id: uid(),
        type: 'task',
        prompt: `Follow up: ${text}?`,
        yes: 'Draft follow-up',
        priority: 5,
        payload: { description: text, source: 'workspace-scan' },
      });
    }
  }

  return cards;
}

// --- Source 2: Swipe history analysis ---
function scanSwipeHistory() {
  const cards = [];
  const swipes = loadSwipes();
  const prefs = loadPreferences();

  // Find patterns with high no-rate → suggest stopping those card types
  for (const [key, pattern] of Object.entries(prefs.patterns || {})) {
    if (!pattern || pattern.totalSwipes < 5) continue;
    const mean = pattern.alpha / (pattern.alpha + pattern.beta);

    // High rejection rate → evolution card
    if (mean < 0.3 && !pattern.accepted) {
      cards.push({
        id: uid(),
        type: 'evolution',
        prompt: `Suppress proposal "${pattern.description}" without asking? (${Math.round((1-mean)*100)}% rejection rate)`,
        yes: 'Suppress proposal',
        priority: 4,
        payload: { mutationId: `suppress-proposals-${key}`, action: `reduce display of ${pattern.description} proposals; no underlying action`, patternKey: key, source: 'swipe-history' },
      });
    }

    // High acceptance rate → evolution card for prioritizing proposals
    if (mean > 0.85 && !pattern.accepted) {
      cards.push({
        id: uid(),
        type: 'evolution',
        prompt: `Prioritize proposals for "${pattern.description}"? (${Math.round(mean*100)}% acceptance rate)`,
        yes: 'Prioritize proposals',
        priority: 4,
        payload: { mutationId: `boost-${key}`, action: `boost display priority for ${pattern.description} proposals; no underlying action`, patternKey: key, source: 'swipe-history' },
      });
    }
  }

  // Detect capability gaps — cards that were swiped yes but couldn't be executed
  // (would need execution failure tracking — placeholder for now)

  return cards;
}

// --- Source 3: Self-audit ---
function scanSelfAudit() {
  const cards = [];
  const hallucinations = loadHallucinations();

  // Recent hallucinations → suggest guardrails
  const recent = hallucinations.filter(h => {
    const age = (Date.now() - new Date(h.timestamp || h.ts || 0).getTime()) / (1000*60*60*24);
    return age < 14;
  });

  for (const h of recent.slice(-3)) {
    const desc = (h.description || h.desc || 'unknown error').slice(0, 80);
    cards.push({
      id: uid(),
      type: 'suggestion',
      prompt: `Build a guardrail for: "${desc}"?`,
      yes: 'Build it',
      priority: 4,
      payload: { action: 'build-guardrail', description: desc, source: 'self-audit' },
    });
  }

  return cards;
}

// --- Source 4: Internet research ideas (static templates — actual search done by agent) ---
function scanResearchIdeas() {
  const ideas = [
    { prompt: 'Search ClawHub for new skills that match your current workflows?', action: 'clawhub-search', priority: 3 },
    { prompt: 'Research free APIs for package tracking (UPS/USPS/FedEx)?', action: 'research-package-tracking', priority: 3 },
    { prompt: 'Look for ways to automate DMV registration renewal?', action: 'research-dmv-automation', priority: 3 },
    { prompt: 'Research iOS Shortcuts that could extend your phone automation?', action: 'research-shortcuts', priority: 3 },
    { prompt: 'Find browser-automatable bill pay options for recurring bills?', action: 'research-bill-automation', priority: 3 },
    { prompt: 'Research free home insurance comparison tools?', action: 'research-insurance-comparison', priority: 3 },
    { prompt: 'Look for better email triage patterns used by other AI agents?', action: 'research-email-triage', priority: 3 },
    { prompt: 'Search for Discord bot capabilities that could improve forum auditing?', action: 'research-discord-bots', priority: 3 },
    { prompt: 'Research automated document OCR + filing pipelines?', action: 'research-ocr-pipeline', priority: 3 },
    { prompt: 'Find tools for tracking home maintenance schedules automatically?', action: 'research-home-maintenance', priority: 3 },
    { prompt: 'Research calendar optimization — auto-block focus time around meetings?', action: 'research-calendar-optimization', priority: 3 },
    { prompt: 'Look for HPLC method development tools that could help Dayana?', action: 'research-hplc-tools', priority: 3 },
    { prompt: 'Research financial tracking integrations (bank API, Plaid, etc.)?', action: 'research-financial-tracking', priority: 3 },
    { prompt: 'Search for ways to auto-generate daily briefings from multiple data sources?', action: 'research-briefings', priority: 3 },
    { prompt: 'Look into automated health reward tracking for UHC?', action: 'research-uhc-automation', priority: 3 },
  ];

  // Return shuffled subset so each fill gets different ideas
  const shuffled = ideas.sort(() => Math.random() - 0.5);
  return shuffled.slice(0, 5).map(idea => ({
    id: uid(),
    type: 'suggestion',
    prompt: idea.prompt,
    yes: 'Research',
    priority: idea.priority,
    payload: { action: idea.action, source: 'internet-research' },
  }));
}


// --- Main ---
const [,, cmd, ...args] = process.argv;

function parseArg(name, fallback) {
  const idx = args.indexOf(`--${name}`);
  if (idx === -1) return fallback;
  return parseInt(args[idx + 1]) || fallback;
}

switch (cmd) {
  case 'fill': {
    const target = parseArg('target', 20);
    const reservoir = loadReservoir();
    const existingIds = new Set(reservoir.cards.map(c => c.id));
    const existingPrompts = new Set(reservoir.cards.map(c => c.prompt));

    if (reservoir.cards.length >= target) {
      console.log(`Reservoir already at ${reservoir.cards.length}/${target}. No fill needed.`);
      break;
    }

    // Gather candidates from all sources
    const candidates = [
      ...scanWorkspace(),
      ...scanSwipeHistory(),
      ...scanSelfAudit(),
      ...scanResearchIdeas(),
    ];

    // Deduplicate by prompt text (fuzzy — exact match only for now)
    const fresh = candidates.filter(c =>
      !existingIds.has(c.id) && !existingPrompts.has(c.prompt)
    );

    // Fill up to target
    const needed = target - reservoir.cards.length;
    const toAdd = fresh.slice(0, needed);
    reservoir.cards.push(...toAdd);
    saveReservoir(reservoir);
    console.log(`Added ${toAdd.length} card(s) to reservoir. Total: ${reservoir.cards.length}/${target}`);
    break;
  }

  case 'draw': {
    const count = parseArg('count', 5);
    const reservoir = loadReservoir();
    if (reservoir.cards.length === 0) {
      console.log('Reservoir empty. Run fill first.');
      console.log('[]');
      break;
    }
    // Draw highest priority first
    reservoir.cards.sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0));
    const drawn = reservoir.cards.splice(0, count);
    saveReservoir(reservoir);
    console.log(JSON.stringify(drawn));
    break;
  }

  case 'list': {
    const reservoir = loadReservoir();
    console.log(JSON.stringify(reservoir, null, 2));
    break;
  }

  case 'count': {
    const reservoir = loadReservoir();
    console.log(reservoir.cards.length);
    break;
  }

  default:
    console.error('Usage: reservoir.mjs fill|draw|list|count [--target N] [--count N]');
    process.exit(1);
}
