// Usage: BASE_URL=http://127.0.0.1:3000 node scripts/simulate.js
// Sustained 100-rider / 300-order verification. It exits non-zero on any violation.
import crypto from 'node:crypto';
const base=process.env.BASE_URL||'http://127.0.0.1:3000';
const started=performance.now();
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const call=async(p,{method='GET',token,body,headers={}}={})=>{const response=await fetch(base+p,{method,headers:{...(body!==undefined?{'content-type':'application/json'}:{}),...(token?{authorization:`Bearer ${token}`} : {}),...headers},body:body===undefined?undefined:JSON.stringify(body)});const data=await response.json();if(!response.ok)throw new Error(`${method} ${p}: ${response.status} ${JSON.stringify(data)}`);return data};
const eachLimit=async(items,limit,fn)=>{let cursor=0;await Promise.all(Array.from({length:limit},async()=>{for(;;){const i=cursor++;if(i>=items.length)return;await fn(items[i],i)}}));};
const webhook=async orderId=>{const payload={id:crypto.randomUUID(),type:'payment.succeeded',data:{order_id:orderId,amount:100}},raw=JSON.stringify(payload),t=Math.floor(Date.now()/1000),v1=crypto.createHmac('sha256','whsec_aiopen_r2_test').update(`${t}.${raw}`).digest('hex');const response=await fetch(base+'/api/payments/webhook',{method:'POST',headers:{'content-type':'application/json','X-Signature':`t=${t},v1=${v1}`},body:raw});if(!response.ok)throw new Error(`webhook: ${response.status} ${await response.text()}`)};
const actors=await call('/api/eval/actors',{method:'POST',body:{riders:100,restaurants:1,customers:1,rider_capacity:2,near:{lat:28.6139,lng:77.209}}});
let ticking=false, movement=0;
const refreshLocations=async()=>{if(ticking)return;ticking=true;try{movement++;await eachLimit(actors.riders,20,async(rider,i)=>call(`/api/riders/${rider.id}/location`,{method:'POST',token:rider.token,body:{location:{lat:28.6139+((i+movement)%10)*.0001,lng:77.209+((i+movement)%10)*.0001}}}));}finally{ticking=false}};
let heartbeat;
let ready=0, assigned=0, completed=0, doubleAssignments=0, capacityViolations=0;
const progress=setInterval(()=>console.log(`${Math.round((performance.now()-started)/1000)}s: ready ${ready}/300, assigned ${assigned}, completed ${completed}`),10000);
const seenOrders=new Set(), loads=new Map(actors.riders.map(r=>[r.id,0]));
try {
  await eachLimit(Array.from({length:300}),10,async(_,i)=>{
    const order=await call('/api/orders',{method:'POST',token:actors.customers[0].token,headers:{'Idempotency-Key':crypto.randomUUID()},body:{restaurant_id:actors.restaurants[0].id,total:100,pickup:{lat:28.6139,lng:77.209},dropoff:{lat:28.62+(i%10)*.001,lng:77.22+(i%10)*.001}}});
    await webhook(order.id);
    await call(`/api/orders/${order.id}/status`,{method:'POST',token:actors.restaurants[0].token,body:{status:'ACCEPTED'}});
    await call(`/api/orders/${order.id}/status`,{method:'POST',token:actors.restaurants[0].token,body:{status:'READY'}});
    ready++;
  });
  await refreshLocations();
  heartbeat=setInterval(refreshLocations,5000);
  while(completed<300){
    const offerLists=await Promise.all(actors.riders.map(async rider=>({rider,offers:(await call(`/api/riders/${rider.id}/offers`,{token:rider.token})).offers})));
    const pending=offerLists.flatMap(({rider,offers})=>offers.map(offer=>({rider,offer})));
    await eachLimit(pending,20,async({rider,offer})=>{
      let order;
      try { order=await call(`/api/riders/${rider.id}/offers/${offer.offer_id}/accept`,{method:'POST',token:rider.token}); }
      catch(error) { if(String(error.message).includes('OFFER_EXPIRED')||String(error.message).includes('OFFER_UNAVAILABLE')) return; throw error; }
      if(seenOrders.has(order.id))doubleAssignments++; else seenOrders.add(order.id);
      assigned++; loads.set(rider.id,loads.get(rider.id)+1); if(loads.get(rider.id)>rider.capacity)capacityViolations++;
      await call(`/api/orders/${order.id}/status`,{method:'POST',token:rider.token,body:{status:'PICKED_UP'}});
      await call(`/api/orders/${order.id}/status`,{method:'POST',token:rider.token,body:{status:'DELIVERED'}});
      loads.set(rider.id,loads.get(rider.id)-1); completed++;
    });
    if(completed<300)await sleep(250);
  }
} finally { clearInterval(heartbeat); clearInterval(progress); }
const report={orders_created:300,orders_assigned:assigned,orders_completed:completed,time_seconds:Number(((performance.now()-started)/1000).toFixed(2)),double_assignments:doubleAssignments,capacity_violations:capacityViolations};
console.log(JSON.stringify(report));
if(assigned!==300||completed!==300||doubleAssignments||capacityViolations)process.exitCode=1;