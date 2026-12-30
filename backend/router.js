import { handleProjects } from './projects.js';
import { port, allowedOrigins } from './config.js';
import { serveAsset } from './assets.js';
import { handleAuth, authenticatedUser, isAdmin, getUsers } from './accounts.js';
import { readJson, handleHighlight } from './http.js';
import { randomBytes } from 'node:crypto';
import { branchFrom } from '../workbench.js';

function createRouter({
  shutdown,
  historyStore,
  historyWriter,
  historyTurns,
  serveAdmin,
  getModels,
  getRateLimits,
  activeReplies,
  titleUpdates,
  workspaceSummary,
  manageConversation,
  serveSharedConversation,
  handleJoke,
  handleRoutines,
  handleSkills,
  handleChat,
  steerTurn,
  reconnectHistoryTurn,
  stopTurn,
  handleApproval,
  handleUpload,
  serveUpload,
  saveReplyDetails,
}) {
  return async function route(request, response) {
    const url = new URL(request.url, `http://127.0.0.1:${port}`);

    if (request.method === 'GET' && (await serveAsset(url, response))) return;
    if (request.method !== 'GET' && request.headers.origin && !allowedOrigins.has(request.headers.origin)) {
      response.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8' });
      response.end(JSON.stringify({ error: '当前访问地址未配置，请联系管理员。' }));
      return;
    }
    try {
      if (request.method === 'GET' && url.pathname.startsWith('/share/')) {
        serveSharedConversation(response, url.pathname.slice('/share/'.length));
        return;
      }
      if (await handleAuth(request, response, url.pathname)) return;
      const user = authenticatedUser(request);
      if (request.method === 'GET' && ['/admin', '/admin.js', '/api/admin/overview'].includes(url.pathname)) {
        await serveAdmin(response, url, user);
        return;
      }
      if (!user && url.pathname.startsWith('/api/')) {
        response.writeHead(401, { 'Content-Type': 'application/json; charset=utf-8' });
        response.end(JSON.stringify({ error: '请先登录' }));
        return;
      }
      if (request.method === 'POST' && shutdown.status().draining &&
          ['/api/codex', '/api/jokes', '/api/skills/draft'].includes(url.pathname)) {
        return response.writeHead(503, {
          'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'Retry-After': '5',
        }).end(JSON.stringify({ ...shutdown.status(), error: '服务准备重启，暂不接收新任务，请稍后再试。' }));
      }
      if (/^\/api\/skills(?:\/|$)/.test(url.pathname))
        return await handleSkills(request, response, user, url);
      if (/^\/api\/projects(?:\/|$)/.test(url.pathname))
        return await handleProjects(request, response, user, url, historyStore, historyWriter);
      if (/^\/api\/routines(?:\/|$)/.test(url.pathname))
        return await handleRoutines(request, response, user, url);
      if (request.method === 'GET' && url.pathname === '/api/tasks') {
        const offset = Number(url.searchParams.get('offset'));
        if (!Number.isSafeInteger(offset) || offset < 0) throw new Error('无效的任务页码');
        const page = historyStore.tasks.list(user.id, url.searchParams.get('filter'), offset);
        return response.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
          .end(JSON.stringify(page));
      }
      if (request.method === 'GET' && url.pathname === '/api/tasks/preview') {
        const result = historyStore.tasks.preview(user.id, url.searchParams.get('id'), Number(url.searchParams.get('revision')));
        return response.writeHead(result ? 200 : 404, {
          'Content-Type': 'application/json', 'Cache-Control': 'private, no-store',
        }).end(JSON.stringify(result));
      }
      if (request.method === 'POST' && url.pathname === '/api/tasks/read') {
        const { id, revision } = await readJson(request);
        await historyWriter.enqueue(() => historyStore.tasks.read(user.id, id, revision));
        return response.writeHead(204).end();
      }
      if (request.method === 'POST' && url.pathname === '/api/admin/limits') {
        if (!isAdmin(user)) return response.writeHead(403).end();
        const { owner, concurrency, daily } = await readJson(request);
        if (
          !getUsers().some((item) => item.id === owner) ||
          !Number.isSafeInteger(concurrency) ||
          concurrency < 0 ||
          concurrency > 100 ||
          !Number.isSafeInteger(daily) ||
          daily < 0
        )
          throw new Error('无效的账号或限额');
        await historyWriter.enqueue(() => historyStore.setLimits(owner, concurrency, daily));
        return response.writeHead(204).end();
      }
      if (request.method === 'GET' && url.pathname === '/api/files') {
        const q = url.searchParams;
        const offset = Number(q.get('offset'));
        if (!Number.isSafeInteger(offset) || offset < 0) throw new Error('无效页码');
        const rows = historyStore.files(user.id, {
          query: (q.get('q') || '').slice(0, 120),
          type: q.get('type') || '',
          origin: q.get('origin') || '',
          offset,
          limit: 31,
        });
        return response
          .writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'private, no-store' })
          .end(JSON.stringify({ files: rows.slice(0, 30), next: rows.length > 30 ? offset + 30 : null }));
      }
      if (url.pathname === '/api/reply-share' && ['GET', 'POST', 'DELETE'].includes(request.method)) {
        const id = url.searchParams.get('id');
        const index = url.searchParams.get('position');
        if (!id || !/^\d+$/.test(index)) throw new Error('无效的回答位置');
        const position = Number(index);
        const headers = { 'Content-Type': 'application/json', 'Cache-Control': 'private, no-store' };
        if (request.method === 'GET') {
          const preview = historyStore.replyShare(user.id, id, position);
          return response.writeHead(200, headers).end(JSON.stringify(preview));
        }
        const change =
          request.method === 'DELETE'
            ? { revoke: true }
            : { token: randomBytes(24).toString('base64url'), revision: (await readJson(request)).revision };
        const result = await historyWriter.enqueue(() => historyStore.replyShare(user.id, id, position, change));
        return response.writeHead(200, headers).end(JSON.stringify(result));
      }
      if (url.pathname === '/api/bookmarks' && ['GET', 'POST'].includes(request.method)) {
        if (request.method === 'POST') {
          const { id, position, enabled } = await readJson(request);
          await historyWriter.enqueue(() => historyStore.bookmark(user.id, id, position, enabled === true));
        }
        return response
          .writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
          .end(JSON.stringify(historyStore.bookmarks(user.id)));
      }
      if (url.pathname === '/api/branch' && request.method === 'POST') {
        const { id, position, summary, rewrite } = await readJson(request);
        const branch = await historyWriter.enqueue(() => {
          const source = historyStore.get(user.id, id);
          if (rewrite && (source?.messages[position]?.role !== 'user' || summary))
            throw new Error('请选择要编辑的问题');
          const result = branchFrom(source, position, summary === true);
          if (rewrite) result.messages.pop();
          historyStore.save([result], { projectId: historyStore.desk.projectFor(user.id, id)?.id });
          return result;
        });
        return response
          .writeHead(200, { 'Content-Type': 'application/json' })
          .end(JSON.stringify({ id: branch.id }));
      }
      if (request.method === 'GET' && url.pathname === '/api/models') {
        try {
          const models = await getModels();
          response.writeHead(200, {
            'Content-Type': 'application/json; charset=utf-8',
            'Cache-Control': 'no-store',
          });
          response.end(JSON.stringify({ models }));
        } catch (error) {
          response.writeHead(503, { 'Content-Type': 'application/json; charset=utf-8' });
          response.end(JSON.stringify({ error: `读取 Codex 模型失败：${error.message}` }));
        }
        return;
      }
      if (request.method === 'GET' && url.pathname === '/api/status') {
        try {
          const status = await getRateLimits(url.searchParams.get('refresh') === '1');
          response.writeHead(200, {
            'Content-Type': 'application/json; charset=utf-8',
            'Cache-Control': 'no-store',
          });
          response.end(JSON.stringify(status));
        } catch {
          response.writeHead(503, {
            'Content-Type': 'application/json; charset=utf-8',
            'Cache-Control': 'no-store',
          });
          response.end(JSON.stringify({ error: '额度信息暂不可用' }));
        }
        return;
      }
      if (request.method === 'POST' && url.pathname === '/api/highlight') {
        await handleHighlight(request, response);
        return;
      }
      if (request.method === 'GET' && url.pathname === '/api/codex/runs') {
        response.writeHead(200, {
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': 'no-store',
        });
        const detailed = url.searchParams.get('details') === '1';
        const runs = activeReplies(user.id, detailed);
        const watch = url.searchParams.getAll('watch').slice(0, 100);
        if (!watch.length && !detailed) response.end(JSON.stringify(runs));
        else {
          const ended = watch
            .filter((id) => !runs.some((run) => run.id === id))
            .map((id) => {
              const row = historyStore.conversationSummary(user.id, id);
              return { id, status: row?.status, title: row?.title };
            });
          const snapshot = detailed ? {
            ...shutdown.status(),
            ...titleUpdates(user.id),
            unread: historyStore.tasks.unread(user.id),
            latest: historyStore.tasks.latest(user.id),
          } : {};
          response.end(JSON.stringify({ runs, ended, ...snapshot }));
        }
        return;
      }
      if (request.method === 'GET' && url.pathname === '/api/input-history') {
        const prompts = historyStore.recentInputs(user.id);
        return response
          .writeHead(200, {
            'Content-Type': 'application/json; charset=utf-8',
            'Cache-Control': 'private, no-store',
          })
          .end(JSON.stringify({ prompts }));
      }
      if (request.method === 'GET' && url.pathname === '/api/conversations') {
        const query = (url.searchParams.get('q') || '').trim().slice(0, 120);
        const requestedOffset = Number(url.searchParams.get('offset'));
        const offset = Number.isSafeInteger(requestedOffset) && requestedOffset > 0 ? requestedOffset : 0;
        const limit = 30;
        const page = historyStore.list(
          user.id,
          query,
          limit + 1,
          offset,
          url.searchParams.get('archived') === '1'
        );
        response.writeHead(200, {
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': 'no-store',
        });
        response.end(
          JSON.stringify({
            conversations: page.slice(0, limit),
            nextOffset: page.length > limit ? offset + limit : null,
          })
        );
        return;
      }
      if (request.method === 'GET' && url.pathname.startsWith('/api/conversations/')) {
        const id = decodeURIComponent(url.pathname.slice('/api/conversations/'.length));
        const run = historyTurns.get(`${user.id}/${id}`);
        const conversation = run?.conversation || historyStore.get(user.id, id);
        response.writeHead(conversation ? 200 : 404, {
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': 'no-store',
        });
        response.end(
          JSON.stringify(
            conversation ? { conversation, running: Boolean(run && !run.ready) } : { error: '找不到这条对话' }
          )
        );
        return;
      }
      if (request.method === 'GET' && url.pathname === '/api/workspace') {
        const days = url.searchParams.get('days') === '30' ? 30 : 7;
        const timeZone = url.searchParams.get('timeZone') || 'UTC';
        const data = workspaceSummary(user, days, timeZone);
        response.writeHead(200, {
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': 'no-store',
        });
        response.end(JSON.stringify(data));
        return;
      }
      const settingsPath = url.pathname.match(/^\/api\/conversations\/([^/]+)\/settings$/);
      if (settingsPath && ['PATCH', 'DELETE'].includes(request.method)) {
        await manageConversation(request, response, user, decodeURIComponent(settingsPath[1]));
      } else if (request.method === 'POST' && url.pathname === '/api/jokes')
        await handleJoke(request, response, user);
      else if (request.method === 'POST' && url.pathname === '/api/codex')
        await handleChat(request, response, user);
      else if (request.method === 'POST' && url.pathname === '/api/codex/steer')
        await steerTurn(request, response, user);
      else if (request.method === 'GET' && url.pathname === '/api/codex/stream')
        reconnectHistoryTurn(response, user, url.searchParams.get('conversationId'));
      else if (request.method === 'POST' && url.pathname === '/api/codex/stop')
        await stopTurn(request, response, user);
      else if (request.method === 'POST' && url.pathname === '/api/approval')
        await handleApproval(request, response, user);
      else if (request.method === 'POST' && url.pathname === '/api/uploads')
        await handleUpload(request, response, user);
      else if (request.method === 'GET' && url.pathname.startsWith('/api/uploads/'))
        await serveUpload(
          response,
          user,
          url.pathname.slice('/api/uploads/'.length),
          url.searchParams.get('preview') === '1',
          url.searchParams.get('word') === '1'
        );
      else if (request.method === 'PATCH' && url.pathname.startsWith('/api/conversations/')) {
        await saveReplyDetails(
          request,
          response,
          user,
          decodeURIComponent(url.pathname.slice('/api/conversations/'.length))
        );
      } else {
        response.writeHead(404);
        response.end();
      }
    } catch (error) {
      if (!response.headersSent) response.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
      response.end(JSON.stringify({ error: error.message }));
    }
  };
}
export { createRouter };
