import { createJokeGenerator } from '../jokes.js';
import { readTokenUsage } from './usage.js';
import { readJson } from './http.js';

function createJokes({ historyWriter, historyStore, rpc, jokeUsers, getModels, rejectLimited }) {
  const jokeGenerator = createJokeGenerator(rpc, readTokenUsage);

  async function handleJoke(request, response, user) {
    const headers = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' };
    const { model: requested } = await readJson(request, 1024);
    if (jokeUsers.has(user.id)) {
      response.writeHead(429, headers).end(JSON.stringify({ error: '比鲁还在想上一条笑话，稍等一下。' }));
      return;
    }
    if (rejectLimited(response, user.id)) return;
    jokeUsers.add(user.id);
    try {
      const models = await getModels();
      const model = requested
        ? models.find((item) => item.id === requested)
        : models.find((item) => item.isDefault) || models[0];
      if (!model) {
        response.writeHead(400, headers).end(JSON.stringify({ error: '模型暂不可用，请换个模型再试。' }));
        return;
      }
      const started = Date.now();
      const run = { model: model.model || model.id, status: 'running' };
      const id = await historyWriter.enqueue(() => historyStore.startJoke(user.id, run.model, started));
      const joke = await jokeGenerator.generate(model, run);
      run.duration = Date.now() - started;
      await historyWriter.enqueue(() => historyStore.finishJoke(id, run));
      if (!joke) {
        const timeout = run.status === 'timeout';
        response
          .writeHead(timeout ? 504 : 502, headers)
          .end(JSON.stringify({ error: timeout ? '想得有点久，超时啦。' : '比鲁这次没想出来。' }));
        return;
      }
      response.writeHead(200, headers).end(JSON.stringify(joke));
    } catch {
      response.writeHead(503, headers).end(JSON.stringify({ error: '笑话服务暂不可用。' }));
    } finally {
      jokeUsers.delete(user.id);
    }
  }

  return { jokeGenerator, handleJoke };
}
export { createJokes };
