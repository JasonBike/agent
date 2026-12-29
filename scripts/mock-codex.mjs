#!/usr/bin/env node
// Local JSON-RPC fixture. Never starts a real Codex process.
import { createInterface } from 'node:readline';
import { randomUUID } from 'node:crypto';
import { appendFileSync } from 'node:fs';
if (process.argv.includes('generate-json-schema')) process.exit(0);
const write = (payload) => console.log(JSON.stringify(payload));
const approvals = new Map();
const timers = new Map();
const archived = new Set();

for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params, result } = JSON.parse(line);
  if (id == null) continue;
  if (!method) {
    approvals.get(id)?.(result);
    approvals.delete(id);
    continue;
  }
  const threadId = params.threadId || randomUUID();
  const turnId = params.turnId || randomUUID();
  const emit = (method, data) => write({ method, params: { threadId, turnId, ...data } });
  const done = (status) => {
    clearTimeout(timers.get(threadId));
    timers.delete(threadId);
    emit('turn/completed', { turn: { id: turnId, status } });
  };
  const reply = (result) => write({ id, result });
  if (method === 'model/list')
    reply({
      data: [
        {
          id: 'fixture',
          model: 'fixture',
          displayName: 'Fixture',
          isDefault: true,
          defaultReasoningEffort: 'high',
          supportedReasoningEfforts: [{ reasoningEffort: 'high' }],
        },
      ],
    });
  else if (method === 'account/rateLimits/read')
    reply({ rateLimits: { primary: { windowDurationMins: 10080, usedPercent: 2 } } });
  else if (method === 'thread/start' || method === 'thread/resume') reply({ thread: { id: threadId } });
  else if (method === 'thread/read')
    reply({
      thread: {
        id: threadId,
        path: archived.has(threadId) ? '/archived_sessions/thread' : '/sessions/thread',
        status: { type: 'idle' },
      },
    });
  else if (method === 'thread/archive') {
    archived.add(threadId);
    reply({});
  } else if (method === 'thread/unarchive') {
    archived.delete(threadId);
    reply({});
  } else if (method === 'turn/interrupt') {
    reply({});
    done('interrupted');
  } else if (method === 'turn/start' || method === 'thread/compact/start') {
    const prompt = params.input?.[0].text || '';
    reply({ turn: { id: turnId } });
    emit('turn/started', { turn: { id: turnId } });
    emit('item/reasoning/summaryTextDelta', { itemId: 'step', summaryIndex: 0, delta: '测试摘要' });
    emit('item/completed', { item: { id: 'step', type: 'reasoning', summary: [] } });
    const finish = (text) => {
      if (params.input) emit('item/completed', { item: { id: 'answer', type: 'agentMessage', text } });
      const usage = { totalTokens: 250, inputTokens: 200, cachedInputTokens: 50, outputTokens: 50 };
      emit('thread/tokenUsage/updated', { tokenUsage: { total: usage, last: usage, modelContextWindow: 10000 } });
      done('completed');
    };
    if (prompt === 'next' || prompt === 'slow message' || prompt === 'named') {
      emit('thread/name/updated', { threadName: '模型建议的标题' });
    }
    if (params.outputSchema?.properties?.title) {
      appendFileSync('title-calls.log', 'title\n');
      const messages = JSON.parse(prompt);
      const title = messages.at(-1)?.text === '已收到 hello' ? '首次问候与回应' : '测试会话摘要';
      setTimeout(() => finish(JSON.stringify({ title })), 120);
    } else if (prompt === 'confirm') {
      const key = randomUUID();
      approvals.set(key, (answer) => finish(answer.answers?.mode?.answers[0] || 'skipped'));
      write({
        id: key,
        method: 'item/tool/requestUserInput',
        params: {
          threadId,
          turnId,
          itemId: 'choice',
          questions: [
            {
              id: 'mode',
              header: '选择方案',
              question: '要使用哪个方案？',
              options: [{ label: '甲' }, { label: '乙' }],
              isOther: true,
            },
          ],
        },
      });
    } else
      timers.set(
        threadId,
        setTimeout(() => finish('已收到 ' + prompt), prompt.startsWith('slow') ? 1400 : 70)
      );
  } else reply({});
}
