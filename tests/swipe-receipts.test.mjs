import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,readdirSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {createSwipeService,revision} from '../plugin/swipe-receipts.mjs';

function fixture(t,notify) {
 const home=mkdtempSync(join(tmpdir(),'sieve-test-'));t.after(()=>rmSync(home,{recursive:true,force:true}));
 const canvasDir=join(home,'.openclaw','canvas'),receiptDir=join(home,'.openclaw','workspace','memory','swipe-receipts');mkdirSync(canvasDir,{recursive:true});
 const card={id:'email-1',type:'email',prompt:'Draft reply?',yes:'Draft',priority:8,payload:{threadId:'safe'}};
 const other={id:'reminder-2',type:'reminder',prompt:'Mark complete?',yes:'Done',priority:7,payload:{reminderId:'safe'}};
 const setDeck=(cards=[card,other])=>writeFileSync(join(canvasDir,'deck.json'),JSON.stringify({id:'deck-live',cards}));setDeck();
 const calls=[];const service=createSwipeService({canvasDir,receiptDir,notify:notify??(async message=>{calls.push(message)}),logger:{warn(){}}});
 const request=(answer='yes')=>({deckId:'deck-live',cardId:card.id,revision:revision(card),answer});
 return {home,canvasDir,receiptDir,card,other,setDeck,service,calls,request};
}
test('left swipe is logged once, never dispatched, preserves unrelated card',async t=>{const f=fixture(t);const r=await f.service.submit(f.request('no'));assert.equal(r.body.status,'rejected');assert.equal(f.calls.length,0);assert.deepEqual(f.service.visibleDeck().cards.map(c=>c.id),[f.other.id]);const dup=await f.service.submit(f.request('no'));assert.equal(dup.body.duplicate,true);assert.equal(readFileSync(join(f.canvasDir,'swipe-log.jsonl'),'utf8').trim().split('\n').length,1);assert.equal((await f.service.submit(f.request('yes'))).status,409);});
test('approved right swipe dispatches the canonical payload and preserves receipt',async t=>{const f=fixture(t);const r=await f.service.submit(f.request());assert.equal(r.body.status,'dispatched');assert.equal(f.calls.length,1);const payload=JSON.parse(f.calls[0].slice('SIEVE_APPROVAL '.length));assert.deepEqual(payload.card,f.card);assert.equal(payload.receiptId,r.body.receiptId);assert.equal(f.service.readReceipt(payload.receiptId).status,'dispatched');assert.notEqual(f.service.readReceipt(payload.receiptId).status,'completed');});
test('reject stale revision, unexpected payload/type, invalid answer without side effects',async t=>{const f=fixture(t);assert.equal((await f.service.submit({...f.request(),payload:{threadId:'different'}})).status,400);assert.equal((await f.service.submit({...f.request(),answer:'maybe'})).status,400);f.setDeck([{...f.card,body:'changed'},f.other]);assert.equal((await f.service.submit(f.request())).status,409);assert.equal(f.calls.length,0);assert.equal(readdirSync(f.receiptDir).length,0);});
test('concurrent/retried approvals dispatch once',async t=>{let count=0,release;const f=fixture(t,async()=>{count++;await new Promise(r=>release=r)});const first=f.service.submit(f.request());const second=await f.service.submit(f.request());assert.equal(second.body.duplicate,true);assert.equal(second.body.status,'dispatch_pending');release();assert.equal((await first).body.status,'dispatched');assert.equal(count,1);});
test('uncertain delivery is not reported as success or automatically retried',async t=>{let count=0;const f=fixture(t,async()=>{count++;throw new Error('timeout')});const r=await f.service.submit(f.request());assert.equal(r.status,502);assert.equal(r.body.status,'delivery_unknown');assert.equal((await f.service.submit(f.request())).body.duplicate,true);assert.equal(count,1);});
test('same ID with genuinely different revision needs new approval',async t=>{const f=fixture(t);await f.service.submit(f.request('no'));const newCard={...f.card,body:'new draft'};f.setDeck([newCard,f.other]);assert.equal(f.service.visibleDeck().cards[0].revision,revision(newCard));assert.equal((await f.service.submit({...f.request(),revision:revision(newCard)})).body.status,'dispatched');});
test('executor CLI records terminal outcome once; no fabricated completion or rejection outcome',async t=>{const f=fixture(t);const r=await f.service.submit(f.request());const run=(...args)=>spawnSync(process.execPath,['scripts/receipt.mjs',...args],{env:{...process.env,HOME:f.home},encoding:'utf8'});assert.equal(run('finish',r.body.receiptId,'completed','provider receipt test-123').status,0);assert.equal(f.service.readReceipt(r.body.receiptId).status,'completed');assert.equal(run('finish',r.body.receiptId,'failed','overwrite').status,1);const no=await f.service.submit({deckId:'deck-live',cardId:f.other.id,revision:revision(f.other),answer:'no'});assert.equal(run('finish',no.body.receiptId,'completed','wrong').status,1);});
