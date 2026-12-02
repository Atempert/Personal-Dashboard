# Personal Dashboard

A single-page dashboard that runs free on Cloudflare (Workers + D1), so nothing needs to stay running on your PC.

- **Calendar** – two Google calendars merged, read-only, duplicates collapsed (same title + same start = one item, badged "both"). Events your Discord bot adds appear here instantly.
- **Weather** – Melbourne FL, Kingman AZ, Pittsburgh PA (Open-Meteo, no API key) plus a local-time clock for each.
- **To-do**, **Ideas** (Personal / Research boards), **Research tracker** (papers, experiments, deadlines, reading), **Links**.
- **Daily digest** (7am ET) and **weekly review** (Sundays) posted to Discord via webhook.
- Installable as a phone/desktop app (PWA).

No login: anyone with the URL can *view*. Every *write* (UI or bot) needs the `API_TOKEN` bearer token.
Keep the URL private; Cloudflare Access (free) can be added later without code changes.

## Deploy (one time, ~10 minutes)

Needs a free Cloudflare account and Node 20+.

```bash
npm install
npx wrangler login
npx wrangler d1 create personal-dashboard      # copy the database_id into wrangler.toml
npm run db:init                                # creates the tables
npx wrangler secret put API_TOKEN              # any long random string
npx wrangler secret put ICS_FEEDS              # see below
npx wrangler secret put DISCORD_WEBHOOK_URL    # optional: Discord channel > Integrations > Webhooks
npm run deploy
```

### Getting your two calendar feeds
Google Calendar (web) > Settings > your calendar > **Integrate calendar** > **Secret address in iCal format**. Do that for each account, then:

```json
[{"name":"Personal","url":"https://calendar.google.com/calendar/ical/.../basic.ics"},
 {"name":"School","url":"https://calendar.google.com/calendar/ical/.../basic.ics"}]
```
Treat those URLs like passwords. Google can take a few hours to reflect new events in these feeds, which is why events added through this app's API show up immediately.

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
Also: `GET /api/calendar?days=14`, `GET /api/weather`, `GET /api/digest?format=text`, `GET /api/review`, `GET /api/health`.

Example (what the Discord bot does):

```bash
curl -X POST https://YOUR-SITE.workers.dev/api/todos \
  -H "Authorization: Bearer $API_TOKEN" -H "content-type: application/json" \
  -d '{"title":"Email Dr. Lee","due":"2026-12-10"}'
```

## Layout

```
src/worker.js   API, weather, calendar merge, digest/review, cron
src/ics.js      ICS parser, recurrence expansion, de-duplication
public/         static frontend (index.html, app.js, style.css, PWA files)
schema.sql      D1 tables
test/           parser tests
docs/discord-bot-prompt.md   what to ask your Discord bot
```
