#!/usr/bin/env node
// Record the executor's actual outcome separately from transport delivery.
import { existsSync, readFileSync, writeFileSync, linkSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
const dir=join(homedir(),'.openclaw','workspace','memory','swipe-receipts');
const [,,cmd,id,status,evidence] = process.argv;
function fail(message) { console.error(message); process.exit(1); }
if (!/^[a-f0-9]{64}$/.test(id ?? '')) fail('Invalid receipt ID');
const path=suffix=>join(dir,`${id}.${suffix}.json`);
if (!existsSync(path('approval'))) fail('Unknown receipt');
const approval=JSON.parse(readFileSync(path('approval'),'utf8'));
if(cmd==='show') { const outcome=existsSync(path('outcome'))?JSON.parse(readFileSync(path('outcome'),'utf8')):null;console.log(JSON.stringify({approval,outcome},null,2)); }
else if(cmd==='finish') {
 if(approval.answer!=='yes'||!['completed','failed','blocked','unknown'].includes(status)||typeof evidence!=='string'||!evidence.trim()||evidence.length>500) fail('Usage: receipt.mjs finish <id> <completed|failed|blocked|unknown> <non-sensitive evidence, max 500 chars>');
 const outcome={receiptId:id,status,evidence,recordedAt:new Date().toISOString()};
 const tmp=join(dir,`.outcome-${randomUUID()}.tmp`);
 writeFileSync(tmp,JSON.stringify(outcome,null,2),{flag:'wx',mode:0o600});
 let duplicate=false;
 try { linkSync(tmp,path('outcome')); } catch(err) { if(err.code==='EEXIST') duplicate=true; else throw err; } finally { unlinkSync(tmp); }
 if(duplicate) fail('Outcome already recorded; inspect rather than overwrite');
 console.log(JSON.stringify(outcome));
} else fail('Usage: receipt.mjs show <id> or finish <id> <status> <evidence>');
