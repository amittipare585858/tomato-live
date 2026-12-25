import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const port = 3217 + Math.floor(Math.random() * 200);
const dir = mkdtempSync(path.join(os.tmpdir(), 'tomato-live-'));
const child = spawn(process.execPath, ['src/index.js'], { env: { ...process.env, PORT:String(port), DATABASE_PATH:path.join(dir,'test.db'), ENABLE_EVAL:'true' } });
await new Promise((resolve, reject) => { child.stdout.on('data', x => x.includes('listening') && resolve()); child.on('error', reject); setTimeout(()=>reject(new Error('server start timeout')), 5000); });
test.after(() => child.kill());
const call = async (path, { method='GET', token, body, headers={} }={}) => {
  const res=await fetch(`http://127.0.0.1:${port}${path}`, {method, headers:{...(body ? {'content-type':'application/json'} : {}),...(token ? {authorization:`Bearer ${token}`} : {}),...headers}, body:body===undefined?undefined:JSON.stringify(body)});
  return {status:res.status,data:await res.json()};
};
test('payment-gated lifecycle dispatches exactly once', async () => {
  const actors=await call('/api/eval/actors',{method:'POST',body:{riders:2,restaurants:1,customers:1,near:{lat:28.61,lng:77.2}}});
  assert.equal(actors.status,201); const {riders,restaurants,customers}=actors.data;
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
});
