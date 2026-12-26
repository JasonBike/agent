import { readJson } from './http.js';

export async function handleProjects(request, response, user, url, historyStore, historyWriter) {
  const { desk } = historyStore;
  const owner = user.id;
  const query = url.searchParams;
  const path = url.pathname;
  const id = path.match(/^\/api\/projects\/([0-9a-f-]{36})$/)?.[1];
  const method = request.method;
  let result;
  if (method === 'GET' && path === '/api/projects') {
    const type = query.has('chat') ? 'chat' : query.has('file') ? 'file' : null;
    result = desk.projects(owner, type, type && query.get(type));
  } else if (method === 'GET' && id) {
    result = desk.projectItems(owner, id, query.get('type') ?? 'chat', Number(query.get('offset')), query.get('search'));
  } else if ((method === 'POST' && path === '/api/projects') || (method === 'PATCH' && id)) {
    const data = await readJson(request);
    result = await historyWriter.enqueue(() => desk.saveProject(owner, id, data));
  } else if (method === 'DELETE' && id) {
    await historyWriter.enqueue(() => desk.deleteProject(owner, id));
    result = { ok: true };
  } else if (method === 'PUT' && path === '/api/projects/links') {
    const { type, item, projectId } = await readJson(request);
    await historyWriter.enqueue(() => desk.assign(owner, type, item, projectId));
    result = { ok: true };
  } else {
    return response.writeHead(404).end();
  }
  response.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'private, no-store' });
  response.end(JSON.stringify(result));
}
