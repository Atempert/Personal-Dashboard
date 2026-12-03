import { parseIcs, occurrences, toItem, dedupe } from './ics.js';

// ---- config --------------------------------------------------------------

// Whitelisted columns per table: keeps the generic CRUD safe from SQL injection via field names.
const TABLES = {
  todos: {
    cols: ['title', 'notes', 'due', 'done', 'source', 'ref'],
    // `ref` (e.g. a Gmail thread id) is write-only: it is never returned, so public readers can't see it.
    expose: 'id, title, notes, due, done, created_at, completed_at, source',
    required: ['title'],
    order: "done ASC, COALESCE(due, '9999') ASC, id DESC",
    filters: ['done', 'source'],
    enums: { source: ['email'] },
  },
  ideas: {
    cols: ['board', 'title', 'body', 'tags', 'status'],
    required: ['title'],
    order: 'id DESC',
    filters: ['board', 'status'],
    enums: { board: ['personal', 'research'], status: ['spark', 'exploring', 'active', 'shelved', 'done'] },
  },
  research: {
    cols: ['kind', 'title', 'url', 'due', 'status', 'notes'],
    required: ['title'],
    order: "CASE status WHEN 'in-progress' THEN 0 WHEN 'todo' THEN 1 ELSE 2 END, COALESCE(due, '9999') ASC, id DESC",
    filters: ['kind', 'status'],
    enums: { kind: ['paper', 'experiment', 'deadline', 'reading'], status: ['todo', 'in-progress', 'done'] },
    touch: 'updated_at',
  },
  links: {
    cols: ['title', 'url', 'category'],
    required: ['title', 'url'],
    order: 'category ASC, title ASC',
    filters: ['category'],
  },
  events: {
    cols: ['title', 'start', 'end', 'all_day', 'location', 'notes'],
    required: ['title', 'start'],
    order: 'start ASC',
    filters: [],
  },
};

const WEATHER_LOCATIONS = [
  { name: 'Melbourne, FL', lat: 28.0836, lon: -80.6081, tz: 'America/New_York' },
  { name: 'Kingman, AZ', lat: 35.1894, lon: -114.053, tz: 'America/Phoenix' },
  { name: 'Pittsburgh, PA', lat: 40.4406, lon: -79.9959, tz: 'America/New_York' },
];

const MAX_LEN = 4000;

// ---- helpers -------------------------------------------------------------

const json = (data, status = 200, headers = {}) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers },
  });

const fail = (status, error) => json({ error }, status);

function authorized(request, env) {
  if (!env.API_TOKEN) return false;
  const given = (request.headers.get('authorization') || '').replace(/^Bearer\s+/i, '');
  if (given.length !== env.API_TOKEN.length) return false;
  let diff = 0;
  for (let i = 0; i < given.length; i++) diff |= given.charCodeAt(i) ^ env.API_TOKEN.charCodeAt(i);
  return diff === 0;
}

function cleanValue(col, v) {
  if (v === null || v === undefined) return null;
  if (col === 'done' || col === 'all_day') return v ? 1 : 0;
  const s = String(v).trim().slice(0, MAX_LEN);
  return s === '' ? null : s;
}

function validate(table, col, v) {
  const cfg = TABLES[table];
  if (cfg.enums?.[col] && v !== null && !cfg.enums[col].includes(v)) {
    return `${col} must be one of: ${cfg.enums[col].join(', ')}`;
  }
  if (col === 'url' && v && !/^https?:\/\//i.test(v)) return 'url must start with http:// or https://';
  if ((col === 'due') && v && !/^\d{4}-\d{2}-\d{2}$/.test(v)) return 'due must be YYYY-MM-DD';
  if ((col === 'start' || col === 'end') && v && Number.isNaN(Date.parse(v))) return `${col} must be an ISO 8601 date/time`;
  return null;
}

async function readBody(request) {
  try {
    const b = await request.json();
    return b && typeof b === 'object' && !Array.isArray(b) ? b : null;
  } catch { return null; }
}

// ---- generic CRUD --------------------------------------------------------

async function crud(request, env, table, id, url) {
  const cfg = TABLES[table];
  const q = (col) => `"${col}"`;

  if (request.method === 'GET') {
    if (id) {
      const row = await env.DB.prepare(`SELECT ${cfg.expose || '*'} FROM ${table} WHERE id = ?`).bind(id).first();
      return row ? json(row) : fail(404, 'not found');
    }
    const where = [], binds = [];
    for (const f of cfg.filters) {
      const v = url.searchParams.get(f);
      if (v !== null) { where.push(`${q(f)} = ?`); binds.push(f === 'done' ? (v === '1' || v === 'true' ? 1 : 0) : v); }
    }
    const sql = `SELECT ${cfg.expose || '*'} FROM ${table}${where.length ? ' WHERE ' + where.join(' AND ') : ''} ORDER BY ${cfg.order} LIMIT 500`;
    const { results } = await env.DB.prepare(sql).bind(...binds).all();
    return json(results);
  }

  if (!authorized(request, env)) return fail(401, 'missing or invalid bearer token');

  if (request.method === 'DELETE') {
    if (!id) return fail(400, 'id required');
    const gone = await env.DB.prepare(`DELETE FROM ${table} WHERE id = ? RETURNING id`).bind(id).first();
    return gone ? json({ ok: true, deleted: id }) : fail(404, 'not found');
  }

  const body = await readBody(request);
  if (!body) return fail(400, 'JSON object body required');

  const fields = {};
  for (const col of cfg.cols) {
    if (!(col in body)) continue;
    const v = cleanValue(col, body[col]);
    const err = validate(table, col, v);
    if (err) return fail(400, err);
    fields[col] = v;
  }

  if (request.method === 'POST') {
    for (const col of cfg.required) if (!fields[col]) return fail(400, `${col} is required`);
    if (table === 'events' && fields.all_day === undefined) fields.all_day = /^\d{4}-\d{2}-\d{2}$/.test(fields.start) ? 1 : 0;
    if (fields.ref) {
      if (fields.ref.length > 200) return fail(400, 'ref must be 200 characters or fewer');
      // Same ref seen before (open OR already completed/deleted-by-you): return it, never create a duplicate.
      const existing = await env.DB.prepare(`SELECT ${cfg.expose || '*'} FROM ${table} WHERE ref = ?`).bind(fields.ref).first();
      if (existing) return json({ ...existing, duplicate: true }, 200);
    }
    const cols = Object.keys(fields);
    const res = await env.DB
      .prepare(`INSERT INTO ${table} (${cols.map(q).join(', ')}) VALUES (${cols.map(() => '?').join(', ')}) RETURNING ${cfg.expose || '*'}`)
      .bind(...cols.map((c) => fields[c]))
      .first();
    return json(res, 201);
  }

  if (request.method === 'PATCH') {
    if (!id) return fail(400, 'id required');
    const cols = Object.keys(fields);
    if (!cols.length) return fail(400, 'no updatable fields supplied');
    for (const col of cfg.required) if (col in fields && !fields[col]) return fail(400, `${col} cannot be empty`);
    const sets = cols.map((c) => `${q(c)} = ?`);
    if (table === 'todos' && 'done' in fields) sets.push(fields.done ? "completed_at = datetime('now')" : 'completed_at = NULL');
    if (cfg.touch) sets.push(`${cfg.touch} = datetime('now')`);
    const row = await env.DB
      .prepare(`UPDATE ${table} SET ${sets.join(', ')} WHERE id = ? RETURNING ${cfg.expose || '*'}`)
      .bind(...cols.map((c) => fields[c]), id)
      .first();
    return row ? json(row) : fail(404, 'not found');
  }

  return fail(405, 'method not allowed');
}

// ---- weather -------------------------------------------------------------

async function weather(ctx) {
  const params = new URLSearchParams({
    latitude: WEATHER_LOCATIONS.map((l) => l.lat).join(','),
    longitude: WEATHER_LOCATIONS.map((l) => l.lon).join(','),
    current: 'temperature_2m,apparent_temperature,relative_humidity_2m,weather_code,wind_speed_10m,is_day',
    daily: 'weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max',
    temperature_unit: 'fahrenheit',
    wind_speed_unit: 'mph',
    timezone: 'auto',
    forecast_days: '5',
  });
  const upstream = `https://api.open-meteo.com/v1/forecast?${params}`;
  const cache = caches.default;
  const key = new Request(upstream);
  let res = await cache.match(key);
  if (!res) {
    res = await fetch(upstream);
    if (!res.ok) throw new Error(`weather upstream ${res.status}`);
    res = new Response(res.body, res);
    res.headers.set('cache-control', 'public, max-age=900');
    ctx.waitUntil(cache.put(key, res.clone()));
  }
  const data = await res.json();
  const arr = Array.isArray(data) ? data : [data];
  return arr.map((d, i) => ({
    ...WEATHER_LOCATIONS[i],
    current: d.current,
    daily: d.daily.time.map((t, j) => ({
      date: t,
      code: d.daily.weather_code[j],
      high: d.daily.temperature_2m_max[j],
      low: d.daily.temperature_2m_min[j],
      precip: d.daily.precipitation_probability_max[j],
    })),
  }));
}

// ---- calendar ------------------------------------------------------------

async function loadFeeds(env, ctx, fromMs, toMs) {
  let feeds = [];
  try { feeds = JSON.parse(env.ICS_FEEDS || '[]'); } catch { /* reported below */ }
  const errors = [];
  if (!Array.isArray(feeds) || !feeds.length) errors.push('No calendar feeds configured (ICS_FEEDS secret).');

  const items = [];
  await Promise.all((Array.isArray(feeds) ? feeds : []).map(async (f) => {
    try {
      const res = await fetch(f.url, { cf: { cacheTtl: 300, cacheEverything: true } });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const events = parseIcs(await res.text(), env.TZ || 'UTC');
      for (const o of occurrences(events, fromMs, toMs)) items.push(toItem(o, f.name));
    } catch (e) {
      errors.push(`${f.name || 'calendar'}: ${e.message}`);
    }
  }));
  return { items, errors };
}

async function customEvents(env, fromMs, toMs) {
  const { results } = await env.DB.prepare('SELECT * FROM events').all();
  const out = [];
  for (const e of results) {
    const allDay = !!e.all_day || /^\d{4}-\d{2}-\d{2}$/.test(e.start);
    const s = Date.parse(allDay ? `${e.start.slice(0, 10)}T00:00:00Z` : e.start);
    if (Number.isNaN(s)) continue;
    let end = e.end ? Date.parse(allDay ? `${e.end.slice(0, 10)}T00:00:00Z` : e.end) : NaN;
    if (Number.isNaN(end) || end < s) end = allDay ? s + 86400000 : s;
    const overlaps = end > s ? end > fromMs && s < toMs : s >= fromMs && s < toMs;
    if (overlaps) out.push(toItem({ title: e.title, location: e.location || '', allDay, startUtc: s, endUtc: end }, 'Added by Claude'));
  }
  return out;
}

async function calendar(env, ctx, days) {
  const from = Date.now() - 12 * 3600 * 1000; // include events that started earlier today
  const to = Date.now() + days * 86400000;
  const [{ items, errors }, custom] = await Promise.all([loadFeeds(env, ctx, from, to), customEvents(env, from, to)]);
  return { events: dedupe([...items, ...custom]), errors, tz: env.TZ || 'UTC' };
}

// ---- digest / review -----------------------------------------------------

function fmtTime(iso, tz) {
  return new Intl.DateTimeFormat('en-US', { timeZone: tz, hour: 'numeric', minute: '2-digit' }).format(new Date(iso));
}
function localDate(tz, offsetDays = 0) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(new Date(Date.now() + offsetDays * 86400000));
}

async function buildDigest(env, ctx) {
  const tz = env.TZ || 'UTC';
  const today = localDate(tz);
  const cal = await calendar(env, ctx, 2);
  const todays = cal.events.filter((e) => (e.allDay ? e.start <= today && e.end > today : today === new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(new Date(e.start))));
  const { results: todos } = await env.DB.prepare("SELECT * FROM todos WHERE done = 0 ORDER BY COALESCE(due, '9999') ASC, id ASC").all();
  const overdue = todos.filter((t) => t.due && t.due < today);
  const dueToday = todos.filter((t) => t.due === today);
  const { results: deadlines } = await env.DB
    .prepare("SELECT title, due FROM research WHERE status != 'done' AND due IS NOT NULL AND due <= ? ORDER BY due ASC LIMIT 10")
    .bind(localDate(tz, 7)).all();

  const lines = [`**Good morning — ${new Intl.DateTimeFormat('en-US', { timeZone: tz, weekday: 'long', month: 'long', day: 'numeric' }).format(new Date())}**`, ''];
  lines.push('**Today**');
  lines.push(...(todays.length ? todays.map((e) => `• ${e.allDay ? 'All day' : fmtTime(e.start, tz)} — ${e.title}${e.location ? ` (${e.location})` : ''}`) : ['• Nothing on the calendar']));
  lines.push('', '**To-do**');
  if (overdue.length) lines.push(...overdue.map((t) => `• ⚠️ overdue (${t.due}): ${t.title}`));
  if (dueToday.length) lines.push(...dueToday.map((t) => `• due today: ${t.title}`));
  const rest = todos.filter((t) => !overdue.includes(t) && !dueToday.includes(t));
  lines.push(`• ${rest.length} other open item${rest.length === 1 ? '' : 's'}`);
  if (deadlines.length) {
    lines.push('', '**Research deadlines (next 7 days)**');
    lines.push(...deadlines.map((d) => `• ${d.due}: ${d.title}`));
  }
  if (cal.errors.length) lines.push('', `_Calendar warnings: ${cal.errors.join('; ')}_`);
  return { text: lines.join('\n'), today: todays, todos: { overdue, dueToday, open: todos.length }, deadlines };
}

async function buildReview(env, ctx) {
  const tz = env.TZ || 'UTC';
  const one = async (sql) => (await env.DB.prepare(sql).first()).n;
  const completed = await one("SELECT COUNT(*) n FROM todos WHERE completed_at >= datetime('now','-7 days')");
  const added = await one("SELECT COUNT(*) n FROM todos WHERE created_at >= datetime('now','-7 days')");
  const open = await one('SELECT COUNT(*) n FROM todos WHERE done = 0');
  const newIdeas = await one("SELECT COUNT(*) n FROM ideas WHERE created_at >= datetime('now','-7 days')");
  const researchDone = await one("SELECT COUNT(*) n FROM research WHERE status = 'done' AND updated_at >= datetime('now','-7 days')");
  const researchOpen = await one("SELECT COUNT(*) n FROM research WHERE status != 'done'");
  const { results: doneList } = await env.DB.prepare("SELECT title FROM todos WHERE completed_at >= datetime('now','-7 days') ORDER BY completed_at DESC LIMIT 10").all();
  const { results: ideaList } = await env.DB.prepare("SELECT title, board FROM ideas WHERE created_at >= datetime('now','-7 days') ORDER BY id DESC LIMIT 10").all();
  const cal = await calendar(env, ctx, 7);
  const stats = { completed, added, open, newIdeas, researchDone, researchOpen, upcomingEvents: cal.events.length };

  const lines = ['**Weekly review**', '',
    `• To-dos: ${completed} completed, ${added} added, ${open} still open`,
    `• Ideas: ${newIdeas} new`,
    `• Research: ${researchDone} finished, ${researchOpen} open`,
    `• Next 7 days: ${cal.events.length} calendar events`];
  if (doneList.length) lines.push('', '**Finished**', ...doneList.map((t) => `• ${t.title}`));
  if (ideaList.length) lines.push('', '**New ideas**', ...ideaList.map((i) => `• [${i.board}] ${i.title}`));
  return { stats, completed: doneList, ideas: ideaList, text: lines.join('\n'), tz };
}

// A webhook can only ever post to the one channel it was created in. If DISCORD_CHANNEL_ID is set, confirm the
// webhook really belongs to that channel before posting, so a wrong/rotated webhook can never post somewhere else.
let verifiedWebhook = null;

async function postToDiscord(env, content) {
  const url = env.DISCORD_WEBHOOK_URL;
  if (!url) throw new Error('DISCORD_WEBHOOK_URL is not set');

  if (env.DISCORD_CHANNEL_ID && verifiedWebhook !== url) {
    const info = await fetch(url); // GET on a webhook URL returns its metadata, including channel_id
    if (!info.ok) throw new Error(`Discord webhook lookup returned ${info.status}`);
    const { channel_id } = await info.json();
    if (channel_id !== env.DISCORD_CHANNEL_ID) {
      throw new Error(`webhook posts to channel ${channel_id}, not the allowed channel ${env.DISCORD_CHANNEL_ID}; refusing to post`);
    }
    verifiedWebhook = url;
  }

  const res = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    // allowed_mentions: event/to-do titles must never be able to ping @everyone or users.
    body: JSON.stringify({ content: content.slice(0, 1990), allowed_mentions: { parse: [] } }),
  });
  if (!res.ok) throw new Error(`Discord webhook returned ${res.status}`);
}

// ---- entrypoints ---------------------------------------------------------

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (!url.pathname.startsWith('/api/')) return env.ASSETS.fetch(request);

    const parts = url.pathname.split('/').filter(Boolean).slice(1); // after "api"
    const [resource, rawId] = parts;
    const id = rawId && /^\d+$/.test(rawId) ? Number(rawId) : null;
    if (rawId && !id) return fail(404, 'not found');

    try {
      if (resource === 'health') return json({ ok: true, writeEnabled: !!env.API_TOKEN, feeds: !!env.ICS_FEEDS });
      if (resource === 'weather' && request.method === 'GET') return json(await weather(ctx));
      if (resource === 'calendar' && request.method === 'GET') {
        const days = Math.min(60, Math.max(1, Number(url.searchParams.get('days')) || 14));
        return json(await calendar(env, ctx, days));
      }
      // POST /api/digest and POST /api/review send to Discord right now (token required): handy for testing.
      if ((resource === 'digest' || resource === 'review') && request.method === 'POST') {
        if (!authorized(request, env)) return fail(401, 'missing or invalid bearer token');
        if (!env.DISCORD_WEBHOOK_URL) return fail(400, 'DISCORD_WEBHOOK_URL is not set');
        const d = resource === 'digest' ? await buildDigest(env, ctx) : await buildReview(env, ctx);
        await postToDiscord(env, d.text);
        return json({ ok: true, posted: resource });
      }
      if (resource === 'digest' && request.method === 'GET') {
        const d = await buildDigest(env, ctx);
        return url.searchParams.get('format') === 'text' ? new Response(d.text, { headers: { 'content-type': 'text/plain; charset=utf-8' } }) : json(d);
      }
      if (resource === 'review' && request.method === 'GET') return json(await buildReview(env, ctx));
      if (resource && TABLES[resource]) return await crud(request, env, resource, id, url);
      return fail(404, 'not found');
    } catch (e) {
      console.error(e);
      return fail(500, e.message || 'internal error');
    }
  },

  async scheduled(event, env, ctx) {
    const weekly = event.cron === '0 14 * * SUN'; // must match the cron in wrangler.toml
    const text = weekly ? (await buildReview(env, ctx)).text : (await buildDigest(env, ctx)).text;
    await postToDiscord(env, text);
  },
};
