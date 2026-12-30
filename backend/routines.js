import { getUsers } from './accounts.js';
import { readJson } from './http.js';

const headers = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'private, no-store' };

export function createRoutines({ historyStore, historyWriter, runScheduledChat, users = getUsers, track = promise => promise }) {
  const store = historyStore.routines;
  let timer, polling = false, active = false;

  async function handleRoutines(request, response, user, url) {
    const path = url.pathname.match(/^\/api\/routines(?:\/(memories))?(?:\/([a-f0-9-]{36}))?$/);
    if (!path) return response.writeHead(404).end();
    const [, kind = 'schedules', id] = path;
    const method = request.method;
    if (method !== 'GET' || id) {
      if (id ? !['PUT', 'PATCH', 'DELETE'].includes(method) : method !== 'POST')
        return response.writeHead(405).end();
      if (method !== 'DELETE' && !/^application\/json(?:;|$)/i.test(request.headers['content-type'] || ''))
        throw new Error('请使用 JSON 提交。');
      const body = method === 'DELETE' ? {} : await readJson(request, 80000);
      if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error('请检查提交的内容。');
      await historyWriter.enqueue(() => store.modify(user.id, kind, method, id, body));
    }
    response.writeHead(200, headers);
    response.end(JSON.stringify({
      items: store.list(user.id, kind),
      timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    }));
  }

  async function execute(job) {
    let status, note;
    try {
      if (!users().some(user => user.id === job.owner)) throw new Error('账号不可用。');
      status = await runScheduledChat(job);
      if (!['completed', 'interrupted', 'error'].includes(status)) status = 'error';
      if (status === 'error') note = '执行失败，打开对话查看详情。';
      if (status === 'interrupted') note = '本次执行已停止。';
    } catch (error) {
      status = 'error';
      // Store only application budget messages, never raw provider errors.
      note = error.routineLimit || '执行失败，请检查模型连接和账号配置。';
    }
    await historyWriter.enqueue(() => store.settle(job, status, note));
  }

  function logFailure(error) {
    console.error('Could not update scheduled tasks:', error.message);
  }

  async function poll() {
    if (polling || !timer) return;
    polling = true;
    try {
      // Never hold the SQLite write queue across a model call or approval wait.
      while (active && store.hasDue(Date.now())) {
        const job = await historyWriter.enqueue(() => active && store.claim(Date.now()));
        if (!job) break;
        if (!active) {
          await historyWriter.enqueue(() => store.settle(job, 'interrupted', '服务已停止。'));
          break;
        }
        void track(execute(job)).catch(logFailure);
      }
    } catch (error) {
      logFailure(error);
    } finally {
      polling = false;
    }
  }

  async function start() {
    if (active) return;
    active = true;
    await historyWriter.enqueue(() => store.recover());
    if (!active) return;
    timer = setInterval(() => track(poll()), 5000);
    timer.unref();
    await poll();
  }

  function stop() {
    active = false;
    clearInterval(timer);
    timer = null;
  }

  return { handleRoutines, start, stop };
}
