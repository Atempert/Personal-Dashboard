// Message board + approval queue shared by the Discord bot and Claude Code. Every endpoint needs the API token,
// reads included: the content is private. `h` supplies the worker's helpers { json, fail, authorized, readBody }.

const WHO = ['bot', 'claude-code'];
const SEEN_COL = { bot: 'seen_by_bot', 'claude-code': 'seen_by_claude_code' };
const MAX_PENDING = 20; // stops a runaway loop from flooding the approval queue

const text = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const intParam = (v, def, lo, hi) => Math.min(hi, Math.max(lo, Number.isFinite(Number(v)) && v !== null && v !== '' ? Math.trunc(Number(v)) : def));

export async function messagesApi(request, env, url, action, h) {
  const { json, fail, readBody } = h;
  if (request.method === 'GET' && !action) {
    // ?for=bot|claude-code&unseen=1 -> only messages written by the OTHER side that this reader has not seen yet.
    const forWho = url.searchParams.get('for');
    const limit = intParam(url.searchParams.get('limit'), 30, 1, 100);
    if (forWho && !WHO.includes(forWho)) return fail(400, 'for must be bot or claude-code');
    let sql = 'SELECT id, author, body, created_at, seen_by_bot, seen_by_claude_code FROM messages';
    const binds = [];
    if (forWho && url.searchParams.get('unseen') === '1') {
      sql += ` WHERE author != ? AND ${SEEN_COL[forWho]} IS NULL`;
      binds.push(forWho);
    }
    sql += ' ORDER BY id DESC LIMIT ?';
    binds.push(limit);
    const { results } = await env.DB.prepare(sql).bind(...binds).all();
    return json(results.reverse()); // oldest first reads like a conversation
  }
  if (request.method === 'POST' && !action) {
    const b = await readBody(request);
    if (!b) return fail(400, 'JSON object body required');
    if (!WHO.includes(b.author)) return fail(400, 'author must be bot or claude-code');
    const body = text(b.body, 2000);
    if (!body) return fail(400, 'body is required');
    const row = await env.DB.prepare('INSERT INTO messages (author, body) VALUES (?, ?) RETURNING id, author, body, created_at').bind(b.author, body).first();
    return json(row, 201);
  }
  if (request.method === 'POST' && action === 'seen') {
    const b = await readBody(request);
    if (!b || !WHO.includes(b.as)) return fail(400, 'as must be bot or claude-code');
    const ids = Array.isArray(b.ids) ? b.ids.filter((n) => Number.isInteger(n)).slice(0, 100) : [];
    if (!ids.length) return fail(400, 'ids must be a non-empty array of message ids');
    let n = 0;
    for (const id of ids) {
      const r = await env.DB.prepare(`UPDATE messages SET ${SEEN_COL[b.as]} = datetime('now') WHERE id = ? AND author != ? AND ${SEEN_COL[b.as]} IS NULL RETURNING id`).bind(id, b.as).first();
      if (r) n++;
    }
    return json({ ok: true, marked: n });
  }
  return fail(405, 'method not allowed');
}

const PROPOSAL_COLS = 'id, title, details, proposed_by, status, decided_via, decided_at, notified_at, result, created_at';

export async function proposalsApi(request, env, url, id, action, h) {
  const { json, fail, readBody } = h;

  if (request.method === 'GET' && !id) {
    const status = url.searchParams.get('status');
    const limit = intParam(url.searchParams.get('limit'), 50, 1, 200);
    let sql = `SELECT ${PROPOSAL_COLS} FROM proposals`;
    const where = [];
    const binds = [];
    if (status) {
      if (!['pending', 'approved', 'rejected', 'done'].includes(status)) return fail(400, 'invalid status');
      where.push('status = ?'); binds.push(status);
    }
    if (url.searchParams.get('unnotified') === '1') where.push('notified_at IS NULL');
    if (where.length) sql += ` WHERE ${where.join(' AND ')}`;
    sql += ' ORDER BY id DESC LIMIT ?'; binds.push(limit);
    const { results } = await env.DB.prepare(sql).bind(...binds).all();
    return json(results);
  }

  if (request.method === 'POST' && !id && !action) {
    const b = await readBody(request);
    if (!b) return fail(400, 'JSON object body required');
    if (!WHO.includes(b.proposed_by)) return fail(400, 'proposed_by must be bot or claude-code');
    const title = text(b.title, 120);
    if (!title) return fail(400, 'title is required');
    const pending = await env.DB.prepare("SELECT COUNT(*) AS n FROM proposals WHERE status = 'pending'").first();
    if (pending.n >= MAX_PENDING) return fail(429, `already ${MAX_PENDING} proposals waiting for a decision`);
    const row = await env.DB.prepare(`INSERT INTO proposals (title, details, proposed_by) VALUES (?, ?, ?) RETURNING ${PROPOSAL_COLS}`)
      .bind(title, text(b.details, 4000), b.proposed_by).first();
    return json(row, 201);
  }

  if (request.method === 'POST' && id && action) {
    const b = (await readBody(request)) || {};
    let row;
    if (action === 'decide') {
      // Only the human decides: via the dashboard button ('ui') or by telling the bot on Discord ('discord').
      if (!['approve', 'reject'].includes(b.decision)) return fail(400, 'decision must be approve or reject');
      if (!['ui', 'discord'].includes(b.via)) return fail(400, 'via must be ui or discord');
      row = await env.DB.prepare(`UPDATE proposals SET status = ?, decided_via = ?, decided_at = datetime('now') WHERE id = ? AND status = 'pending' RETURNING ${PROPOSAL_COLS}`)
        .bind(b.decision === 'approve' ? 'approved' : 'rejected', b.via, id).first();
    } else if (action === 'notified') {
      row = await env.DB.prepare(`UPDATE proposals SET notified_at = COALESCE(notified_at, datetime('now')) WHERE id = ? RETURNING ${PROPOSAL_COLS}`).bind(id).first();
    } else if (action === 'done') {
      row = await env.DB.prepare(`UPDATE proposals SET status = 'done', result = ? WHERE id = ? AND status = 'approved' RETURNING ${PROPOSAL_COLS}`)
        .bind(text(b.result, 2000), id).first();
    } else return fail(404, 'not found');
    if (row) return json(row);
    const exists = await env.DB.prepare('SELECT status FROM proposals WHERE id = ?').bind(id).first();
    return exists ? fail(409, `proposal is ${exists.status}, so it cannot ${action}`) : fail(404, 'not found');
  }

  if (request.method === 'DELETE' && id) {
    const gone = await env.DB.prepare('DELETE FROM proposals WHERE id = ? RETURNING id').bind(id).first();
    return gone ? json({ ok: true, deleted: id }) : fail(404, 'not found');
  }
  return fail(405, 'method not allowed');
}
