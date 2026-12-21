import { randomInt } from 'node:crypto';
import { mkdtemp, rmdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

const topics = ['闹钟', '快递纸箱', '加班', '奶茶', '台风', '键盘', '健身房', '冰箱', '地铁', '存钱', '期末考试', '鱼罐头', '扫地机器人', '理发', '露营', '遥控器', '咖啡', '快递柜', '电梯', '洗衣机'];
const schema = {
  type: 'object', additionalProperties: false, required: ['setup', 'punchline'],
  properties: { setup: { type: 'string' }, punchline: { type: 'string' } },
};

function parseJoke(text) {
  const parsed = JSON.parse(text);
  const line = key => {
    const value = parsed?.[key];
    if (typeof value !== 'string' || !value.trim() || value.length > 60) throw new Error('Invalid joke');
    return value.trim().replace(/\s+/g, ' ');
  };
  return { setup: line('setup'), punchline: line('punchline') };
}

// Each click gets a fresh ephemeral thread. Never route its events through chat history.
export function createJokeGenerator(rpc, readUsage, timeoutMs = 30000) {
  const threads = new Map();

  function handle(threadId, method, params) {
    const run = threads.get(threadId);
    if (!run) return false;
    const turnId = params.turnId || params.turn?.id;
    if (turnId && run.turnId && run.turnId !== turnId) return true;
    if (method === 'turn/started') run.turnId = turnId;
    if (method === 'thread/tokenUsage/updated') {
      // This thread has exactly one turn. Events are cumulative, not increments.
      run.usage = readUsage(params.tokenUsage?.total) || run.usage;
    } else if (method === 'item/agentMessage/delta') {
      run.text = (run.text + params.delta).slice(-4096);
    } else if (method === 'item/completed' && params.item?.type === 'agentMessage' && params.item.text) {
      run.text = params.item.text;
    } else if (method === 'turn/completed') {
      const turn = params.turn;
      run.usage ||= readUsage(turn.usage);
      const final = turn.items?.findLast(item => item.type === 'agentMessage');
      if (final?.text) run.text = final.text;
      run.finish(turn.status === 'completed' ? 'completed' : turn.status === 'interrupted' ? 'interrupted' : 'error');
    } else if (method === 'turn/failed') run.finish('error');
    return true;
  }

  async function generate(model, run) {
    let cwd, threadId, timeout;
    try {
      cwd = await mkdtemp(path.join(tmpdir(), 'bilu-joke-'));
      const started = await rpc('thread/start', {
        cwd, model: run.model, ephemeral: true, sandbox: 'read-only', approvalPolicy: 'never',
        config: { web_search: 'disabled' },
        baseInstructions: '你是橘猫比鲁，专门创作简短中文冷笑话。只输出指定格式的笑话，不读取文件、不调用工具。',
      }, 10000);
      threadId = started.thread.id;
      run.model = started.model || run.model;
      const done = new Promise(resolve => { run.finish = resolve; });
      run.text = '';
      threads.set(threadId, run);
      const effort = model.supportedReasoningEfforts.some(option => option.reasoningEffort === 'low') ? 'low' : undefined;
      const topic = topics[randomInt(topics.length)];
      const text = `以「${topic}」为灵感，原创一个有意外反转的中文冷笑话。用橘猫比鲁的口吻，轻松可爱、适合所有年龄。setup 是铺垫，punchline 是包袱，每句最多 22 个汉字。不要解释或加标题。`;
      const result = await rpc('turn/start', { threadId, input: [{ type: 'text', text }], effort, outputSchema: schema }, 10000);
      run.turnId ||= result.turn.id;
      timeout = setTimeout(() => run.finish('timeout'), timeoutMs);
      run.status = await done;
      if (run.status !== 'completed') return null;
      return parseJoke(run.text);
    } catch (error) {
      run.status = error.message.startsWith('Codex request timed out:') ? 'timeout' : 'error';
      return null;
    } finally {
      clearTimeout(timeout);
      if (threadId) {
        if (run.status === 'timeout' && run.turnId) {
          await rpc('turn/interrupt', { threadId, turnId: run.turnId }, 3000).catch(() => {});
        }
        threads.delete(threadId);
        void rpc('thread/unsubscribe', { threadId }, 5000).catch(() => {});
      }
      if (cwd) await rmdir(cwd).catch(() => {});
    }
  }

  return {
    generate, handle,
    owns: id => threads.has(id),
    disconnect() { for (const run of threads.values()) run.finish('interrupted'); },
  };
}
