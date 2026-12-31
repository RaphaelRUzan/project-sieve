import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Readable} from 'node:stream';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';

test('actual route registration and canonical HTTP approval flow (Node 24 TypeScript loading)',async t=>{
 const home=mkdtempSync(join(tmpdir(),'sieve-gateway-'));const old=process.env.HOME;process.env.HOME=home;t.after(()=>{process.env.HOME=old;rmSync(home,{recursive:true,force:true})});
 const canvas=join(home,'.openclaw','canvas');mkdirSync(canvas,{recursive:true});const card={id:'safe-1',type:'task',prompt:'Prepare a draft?',yes:'Draft',priority:1,payload:{description:'fixture'}};writeFileSync(join(canvas,'deck.json'),JSON.stringify({id:'deck-live',cards:[card]}));
 let route;const calls=[];const plugin=(await import('../plugin/index.ts')).default;plugin.register({registerHttpRoute:r=>route=r,logger:{info(){},warn(){}},runtime:{subagent:{run:async a=>calls.push(a)}}});assert.equal(route.auth,'plugin');
 async function req(method,url,body){const stream=Readable.from(body?[JSON.stringify(body)]:[]);stream.method=method;stream.url=url;let code,out;const res={writeHead:c=>{code=c},end:data=>{out=data}};await route.handler(stream,res);return {code,body:out?JSON.parse(out):null};}
 const get=await req('GET','/swipe-deck/deck.json');assert.equal(get.code,200);const revision=get.body.cards[0].revision;const invalid=await req('POST','/swipe-deck/submit',{deckId:'deck-live',cardId:card.id,revision,answer:'yes',payload:{description:'different'}});assert.equal(invalid.code,400);assert.equal(calls.length,0);const submit=await req('POST','/swipe-deck/submit',{deckId:'deck-live',cardId:card.id,revision,answer:'yes'});assert.equal(submit.code,200);assert.equal(submit.body.status,'dispatched');assert.equal(calls.length,1);const receipt=await req('GET','/swipe-deck/receipts/'+submit.body.receiptId);assert.equal(receipt.body.status,'dispatched');assert.equal((await req('GET','/swipe-deck/deck.json')).body.cards.length,0);
});
test('browser script parses and has a single canonical submission path',()=>{const html=readFileSync('canvas/index.html','utf8');const js=html.match(/<script>([\s\S]*?)<\/script>/)[1];assert.doesNotThrow(()=>new vm.Script(js));assert.ok(!js.includes('openclawSendUserAction'));assert.match(js,/JSON\.stringify\(\{ deckId, cardId, revision, answer \}\)/);});
