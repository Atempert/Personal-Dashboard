import { messagesApi, proposalsApi } from './bridge.js';
import { parseIcs, occurrences, toItem, dedupe } from './ics.js';
import {
  WEATHER_LOCATIONS, HOME, activeTrip, digestLocations, formatWeatherLine, normalizePlace,
  pickPlace, placeLabel, scheduledKind, tripLocation,
} from './places.js';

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
    // `ref` is hidden from public readers; a caller with the token (the bot) may read it.
    const sel = table === 'todos' && authorized(request, env) ? `${cfg.expose}, ref` : (cfg.expose || '*');
    if (id) {
      const row = await env.DB.prepare(`SELECT ${sel} FROM ${table} WHERE id = ?`).bind(id).first();
      return row ? json(row) : fail(404, 'not found');
    }
    const where = [], binds = [];
    for (const f of cfg.filters) {
      const v = url.searchParams.get(f);
      if (v !== null) { where.push(`${q(f)} = ?`); binds.push(f === 'done' ? (v === '1' || v === 'true' ? 1 : 0) : v); }
    }
    const sql = `SELECT ${sel} FROM ${table}${where.length ? ' WHERE ' + where.join(' AND ') : ''} ORDER BY ${cfg.order} LIMIT 500`;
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

async function weather(ctx, env, locations = WEATHER_LOCATIONS) {
  const params = new URLSearchParams({
    latitude: locations.map((l) => l.lat).join(','),
    longitude: locations.map((l) => l.lon).join(','),
    current: 'temperature_2m,apparent_temperature,relative_humidity_2m,weather_code,wind_speed_10m,is_day',
    daily: 'weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max',
    temperature_unit: 'fahrenheit',
    wind_speed_unit: 'mph',
    timezone: 'auto',
    forecast_days: '5',
  });
  const upstream = `${env.WEATHER_URL || 'https://api.open-meteo.com/v1/forecast'}?${params}`;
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
    ...locations[i],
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

// ---- trips (private: even reads need the token) --------------------------

const isDate = (s) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`));

async function geocode(env, place) {
  const [name, ...rest] = place.split(',');
  const base = env.GEOCODE_URL || 'https://geocoding-api.open-meteo.com/v1/search';
  const res = await fetch(`${base}?${new URLSearchParams({ name: name.trim(), count: '10', language: 'en', format: 'json' })}`);
  if (!res.ok) throw Object.assign(new Error(`place lookup failed (HTTP ${res.status}); try again, or send lat and lon`), { status: 502 });
  const { results = [] } = await res.json();
  const hit = pickPlace(results, rest.join(','));
  if (!hit) {
    throw Object.assign(new Error(`could not find "${place}". Add the state or country (e.g. "San Francisco, CA"), or send lat and lon.`), { status: 400 });
  }
  return { label: placeLabel(hit), lat: hit.latitude, lon: hit.longitude, tz: hit.timezone };
}

async function tripsApi(request, env, id) {
  if (!authorized(request, env)) return fail(401, 'missing or invalid bearer token');

  if (request.method === 'GET') {
    const { results } = await env.DB.prepare('SELECT id, place, label, lat, lon, tz, start, "end" FROM trips ORDER BY start DESC LIMIT 200').all();
    return json(results);
  }
  if (request.method === 'DELETE') {
    if (!id) return fail(400, 'id required');
    const gone = await env.DB.prepare('DELETE FROM trips WHERE id = ? RETURNING id').bind(id).first();
    return gone ? json({ ok: true, deleted: id }) : fail(404, 'not found');
  }
  if (request.method !== 'POST') return fail(405, 'method not allowed');

  const body = await readBody(request);
  if (!body) return fail(400, 'JSON object body required');
  const place = typeof body.place === 'string' ? body.place.trim().slice(0, 100) : '';
  if (!place) return fail(400, 'place is required');
  if (!isDate(body.start) || !isDate(body.end)) return fail(400, 'start and end must be YYYY-MM-DD');
  if (body.start > body.end) return fail(400, 'start must be on or before end');

  let loc;
  if (typeof body.lat === 'number' && typeof body.lon === 'number' && Math.abs(body.lat) <= 90 && Math.abs(body.lon) <= 180) {
    loc = { label: place, lat: body.lat, lon: body.lon, tz: typeof body.tz === 'string' ? body.tz : null };
  } else {
    const known = WEATHER_LOCATIONS.find((k) => normalizePlace(k.name) === normalizePlace(place));
    try { loc = known ? { label: known.name, lat: known.lat, lon: known.lon, tz: known.tz } : await geocode(env, place); }
    catch (e) { return fail(e.status || 500, e.message); }
  }
  const row = await env.DB
    .prepare('INSERT INTO trips (place, label, lat, lon, tz, start, "end") VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING id, place, label, lat, lon, tz, start, "end"')
    .bind(place, loc.label, loc.lat, loc.lon, loc.tz, body.start, body.end)
    .first();
  return json(row, 201);
}

// Mark open email-created to-dos done, by their write-only ref. Only source='email' and only open ones are touched.
async function completeByRef(request, env) {
  if (!authorized(request, env)) return fail(401, 'missing or invalid bearer token');
  const body = await readBody(request);
  const refs = body && Array.isArray(body.refs) ? body.refs.filter((r) => typeof r === 'string' && r && r.length <= 200) : null;
  if (!refs || !refs.length) return fail(400, 'refs must be a non-empty array of strings');
  if (refs.length > 50) return fail(400, 'at most 50 refs per call');
  const items = [];
  for (const ref of refs) {
    const row = await env.DB
      .prepare("UPDATE todos SET done = 1, completed_at = datetime('now') WHERE ref = ? AND source = 'email' AND done = 0 RETURNING id, title")
      .bind(ref).first();
    if (row) items.push(row);
  }
  return json({ completed: items.length, requested: refs.length, items });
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

const localDateOf = (iso, tz) => new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(new Date(iso));

// Weather only for where you are: home normally, the trip location during a trip, both on the first and last day.
async function digestWeather(env, ctx, today) {
  try {
    let trip = null;
    try {
      const { results } = await env.DB.prepare('SELECT * FROM trips').all();
      trip = activeTrip(results, today);
    } catch { /* trips table not migrated yet: behave as if at home */ }
    const data = await weather(ctx, env, digestLocations(HOME, trip, today));
    return data.map(formatWeatherLine);
  } catch (e) {
    console.error('digest weather failed', e);
    return ['• Weather unavailable right now'];
  }
}

async function buildDigest(env, ctx) {
  const tz = env.TZ || 'UTC';
  const today = localDate(tz);
  const tomorrow = localDate(tz, 1);
  const cal = await calendar(env, ctx, 3);
  const eventsOn = (d) => cal.events.filter((e) => (e.allDay ? e.start <= d && e.end > d : localDateOf(e.start, tz) === d));
  const todays = eventsOn(today);
  const tomorrows = eventsOn(tomorrow);
  const { results: todos } = await env.DB.prepare("SELECT * FROM todos WHERE done = 0 ORDER BY COALESCE(due, '9999') ASC, id ASC").all();
  const overdue = todos.filter((t) => t.due && t.due < today);
  const dueToday = todos.filter((t) => t.due === today);
  const { results: deadlines } = await env.DB
    .prepare("SELECT title, due FROM research WHERE status != 'done' AND due IS NOT NULL AND due <= ? ORDER BY due ASC LIMIT 10")
    .bind(localDate(tz, 7)).all();
  const weatherLines = await digestWeather(env, ctx, today);

  const evLine = (e) => `• ${e.allDay ? 'All day' : fmtTime(e.start, tz)} — ${e.title}${e.location ? ` (${e.location})` : ''}`;
  const lines = [`**Good morning — ${new Intl.DateTimeFormat('en-US', { timeZone: tz, weekday: 'long', month: 'long', day: 'numeric' }).format(new Date())}**`, ''];
  lines.push('**Weather**', ...weatherLines, '');
  lines.push('**Today**');
  lines.push(...(todays.length ? todays.map(evLine) : ['• Nothing on the calendar']));
  lines.push('', '**Tomorrow**');
  lines.push(...(tomorrows.length ? tomorrows.map(evLine) : ['• Nothing on the calendar']));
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
  return { text: lines.join('\n'), weather: weatherLines, today: todays, tomorrow: tomorrows, todos: { overdue, dueToday, open: todos.length }, deadlines };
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
    // POST /api/todos/complete is the one non-numeric sub-path.
    if (resource === 'todos' && rawId === 'complete' && request.method === 'POST') {
      try { return await completeByRef(request, env); } catch (e) { console.error(e); return fail(500, e.message || 'internal error'); }
    }
    // Bridge routes: /api/messages[/seen] and /api/proposals[/:id[/decide|notified|done]]; all private (token required).
    if (resource === 'messages' || resource === 'proposals') {
      if (!authorized(request, env)) return fail(401, 'missing or invalid bearer token');
      const helpers = { json, fail, authorized, readBody };
      try {
        if (resource === 'messages') return await messagesApi(request, env, url, parts[1] || null, helpers);
        const pid = parts[1] && /^\d+$/.test(parts[1]) ? Number(parts[1]) : null;
        if (parts[1] && !pid) return fail(404, 'not found');
        return await proposalsApi(request, env, url, pid, parts[2] || null, helpers);
      } catch (e) { console.error(e); return fail(500, e.message || 'internal error'); }
    }
    const id = rawId && /^\d+$/.test(rawId) ? Number(rawId) : null;
    if (rawId && !id) return fail(404, 'not found');

    try {
      if (resource === 'health') return json({ ok: true, writeEnabled: !!env.API_TOKEN, feeds: !!env.ICS_FEEDS });
      if (resource === 'weather' && request.method === 'GET') return json(await weather(ctx, env));
      if (resource === 'trips') return await tripsApi(request, env, id);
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
        if (!authorized(request, env)) return fail(401, 'missing or invalid bearer token'); // may include where you are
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
    // wrangler.toml schedules each post at both its EST and EDT UTC hour; only the tick matching local time posts.
    const kind = scheduledKind(new Date(event.scheduledTime), env.TZ || 'UTC');
    if (!kind) return;
    const text = kind === 'review' ? (await buildReview(env, ctx)).text : (await buildDigest(env, ctx)).text;
    await postToDiscord(env, text);
  },
};
