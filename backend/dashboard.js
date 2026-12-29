import { tokenFields } from './usage.js';
import { dayStart, checkLimits } from '../workbench.js';
import { getUsers, isAdmin } from './accounts.js';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { root } from './config.js';

function createDashboard({ historyStore, historyTurns, jokeUsers, transientChats, activeReplies }) {
  function workspaceSummary(user, days, timeZone) {
    let dateFormat;
    try {
      dateFormat = new Intl.DateTimeFormat('sv-SE', { dateStyle: 'short', timeZone });
    } catch {
      dateFormat = new Intl.DateTimeFormat('sv-SE', { dateStyle: 'short', timeZone: 'UTC' });
    }
    const today = Date.parse(`${dateFormat.format(new Date())}T00:00:00Z`);
    const daily = new Map();
    const zero = () => Object.fromEntries(tokenFields.map((key) => [key, 0]));
    for (let i = days - 1; i >= 0; i--) {
      const date = new Date(today - i * 86400000).toISOString().slice(0, 10);
      daily.set(date, { date, ...zero(), measuredTurns: 0 });
    }
    const summary = {
      conversations: 0,
      prompts: 0,
      attachments: 0,
      measuredTurns: 0,
      unmeasuredTurns: 0,
      usage: zero(),
      daily: [...daily.values()],
    };
    const counts = historyStore.stats(user.id);
    if (counts) {
      summary.conversations = counts.conversations;
      summary.prompts = counts.prompts;
      summary.attachments = counts.attachments;
      summary.unmeasuredTurns = counts.unmeasured;
    }
    // Read only this account's recorded minutes around the requested date range.
    // Bucketing them here preserves the browser's time zone and its DST rules.
    const minute = today / 60000;
    const columns = ['total', 'input', 'cached', 'output', 'reasoning'];
    for (const row of historyStore.usage(user.id, minute - days * 1440, minute + 2880)) {
      const day = daily.get(dateFormat.format(new Date(row.minute * 60000)));
      if (!day) continue;
      for (const [index, field] of tokenFields.entries()) {
        day[field] += row[columns[index]];
        summary.usage[field] += row[columns[index]];
      }
      day.measuredTurns += row.turns;
      summary.measuredTurns += row.turns;
    }
    return summary;
  }

  function limitError(owner, transient = false) {
    const running = activeReplies(owner).length + Number(jokeUsers.has(owner)) + (transientChats.get(owner) || 0);
    const limits = historyStore.limits(owner, dayStart());
    return transient && limits.daily ? '当前账号已启用预算，请使用有记录的对话。' : checkLimits(limits, running);
  }

  function rejectLimited(response, owner, transient = false) {
    const error = limitError(owner, transient);
    if (!error) return false;
    if (!response) throw Object.assign(new Error(error), { routineLimit: error });
    response.writeHead(429, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error }));
    return true;
  }

  function adminOverview(params) {
    const now = Date.now();
    const until = Math.floor(now / 60000);
    const since = Number(params.get('since'));
    const offset = Number(params.get('offset'));
    const owner = params.get('owner') || '';
    const jokeOffset = Number(params.get('jokeOffset'));
    const jokeOwner = params.get('jokeOwner') || '';
    if (!Number.isSafeInteger(jokeOffset) || jokeOffset < 0) throw new Error('无效的页码');
    if (!Number.isSafeInteger(since) || since < 0 || since > until || !Number.isSafeInteger(offset) || offset < 0)
      throw new Error('无效的时段或页码');

    const accounts = new Map(getUsers().map((user) => [user.id, user.username || user.email || user.name]));
    if ((owner && !accounts.has(owner)) || (jokeOwner && !accounts.has(jokeOwner)))
      throw new Error('找不到该账号');
    const totals = historyStore.jokeTotals(since * 60000);
    const byUser = new Map(totals.map((row) => [row.owner, row]));
    const usage = new Map(historyStore.accountUsage(since, until).map((row) => [row.owner, row]));
    const running = new Map();
    for (const run of historyTurns.values()) {
      if (run.outcome || run.saved) continue;
      const id = run.conversation.ownerId;
      running.set(id, (running.get(id) || 0) + 1);
    }
    const users = Array.from(accounts, ([id, username]) => {
      const latest = historyStore.latestActivity(id);
      return {
        id,
        username,
        limits: historyStore.limits(id, dayStart()),
        running: (running.get(id) || 0) + Number(jokeUsers.has(id)) + (transientChats.get(id) || 0),
        usage: usage.get(id) || null,
        jokeCount: byUser.get(id)?.calls || 0,
        latestTitle: latest?.title,
        updatedAt: latest?.updatedAt,
      };
    });
    users.sort(
      (a, b) =>
        b.running - a.running ||
        (b.usage?.totalTokens || 0) - (a.usage?.totalTokens || 0) ||
        (b.updatedAt || 0) - (a.updatedAt || 0)
    );

    const limit = 20;
    const rows = historyStore.activity(owner, since * 60000, limit + 1, offset);
    const conversations = rows.slice(0, limit).map((row) => {
      const run = historyTurns.get(`${row.owner}/${row.id}`);
      // A persisted "running" reply can survive a process restart.
      const active = run && !run.outcome && !run.saved;
      const status = active ? 'running' : row.status === 'running' ? 'interrupted' : row.status;
      const stats = JSON.parse(row.stats);
      const usage = { totalTokens: 0, inputTokens: 0, outputTokens: 0, measuredTurns: 0 };
      for (const [minute, counts] of stats.minutes) {
        if (minute < since || minute > until) continue;
        usage.totalTokens += counts[0];
        usage.inputTokens += counts[1];
        usage.outputTokens += counts[3];
        usage.measuredTurns += counts[5];
      }
      return {
        username: accounts.get(row.owner) || '未知账号',
        title: row.title,
        status,
        archived: Boolean(row.archived),
        updatedAt: row.updatedAt,
        usage: usage.measuredTurns ? usage : null,
      };
    });
    const jokes = { calls: 0, completed: 0, running: 0, measured: 0, totalTokens: 0 };
    for (const row of totals) {
      if (jokeOwner && row.owner !== jokeOwner) continue;
      for (const key of ['calls', 'completed', 'running', 'measured', 'totalTokens']) jokes[key] += row[key] ?? 0;
    }
    const jokeRows = historyStore.jokeActivity(jokeOwner, since * 60000, limit + 1, jokeOffset);
    jokes.nextOffset = jokeRows.length > limit ? jokeOffset + limit : null;
    jokes.rows = jokeRows
      .slice(0, limit)
      .map(({ owner, ...row }) => ({ ...row, username: accounts.get(owner) || '未知账号' }));
    const insights = historyStore.insights(owner, since, Math.max(since, until - 31 * 1440));
    const days = new Map();
    const zone = params.get('zone') || 'UTC';
    const dateFormat = new Intl.DateTimeFormat('sv-SE', { timeZone: zone, dateStyle: 'short' });
    for (const { minute, input, output } of insights.daily) {
      const date = dateFormat.format(minute * 60000);
      const day = days.get(date) || { minute, input: 0, output: 0 };
      day.input += input;
      day.output += output;
      days.set(date, day);
    }
    insights.daily = [...days.values()];
    for (const row of insights.ranking) row.username = accounts.get(row.owner);
    const measured = users.reduce(
      (sum, user) => sum + (!owner || user.id === owner ? user.usage?.totalTokens || 0 : 0),
      0
    );
    const missing = measured - insights.models.reduce((sum, row) => sum + row.total, 0);
    if (missing > 0) {
      const unknown = insights.models.find((row) => row.model === '模型未知');
      if (unknown) unknown.total += missing;
      else insights.models.push({ model: '模型未知', total: missing });
    }
    return {
      users,
      conversations,
      jokes,
      insights,
      fetchedAt: now,
      pageSize: limit,
      nextOffset: rows.length > limit ? offset + limit : null,
    };
  }

  async function serveAdmin(response, url, user) {
    const headers = { 'Cache-Control': 'private, no-store', 'Content-Type': 'application/json; charset=utf-8' };
    if (!isAdmin(user)) {
      response.writeHead(user ? 403 : 401, headers);
      response.end(JSON.stringify({ error: user ? '需要管理员权限' : '请先登录' }));
      return;
    }
    if (url.pathname === '/api/admin/overview') {
      const data = adminOverview(url.searchParams);
      response.writeHead(200, headers);
      response.end(JSON.stringify(data));
      return;
    }
    const page = url.pathname === '/admin';
    const content = await readFile(path.join(root, 'public', page ? 'admin.html' : 'admin.js'));
    response.writeHead(200, {
      ...headers,
      'Content-Type': page ? 'text/html; charset=utf-8' : 'text/javascript; charset=utf-8',
    });
    response.end(content);
  }

  return { workspaceSummary, serveAdmin, rejectLimited, limitError };
}
export { createDashboard };
