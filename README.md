# Tomato Live

Production-oriented dispatch and live tracking backend for the India AI Open Round 2 backend challenge. It has no external runtime package dependencies and runs on Node 22+ using SQLite WAL, including an SQLite R-tree index for rider bounding-box lookups. This is a durable single-instance deployment; horizontal production deployment needs PostgreSQL plus a shared queue/location store.

## Run

```powershell
Copy-Item .env.example .env
$env:ENABLE_EVAL='true'; npm start
```

`GET /docs` and `GET /openapi.json` provide API documentation. Every normal endpoint requires `Authorization: Bearer <JWT>`. Evaluation actor JWTs are created only when `ENABLE_EVAL=true`. Never enable that flag publicly outside the evaluator environment.

## Accepted order payload

`POST /api/orders` needs `Idempotency-Key`, a customer bearer token, `restaurant_id`, `total`, and location pairs. Coordinates may be `pickup`/`dropoff` objects (`{lat,lng}`) or `pickup_lat`, `pickup_lng`, `dropoff_lat`, `dropoff_lng`. `items` is optional. `customer_id` defaults to the token subject. An identical idempotency key returns the original order.

Order states are `PLACED → ACCEPTED → READY → PICKED_UP → DELIVERED`, plus cancellation before pickup. Payment must be `SUCCEEDED` before `ACCEPTED`; the payment webhook does **not** silently change the order state. Restaurants move orders to ACCEPTED/READY, and assigned riders move them to PICKED_UP/DELIVERED.

## Evaluation hooks

With `ENABLE_EVAL=true`, `POST /api/eval/actors` creates customers, restaurants and riders. Rider locations start near `near`; use the returned role token for subsequent calls. The webhook secret is intentionally `whsec_aiopen_r2_test` as required. Webhook signatures are HMAC-SHA256 of `<unix-seconds>.<raw-body>`, with a five-minute skew window and an idempotent event table.

## Design answers

**How is double assignment prevented?** The dispatcher and offer acceptance run in SQLite transactions. A unique partial index allows only one unaccepted offer per order; acceptance conditionally updates `orders` only when it is still READY and has no rider. Capacity is counted and checked inside the same transaction. A loser in a parallel race sees a conflict.

**What if acceptance is late?** Offers expire in 30 seconds. The accept transaction checks `expires_at`; expired offers return `409 OFFER_EXPIRED`, are deleted by the worker, and the order is requeued for the next nearest rider.

**How do location writes scale?** The hot path upserts one latest-location row per rider, updates its SQLite R-tree entry, and appends a compact history row indexed by rider and time. Dispatch first bounds its search through the R-tree, then calculates exact distance. Offline riders are excluded when their last ping exceeds 60 seconds. At larger scale, replace the location adapter with Redis GEO (latest) and partitioned PostGIS/history storage without changing HTTP contracts.

## SSE tracking

`GET /api/orders/:id/track` returns `text/event-stream`. It immediately emits an `order` event, then emits on status changes and location pings. Each payload includes status, most recent rider location, and an ETA computed from crow-flight distance at 21 km/h. Connections need the same bearer token as order reads.

## Support AI

When `GEMINI_API_KEY` is configured, `POST /api/support/ask` uses the Gemini Responses API with `get_order` and `get_latest_rider_location` function tools. The model receives only the resulting records and is instructed not to invent facts. If the key is absent or an API call fails, the endpoint returns the existing deterministic answer based on those same records. `GEMINI_MODEL` defaults to `gemini-3.8-flash`.

## Deployment handoff

`render.yaml` prepares a Render **Starter** web service with a 1 GB persistent disk at `/var/data`; it does not use Redis/Render Key Value. Set `WEBHOOK_SECRET=whsec_aiopen_r2_test`. Render generates `JWT_SECRET`; the remaining configured variables are `DATABASE_PATH=/var/data/tomato.db`, `ENABLE_EVAL=true`, and `DISPATCH_RADIUS_KM=8`. Render Free cannot attach a persistent disk, so SQLite data does not survive restarts/redeploys on that plan. This workspace has no hosting credentials, so a live deployment URL cannot honestly be provided.

## Load simulation

With the service running in evaluation mode, run `node scripts/simulate.js`. It creates 100 riders and 300 paid orders in three waves, accepts offers, and completes deliveries while reporting created/completed and violation counts.

## Bonus: rate limiting
`POST /api/support/ask` allows 10 questions per user per minute, then returns 429. Replayed payment events return 409.
## Live demo
- App: https://tomato-live-t5rt.onrender.com (create an account, order, track)
- API docs: https://tomato-live-t5rt.onrender.com/docs
- Admin (ADMIN_EMAIL / ADMIN_PASSWORD env vars): sign in to see delay reasons, or GET /api/ops/delays
- Live load test on the free tier: 300/300 orders assigned and completed in about 57s, 0 double assignments, 0 capacity violations (one run)
- Data lives in SQLite under /tmp and is lost on restart. The demo map moves the rider in a straight line.

## Payments on the demo page
Set `UPI_ID` to show a UPI QR code. The QR payment is not verified: order payment is still recorded through the mock signed webhook. Send `add_delivery_fee: true` with an order to add delivery of max(₹30, ₹5 per km).
