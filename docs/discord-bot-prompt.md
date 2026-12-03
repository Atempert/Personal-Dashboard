# Prompt to give your Discord Claude bot

Paste this to the bot and bring its answer back. Nothing here asks it to reveal secrets: do NOT paste any token or key in your reply.

---

I'm building a personal dashboard (a website backed by a small REST API) and I want you to be able to read and update it for me from Discord. Before I wire it up, please answer these questions precisely. If you're not sure of something, say so and, if you can, check instead of guessing.

1. **What are you built on?** Language and framework (e.g. discord.py, discord.js, Claude Agent SDK, Claude Code, a custom loop), and which Claude model/API you use.
2. **Can you make outbound HTTPS requests** (curl/fetch/requests) to an arbitrary URL, with custom headers like `Authorization: Bearer ...`? Show me the exact tool or function you'd use, and try `GET https://example.com` to prove it works.
3. **Tools and integrations you already have.** List every tool/MCP server/connector you can call. In particular: do you have Google Calendar access? If so, for which of my accounts, and can you create events?
4. **Where do your instructions/memory live?** (a system prompt file, CLAUDE.md, a database, a skills folder). Where would I add a new instruction such as "when I say 'add to my to-do', call the dashboard API"? Give me the file path or the way to do it.
5. **Where do secrets live for you?** (.env file, environment variables, secrets manager). I'll store a dashboard API token there. Tell me the variable-naming convention you'd use and confirm you can read it at runtime without printing it in chat.
6. **Can you post or act on a schedule or webhook,** or only reply when I message you? (I plan to have the dashboard post a daily digest into a Discord channel through a webhook; I'd like you to be able to read that channel and discuss it.)
7. **Which channels/DMs are you listening in,** and what's your permission model (can I restrict dashboard writes to only me)?
8. **Failure behavior:** if an API call returns 4xx/5xx, what do you do? I want you to show me the error and NOT retry blindly or claim success.

Finally, confirm you understand the task I'll give you next: you'll add and complete to-dos, add ideas and research items, save links, and add calendar events through a REST API. You must always show me what you're about to write for anything destructive (delete) and never invent IDs.

---

## What I'll do with the answer
- Q1-2 decide whether the bot calls the API directly or I give it a small helper script/skill.
- Q3 decides how calendar events get created. If the bot already has Google Calendar write access, events can go straight to Google (and appear on the dashboard after Google refreshes its feed). Otherwise it uses `POST /api/events` and they show on the dashboard immediately.
- Q4-5 tell me where to put the instruction file and the token.
