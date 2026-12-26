import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const port = 3217 + Math.floor(Math.random() * 200);
const dir = mkdtempSync(path.join(os.tmpdir(), 'tomato-live-'));
const dbPath=path.join(dir,'test.db');
const child = spawn(process.execPath, ['src/index.js'], { env: { ...process.env, PORT:String(port), DATABASE_PATH:dbPath, ENABLE_EVAL:'true', OFFER_TTL_MS:'2000' } });
await new Promise((resolve, reject) => { child.stdout.on('data', x => x.includes('listening') && resolve()); child.on('error', reject); setTimeout(()=>reject(new Error('server start timeout')), 5000); });
test.after(() => child.kill());
const call = async (path, { method='GET', token, body, headers={} }={}) => {
  const res=await fetch(`http://127.0.0.1:${port}${path}`, {method, headers:{...(body ? {'content-type':'application/json'} : {}),...(token ? {authorization:`Bearer ${token}`} : {}),...headers}, body:body===undefined?undefined:JSON.stringify(body)});
  return {status:res.status,data:await res.json()};
};
test('payment-gated lifecycle dispatches exactly once', async () => {
  const actors=await call('/api/eval/actors',{method:'POST',body:{riders:2,restaurants:1,customers:1,near:{lat:28.61,lng:77.2}}});
  assert.equal(actors.status,201); const {riders,restaurants,customers}=actors.data;
  const location=await call(`/api/riders/${riders[0].id}/location`,{method:'POST',token:riders[0].token,body:{location:{lat:28.6101,lng:77.2001}}}); assert.equal(location.status,202);
  const missingKey=await call('/api/orders',{method:'POST',token:customers[0].token,body:{restaurant_id:restaurants[0].id,total:1,pickup:{lat:28.61,lng:77.2},dropoff:{lat:28.62,lng:77.21}}}); assert.equal(missingKey.status,400); assert.equal(missingKey.data.error.code,'IDEMPOTENCY_KEY_REQUIRED');
  const create={restaurant_id:restaurants[0].id,total:199,items:[{name:'pizza'}],pickup:{lat:28.61,lng:77.2},dropoff:{lat:28.62,lng:77.21}};
  const order=await call('/api/orders',{method:'POST',token:customers[0].token,body:create,headers:{'Idempotency-Key':'race-safe-key'}});
  assert.equal(order.status,201); assert.equal(order.data.status,'PLACED');
  const repeated=await call('/api/orders',{method:'POST',token:customers[0].token,body:create,headers:{'Idempotency-Key':'race-safe-key'}}); assert.equal(repeated.data.id,order.data.id);
  let state=await call(`/api/orders/${order.data.id}/status`,{method:'POST',token:restaurants[0].token,body:{status:'ACCEPTED'}}); assert.equal(state.status,409);
  const event={id:'evt-1',type:'payment.succeeded',data:{order_id:order.data.id,amount:199}}; const raw=JSON.stringify(event), stamp=Math.floor(Date.now()/1000), mac=crypto.createHmac('sha256','whsec_aiopen_r2_test').update(`${stamp}.${raw}`).digest('hex');
  const paid=await fetch(`http://127.0.0.1:${port}/api/payments/webhook`,{method:'POST',headers:{'content-type':'application/json','X-Signature':`t=${stamp},v1=${mac}`},body:raw}); assert.equal(paid.status,200);
  state=await call(`/api/orders/${order.data.id}/status`,{method:'POST',token:restaurants[0].token,body:{status:'ACCEPTED'}});assert.equal(state.status,200);
  state=await call(`/api/orders/${order.data.id}/status`,{method:'POST',token:restaurants[0].token,body:{status:'READY'}});assert.equal(state.status,200);
  await new Promise(r=>setTimeout(r,1200)); const offers=await Promise.all(riders.map(r=>call(`/api/riders/${r.id}/offers`,{token:r.token}))); const all=offers.flatMap(x=>x.data.offers.map(o=>({o, rider:riders[offers.indexOf(x)]})));
  assert.equal(all.length,1); const picked=all[0]; const accepted=await call(`/api/riders/${picked.rider.id}/offers/${picked.o.offer_id}/accept`,{method:'POST',token:picked.rider.token}); assert.equal(accepted.status,200); assert.equal(accepted.data.rider_id,picked.rider.id); assert.equal(accepted.data.status,'READY');
  const duplicate=await call(`/api/riders/${picked.rider.id}/offers/${picked.o.offer_id}/accept`,{method:'POST',token:picked.rider.token}); assert.equal(duplicate.status,409);
  const fetched=await call(`/api/orders/${order.data.id}`,{token:customers[0].token}); assert.equal(fetched.status,200); assert.deepEqual(Object.keys(fetched.data).filter(k=>['id','status','total'].includes(k)).sort(),['id','status','total']);
  const support=await call('/api/support/ask',{method:'POST',token:customers[0].token,body:{order_id:order.data.id,question:'where is my order?'}}); assert.equal(support.status,200); assert.equal(support.data.tool_calls[0].name,'get_order');
  const replay=await fetch(`http://127.0.0.1:${port}/api/payments/webhook`,{method:'POST',headers:{'content-type':'application/json','X-Signature':`t=${stamp},v1=${mac}`},body:raw}); assert.equal(replay.status,409);
  const forged=await fetch(`http://127.0.0.1:${port}/api/payments/webhook`,{method:'POST',headers:{'content-type':'application/json','X-Signature':`t=${stamp},v1=${'0'.repeat(64)}`},body:raw}); assert.equal(forged.status,400);
  const badToken=await call(`/api/orders/${order.data.id}`,{token:'x.y.z'}); assert.equal(badToken.status,401);
  const docs=await fetch(`http://127.0.0.1:${port}/docs`); assert.equal(docs.status,200); assert.match(await docs.text(),/SwaggerUIBundle/);
  const spec=await (await fetch(`http://127.0.0.1:${port}/openapi.json`)).json(); assert.equal(spec.openapi,'3.0.3'); assert.ok(spec.paths['/api/orders'].post.parameters.some(p=>p.name==='Idempotency-Key')); assert.ok(spec.paths['/api/payments/webhook'].post.parameters.some(p=>p.name==='X-Signature')); assert.ok(spec.paths['/api/riders/{id}/offers/{offerId}/accept'].post.parameters.some(p=>p.name==='offerId'));
  const sse=await fetch(`http://127.0.0.1:${port}/api/orders/${order.data.id}/track`,{headers:{authorization:`Bearer ${customers[0].token}`}}); assert.equal(sse.headers.get('content-type'),'text/event-stream'); const reader=sse.body.getReader(); const first=await reader.read(); assert.match(new TextDecoder().decode(first.value),/event: order/); await reader.cancel();
});

test('pending offers reserve rider capacity', async () => {
  const actors=await call('/api/eval/actors',{method:'POST',body:{riders:1,restaurants:1,customers:1,rider_capacity:1,near:{lat:28.61,lng:77.2}}});
  const makeReady=async()=>{const order=await call('/api/orders',{method:'POST',token:actors.data.customers[0].token,headers:{'Idempotency-Key':crypto.randomUUID()},body:{restaurant_id:actors.data.restaurants[0].id,total:10,pickup:{lat:28.61,lng:77.2},dropoff:{lat:28.62,lng:77.21}}});const event={id:crypto.randomUUID(),type:'payment.succeeded',data:{order_id:order.data.id,amount:10}},raw=JSON.stringify(event),t=Math.floor(Date.now()/1000),v1=crypto.createHmac('sha256','whsec_aiopen_r2_test').update(`${t}.${raw}`).digest('hex');await fetch(`http://127.0.0.1:${port}/api/payments/webhook`,{method:'POST',headers:{'content-type':'application/json','X-Signature':`t=${t},v1=${v1}`},body:raw});await call(`/api/orders/${order.data.id}/status`,{method:'POST',token:actors.data.restaurants[0].token,body:{status:'ACCEPTED'}});await call(`/api/orders/${order.data.id}/status`,{method:'POST',token:actors.data.restaurants[0].token,body:{status:'READY'}})};
  await makeReady(); await makeReady(); await makeReady(); await new Promise(r=>setTimeout(r,1200));
  const offers=await call(`/api/riders/${actors.data.riders[0].id}/offers`,{token:actors.data.riders[0].token}); assert.equal(offers.data.offers.length,1);
});

test('an expired offer advances to a different rider and locations are indexed', async () => {
  const actors=await call('/api/eval/actors',{method:'POST',body:{riders:2,restaurants:1,customers:1,rider_capacity:1,near:{lat:12.97,lng:77.59}}});
  const indexDb=new DatabaseSync(dbPath); assert.ok(indexDb.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='rider_geo'").get()); indexDb.close();
  const order=await call('/api/orders',{method:'POST',token:actors.data.customers[0].token,headers:{'Idempotency-Key':crypto.randomUUID()},body:{restaurant_id:actors.data.restaurants[0].id,total:10,pickup:{lat:12.97,lng:77.59},dropoff:{lat:12.98,lng:77.60}}});
  const event={id:crypto.randomUUID(),type:'payment.succeeded',data:{order_id:order.data.id,amount:10}},raw=JSON.stringify(event),t=Math.floor(Date.now()/1000),v1=crypto.createHmac('sha256','whsec_aiopen_r2_test').update(`${t}.${raw}`).digest('hex'); await fetch(`http://127.0.0.1:${port}/api/payments/webhook`,{method:'POST',headers:{'content-type':'application/json','X-Signature':`t=${t},v1=${v1}`},body:raw}); await call(`/api/orders/${order.data.id}/status`,{method:'POST',token:actors.data.restaurants[0].token,body:{status:'ACCEPTED'}}); await call(`/api/orders/${order.data.id}/status`,{method:'POST',token:actors.data.restaurants[0].token,body:{status:'READY'}});
  await new Promise(r=>setTimeout(r,1200)); const initial=await Promise.all(actors.data.riders.map(async r=>({r,offers:(await call(`/api/riders/${r.id}/offers`,{token:r.token})).data.offers.filter(offer=>offer.order_id===order.data.id)}))); const first=initial.find(x=>x.offers.length); assert.ok(first);
  let next; for(let attempt=0;attempt<16;attempt++){await new Promise(r=>setTimeout(r,500)); const active=(await Promise.all(actors.data.riders.map(async r=>({r,offers:(await call(`/api/riders/${r.id}/offers`,{token:r.token})).data.offers.filter(offer=>offer.order_id===order.data.id)})))).find(x=>x.offers.length); if(active&&active.offers[0].offer_id!==first.offers[0].offer_id){next=active;break}} assert.ok(next,'a replacement offer should be issued'); assert.notEqual(next.r.id,first.r.id);
});

test('idempotency keys are per customer and support is rate limited', async () => {
  const {data}=await call('/api/eval/actors',{method:'POST',body:{riders:0,restaurants:1,customers:2,near:{lat:28.61,lng:77.2}}});
  const make=c=>call('/api/orders',{method:'POST',token:c.token,headers:{'Idempotency-Key':'same-key'},body:{restaurant_id:data.restaurants[0].id,items:[{price:50,qty:2}]}});
  const [a,b]=[await make(data.customers[0]),await make(data.customers[1])];
  assert.equal(a.data.total,100); assert.notEqual(a.data.id,b.data.id);
  let last; for(let i=0;i<11;i++) last=await call('/api/support/ask',{method:'POST',token:data.customers[0].token,body:{order_id:a.data.id,question:'where is my order?'}});
  assert.equal(last.status,429);
});
test('register and sign in', async () => {
  const body={email:'t@example.com',password:'password123'};
  assert.equal((await call('/api/auth/register',{method:'POST',body})).status,201);
  assert.equal((await call('/api/auth/register',{method:'POST',body})).status,409);
  assert.equal((await call('/api/auth/login',{method:'POST',body})).data.role,'customer');
  assert.equal((await call('/api/auth/login',{method:'POST',body:{...body,password:'wrongpassword'}})).status,401);
});
