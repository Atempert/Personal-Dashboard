// Dashboard frontend. No framework; all user content is inserted via textContent (no innerHTML).

const $ = (sel, root = document) => root.querySelector(sel);

function el(tag, props = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === false || v == null) continue;
    if (k === 'class') e.className = v;
    else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (k === 'value') e.value = v;
    else e.setAttribute(k, v === true ? '' : v);
  }
  for (const c of kids.flat()) if (c != null && c !== false) e.append(c.nodeType ? c : document.createTextNode(String(c)));
  return e;
}

const TOKEN_KEY = 'dash_token';
const getToken = () => { try { return localStorage.getItem(TOKEN_KEY) || ''; } catch { return ''; } };
const setToken = (t) => { try { t ? localStorage.setItem(TOKEN_KEY, t) : localStorage.removeItem(TOKEN_KEY); } catch { /* ignore */ } };

let toastTimer;
function toast(msg, ms = 3000) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), ms);
}

async function api(path, { method = 'GET', body, auth = method !== 'GET' } = {}) {
  const headers = { 'content-type': 'application/json' };
  if (auth) {
    const t = getToken();
    if (!t) { $('#settings').showModal(); throw new Error('Enter your access token first'); }
    headers.authorization = `Bearer ${t}`;
  }
  const res = await fetch(`/api/${path}`, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `${res.status} ${res.statusText}`);
  return data;
}

// Run an action, toast any error, then refresh.
const act = (fn, refresh) => async (...a) => {
  try { await fn(...a); } catch (e) { toast(e.message); return; }
  await refresh();
};

// replaceChildren() would render null as the text "null", so filter first.
const fill = (node, ...kids) => node.replaceChildren(...kids.flat().filter((k) => k != null && k !== false));
const body = (id) => $(`#${id} .body`);
const todayStr = (tz) => new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(new Date());

// ---- clocks ----------------------------------------------------------------

const ZONES = [
  { label: 'Melbourne, FL', tz: 'America/New_York' },
  { label: 'Kingman, AZ', tz: 'America/Phoenix' },
  { label: 'Pittsburgh, PA', tz: 'America/New_York' },
];

function renderClocks() {
  const box = $('#clocks');
  fill(box, ...ZONES.map((z) => {
    const time = new Intl.DateTimeFormat([], { timeZone: z.tz, hour: 'numeric', minute: '2-digit' }).format(new Date());
    const day = new Intl.DateTimeFormat([], { timeZone: z.tz, weekday: 'short' }).format(new Date());
    return el('div', { class: 'clock' }, el('b', {}, time), el('span', {}, `${z.label} · ${day}`));
  }));
}

// ---- calendar --------------------------------------------------------------

function dayLabel(dateStr, tz) {
  const today = todayStr(tz);
  const d = new Date(`${dateStr}T12:00:00Z`);
  const tomorrow = new Date(new Date(`${today}T12:00:00Z`).getTime() + 86400000).toISOString().slice(0, 10);
  const pretty = new Intl.DateTimeFormat([], { timeZone: 'UTC', weekday: 'long', month: 'short', day: 'numeric' }).format(d);
  if (dateStr === today) return `Today · ${pretty}`;
  if (dateStr === tomorrow) return `Tomorrow · ${pretty}`;
  return pretty;
}

async function loadAgenda() {
  const box = body('agenda');
  try {
    const { events, errors, tz } = await api('calendar?days=14');
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone || tz;
    const byDay = new Map();
    const add = (day, item) => { if (!byDay.has(day)) byDay.set(day, []); byDay.get(day).push(item); };
    const today = todayStr(zone);

    for (const e of events) {
      if (e.allDay) {
        // all-day end is exclusive; show on every day it covers
        for (let d = e.start; d < e.end; d = new Date(new Date(`${d}T00:00:00Z`).getTime() + 86400000).toISOString().slice(0, 10)) {
          if (d >= today) add(d, { ...e, sort: '00:00' });
        }
      } else {
        const day = new Intl.DateTimeFormat('en-CA', { timeZone: zone }).format(new Date(e.start));
        if (day >= today) add(day, { ...e, sort: new Date(e.start).toISOString() });
      }
    }

    const days = [...byDay.keys()].sort();
    const nodes = days.map((d) => el('div', { class: 'day' },
      el('h4', {}, dayLabel(d, zone)),
      el('ul', {}, byDay.get(d).sort((a, b) => a.sort.localeCompare(b.sort)).map((e) => el('li', {},
        el('span', { class: 'time' }, e.allDay ? 'All day' : new Intl.DateTimeFormat([], { timeZone: zone, hour: 'numeric', minute: '2-digit' }).format(new Date(e.start))),
        el('span', { class: 'grow', title: e.alsoListedAs ? `Duplicate hidden: ${e.alsoListedAs.join('; ')}` : null }, e.title, e.location ? el('span', { class: 'muted' }, ` · ${e.location}`) : null),
        e.sources.length > 1 ? el('span', { class: 'chip', title: 'On both calendars — shown once' }, e.sources.length === 2 ? 'both' : `${e.sources.length} cals`) : el('span', { class: 'chip' }, e.sources[0]),
      )))));
    fill(box, 
      ...(nodes.length ? nodes : [el('p', { class: 'muted' }, 'Nothing scheduled in the next 14 days.')]),
      ...errors.map((m) => el('div', { class: 'warn' }, `⚠ ${m}`)),
    );
  } catch (e) {
    fill(box, el('div', { class: 'warn' }, `Calendar unavailable: ${e.message}`));
  }
}

// ---- weather ---------------------------------------------------------------

const WX = [
  [[0], '☀️', 'Clear'], [[1], '🌤️', 'Mostly clear'], [[2], '⛅', 'Partly cloudy'], [[3], '☁️', 'Overcast'],
  [[45, 48], '🌫️', 'Fog'], [[51, 53, 55, 56, 57], '🌦️', 'Drizzle'], [[61, 63, 65, 66, 67], '🌧️', 'Rain'],
  [[71, 73, 75, 77], '🌨️', 'Snow'], [[80, 81, 82], '🌧️', 'Showers'], [[85, 86], '🌨️', 'Snow showers'],
  [[95, 96, 99], '⛈️', 'Thunderstorm'],
];
const wx = (code) => { const m = WX.find(([codes]) => codes.includes(code)); return m ? { icon: m[1], text: m[2] } : { icon: '❔', text: '—' }; };

async function loadWeather() {
  const box = body('weather');
  try {
    const cities = await api('weather');
    fill(box, el('div', { class: 'wx' }, cities.map((c) => {
      const now = wx(c.current.weather_code);
      return el('div', { class: 'wx-city' },
        el('div', {}, el('b', {}, c.name)),
        el('div', { class: 'wx-now' },
          el('span', { class: 'big' }, `${now.icon} ${Math.round(c.current.temperature_2m)}°F`),
          el('span', { class: 'muted' }, `${now.text} · feels ${Math.round(c.current.apparent_temperature)}° · ${Math.round(c.current.wind_speed_10m)} mph · ${c.current.relative_humidity_2m}%`)),
        el('div', { class: 'wx-days' }, c.daily.map((d) => el('div', {},
          el('span', { class: 'muted' }, new Intl.DateTimeFormat([], { timeZone: 'UTC', weekday: 'short' }).format(new Date(`${d.date}T12:00:00Z`))),
          el('span', {}, wx(d.code).icon),
          el('b', {}, `${Math.round(d.high)}°`),
          el('span', { class: 'muted' }, `${Math.round(d.low)}°`),
          el('span', { class: 'muted' }, d.precip != null ? `💧${d.precip}%` : '')))));
    })));
  } catch (e) {
    fill(box, el('div', { class: 'warn' }, `Weather unavailable: ${e.message}`));
  }
}

// ---- to-do -----------------------------------------------------------------

async function loadTodos() {
  const box = body('todos');
  try {
    const items = await api('todos');
    const open = items.filter((t) => !t.done);
    const done = items.filter((t) => t.done).slice(0, 5);
    const today = todayStr(Intl.DateTimeFormat().resolvedOptions().timeZone);
    const row = (t) => el('li', { class: t.done ? 'done' : '' },
      el('input', { type: 'checkbox', checked: !!t.done, 'aria-label': 'done', onchange: act((ev) => api(`todos/${t.id}`, { method: 'PATCH', body: { done: ev.target.checked } }), loadTodos) }),
      el('span', { class: 'grow' }, t.source === 'email' ? '✉️ ' : null, t.title),
      t.due ? el('span', { class: `muted ${!t.done && t.due < today ? 'overdue' : ''}` }, t.due) : null,
      el('button', { class: 'x', title: 'Delete', onclick: act(() => api(`todos/${t.id}`, { method: 'DELETE' }), loadTodos) }, '✕'));
    const form = el('form', { class: 'add', onsubmit: act(async (ev) => {
      ev.preventDefault();
      const f = ev.target;
      await api('todos', { method: 'POST', body: { title: f.title.value, due: f.due.value || null } });
      f.reset();
    }, loadTodos) },
      el('input', { type: 'text', name: 'title', placeholder: 'Add a to-do…', required: true, maxlength: 200 }),
      el('input', { type: 'date', name: 'due', 'aria-label': 'due date' }),
      el('button', { class: 'primary' }, 'Add'));
    fill(box, form, el('ul', {}, open.map(row)), open.length ? null : el('p', { class: 'muted' }, 'All clear 🎉'),
      done.length ? el('details', {}, el('summary', { class: 'muted' }, 'Recently completed'), el('ul', {}, done.map(row))) : null);
  } catch (e) { fill(box, el('div', { class: 'warn' }, e.message)); }
}

// ---- ideas -----------------------------------------------------------------

let ideaBoard = 'personal';
const IDEA_STATUS = ['spark', 'exploring', 'active', 'shelved', 'done'];

async function loadIdeas() {
  const box = body('ideas');
  try {
    const items = await api(`ideas?board=${ideaBoard}`);
    const tabs = el('div', { class: 'tabs' }, ['personal', 'research'].map((b) =>
      el('button', { class: b === ideaBoard ? 'active' : '', onclick: () => { ideaBoard = b; loadIdeas(); } }, b[0].toUpperCase() + b.slice(1))));
    const form = el('form', { class: 'add', onsubmit: act(async (ev) => {
      ev.preventDefault();
      const f = ev.target;
      await api('ideas', { method: 'POST', body: { board: ideaBoard, title: f.title.value, body: f.body.value, tags: f.tags.value } });
      f.reset();
    }, loadIdeas) },
      el('input', { type: 'text', name: 'title', placeholder: 'New idea…', required: true, maxlength: 200 }),
      el('input', { type: 'text', name: 'tags', placeholder: 'tags', maxlength: 100 }),
      el('textarea', { name: 'body', rows: 2, placeholder: 'Details (optional)' }),
      el('button', { class: 'primary' }, 'Add'));
    const cards = items.map((i) => el('div', { class: 'idea' },
      el('div', { class: 'head' }, el('b', { class: 'grow' }, i.title),
        el('select', { 'aria-label': 'status', onchange: act((ev) => api(`ideas/${i.id}`, { method: 'PATCH', body: { status: ev.target.value } }), loadIdeas) },
          IDEA_STATUS.map((s) => el('option', { value: s, selected: s === i.status }, s))),
        el('button', { class: 'x', title: 'Delete', onclick: act(() => api(`ideas/${i.id}`, { method: 'DELETE' }), loadIdeas) }, '✕')),
      i.body ? el('p', {}, i.body) : null,
      i.tags ? el('div', {}, i.tags.split(',').map((t) => t.trim()).filter(Boolean).map((t) => el('span', { class: 'chip' }, `#${t}`), ' ')) : null));
    fill(box, tabs, form, el('div', { class: 'ideas' }, cards), items.length ? null : el('p', { class: 'muted' }, 'No ideas yet.'));
  } catch (e) { fill(box, el('div', { class: 'warn' }, e.message)); }
}

// ---- research tracker ------------------------------------------------------

let researchKind = '';
const KIND_ICON = { paper: '📄', experiment: '🧪', deadline: '⏰', reading: '📖' };
const NEXT_STATUS = { todo: 'in-progress', 'in-progress': 'done', done: 'todo' };

async function loadResearch() {
  const box = body('research');
  try {
    const items = await api(`research${researchKind ? `?kind=${researchKind}` : ''}`);
    const today = todayStr(Intl.DateTimeFormat().resolvedOptions().timeZone);
    const tabs = el('div', { class: 'tabs' }, [['', 'All'], ['paper', 'Papers'], ['experiment', 'Experiments'], ['deadline', 'Deadlines'], ['reading', 'Reading']].map(([k, label]) =>
      el('button', { class: k === researchKind ? 'active' : '', onclick: () => { researchKind = k; loadResearch(); } }, label)));
    const form = el('form', { class: 'add', onsubmit: act(async (ev) => {
      ev.preventDefault();
      const f = ev.target;
      await api('research', { method: 'POST', body: { kind: f.kind.value, title: f.title.value, url: f.url.value || null, due: f.due.value || null } });
      f.reset();
    }, loadResearch) },
      el('select', { name: 'kind', 'aria-label': 'kind' }, Object.keys(KIND_ICON).map((k) => el('option', { value: k, selected: k === (researchKind || 'paper') }, k))),
      el('input', { type: 'text', name: 'title', placeholder: 'Title…', required: true, maxlength: 200 }),
      el('input', { type: 'url', name: 'url', placeholder: 'https://… (optional)' }),
      el('input', { type: 'date', name: 'due', 'aria-label': 'due date' }),
      el('button', { class: 'primary' }, 'Add'));
    const rows = items.map((r) => el('li', { class: r.status === 'done' ? 'done' : '' },
      el('span', { title: r.kind }, KIND_ICON[r.kind] || '•'),
      el('span', { class: 'grow' }, r.url ? el('a', { href: r.url, target: '_blank', rel: 'noopener noreferrer' }, r.title) : r.title),
      r.due ? el('span', { class: `muted ${r.status !== 'done' && r.due < today ? 'overdue' : ''}` }, r.due) : null,
      el('button', { title: 'Advance status', onclick: act(() => api(`research/${r.id}`, { method: 'PATCH', body: { status: NEXT_STATUS[r.status] } }), loadResearch) }, r.status),
      el('button', { class: 'x', title: 'Delete', onclick: act(() => api(`research/${r.id}`, { method: 'DELETE' }), loadResearch) }, '✕')));
    fill(box, tabs, form, el('ul', {}, rows), items.length ? null : el('p', { class: 'muted' }, 'Nothing tracked yet.'));
  } catch (e) { fill(box, el('div', { class: 'warn' }, e.message)); }
}

// ---- links -----------------------------------------------------------------

async function loadLinks() {
  const box = body('links');
  try {
    const items = await api('links');
    const groups = new Map();
    for (const l of items) { if (!groups.has(l.category)) groups.set(l.category, []); groups.get(l.category).push(l); }
    const form = el('form', { class: 'add', onsubmit: act(async (ev) => {
      ev.preventDefault();
      const f = ev.target;
      await api('links', { method: 'POST', body: { title: f.title.value, url: f.url.value, category: f.category.value || 'general' } });
      f.reset();
    }, loadLinks) },
      el('input', { type: 'text', name: 'title', placeholder: 'Title', required: true, maxlength: 100 }),
      el('input', { type: 'url', name: 'url', placeholder: 'https://…', required: true }),
      el('input', { type: 'text', name: 'category', placeholder: 'category', maxlength: 40 }),
      el('button', { class: 'primary' }, 'Add'));
    const sections = [...groups].map(([cat, ls]) => el('div', { class: 'day' }, el('h4', {}, cat),
      el('ul', {}, ls.map((l) => el('li', {},
        el('a', { class: 'grow', href: l.url, target: '_blank', rel: 'noopener noreferrer' }, l.title),
        el('button', { class: 'x', title: 'Delete', onclick: act(() => api(`links/${l.id}`, { method: 'DELETE' }), loadLinks) }, '✕'))))));
    fill(box, form, ...sections, items.length ? null : el('p', { class: 'muted' }, 'No links yet.'));
  } catch (e) { fill(box, el('div', { class: 'warn' }, e.message)); }
}

// ---- weekly review ---------------------------------------------------------

async function loadReview() {
  const box = body('review');
  try {
    const r = await api('review');
    const s = r.stats;
    const stat = (n, label) => el('div', { class: 'stat' }, el('b', {}, n), el('span', { class: 'muted' }, label));
    fill(box, 
      el('div', { class: 'stats' }, stat(s.completed, 'to-dos finished (7d)'), stat(s.added, 'to-dos added'), stat(s.open, 'open to-dos'),
        stat(s.newIdeas, 'new ideas'), stat(s.researchDone, 'research done'), stat(s.researchOpen, 'research open'), stat(s.upcomingEvents, 'events next 7d')),
      r.completed.length ? el('details', {}, el('summary', { class: 'muted' }, 'What I finished'), el('ul', {}, r.completed.map((t) => el('li', {}, t.title)))) : null);
  } catch (e) { fill(box, el('div', { class: 'warn' }, e.message)); }
}

// ---- approvals + bot/Claude Code messages (private: needs the token even to read) --------

const WHO_LABEL = { bot: '🤖 Discord bot', 'claude-code': '🧠 Claude Code' };
// D1 timestamps are UTC ("YYYY-MM-DD HH:MM:SS"); show them in the viewer's local time.
const localTime = (s) => { const d = new Date(`${String(s).replace(' ', 'T')}Z`); return isNaN(d) ? s : d.toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }); };

async function decide(p, decision) {
  await api(`proposals/${p.id}/decide`, { method: 'POST', body: { decision, via: 'ui' } });
  toast(decision === 'approve' ? 'Approved ✓' : 'Rejected');
}

async function loadBridge() {
  const box = body('bridge');
  if (!getToken()) { fill(box, el('p', { class: 'muted' }, 'Enter your access token (🔑) to see proposals and bot messages.')); return; }
  try {
    const [props, msgs] = await Promise.all([api('proposals?limit=30', { auth: true }), api('messages?limit=15', { auth: true })]);
    const pending = props.filter((p) => p.status === 'pending');
    const recent = props.filter((p) => p.status !== 'pending').slice(0, 8);
    const pendingRow = (p) => el('li', { class: 'proposal' },
      el('div', { class: 'grow' },
        el('b', {}, p.title), ' ', el('span', { class: 'chip' }, `from ${WHO_LABEL[p.proposed_by] || p.proposed_by}`),
        el('span', { class: 'muted' }, ` · proposed ${localTime(p.created_at)}`),
        p.details ? el('p', { class: 'detail' }, p.details) : null),
      el('div', { class: 'actions' },
        el('button', { class: 'approve', onclick: act(() => decide(p, 'approve'), loadBridge) }, '✓ Approve'),
        el('button', { class: 'reject', onclick: act(() => decide(p, 'reject'), loadBridge) }, '✕ Reject')));
    const doneRow = (p) => el('li', {},
      el('span', { class: 'grow' }, p.title, p.result ? el('span', { class: 'muted' }, ` — ${p.result}`) : null),
      el('span', { class: `chip st-${p.status}` }, p.status === 'approved' ? 'approved · waiting to be done' : p.status),
      p.decided_via ? el('span', { class: 'muted' }, `via ${p.decided_via}${p.decided_at ? `, ${localTime(p.decided_at)}` : ''}`) : null);
    const msgRow = (m) => el('li', {}, el('span', { class: 'muted time' }, m.created_at.slice(5, 16)), el('span', { class: 'grow' }, el('b', {}, `${WHO_LABEL[m.author] || m.author}: `), m.body));
    fill(box,
      pending.length ? el('ul', {}, pending.map(pendingRow)) : el('p', { class: 'muted' }, 'Nothing is waiting for your decision.'),
      recent.length ? el('details', {}, el('summary', { class: 'muted' }, 'Recent decisions'), el('ul', {}, recent.map(doneRow))) : null,
      el('details', {}, el('summary', { class: 'muted' }, 'Bot ⇄ Claude Code messages'), msgs.length ? el('ul', {}, msgs.map(msgRow)) : el('p', { class: 'muted' }, 'No messages yet.')));
  } catch (e) { fill(box, el('div', { class: 'warn' }, e.message)); }
}

// ---- post to Discord on demand ---------------------------------------------

async function sendToDiscord(resource, btn, doneMsg) {
  btn.disabled = true; // prevents double posts while the request is in flight
  try {
    await api(resource, { method: 'POST' });
    toast(doneMsg);
  } catch (e) {
    toast(e.message, 7000); // errors can be long (e.g. wrong-channel guard), keep them readable
  } finally {
    btn.disabled = false;
  }
}
$('#digest-btn').addEventListener('click', (ev) => sendToDiscord('digest', ev.currentTarget, 'Daily digest posted to Discord ✓'));
$('#review-btn').addEventListener('click', (ev) => sendToDiscord('review', ev.currentTarget, 'Weekly review posted to Discord ✓'));

// ---- settings / boot -------------------------------------------------------

$('#settings-btn').addEventListener('click', () => { $('#token-input').value = getToken(); $('#settings').showModal(); });
$('#settings').addEventListener('close', () => {
  const v = $('#settings').returnValue;
  if (v === 'save') { setToken($('#token-input').value.trim()); toast('Token saved'); loadBridge(); }
  if (v === 'clear') { setToken(''); toast('Token cleared'); loadBridge(); }
});

const refreshAll = () => Promise.all([loadAgenda(), loadWeather(), loadTodos(), loadIdeas(), loadResearch(), loadLinks(), loadReview(), loadBridge()]);

renderClocks();
setInterval(renderClocks, 15000);
refreshAll();
setInterval(() => { if (!document.hidden) { loadAgenda(); loadTodos(); loadBridge(); } }, 5 * 60 * 1000);
document.addEventListener('visibilitychange', () => { if (!document.hidden) { loadAgenda(); loadTodos(); loadBridge(); renderClocks(); } });

if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
