import { createHash, randomUUID } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync, linkSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';

const TYPES = new Set(['email','discord','calendar','task','finance','reminder','question','suggestion','decision','evolution','preview']);
const stable = value => Array.isArray(value) ? value.map(stable) : value && typeof value === 'object' ? Object.fromEntries(Object.keys(value).sort().map(key => [key, stable(value[key])])) : value;
const digest = value => createHash('sha256').update(JSON.stringify(stable(value))).digest('hex');
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const stamp = () => new Date().toISOString();
const error = (status, message) => ({ status, body: { ok: false, error: message } });

export function revision(card) {
  const { revision: _ignored, ...data } = card;
  return digest(data);
}

function isCard(card) {
  return object(card) && typeof card.id === 'string' && card.id.length > 0 && card.id.length <= 256 && TYPES.has(card.type) && typeof card.prompt === 'string' && typeof card.yes === 'string' && object(card.payload);
}

export function createSwipeService({ canvasDir, receiptDir, notify, logger = console }) {
  const deckPath = join(canvasDir, 'deck.json');
  const logPath = join(canvasDir, 'swipe-log.jsonl');
  mkdirSync(receiptDir, { recursive: true, mode: 0o700 });
  const receiptId = (deckId, cardId, rev) => digest([deckId, cardId, rev]);
  const path = (id, suffix) => join(receiptDir, `${id}.${suffix}.json`);
  const logEvent = (id, event) => appendFileSync(join(receiptDir, `${id}.events.jsonl`), JSON.stringify({ ...event, at: stamp() }) + '\n', { mode: 0o600 });
  const readDeck = () => JSON.parse(readFileSync(deckPath, 'utf8'));
  const readReceipt = id => {
    const approval = JSON.parse(readFileSync(path(id, 'approval'), 'utf8'));
    const outcome = existsSync(path(id,'outcome')) ? JSON.parse(readFileSync(path(id,'outcome'),'utf8')) : null;
    const eventsPath = join(receiptDir, `${id}.events.jsonl`);
    const events = existsSync(eventsPath) ? readFileSync(eventsPath,'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line)) : [];
    return { receiptId: id, answer: approval.answer, status: outcome?.status ?? events.at(-1)?.status ?? (approval.answer === 'no' ? 'rejected' : 'dispatch_pending'), ...(outcome ? { outcome } : {}) };
  };
  function visibleDeck() {
    const deck = readDeck();
    if (!object(deck) || typeof deck.id !== 'string' || !Array.isArray(deck.cards)) throw new Error('Invalid deck');
    return { ...deck, cards: deck.cards.filter(isCard).filter(c => !existsSync(path(receiptId(deck.id,c.id,revision(c)), 'approval'))).map(c => ({ ...c, revision: revision(c) })) };
  }
  function removeCard(deckId, id, rev) {
    const deck = readDeck(); // preserve unrelated cards added since approval
    if (deck.id !== deckId) return;
    deck.cards = deck.cards.filter(c => c.id !== id || revision(c) !== rev);
    const tmp = join(canvasDir, `.deck-${randomUUID()}.tmp`);
    writeFileSync(tmp, JSON.stringify(deck,null,2), {mode:0o600});
    renameSync(tmp, deckPath);
  }
  async function submit(body) {
    if (!object(body) || Object.keys(body).some(key => !['deckId','cardId','revision','answer'].includes(key)) || typeof body.deckId !== 'string' || typeof body.cardId !== 'string' || !/^[a-f0-9]{64}$/.test(body.revision ?? '') || !['yes','no'].includes(body.answer)) return error(400,'Invalid swipe; expected deckId, cardId, revision and yes/no answer');
    const id = receiptId(body.deckId,body.cardId,body.revision);
    const reserved = path(id,'approval');
    if (existsSync(reserved)) {
      const receipt = readReceipt(id);
      return receipt.answer === body.answer ? {status:receipt.status === 'delivery_unknown' ? 502 : 200,body:{ok:receipt.status !== 'delivery_unknown',duplicate:true,...receipt}} : error(409,'This card revision already has a different decision');
    }
    const deck = readDeck();
    const card = deck.id === body.deckId && Array.isArray(deck.cards) ? deck.cards.find(c => isCard(c) && c.id === body.cardId && revision(c) === body.revision) : null;
    if (!card) return error(409,'Card changed or is no longer available; refresh and review');
    const approval = { receiptId:id, deckId:deck.id, cardId:card.id, revision:body.revision, answer:body.answer, type:card.type, prompt:card.prompt, payload:card.payload, approvedCard:card, receivedAt:stamp(), timestamp:stamp() };
    // Write the reservation before dispatch; exclusive creation prevents replay across processes.
    const candidate = join(receiptDir, `.approval-${randomUUID()}.tmp`);
    writeFileSync(candidate, JSON.stringify(approval,null,2), {flag:'wx',mode:0o600});
    try { linkSync(candidate,reserved); }
    catch (err) { if (err.code === 'EEXIST') return submit(body); throw err; }
    finally { unlinkSync(candidate); }
    appendFileSync(logPath,JSON.stringify({deckId:approval.deckId,cardId:approval.cardId,type:approval.type,prompt:approval.prompt,payload:approval.payload,answer:approval.answer,receiptId:id,receivedAt:approval.receivedAt,timestamp:approval.timestamp})+'\n',{mode:0o600});
    try { removeCard(deck.id,card.id,body.revision); } catch (err) { logger.warn(`[swipe-deck] card cleanup failed: ${err.message}`); }
    if (body.answer === 'no') {
      // Feedback only: never notify an execution agent or mutate the underlying domain object.
      logEvent(id,{status:'rejected'});
      return {status:200,body:{ok:true,...readReceipt(id)}};
    }
    logEvent(id,{status:'dispatch_pending'});
    try {
      await notify(`SIEVE_APPROVAL ${JSON.stringify({receiptId:id,deckId:deck.id,cardId:card.id,revision:body.revision,answer:'yes',card})}`);
      logEvent(id,{status:'dispatched'});
      return {status:200,body:{ok:true,...readReceipt(id)}};
    } catch (err) {
      // Delivery may have happened before an error. Never retry automatically.
      logEvent(id,{status:'delivery_unknown'});
      logger.warn(`[swipe-deck] notification delivery unknown for ${id}: ${err.message}`);
      return {status:502,body:{ok:false,...readReceipt(id),error:'Delivery uncertain; do not reapprove. Check the receipt.'}};
    }
  }
  return {visibleDeck,submit,readReceipt};
}
