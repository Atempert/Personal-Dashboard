// Minimal, dependency-free ICS parser with recurrence expansion and de-duplication.
// Handles: TZID / UTC / floating / all-day dates, RRULE (DAILY, WEEKLY, MONTHLY, YEARLY with
// INTERVAL, COUNT, UNTIL, BYDAY, BYMONTHDAY, BYMONTH), EXDATE, RECURRENCE-ID overrides, DURATION.

const DAY = 86400000;

const WINDOWS_TZ = {
  'Eastern Standard Time': 'America/New_York',
  'Central Standard Time': 'America/Chicago',
  'Mountain Standard Time': 'America/Denver',
  'US Mountain Standard Time': 'America/Phoenix',
  'Pacific Standard Time': 'America/Los_Angeles',
  'UTC': 'UTC',
};

const dtfCache = new Map();
function dtf(tz) {
  let f = dtfCache.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone: tz, hourCycle: 'h23',
      year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit',
    });
    dtfCache.set(tz, f);
  }
  return f;
}

function resolveTz(tz, fallback) {
  const name = WINDOWS_TZ[tz] || tz;
  try { dtf(name); return name; } catch { return fallback; }
}

// Offset (local - utc) in ms of `tz` at the instant `utcMs`.
function offsetAt(utcMs, tz) {
  const o = {};
  for (const p of dtf(tz).formatToParts(new Date(utcMs))) o[p.type] = p.value;
  const asUtc = Date.UTC(+o.year, +o.month - 1, +o.day, +o.hour % 24, +o.minute, +o.second);
  return asUtc - Math.floor(utcMs / 1000) * 1000;
}

// Wall-clock time (expressed as a "naive" UTC ms) in `tz` -> real UTC ms.
export function zonedToUtc(naive, tz) {
  if (tz === 'UTC') return naive;
  let guess = naive - offsetAt(naive, tz);
  guess = naive - offsetAt(guess, tz);
  return guess;
}

// ---- parsing -------------------------------------------------------------

function unescapeText(s) {
  return s.replace(/\\([nN,;\\])/g, (_, c) => (c === 'n' || c === 'N' ? '\n' : c));
}

function splitOutsideQuotes(s, ch, once = false) {
  const parts = [];
  let cur = '', q = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === '"') q = !q;
    if (c === ch && !q) {
      parts.push(cur); cur = '';
      if (once) { parts.push(s.slice(i + 1)); return parts; }
    } else cur += c;
  }
  parts.push(cur);
  return parts;
}

function parseLine(line) {
  const [left, value] = splitOutsideQuotes(line, ':', true);
  if (value === undefined) return null;
  const [name, ...paramParts] = splitOutsideQuotes(left, ';');
  const params = {};
  for (const p of paramParts) {
    const eq = p.indexOf('=');
    if (eq > 0) params[p.slice(0, eq).toUpperCase()] = p.slice(eq + 1).replace(/^"|"$/g, '');
  }
  return { name: name.toUpperCase(), params, value };
}

function parseDate(value, params, defaultTz) {
  let m = /^(\d{4})(\d\d)(\d\d)$/.exec(value);
  if (m) {
    const naive = Date.UTC(+m[1], +m[2] - 1, +m[3]);
    return { allDay: true, tz: 'UTC', naive, utc: naive };
  }
  m = /^(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)(Z?)$/.exec(value);
  if (!m) return null;
  const naive = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]);
  if (m[7]) return { allDay: false, tz: 'UTC', naive, utc: naive };
  const tz = resolveTz(params.TZID || defaultTz, defaultTz);
  return { allDay: false, tz, naive, utc: zonedToUtc(naive, tz) };
}

function parseDuration(v) {
  const m = /^([+-])?P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec(v);
  if (!m) return null;
  const ms = ((+m[2] || 0) * 7 * 24 * 3600 + (+m[3] || 0) * 24 * 3600 + (+m[4] || 0) * 3600 + (+m[5] || 0) * 60 + (+m[6] || 0)) * 1000;
  return m[1] === '-' ? -ms : ms;
}

function parseRrule(v) {
  const r = {};
  for (const part of v.split(';')) {
    const [k, val] = part.split('=');
    if (k) r[k.toUpperCase()] = val;
  }
  return r;
}

export function parseIcs(text, defaultTz = 'UTC') {
  const lines = text.replace(/\r?\n[ \t]/g, '').split(/\r?\n/);
  const events = [];
  let cur = null;
  for (const line of lines) {
    if (line === 'BEGIN:VEVENT') { cur = { exdates: [] }; continue; }
    if (line === 'END:VEVENT') {
      if (cur && cur.dtstart) events.push(finalize(cur));
      cur = null; continue;
    }
    if (!cur) continue;
    const p = parseLine(line);
    if (!p) continue;
    switch (p.name) {
      case 'UID': cur.uid = p.value; break;
      case 'SUMMARY': cur.title = unescapeText(p.value); break;
      case 'LOCATION': cur.location = unescapeText(p.value); break;
      case 'STATUS': cur.status = p.value.toUpperCase(); break;
      case 'DTSTART': cur.dtstart = parseDate(p.value, p.params, defaultTz); break;
      case 'DTEND': cur.dtend = parseDate(p.value, p.params, defaultTz); break;
      case 'DURATION': cur.duration = parseDuration(p.value); break;
      case 'RRULE': cur.rrule = parseRrule(p.value); break;
      case 'RECURRENCE-ID': cur.recurrenceId = parseDate(p.value, p.params, defaultTz); break;
      case 'EXDATE':
        for (const v of p.value.split(',')) {
          const d = parseDate(v.trim(), p.params, defaultTz);
          if (d) cur.exdates.push(d.utc);
        }
        break;
    }
  }
  return events;
}

function finalize(e) {
  const s = e.dtstart;
  let dur;
  if (e.dtend) dur = e.dtend.utc - s.utc;
  else if (e.duration != null) dur = e.duration;
  else dur = s.allDay ? DAY : 0;
  return { ...e, durationMs: Math.max(0, dur), title: (e.title || '(no title)').trim() };
}

// ---- recurrence ----------------------------------------------------------

const DOW = { SU: 0, MO: 1, TU: 2, WE: 3, TH: 4, FR: 5, SA: 6 };

function parseByDay(v) {
  return v.split(',').map((s) => {
    const m = /^([+-]?\d+)?(SU|MO|TU|WE|TH|FR|SA)$/.exec(s.trim());
    return m ? { n: m[1] ? +m[1] : 0, dow: DOW[m[2]] } : null;
  }).filter(Boolean);
}

function daysInMonth(y, mo) { return new Date(Date.UTC(y, mo + 1, 0)).getUTCDate(); }

function monthDaysFor(y, mo, rule, startDay) {
  const dim = daysInMonth(y, mo);
  let days = [];
  if (rule.BYMONTHDAY) {
    for (const v of rule.BYMONTHDAY.split(',')) {
      const n = +v;
      const d = n > 0 ? n : dim + n + 1;
      if (d >= 1 && d <= dim) days.push(d);
    }
  } else if (rule.BYDAY) {
    for (const { n, dow } of parseByDay(rule.BYDAY)) {
      const matches = [];
      for (let d = 1; d <= dim; d++) if (new Date(Date.UTC(y, mo, d)).getUTCDay() === dow) matches.push(d);
      if (n === 0) days.push(...matches);
      else { const pick = n > 0 ? matches[n - 1] : matches[matches.length + n]; if (pick) days.push(pick); }
    }
  } else if (startDay <= dim) days.push(startDay);
  return [...new Set(days)].sort((a, b) => a - b);
}

// Generates naive (wall-clock) start times. `ok(n)` returns false once we should stop.
function expandRule(startNaive, rule, ok) {
  const out = [];
  const tod = ((startNaive % DAY) + DAY) % DAY;
  const dayStart = startNaive - tod;
  const interval = Math.max(1, +rule.INTERVAL || 1);
  const count = rule.COUNT ? +rule.COUNT : Infinity;
  const push = (n) => {
    if (n < startNaive) return true;
    if (out.length >= count || out.length >= 20000 || !ok(n)) return false;
    out.push(n);
    return true;
  };
  const freq = (rule.FREQ || '').toUpperCase();
  const startDate = new Date(dayStart);

  if (freq === 'DAILY') {
    const by = rule.BYDAY ? parseByDay(rule.BYDAY).map((b) => b.dow) : null;
    for (let d = dayStart; ; d += interval * DAY) {
      if (by && !by.includes(new Date(d).getUTCDay())) { if (!ok(d + tod)) break; continue; }
      if (!push(d + tod)) break;
    }
  } else if (freq === 'WEEKLY') {
    const by = rule.BYDAY ? parseByDay(rule.BYDAY).map((b) => b.dow) : [startDate.getUTCDay()];
    const offsets = [...new Set(by.map((d) => (d + 6) % 7))].sort((a, b) => a - b); // Monday-first week
    const weekStart = dayStart - ((startDate.getUTCDay() + 6) % 7) * DAY;
    outer: for (let w = weekStart; ; w += 7 * interval * DAY) {
      for (const off of offsets) {
        const cand = w + off * DAY + tod;
        if (cand < startNaive) continue;
        if (!push(cand)) break outer;
      }
      if (!ok(w + tod)) break;
    }
  } else if (freq === 'MONTHLY') {
    const sy = startDate.getUTCFullYear(), sm = startDate.getUTCMonth(), sd = startDate.getUTCDate();
    outer: for (let i = 0; ; i += interval) {
      const y = sy + Math.floor((sm + i) / 12), mo = (sm + i) % 12;
      if (!ok(Date.UTC(y, mo, 1))) break;
      for (const d of monthDaysFor(y, mo, rule, sd)) if (!push(Date.UTC(y, mo, d) + tod)) break outer;
    }
  } else if (freq === 'YEARLY') {
    const sy = startDate.getUTCFullYear();
    const months = rule.BYMONTH ? rule.BYMONTH.split(',').map((m) => +m - 1) : [startDate.getUTCMonth()];
    outer: for (let y = sy; ; y += interval) {
      if (!ok(Date.UTC(y, 0, 1))) break;
      for (const mo of months) {
        for (const d of monthDaysFor(y, mo, rule, startDate.getUTCDate())) if (!push(Date.UTC(y, mo, d) + tod)) break outer;
      }
    }
  }
  return out;
}

function parseUntil(v, tz) {
  if (!v) return Infinity;
  const d = parseDate(v, {}, tz);
  if (!d) return Infinity;
  return d.allDay ? d.utc + DAY - 1 : d.utc;
}

// Expand all parsed events into concrete occurrences overlapping [fromMs, toMs).
export function occurrences(events, fromMs, toMs) {
  const overrides = new Set();
  for (const e of events) if (e.recurrenceId) overrides.add(`${e.uid}|${e.recurrenceId.utc}`);

  const out = [];
  const add = (e, startUtc, allDay) => {
    if (e.status === 'CANCELLED') return;
    const endUtc = startUtc + e.durationMs;
    const overlaps = e.durationMs > 0 ? endUtc > fromMs && startUtc < toMs : startUtc >= fromMs && startUtc < toMs;
    if (overlaps) out.push({ title: e.title, location: e.location || '', allDay, startUtc, endUtc });
  };

  for (const e of events) {
    const s = e.dtstart;
    if (!e.rrule || e.recurrenceId) { add(e, s.utc, s.allDay); continue; }
    const until = parseUntil(e.rrule.UNTIL, s.tz);
    const toUtc = (n) => (s.allDay ? n : zonedToUtc(n, s.tz));
    const naives = expandRule(s.naive, e.rrule, (n) => { const u = toUtc(n); return u <= until && u < toMs + DAY; });
    for (const n of naives) {
      const u = toUtc(n);
      if (e.exdates.includes(u) || overrides.has(`${e.uid}|${u}`)) continue;
      add(e, u, s.allDay);
    }
  }
  return out;
}

// ---- output / de-duplication --------------------------------------------

const norm = (t) => t.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

function isoDate(ms) { return new Date(ms).toISOString().slice(0, 10); }

export function toItem(o, source) {
  return {
    title: o.title,
    location: o.location,
    allDay: o.allDay,
    start: o.allDay ? isoDate(o.startUtc) : new Date(o.startUtc).toISOString(),
    end: o.allDay ? isoDate(o.endUtc) : new Date(o.endUtc).toISOString(), // all-day end is exclusive
    sources: [source],
  };
}

// Flight entries often arrive twice (e.g. Gmail's auto-created "Flight to X (AA 123)" plus a travel app's
// "✈ MLB→CLT • AA 123"). Treat timed events that mention the same flight code within 12h as one.
const FLIGHT_CODE = /\b[A-Z]{2}\s?\d{2,4}\b/;
const FLIGHT_HINT = /flight|✈|→/i;
const FLIGHT_WINDOW_MS = 12 * 3600 * 1000;

function flightCode(it) {
  if (it.allDay || !FLIGHT_HINT.test(it.title)) return null;
  const m = FLIGHT_CODE.exec(it.title);
  return m ? m[0].replace(/\s/g, '') : null;
}

// Lower rank wins. Gmail's auto "Flight to ..." copies lose to any other version of the same flight.
const flightRank = (it) => (/^flight to\b/i.test(it.title) ? 1 : 0);

function mergeFlights(items) {
  const keep = [];
  const byCode = new Map(); // code -> kept items for that code
  for (const it of [...items].sort((a, b) => a.start.localeCompare(b.start))) {
    const code = flightCode(it);
    const group = code ? (byCode.get(code) || byCode.set(code, []).get(code)) : null;
    const twin = group?.find((k) => Math.abs(Date.parse(k.start) - Date.parse(it.start)) <= FLIGHT_WINDOW_MS);
    if (!twin) { keep.push(it); group?.push(it); continue; }
    const winner = flightRank(it) < flightRank(twin) ? it : twin;
    const loser = winner === it ? twin : it;
    const sources = [...new Set([...winner.sources, ...loser.sources])];
    const also = [...(winner.alsoListedAs || []), loser.title, ...(loser.alsoListedAs || [])];
    if (winner === it) { // replace the previously kept twin in place
      keep[keep.indexOf(twin)] = it;
      group[group.indexOf(twin)] = it;
    }
    winner.sources = sources;
    winner.alsoListedAs = also;
  }
  return keep;
}

// Same title + same start == the same event, even if it lives on both accounts.
export function dedupe(items) {
  const map = new Map();
  for (const it of items) {
    const key = `${norm(it.title)}|${it.start}`;
    const hit = map.get(key);
    if (!hit) { map.set(key, { ...it, sources: [...it.sources] }); continue; }
    for (const s of it.sources) if (!hit.sources.includes(s)) hit.sources.push(s);
    if (!hit.location && it.location) hit.location = it.location;
  }
  return mergeFlights([...map.values()])
    .sort((a, b) => a.start.localeCompare(b.start) || a.title.localeCompare(b.title));
}
