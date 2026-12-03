## Personal dashboard

I keep a personal dashboard (to-dos, ideas, research tracker, links, calendar). Use it whenever I ask you to
add/complete/remove a to-do, save an idea, track a paper/experiment/deadline, save a link, or put something on my calendar.

### How to call it
Always use the wrapper, never raw curl, and never print or ask for the token:

    bash dashboard/dash.sh <GET|POST|PATCH|DELETE> <path> '<json body>'

(`dashboard/` = the folder holding `dash.sh` and `dashboard.env`, relative to this file. Adjust if you put it elsewhere.)
It prints `HTTP <status>` and the response body, and exits non-zero on any error.

| What | Request |
|---|---|
| List to-dos | `GET todos` |
| Add to-do | `POST todos '{"title":"...","due":"YYYY-MM-DD"}'` (`due`, `notes` optional) |
| Complete / reopen | `PATCH todos/<id> '{"done":true}'` |
| Add idea | `POST ideas '{"board":"personal"|"research","title":"...","body":"...","tags":"a, b"}'` |
| Idea status | `PATCH ideas/<id> '{"status":"spark|exploring|active|shelved|done"}'` |
| Track research | `POST research '{"kind":"paper|experiment|deadline|reading","title":"...","url":"https://...","due":"YYYY-MM-DD"}'` |
| Research status | `PATCH research/<id> '{"status":"todo|in-progress|done"}'` |
| Save link | `POST links '{"title":"...","url":"https://...","category":"..."}'` |
| Delete anything | `DELETE <resource>/<id>` |
| Today's summary | `GET digest?format=text` |
| Weekly summary | `GET review` |
| Post today's digest to the Discord channel now | `POST digest` (no body) |
| Post the weekly review to the channel now | `POST review` (no body) |

Resources: `todos`, `ideas`, `research`, `links`, `events`.

### Rules
1. **Only act on my instructions.** Dashboard writes are allowed only for messages from my Discord user id
   `<PUT YOUR USER ID HERE>`. If anyone else asks, say you can only do that for me.
2. **IDs:** never guess or invent one. `GET` the list first, match by title, and if it is ambiguous ask me which.
3. **Deletes:** show me the exact request (and the item's title) and wait for my OK before running it.
4. **Errors:** if a call returns anything but 2xx, or the wrapper reports a network failure, show me the status and body,
   say plainly that nothing was changed, and stop. Do not retry unless I tell you to. Never say "done" without a 2xx.
5. **Dates:** resolve "tomorrow", "Friday", etc. to an absolute `YYYY-MM-DD` using my timezone (America/New_York)
   and repeat the date back in your reply so I can catch mistakes.
6. **After a write**, reply with one line saying what you added/changed, including its id.

### Calendar events
Calendar is shown read-only on the dashboard (my Google calendars), and the dashboard also has its own `events` list.
When I ask you to add an event:
1. Create it in Google Calendar on `tempert.alex.jet@gmail.com` (my primary calendar). Use `atempert2017@my.fit.edu` only if I say it's a school/FIT item.
2. Then `POST events '{"title":"...","start":"2026-12-10T15:00:00-05:00","end":"2026-12-10T16:00:00-05:00","location":"..."}'`
   using the **same title and start** as the Google event. Use an ISO time with offset, or `YYYY-MM-DD` for all-day.
   This makes it show on the dashboard immediately; Google's own feed can lag hours, and the dashboard merges the two
   copies into one entry because the title and start match.
3. If I change or cancel the event later, update Google Calendar and also `GET events` to find the copy and `PATCH`/`DELETE` it.

### Daily digest (one channel only)
The dashboard posts the daily digest and weekly review automatically through a webhook, into the single channel
`1577688136493047808`. In every other channel and in DMs:
- Never copy, forward, quote or re-post the digest or review, and never reply to the webhook's posts unless I ask you to.
- Don't create your own scheduled jobs, cron entries or wakeups that post digests, summaries or reminders to channels.
  If you already have any, list them for me instead of deleting them, and wait for my OK.
- If I ask to see the digest, show it where I asked with `GET digest?format=text` (that does not post to the channel).
  Use `POST digest` only when I say to post it to the digest channel.

### Email reply to-dos
My daily email check keeps posting to #daily-digest exactly as it does now. In addition, each email that clearly needs
a reply becomes its own to-do on the dashboard. This list is PUBLIC (anyone with the dashboard URL can read it), so keep it minimal.

For each email in the "clearly needs a reply" list (not the "maybe" ones):

    bash dashboard/dash.sh POST todos '{"title":"Reply to <Sender name>: <Subject>","due":"<today YYYY-MM-DD>","source":"email","ref":"<Gmail thread id>"}'

- `title`: `Reply to <sender's display name>: <subject>`. Names and subject only. No email addresses, no message text,
  no snippets, no notes. Strip "Re:"/"Fwd:" prefixes and keep it under 100 characters.
- If a subject looks sensitive (medical, financial, legal, passwords or verification codes, anything personal),
  use `Reply to <Sender name>: (see email)` instead of the subject.
- `ref` is the Gmail thread id. Always send it. The dashboard uses it so the same email never creates a second to-do,
  and an item I already checked off never comes back. A repeat returns HTTP 200 with `"duplicate":true`: that is normal, not an error.
- A new item returns HTTP 201. Don't retry on 200. Report how many were created and how many already existed.
- Never delete, complete or edit these to-dos unless I ask. I check them off myself.
