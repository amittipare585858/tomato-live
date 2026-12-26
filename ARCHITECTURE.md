# Architecture

One Node.js deployable with an embedded SQLite database (WAL mode). The code is in `src/index.js`, the demo page in `public/index.html`.

## Diagram
```mermaid
flowchart LR
  C[Customer] --> API[Order API]
  R[Restaurant] --> API
  P[Payment webhook] --> API
  D[Rider] -->|pings, accept| API
  API --> DB[(SQLite + R-tree)]
  DB --> Q[dispatch_jobs queue] --> W[Dispatch worker]
  W -->|offer| DB
  API -->|SSE| C
```

## Flow
1. A customer creates an order with an Idempotency-Key (PLACED).
2. A signed payment webhook marks it paid; the restaurant moves it to ACCEPTED, then READY.
3. READY adds a row to `dispatch_jobs`, a database-backed queue. A worker loop reads it, outside the HTTP request.
4. The worker offers the order to the nearest rider with free capacity, for 30 seconds.
5. The rider accepts, then moves the order to PICKED_UP and DELIVERED.
6. The customer follows status, location and ETA over SSE.

## Data
actors, users, orders, offers, offer_attempts, dispatch_jobs, locations, location_history, a SQLite R-tree for rider positions, and payment_events.

## No double assignment
- Offering and accepting each run inside a `BEGIN IMMEDIATE` transaction.
- A unique index allows only one unaccepted offer per order.
- A rider's load counts both active orders and pending offers, so capacity is reserved when the offer is made.

## Timeouts
Expired offers are removed and the order is queued again, excluding riders already tried. When all have been tried, a new round starts. A late accept gets 409.

## Location
Each ping updates the rider's latest position and R-tree entry and appends to history. Riders silent for 60 seconds are not offered orders.

## Security
JWT roles with ownership checks, scrypt password hashes, HMAC webhook verification with replay rejection, and rate limits on sign-in and support.

## AI support
With `GEMINI_API_KEY`, Gemini answers through tool calls on live order data. Otherwise, or on error, a fixed template answers from the same data.

## Limits and scaling
One instance only. SQLite in `/tmp` is lost on restart, and SSE connections are held in memory. To scale: a server database with a spatial index, a separate queue and worker, and shared pub/sub for tracking. The demo UPI payment is not verified.

## Trade-offs
| Choice | Gain | Cost |
|---|---|---|
| SQLite in one process | Simple, free, atomic dispatch | One instance, data lost on restart |
| Database table as queue | No extra service | Worker polls |
| SSE | Simple one-way live updates | One open connection per viewer |
| synchronous=NORMAL | No stall on slow disks | Latest writes can be lost on a crash |
| Straight-line ETA | No paid maps API | Ignores roads and traffic |

## Next
Order batching, a server database and separate workers, and road-based ETA.
