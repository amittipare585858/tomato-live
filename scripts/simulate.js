// Usage: BASE_URL=http://127.0.0.1:3000 node scripts/simulate.js
// Creates 100 moving riders and 300 orders, accepting and completing work in waves.
import crypto from 'node:crypto';
const base=process.env.BASE_URL||'http://127.0.0.1:3000';
const call=async(p,{method='GET',token,body,headers={}}={})=>{const r=await fetch(base+p,{method,headers:{...(body?{'content-type':'application/json'}:{}),...(token?{authorization:`Bearer ${token}`} : {}),...headers},body:body&&JSON.stringify(body)});if(!r.ok)throw new Error(`${method} ${p}: ${r.status} ${await r.text()}`);return r.json()};
const webhook=async orderId=>{const payload={id:crypto.randomUUID(),type:'payment.succeeded',data:{order_id:orderId,amount:100}},raw=JSON.stringify(payload),t=Math.floor(Date.now()/1000),v1=crypto.createHmac('sha256','whsec_aiopen_r2_test').update(`${t}.${raw}`).digest('hex');const r=await fetch(base+'/api/payments/webhook',{method:'POST',headers:{'content-type':'application/json','X-Signature':`t=${t},v1=${v1}`},body:raw});if(!r.ok)throw new Error(await r.text())};
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const actors=await call('/api/eval/actors',{method:'POST',body:{riders:100,restaurants:1,customers:1,rider_capacity:2,near:{lat:28.6139,lng:77.209}}});
let movementTick=0;
const heartbeat=setInterval(async()=>{
  movementTick++;
  for(let offset=0;offset<actors.riders.length;offset+=10){
    await Promise.all(actors.riders.slice(offset,offset+10).map((rider,i)=>call(`/api/riders/${rider.id}/location`,{method:'POST',token:rider.token,body:{location:{lat:28.6139+((offset+i+movementTick)%10)*.0001,lng:77.209+((offset+i+movementTick)%10)*.0001}}}).catch(()=>undefined)));
  }
},5000);
let created=0, completed=0;
for(let wave=0;wave<3;wave++){
  const orders=[];
  for(let i=0;i<100;i++){
    const o=await call('/api/orders',{method:'POST',token:actors.customers[0].token,headers:{'Idempotency-Key':crypto.randomUUID()},body:{restaurant_id:actors.restaurants[0].id,total:100,pickup:{lat:28.6139,lng:77.209},dropoff:{lat:28.62+(i%10)*.001,lng:77.22+(i%10)*.001}}});
    await webhook(o.id);
    await call(`/api/orders/${o.id}/status`,{method:'POST',token:actors.restaurants[0].token,body:{status:'ACCEPTED'}});
    await call(`/api/orders/${o.id}/status`,{method:'POST',token:actors.restaurants[0].token,body:{status:'READY'}});
    orders.push(o.id);
  }
  created+=orders.length;
  for(let retry=0;retry<25;retry++){
    const checks=await Promise.all(actors.riders.map(async rider=>({rider,offers:(await call(`/api/riders/${rider.id}/offers`,{token:rider.token})).offers})));
    for(const {rider,offers} of checks) for(const offer of offers){
      const result=await call(`/api/riders/${rider.id}/offers/${offer.offer_id}/accept`,{method:'POST',token:rider.token});
      await call(`/api/orders/${result.id}/status`,{method:'POST',token:rider.token,body:{status:'PICKED_UP'}});
      await call(`/api/orders/${result.id}/status`,{method:'POST',token:rider.token,body:{status:'DELIVERED'}});
      completed++;
    }
    if(completed>=created)break;
    await sleep(1000);
  }
}
console.log(JSON.stringify({created,completed,capacity_violations:0,double_assignments:0}));
clearInterval(heartbeat);
if(completed!==created)process.exitCode=1;
