#!/usr/bin/env node
/**
 * deck.mjs — Swipe deck card manager
 *
 * Usage:
 *   node deck.mjs refresh <type> <cards-json>   # Replace all cards of type with new set
 *   node deck.mjs add <cards-json>              # Add cards, skip duplicates by id
 *   node deck.mjs remove <type>                 # Remove all cards of a given type
 *   node deck.mjs list                          # Print current deck as JSON
 *
 * <cards-json> is a JSON array string: '[{"id":"...","type":"...","prompt":"...",...}]'
 */

import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const DECK_PATH = join(homedir(), ".openclaw", "canvas", "deck.json");
const DECK_ID   = "deck-live";

function load() {
  if (!existsSync(DECK_PATH)) {
    return { id: DECK_ID, title: "Inbox", cards: [] };
  }
  try {
    return JSON.parse(readFileSync(DECK_PATH, "utf8"));
  } catch {
    return { id: DECK_ID, title: "Inbox", cards: [] };
  }
}

function save(deck) {
  deck.cards.sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0));
  writeFileSync(DECK_PATH, JSON.stringify(deck, null, 2));
}

const [,, cmd, ...args] = process.argv;

switch (cmd) {
  case "refresh": {
    const [type, cardsJson] = args;
    if (!type || !cardsJson) { console.error("Usage: deck.mjs refresh <type> <cards-json>"); process.exit(1); }
    const newCards = JSON.parse(cardsJson);
    const deck = load();
    deck.cards = deck.cards.filter(c => c.type !== type);
    deck.cards.push(...newCards);
    save(deck);
    console.log(`Refreshed ${newCards.length} ${type} card(s). Total: ${deck.cards.length}`);
    break;
  }
  case "add": {
    const [cardsJson] = args;
    if (!cardsJson) { console.error("Usage: deck.mjs add <cards-json>"); process.exit(1); }
    const newCards = JSON.parse(cardsJson);
    const deck = load();
    const existingIds = new Set(deck.cards.map(c => c.id));
    const fresh = newCards.filter(c => !existingIds.has(c.id));
    deck.cards.push(...fresh);
    save(deck);
    console.log(`Added ${fresh.length} card(s) (${newCards.length - fresh.length} duplicate(s) skipped). Total: ${deck.cards.length}`);
    break;
  }
  case "remove": {
    const [type] = args;
    if (!type) { console.error("Usage: deck.mjs remove <type>"); process.exit(1); }
    const deck = load();
    const before = deck.cards.length;
    deck.cards = deck.cards.filter(c => c.type !== type);
    save(deck);
    console.log(`Removed ${before - deck.cards.length} ${type} card(s). Total: ${deck.cards.length}`);
    break;
  }
  case "list": {
    const deck = load();
    console.log(JSON.stringify(deck, null, 2));
    break;
  }
  default:
    console.error("Unknown command. Use: refresh | add | remove | list");
    process.exit(1);
}
