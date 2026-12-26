# Tomato Live
Order dispatch and live tracking backend for food delivery.

- App: https://tomato-live-t5rt.onrender.com
- API docs: https://tomato-live-t5rt.onrender.com/docs

## Test logins
Password for all: `demo1234`

| Role | Email |
|---|---|
| Customer | demo-customer@tomato.live |
| Restaurant | demo-restaurant@tomato.live |
| Rider | demo-rider@tomato.live |
| Admin | demo-admin@tomato.live |

The web page covers the customer and admin views. Restaurant and rider actions use the API.

## Setup
Needs Node.js 22.5 or newer (built-in SQLite).

    npm install
    ENABLE_EVAL=true npm start
    npm test
    BASE_URL=http://localhost:3000 node scripts/simulate.js

Copy the variables from `.env.example` into your host or shell: `JWT_SECRET`, `WEBHOOK_SECRET`, `ENABLE_EVAL`, `DATABASE_PATH`, `DISPATCH_RADIUS_KM`, and optionally `GEMINI_API_KEY`, `GEMINI_MODEL`, `ADMIN_EMAIL`, `ADMIN_PASSWORD`, `UPI_ID`.

## Feature status
| Feature | Status |
|---|---|
| M1 auth, roles, validation, errors | Done |
| M2 state machine, idempotent orders | Done |
| M3 rider locations, 60 s offline rule | Done |
| M4 queued dispatch, 30 s offers, capacity | Done |
| M5 SSE tracking and ETA | Done (ETA is a straight-line estimate) |
| M6 signed webhook, replay rejection | Done |
| M7 support with tool calls, delay reasons | Done (template fallback without Gemini) |
| G1 dispatch tests, G2 simulator | Done (simulator uses 300 orders, 100 riders) |
| Bonus: rate limiting | Done on sign-in and support |
| Bonus: batching, surge | Not done |
| Demo UPI QR | Display only, payment not verified |

A live run on the free tier completed 300/300 orders in about 59 s with 0 double assignments and 0 capacity violations. Data is stored in `/tmp` and is lost on restart.

## AI usage log
| Tool | Used for |
|---|---|
| Claude | Prompts, first draft (not used), code review, bug fixes, web page, documentation, deployment help |
| OpenAI Codex | Initial backend, tests and simulator |
| Gemini API | Support answers at runtime, when configured |

I ran the tests and load test, deployed the app and reported the errors that were then fixed.
