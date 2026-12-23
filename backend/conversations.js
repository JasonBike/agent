import path from 'node:path';
import { readJson } from './http.js';
import { randomBytes } from 'node:crypto';

function createConversations({ sessions, historyTurns, archiveOperations, historyStore, historyWriter, rpc }) {
  async function readNativeArchive(threadId) {
    const { thread } = await rpc('thread/read', { threadId, includeTurns: false }, 8000);
    if (!thread?.path) throw new Error('Codex 找不到可归档的会话记录');
    return {
      archived: path.basename(path.dirname(thread.path)) === 'archived_sessions',
      active: thread.status?.type === 'active',
    };
  }

  async function archiveConversation(owner, id, archived) {
    const key = `${owner}/${id}`;
    if (archiveOperations.has(key) || historyTurns.has(key) || historyWriter.hasPending({ ownerId: owner, id }))
      return { busy: true };
    archiveOperations.add(key);
    try {
      const row = await historyWriter.enqueue(() => historyStore.conversationSummary(owner, id));
      if (!row) return null;
      if (row.locked) return { locked: true };
      if (row.threadId) {
        if (sessions.get(row.threadId)?.busy) return { busy: true };
        const native = await readNativeArchive(row.threadId);
        if (native.archived !== archived) {
          if (native.active) return { busy: true };
          await historyWriter.enqueue(() => historyStore.stageArchive(owner, id, archived));
          try {
            await rpc(archived ? 'thread/archive' : 'thread/unarchive', { threadId: row.threadId }, 20000);
          } catch (error) {
            const confirmed = await readNativeArchive(row.threadId).catch(() => null);
            if (confirmed?.archived !== archived) {
              if (confirmed && !error.message.startsWith('Codex request timed out:')) {
                await historyWriter.enqueue(() => historyStore.clearArchive(owner, id));
              }
              throw error;
            }
          }
        }
      }
      return await historyWriter.enqueue(() => historyStore.manage(owner, id, { archived }));
    } finally {
      archiveOperations.delete(key);
    }
  }

  async function manageConversation(request, response, user, id) {
    const remove = request.method === 'DELETE';
    const change = remove ? { remove: true } : {};
    if (!remove) {
      const body = await readJson(request, 4000);
      const keys = Object.keys(body || {});
      if (keys.length !== 1) throw new Error('请选择一项会话操作');
      const [key] = keys;
      const value = body[key];
      if (key === 'title' && typeof value === 'string' && value.trim() && value.trim().length <= 120)
        change.title = value.trim();
      else if (['pinned', 'archived', 'locked'].includes(key) && typeof value === 'boolean') change[key] = value;
      else if (key === 'shared' && typeof value === 'boolean') {
        if (value) change.shareToken = randomBytes(24).toString('base64url');
        else change.revokeShare = true;
      } else throw new Error('无效的会话操作');
    }
    let result;
    if (change.archived !== undefined) result = await archiveConversation(user.id, id, change.archived);
    else {
      result = await historyWriter.enqueue(() => {
        const key = `${user.id}/${id}`;
        const run = historyTurns.get(key);
        if (
          archiveOperations.has(key) ||
          historyStore.hasArchiveJob(user.id, id) ||
          (run && (change.remove || change.shareToken)) ||
          historyWriter.hasPending({ ownerId: user.id, id })
        )
          return { busy: true };
        const result = historyStore.manage(user.id, id, change);
        // Keep the live snapshot in sync without replacing its messages or revision.
        if (run && result?.conversation) {
          const { title, customTitle, locked, pinned, shareToken } = result.conversation;
          Object.assign(run.conversation, { title, customTitle, locked, pinned, shareToken });
        }
        return result;
      });
    }
    const error = !result
      ? '找不到这条对话'
      : result.locked
        ? '请先解锁这条对话'
        : result.busy
          ? '请等当前回复保存后再操作'
          : '';
    response.writeHead(!result ? 404 : error ? 409 : 200, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    });
    response.end(JSON.stringify(error ? { error } : result));
  }

  function serveSharedConversation(response, token) {
    const shared = /^[a-zA-Z0-9_-]{32}$/.test(token) ? historyStore.shared(token) : null;
    const escape = (text) =>
      String(text)
        .replaceAll('&', '&amp;')
        .replaceAll('<', '&lt;')
        .replaceAll('>', '&gt;')
        .replaceAll('"', '&quot;');
    const title = shared ? escape(shared.title) : '分享已撤销或链接无效';
    const transcript =
      shared?.messages
        .map(
          ({ role, text }) =>
            `<article class="${role === 'user' ? 'question' : 'reply'}"><h2>${role === 'user' ? '用户' : '比鲁'}</h2><p>${escape(text)}</p></article>`
        )
        .join('') || '';
    response.writeHead(shared ? 200 : 404, {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'Referrer-Policy': 'no-referrer',
      'X-Robots-Tag': 'noindex, nofollow',
      'Content-Security-Policy': "default-src 'none'; style-src 'self'; img-src 'self'; frame-ancestors 'none'",
    });
    response.end(`<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
    <title>${title} · 比鲁</title><link rel="icon" href="/bilu.png"><link rel="stylesheet" href="/style.css">
    <body class="shared-page"><main>
      <header><span class="wordmark"><img src="/bilu.png" alt="">比鲁</span>只读分享</header>
      <h1>${title}</h1>${transcript}
    </main></body></html>`);
  }

  return { archiveConversation, manageConversation, serveSharedConversation };
}
export { createConversations };
