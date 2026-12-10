import {test} from 'node:test';
import assert from 'node:assert/strict';
import {Server} from '@modelcontextprotocol/sdk/server/index.js';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StreamableHTTPClientTransport} from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import {CallToolRequestSchema,ListToolsRequestSchema,ElicitRequestSchema} from '@modelcontextprotocol/sdk/types.js';
import {HttpRequests} from '../dist/http-requests.js';
import {withRequestOwner,requestOwner} from '../dist/request-context.js';

async function fixture(options={}) {
  let effects=0; let closed=0; let releaseHold; const hold=new Promise(r=>releaseHold=r);
  const runtime=new HttpRequests({host:'127.0.0.1',port:0,path:'/mcp',enableJsonResponse:true,allowedOrigins:new Set(),bearerToken:'fixture-only',...options},()=>{
    const s=new Server({name:'test',version:'1'},{capabilities:{tools:{}}});
    s.onclose=()=>closed++;
    s.setRequestHandler(ListToolsRequestSchema,async()=>({tools:[{name:'confirm',description:'fixture',inputSchema:{type:'object'}}]}));
    s.setRequestHandler(CallToolRequestSchema,(req,extra)=>withRequestOwner(s,extra,async()=>{
      const {signal,requestId}=requestOwner();
      if (req.params.name==='hold') await hold;
      if (req.params.name==='after') effects++;
      if (req.params.name==='wait' || req.params.name==='after') { await new Promise((resolve,reject)=>{ signal.addEventListener('abort',()=>reject(signal.reason),{once:true}); }); signal.throwIfAborted(); effects++; }
      if (req.params.name==='confirm') { const response=await s.elicitInput({mode:'form',message:'Confirm',requestedSchema:{type:'object',properties:{ok:{type:'boolean'}},required:['ok']}},{signal,relatedRequestId:requestId}); signal.throwIfAborted(); if (response.content?.ok) effects++; }
      return {content:[{type:'text',text:String(effects)}]};
    })); return s;
  });
  await runtime.listen();const port=runtime.httpServer.address().port; const url=new URL(`http://127.0.0.1:${port}/mcp`);
  async function client(onElicit=()=>({action:'accept',content:{ok:true}})) { const c=new Client({name:'fixture',version:'1'},{capabilities:{elicitation:{form:{}}}});c.setRequestHandler(ElicitRequestSchema,onElicit); const t=new StreamableHTTPClientTransport(url,{requestInit:{headers:{authorization:'Bearer fixture-only'}}}); await c.connect(t); return {c,t}; }
  return {runtime,url,client,effects:()=>effects,closed:()=>closed,releaseHold};
}
test('fresh clients leave no idle protocol instances; discovery and confirmation work',async()=>{const f=await fixture();try {const idle=[];for(let i=0;i<205;i++){const {c}=await f.client();idle.push(c);assert.equal((await c.listTools()).tools[0].name,'confirm');} assert.equal(f.runtime.stats().activeRequests,0);await Promise.all(idle.map(c=>c.close())); assert.equal(f.runtime.stats().pendingInitializations,0);const {c}=await f.client();assert.equal((await c.callTool({name:'confirm'})).content[0].text,'1'); await c.close();assert.equal(f.effects(),1);}finally{await f.runtime.close();}});

const headers={authorization:'Bearer fixture-only','content-type':'application/json',accept:'application/json, text/event-stream','mcp-protocol-version':'2025-06-18'};
async function rawInit(url) {const r=await fetch(url,{method:'POST',headers,body:JSON.stringify({jsonrpc:'2.0',id:0,method:'initialize',params:{protocolVersion:'2025-06-18',clientInfo:{name:'test',version:'1'},capabilities:{elicitation:{form:{}}}}})}); const ticket=r.headers.get('mcp-session-id'); await r.text();return ticket;}
function rawPost(url,ticket,message,signal) {return fetch(url,{method:'POST',headers:{...headers,'mcp-session-id':ticket},body:JSON.stringify(message),signal});}
async function until(condition) {for(let i=0;i<500 && !condition();i++) await new Promise(r=>setTimeout(r,5));assert.ok(condition(),'condition not reached');}
test('parallel clients isolate identical ids, forged tickets and cancellation',async()=>{const f=await fixture();try {
 const [a,b]=await Promise.all([rawInit(f.url),rawInit(f.url)]); assert.notEqual(a,b);
 const call={jsonrpc:'2.0',id:0,method:'tools/call',params:{name:'wait',arguments:{}}};
 const ra=await rawPost(f.url,a,call); const rb=await rawPost(f.url,b,call);
 await until(()=>f.runtime.stats().activeRequests===2);
 const conflict=await rawPost(f.url,a,call);assert.equal(conflict.status,409);
 const wrong=await rawPost(f.url,a.slice(0,-2)+'xx',call);assert.equal(wrong.status,404);
 const noauth=await fetch(f.url,{method:'GET'});assert.equal(noauth.status,401);
 const cancel={jsonrpc:'2.0',method:'notifications/cancelled',params:{requestId:0}};
 assert.equal((await rawPost(f.url,a,cancel)).status,202); await ra.text();await until(()=>f.runtime.stats().activeRequests===1);
 assert.equal((await rawPost(f.url,b,cancel)).status,202); await rb.text();await until(()=>f.runtime.stats().activeRequests===0);assert.equal(f.effects(),0);
 }finally{await f.runtime.close();}});
test('abrupt disconnect aborts an in-flight pre-dispatch operation',async()=>{const f=await fixture();try{ const ticket=await rawInit(f.url);const controller=new AbortController(); const response=await rawPost(f.url,ticket,{jsonrpc:'2.0',id:7,method:'tools/call',params:{name:'wait',arguments:{}}},controller.signal); await until(()=>f.runtime.stats().activeRequests===1);controller.abort();await response.body.cancel().catch(()=>{});await until(()=>f.runtime.stats().activeRequests===0);assert.equal(f.effects(),0);}finally{await f.runtime.close();}});
test('parallel prompts are delivered only to their owning client',async()=>{const f=await fixture();let releaseA,releaseB;const aWait=new Promise(r=>releaseA=r), bWait=new Promise(r=>releaseB=r);try{
 const a=await f.client(async()=>{await aWait;return {action:'accept',content:{ok:true}}});const b=await f.client(async()=>{await bWait;return {action:'decline'}});
 const pa=a.c.callTool({name:'confirm'});const pb=b.c.callTool({name:'confirm'});await until(()=>f.runtime.stats().pendingInputs===2);releaseB();assert.equal((await pb).content[0].text,'0');assert.equal(f.runtime.stats().pendingInputs,1);releaseA();assert.equal((await pa).content[0].text,'1');assert.equal(f.effects(),1);await a.c.close();await b.c.close();
 }finally{releaseA();releaseB();await f.runtime.close();}});
test('active work is bounded while cancellation remains available',async()=>{const f=await fixture();try{const ticket=await rawInit(f.url);const requests=await Promise.all(Array.from({length:128},(_,id)=>rawPost(f.url,ticket,{jsonrpc:'2.0',id,method:'tools/call',params:{name:'wait',arguments:{}}})));await until(()=>f.runtime.stats().activeRequests===128);assert.equal((await rawPost(f.url,ticket,{jsonrpc:'2.0',id:200,method:'tools/call',params:{name:'wait',arguments:{}}})).status,503);const cancellations=Array.from({length:128},(_,requestId)=>({jsonrpc:'2.0',method:'notifications/cancelled',params:{requestId}}));assert.equal((await rawPost(f.url,ticket,cancellations)).status,202);await Promise.all(requests.map(r=>r.text()));await until(()=>f.runtime.stats().activeRequests===0);assert.equal(f.effects(),0);}finally{await f.runtime.close();}});

test('disconnect after fake handoff never replays the effect',async()=>{const f=await fixture();try{const ticket=await rawInit(f.url);const controller=new AbortController();const response=await rawPost(f.url,ticket,{jsonrpc:'2.0',id:8,method:'tools/call',params:{name:'after',arguments:{}}},controller.signal);await until(()=>f.effects()===1);controller.abort();await response.body.cancel().catch(()=>{});await until(()=>f.runtime.stats().activeRequests===0);assert.equal(f.effects(),1);}finally{await f.runtime.close();}});
test('rejected protocol requests release their context',async()=>{const f=await fixture();try{const ticket=await rawInit(f.url);const r=await fetch(f.url,{method:'POST',headers:{...headers,accept:'application/json','mcp-session-id':ticket},body:JSON.stringify({jsonrpc:'2.0',id:9,method:'tools/list'})});assert.equal(r.status,406);await r.text();await until(()=>f.runtime.stats().activeRequests===0);}finally{await f.runtime.close();}});
test('invalid or disconnected initializations leave no retained contexts',async()=>{const f=await fixture();try{
 const invalid=await fetch(f.url,{method:'POST',headers,body:JSON.stringify({jsonrpc:'2.0',id:0,method:'initialize',params:{protocolVersion:'2025-06-18',capabilities:{}}})});assert.equal(invalid.status,400);await invalid.text();
 const rejected=await fetch(f.url,{method:'POST',headers:{...headers,'content-type':'text/plain'},body:'{}'});assert.equal(rejected.status,415);await rejected.text();
 const unsupported=await fetch(f.url,{method:'GET',headers:{authorization:'Bearer fixture-only',accept:'text/event-stream'}});assert.equal(unsupported.status,405);
 const controller=new AbortController();const pending=fetch(f.url,{method:'POST',headers,body:JSON.stringify({jsonrpc:'2.0',id:0,method:'initialize',params:{protocolVersion:'2025-06-18',capabilities:{},clientInfo:{name:'gone',version:'1'}}}),signal:controller.signal}).catch(()=>{});controller.abort();await pending;await until(()=>f.runtime.stats().pendingInitializations===0);assert.equal(f.runtime.stats().activeRequests,0);assert.equal(f.runtime.stats().pendingInputs,0);
 }finally{await f.runtime.close();}});
test('JSON preference serves metadata as JSON and interactive calls as SSE',async()=>{const f=await fixture();try{const ticket=await rawInit(f.url);const list=await rawPost(f.url,ticket,{jsonrpc:'2.0',id:10,method:'tools/list'});assert.match(list.headers.get('content-type'),/^application\/json/);assert.equal((await list.json()).result.tools[0].name,'confirm');const pending=await rawPost(f.url,ticket,{jsonrpc:'2.0',id:11,method:'tools/call',params:{name:'wait',arguments:{}}});assert.match(pending.headers.get('content-type'),/^text\/event-stream/);assert.equal((await rawPost(f.url,ticket,{jsonrpc:'2.0',method:'notifications/cancelled',params:{requestId:11}})).status,202);await pending.text();await until(()=>f.runtime.stats().admittedOperations===0);}finally{await f.runtime.close();}});

test('shutdown waits for a delayed handler before reporting completion',async()=>{const f=await fixture({shutdownWaitMs:1000});const ticket=await rawInit(f.url);const pending=await rawPost(f.url,ticket,{jsonrpc:'2.0',id:12,method:'tools/call',params:{name:'hold',arguments:{}}});await until(()=>f.runtime.stats().activeRequests===1);let finished=false;const close=f.runtime.close().then(()=>{finished=true;});await new Promise(r=>setTimeout(r,25));assert.equal(finished,false);f.releaseHold();await close;assert.equal(finished,true);await pending.body.cancel().catch(()=>{});});
test('shutdown reports unresolved handlers rather than reporting cleanup safe',async()=>{const f=await fixture({shutdownWaitMs:40});const ticket=await rawInit(f.url);const pending=await rawPost(f.url,ticket,{jsonrpc:'2.0',id:13,method:'tools/call',params:{name:'hold',arguments:{}}});await until(()=>f.runtime.stats().activeRequests===1);await assert.rejects(f.runtime.close(),/backend cleanup skipped/);assert.equal(f.runtime.stats().admittedOperations,1);f.releaseHold();await until(()=>f.runtime.stats().admittedOperations===0);await pending.body.cancel().catch(()=>{});});
test('modern and legacy clients share the real HTTP endpoint and operation budget',async()=>{const f=await fixture();try{const {Client:ModernClient,StreamableHTTPClientTransport:ModernTransport}=await import('@modelcontextprotocol/client');const c=new ModernClient({name:'modern-fixture',version:'1'},{capabilities:{elicitation:{form:{}}},versionNegotiation:{mode:{pin:'2026-07-28'}}});c.setRequestHandler('elicitation/create',async()=>({action:'accept',content:{ok:true}}));const transport=new ModernTransport(f.url,{requestInit:{headers:{authorization:'Bearer fixture-only'}}});await c.connect(transport);assert.equal((await c.listTools()).tools[0].name,'confirm');assert.equal((await c.callTool({name:'confirm'})).content[0].text,'1');await until(()=>f.runtime.stats().admittedOperations===0);assert.equal(f.runtime.stats().modern.activeOperations,0);await c.close();}finally{await f.runtime.close();}});
test('abort watchdog reports stuck operation exactly once without releasing its slot',async()=>{let fatal=0;const f=await fixture({abortGraceMs:25,onUnsettled:()=>fatal++});try{const ticket=await rawInit(f.url);const response=await rawPost(f.url,ticket,{jsonrpc:'2.0',id:14,method:'tools/call',params:{name:'hold',arguments:{}}});await until(()=>f.runtime.stats().activeRequests===1);await rawPost(f.url,ticket,{jsonrpc:'2.0',method:'notifications/cancelled',params:{requestId:14}});await until(()=>fatal===1);assert.equal(f.runtime.stats().admittedOperations,1);await new Promise(r=>setTimeout(r,35));assert.equal(fatal,1);f.releaseHold();await response.text();await until(()=>f.runtime.stats().admittedOperations===0);}finally{f.releaseHold();await f.runtime.close();}});
test('modern and legacy share one 128-operation admission limit',async()=>{const f=await fixture();try{const {Client:ModernClient,StreamableHTTPClientTransport:ModernTransport}=await import('@modelcontextprotocol/client');const c=new ModernClient({name:'modern-fixture',version:'1'},{versionNegotiation:{mode:{pin:'2026-07-28'}}});await c.connect(new ModernTransport(f.url,{requestInit:{headers:{authorization:'Bearer fixture-only'}}}));const ticket=await rawInit(f.url);const responses=await Promise.all(Array.from({length:128},(_,id)=>rawPost(f.url,ticket,{jsonrpc:'2.0',id,method:'tools/call',params:{name:'wait',arguments:{}}})));await until(()=>f.runtime.stats().admittedOperations===128);await assert.rejects(c.listTools());const cancellations=Array.from({length:128},(_,requestId)=>({jsonrpc:'2.0',method:'notifications/cancelled',params:{requestId}}));assert.equal((await rawPost(f.url,ticket,cancellations)).status,202);await Promise.all(responses.map(r=>r.text()));await until(()=>f.runtime.stats().admittedOperations===0);assert.equal((await c.listTools()).tools[0].name,'confirm');await c.close();}finally{await f.runtime.close();}});
test('modern cancellation uses the same stuck-operation watchdog',async()=>{let fatal=0;const f=await fixture({abortGraceMs:25,onUnsettled:()=>fatal++});try{const {Client:ModernClient,StreamableHTTPClientTransport:ModernTransport}=await import('@modelcontextprotocol/client');const c=new ModernClient({name:'modern-fixture',version:'1'},{versionNegotiation:{mode:{pin:'2026-07-28'}}});await c.connect(new ModernTransport(f.url,{requestInit:{headers:{authorization:'Bearer fixture-only'}}}));const controller=new AbortController();const call=c.callTool({name:'hold',arguments:{}},{signal:controller.signal});await until(()=>f.runtime.stats().modern.activeOperations===1);controller.abort();await assert.rejects(call);await until(()=>fatal===1);assert.equal(f.runtime.stats().admittedOperations,1);f.releaseHold();await until(()=>f.runtime.stats().admittedOperations===0);await c.close();}finally{f.releaseHold();await f.runtime.close();}});
test('modern abandoned human prompt expires through mounted endpoint',async()=>{const f=await fixture({modernPendingTimeoutMs:40});let answer;try{const {Client:ModernClient,StreamableHTTPClientTransport:ModernTransport}=await import('@modelcontextprotocol/client');let arrived;const prompt=new Promise(r=>arrived=r);const c=new ModernClient({name:'modern-fixture',version:'1'},{capabilities:{elicitation:{form:{}}},versionNegotiation:{mode:{pin:'2026-07-28'}}});c.setRequestHandler('elicitation/create',()=>{arrived();return new Promise(r=>answer=r);});await c.connect(new ModernTransport(f.url,{requestInit:{headers:{authorization:'Bearer fixture-only'}}}));const call=c.callTool({name:'confirm',arguments:{}});await prompt;await until(()=>f.runtime.stats().modern.pendingContinuations===1);await until(()=>f.runtime.stats().admittedOperations===0);answer({action:'accept',content:{ok:true}});await assert.rejects(call);assert.equal(f.effects(),0);await c.close();}finally{answer?.({action:'decline'});await f.runtime.close();}});
test('platform sign-in admits only requests carrying an allowed X-Auth-User',async()=>{
 assert.throws(()=>new HttpRequests({host:'0.0.0.0',port:0,path:'/mcp',enableJsonResponse:true,allowedOrigins:new Set()},()=>new Server({name:'t',version:'1'})),/bearer token/);
 assert.throws(()=>new HttpRequests({host:'0.0.0.0',port:0,path:'/mcp',enableJsonResponse:true,allowedOrigins:new Set(),bearerToken:'x',platformAuth:true},()=>new Server({name:'t',version:'1'})),/not both/);
 const f=await fixture({host:'0.0.0.0',bearerToken:undefined,platformAuth:true,platformUsers:new Set(['adam'])});
 try{
  const url=new URL(`http://127.0.0.1:${f.runtime.httpServer.address().port}/mcp`);
  const init={jsonrpc:'2.0',id:0,method:'initialize',params:{protocolVersion:'2025-06-18',clientInfo:{name:'test',version:'1'},capabilities:{}}};
  const base={'content-type':'application/json',accept:'application/json, text/event-stream','mcp-protocol-version':'2025-06-18',host:'mcp.example.test'};
  for (const extra of [{},{'x-auth-user':'mallory'},{'x-auth-user':' '}]) { const r=await fetch(url,{method:'POST',headers:{...base,...extra},body:JSON.stringify(init)}); assert.equal(r.status,401); await r.text(); }
  const ok=await fetch(url,{method:'POST',headers:{...base,'x-auth-user':'Adam'},body:JSON.stringify(init)}); assert.equal(ok.status,200); assert.ok(ok.headers.get('mcp-session-id')); await ok.text();
 }finally{await f.runtime.close();}
});

test('lab-app upload callback is heard on its own token when an MCP bearer token is also set',async()=>{
  const {mkdtemp,rm,realpath}=await import('node:fs/promises'); const os=await import('node:os'); const path=await import('node:path');
  const root=await mkdtemp(path.join(await realpath(os.tmpdir()),'callback-bearer-'));
  Object.assign(process.env,{BAMBU_ARTIFACT_DIR:root,BAMBU_ARTIFACT_GROUP_GID:String(process.getgid()),LABAPP_URL:'http://127.0.0.1:9',LABAPP_TOKEN:'labapp-fixture',BAMBU_UPLOAD_INCOMING_DIR:path.join(root,'incoming')});
  const f=await fixture();
  try {
    const hook=new URL('/hooks/model',f.url);
    const send=auth=>fetch(hook,{method:'POST',headers:{authorization:auth,'content-type':'application/json'},body:JSON.stringify({params:{}})});
    assert.equal((await send('Bearer fixture-only')).status,401,'the MCP token is not the callback credential');
    assert.equal((await send('Bearer labapp-fixture')).status,422,'the lab-app token reaches the callback, which refuses an unknown upload');
  } finally { await f.runtime.close(); for (const k of ['BAMBU_ARTIFACT_DIR','BAMBU_ARTIFACT_GROUP_GID','LABAPP_URL','LABAPP_TOKEN','BAMBU_UPLOAD_INCOMING_DIR']) delete process.env[k]; await rm(root,{recursive:true,force:true}); }
});
