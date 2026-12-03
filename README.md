# Personal Dashboard

A single-page dashboard that runs free on Cloudflare (Workers + D1), so nothing needs to stay running on your PC.

- **Calendar** – two Google calendars merged, read-only, duplicates collapsed (same title + same start = one item, badged "both"). Events your Discord bot adds appear here instantly.
- **Weather** – Melbourne FL, Kingman AZ, Pittsburgh PA (Open-Meteo, no API key) plus a local-time clock for each.
- **To-do** (items created from the email check show a ✉️ and are never duplicated), **Ideas** (Personal / Research boards), **Research tracker** (papers, experiments, deadlines, reading), **Links**.
- **Daily digest** (7am ET) and **weekly review** (Sundays) posted to Discord via webhook.
  The header has a **Send digest** button (and the review card a **Send review** button) to post either one on demand; they need the access token.
- Installable as a phone/desktop app (PWA).

No login: anyone with the URL can *view*. Every *write* (UI or bot) needs the `API_TOKEN` bearer token.
Keep the URL private; Cloudflare Access (free) can be added later without code changes.

## Deploy (one time, ~10 minutes)

Needs a free Cloudflare account and Node 20+.

```bash
npm install
npx wrangler login
npx wrangler d1 create personal-dashboard      # copy ONLY the database_id into wrangler.toml
npm run db:init                                # creates the tables
npx wrangler secret put API_TOKEN              # any long random string
npx wrangler secret put ICS_FEEDS              # see below
npx wrangler secret put DISCORD_WEBHOOK_URL    # optional: Discord channel > Integrations > Webhooks
npm run deploy
```

> **Keep `binding = "DB"` in `wrangler.toml`.** `wrangler d1 create` prints a suggested snippet with a different
> binding name; don't use it. The code reads the database as `env.DB`, so only the `database_id` line should change.

### Calendar feeds
Two personal calendars use their private iCal address. In Google Calendar (web), sign in as each account:
Settings > your calendar > **Integrate calendar** > **Secret address in iCal format**.
Do this for `tempert.alex.jet@gmail.com` and `atempert2017@my.fit.edu`. Treat those URLs like passwords.

The holiday calendars are public, so their URLs below need no secret. Put it all in the `ICS_FEEDS` secret as one line of JSON:

```json
[{"name":"Alex","url":"PASTE tempert.alex.jet secret iCal URL"},
 {"name":"FIT","url":"PASTE atempert2017 secret iCal URL"},
 {"name":"US holidays","url":"https://calendar.google.com/calendar/ical/en.usa%23holiday%40group.v.calendar.google.com/public/basic.ics"},
 {"name":"Christian holidays","url":"https://calendar.google.com/calendar/ical/en.christian%23holiday%40group.v.calendar.google.com/public/basic.ics"}]
```

If a feed can't be loaded, the dashboard shows a warning under the calendar instead of failing silently.
Google can take a few hours to reflect new events in these feeds, which is why events added through this app's API show up immediately.

## Local development

```bash
npm run db:init:local
printf 'API_TOKEN=dev\nICS_FEEDS=[]\n' > .dev.vars
npm run dev        # http://localhost:8787
npm test           # calendar parser tests
```

## API

Reads are public (`GET`). Writes need `Authorization: Bearer <API_TOKEN>`. All bodies are JSON.

| Resource | Fields |
|---|---|
| `/api/todos` | `title`*, `notes`, `due` (YYYY-MM-DD), `done` |
| `/api/ideas` | `title`*, `board` (personal/research), `body`, `tags`, `status` (spark/exploring/active/shelved/done) |
| `/api/research` | `title`*, `kind` (paper/experiment/deadline/reading), `url`, `due`, `status` (todo/in-progress/done), `notes` |
| `/api/links` | `title`*, `url`*, `category` |
| `/api/events` | `title`*, `start`* (ISO 8601 with offset/Z, or YYYY-MM-DD for all-day), `end`, `location`, `notes` |

`GET /api/<resource>`, `POST /api/<resource>`, `PATCH /api/<resource>/<id>`, `DELETE /api/<resource>/<id>`.
Send now (token required): `POST /api/digest`, `POST /api/review` post to the Discord webhook immediately.
Also: `GET /api/calendar?days=14`, `GET /api/weather`, `GET /api/digest?format=text`, `GET /api/review`, `GET /api/health`.

Example (what the Discord bot does):

```bash
curl -X POST https://YOUR-SITE.workers.dev/api/todos \
  -H "Authorization: Bearer $API_TOKEN" -H "content-type: application/json" \
  -d '{"title":"Email Dr. Lee","due":"2026-12-10"}'
```

## Upgrading an existing deployment

When a release adds a file under `migrations/`, run it once **before** deploying the new code:

```bash
npm run db:migrate      # migrations/0001_todo_source_ref.sql: adds todos.source and todos.ref
npm run deploy
```

Fresh installs just run `npm run db:init` (it already includes the changes).

## Discord bot

`bot/dash.sh` is a small client the bot runs (it reads the URL and token from a git-ignored `dashboard.env`, and passes the
token to curl on stdin so it never appears in commands). `bot/CLAUDE-dashboard.md` is the instruction block to append to the
bot's `CLAUDE.md`. Setup details are in those files.

## Behavior notes

- Calendar de-duplication: same title + same start time = one entry (badged "both" when it came from two feeds).
- Flight duplicates (e.g. Gmail's auto "Flight to X (AA 123)" and a travel app's entry) collapse by flight code within 12 hours.
- Cron times are UTC: the daily digest is 7am ET in winter and 8am ET in summer.
- Writes need the bearer token; reads are public. Keep the URL private.

## Layout

```
src/worker.js   API, weather, calendar merge, digest/review, cron
src/ics.js      ICS parser, recurrence expansion, de-duplication
public/         static frontend (index.html, app.js, style.css, PWA files)
schema.sql      D1 tables
test/           parser, de-duplication and flight-merge tests
bot/            Discord bot client script and instructions
docs/discord-bot-prompt.md   what to ask your Discord bot
```
