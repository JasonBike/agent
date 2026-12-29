import { mkdtemp, rmdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

// Isolate structured generation from interactive chat history and tool approvals.
export function createEphemeralGenerator(rpc, readUsage, timeoutMs = 30000) {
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
      run.text = (run.text + params.delta).slice(-65536);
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

  async function generate(model, run, { baseInstructions, text, schema, parse }) {
    let cwd, threadId, timeout;
    try {
      cwd = await mkdtemp(path.join(tmpdir(), 'bilu-ephemeral-'));
      const started = await rpc('thread/start', {
        cwd, model: run.model, ephemeral: true, sandbox: 'read-only', approvalPolicy: 'never',
        config: { web_search: 'disabled' },
        baseInstructions,
      }, 10000);
      threadId = started.thread.id;
      run.model = started.model || run.model;
      const done = new Promise(resolve => { run.finish = resolve; });
      run.text = '';
      threads.set(threadId, run);
      const effort = model.supportedReasoningEfforts.some(option => option.reasoningEffort === 'low') ? 'low' : undefined;
      const result = await rpc('turn/start', { threadId, input: [{ type: 'text', text }], effort, outputSchema: schema }, 10000);
      run.turnId ||= result.turn.id;
      timeout = setTimeout(() => run.finish('timeout'), timeoutMs);
      run.status = await done;
      if (run.status !== 'completed') return null;
      return parse(run.text);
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
