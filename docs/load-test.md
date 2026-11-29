# Load test (500 students)

`npm run load-test` simulates a school with 500 students and several counter
computers against a running app, then checks that every arrival was stored
exactly once. See the top of `scripts/load-test.ts` for details.

```bash
npm run build
npx next start -p 3125            # in another terminal
npm run load-test -- --base http://localhost:3125 [--students 500] [--counters 4] [--keep]
```

`DATABASE_URL` must point at the same database as the app being tested.
**Never run it against production.** Use the local database, or a separate
Neon branch (create one in the Neon console, run `npx prisma migrate deploy`
against it, start the app with that branch's URL as `DATABASE_URL`, and run
the test with the same `DATABASE_URL`).

The test school uses the e2e test marker (slug `e2e-load-…`) and is removed
at the end (with `--keep` it stays until the next `npm run test:e2e`).

## Scenarios

| | What happens |
| --- | --- |
| A, morning rush | Every student is scanned once. The counters work in parallel, one request per scan (what the counter app does when online). |
| B, offline backlog | Yesterday's 500 scans arrive late from 2 computers in batches of 50 (what happens after an internet outage). |
| C, retry storm | All 500 morning scans are sent again, 8 at a time. Nothing may change (idempotency). |
| D, reads | Register page, dashboard, counter start-up (whole student list) and the counter's month data. |

## Results (29 Nov 2026, local machine: 4 CPU cores shared by the app, PostgreSQL 15 and the test client)

| Scenario | Result |
| --- | --- |
| A, 4 counters, 500 scans | 11.7 scans/s. Per scan: p50 279 ms, p95 662 ms. All 500 present. |
| B, 2 computers, 10 batches of 50 | 25.9 scans/s. Per batch: p50 3.6 s. All 500 present. |
| C, 500 repeats | p50 625 ms, p95 1.6 s. **0 duplicates**: 1,000 scan-log rows, as expected. |
| D, register (100 rows/page, 545 KB) | p50 1.7 s (includes closing yesterday on first load) |
| D, dashboard | p50 1.0 s |
| D, counter start-up (500 students, 45 KB) | p50 0.57 s |
| D, counter month data (1,000 marks, 23 KB) | p50 0.29 s |
| Checks | Present today 500/500, yesterday 500/500, yesterday closed automatically after the last computer synced. |

A school of 500 students arriving over 30–60 minutes needs roughly 0.2–0.5
scans per second on average, with short peaks of a few per second. The
measured 11.7 scans/s on this small shared machine is well above that; a
Vercel + Neon deployment has more CPU per request.

Fixed after the first run: date formatters are now created once and reused
(the counter's month data went from 1.4 s to 0.29 s). Sync requests use
fewer database transactions, and the counter's register no longer
re-renders the whole grid every second for the clock.
