# App health check: a sample

This is what you get when I check an app that was built with AI tools. I made a demo class-booking app (React, Node.js, Postgres), planted eight faults that are common in such apps and ran my checks. Then I fixed all eight and ran the same checks again.

[![The first page of the sample report](report/1-cover.png)](report/app-health-check-sample.pdf)

**[Read the sample report (PDF, 4 pages)](report/app-health-check-sample.pdf)**

## What the checks found

| Fault | As built | After the fixes |
|---|---|---|
| Any customer can open everyone's bookings | All 182 opened | None opened |
| A booking can be marked as paid without paying | Made-up message accepted | Refused |
| The secret key to the payment account is in the web page | Found | Gone |
| Any customer can open the owner's customer list | All 121 accounts shown | Refused |
| Passwords can be guessed without limit, and sign-ins never end | 200 guesses, no pause | Pause after 5, old sign-ins refused |
| The last place in a class can be sold more than once | 8 bookings for 1 place | 1 booking |
| The class page is slow, and every new class makes it slower | 81 database queries, 0.51 s | 1 query, 0.007 s |
| Error messages show how the app is built | File names shown | Hidden |

Eight everyday tasks, such as booking, paying and opening the customer list, work in both versions.

A later [security test](https://github.com/ImperiumWebApplications/security-test-sample) of the same app went deeper and found more, some of it in `after/` too: signing out doesn't end the session there, for example.

## What's in here

- `before/`: the app as first built, with the eight faults. Please don't put it online. The payment key in it is made up and opens nothing.
- `after/`: the same app with the faults fixed.
- `web/` and `shared/`: the pages and the demo database, used by both versions.
- `checks/run.mjs`: runs the eight checks and the eight everyday tasks on both versions and saves what it saw in `checks/results.json`.
- `report/`: the sample report, made from those results.

## Run it yourself

You need Node.js 22 or newer on macOS or Linux (on Windows, use WSL).

    npm install
    npm run check
    npm run start:after

The last command starts the fixed app on your computer and shows its address and two demo sign-ins.

Two of the checks add 5 ms to each database query, to stand in for the trip to a hosted database. The others use the local database as it is.

This is a demo, not client work. All customers are made up, and I used AI coding tools to build it.
