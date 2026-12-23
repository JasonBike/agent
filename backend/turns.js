import { readTokenUsage } from './usage.js';
import { turnChanges } from '../documents.js';
import { collectFiles } from '../workbench.js';
import path from 'node:path';
import { dataDirectory } from './config.js';
import { activityStep } from '../public/activity.js';
import { readJson } from './http.js';

function completion(run) {
  const { model, durationMs, changes, stepCount, toolCount, usage, context, attachments, status, action } =
    run.reply;
  return {
    type: 'done',
    revision: run.conversation.revision,
    files: attachments,
    compacted: action === 'compact' && status === 'completed',
    report: { model, durationMs, changes, stepCount, toolCount, usage, context, status },
  };
}

function cleanConversation(value) {
  if (!value || typeof value.id !== 'string' || typeof value.title !== 'string' || !Array.isArray(value.messages))
    return null;
  return {
    id: value.id.slice(0, 100),
    ownerId: typeof value.ownerId === 'string' ? value.ownerId.slice(0, 100) : null,
    threadId: typeof value.threadId === 'string' ? value.threadId.slice(0, 100) : null,
    title: value.title.slice(0, 120),
    createdAt: Number(value.createdAt) || Date.now(),
    updatedAt: Number(value.updatedAt) || Date.now(),
    revision: Number.isSafeInteger(value.revision) && value.revision >= 0 ? value.revision : 0,
    messages: value.messages.map((message) => ({
      role: message?.role === 'user' ? 'user' : 'assistant',
      text: typeof message?.text === 'string' ? message.text : '',
      attachments: Array.isArray(message?.attachments)
        ? message.attachments.slice(0, 5).map((attachment) => ({
            id: String(attachment?.id || '').slice(0, 36),
            name: String(attachment?.name || '').slice(0, 180),
            extension: String(attachment?.extension || '').slice(0, 12),
            mime: String(attachment?.mime || '').slice(0, 100),
            size: Number(attachment?.size) || 0,
          }))
        : [],
      activity: typeof message?.activity === 'string' ? message.activity.slice(0, 300) : '',
      meta: typeof message?.meta === 'string' ? message.meta.slice(0, 300) : '',
      status: typeof message?.status === 'string' ? message.status.slice(0, 40) : '',
      createdAt: Number(message?.createdAt) || null,
      usage: readTokenUsage(message?.usage),
      errorDetail: typeof message?.errorDetail === 'string' ? message.errorDetail.slice(0, 4000) : '',
      steps: Array.isArray(message?.steps)
        ? message.steps.slice(0, 50).map((step) => ({
            id: String(step?.id || '').slice(0, 160),
            title: String(step?.title || '').slice(0, 400),
            isTool: step?.isTool === true,
            subject: String(step?.subject || '').slice(0, 180),
            detail: String(step?.detail || '').slice(0, 4000),
            status: String(step?.status || 'done').slice(0, 40),
            startedAtMs: Number(step?.startedAtMs) || null,
            completedAtMs: Number(step?.completedAtMs) || null,
            durationMs: Number(step?.durationMs) || null,
          }))
        : [],
    })),
  };
}

function createTurns({
  sessions,
  streams,
  historyTurns,
  archiveOperations,
  historyStore,
  historyWriter,
  rpc,
  sendToThread,
}) {
  function finishHistoryTurn(run, status, error) {
    if (!run) return Promise.resolve();
    if (run.saved) return run.saved;
    clearTimeout(run.checkpoint);
    clearInterval(run.documentTimer);
    run.reply.durationMs = Math.max(0, Date.now() - run.reply.createdAt);
    run.reply.changes = turnChanges(run);
    run.saved = (async () => {
      await run.steering?.catch(() => {});
      if (run.outputDirectory) {
        try {
          run.reply.attachments = await collectFiles(
            run.outputDirectory,
            path.join(dataDirectory, 'uploads', run.conversation.ownerId),
            run.originals
          );
        } catch (error) {
          console.error('Could not collect generated files:', error.message);
        }
      }
      if (run.reply.action === 'compact' && status === 'completed') {
        run.reply.text = '上下文已精简，原来的消息仍可回顾。';
        run.reply.context = null;
      }
      // Keep the full count even when the browser disconnects or the detail limit is reached.
      run.reply.stepCount = run.steps.size;
      run.reply.toolCount = 0;
      run.reply.steps = [];
      for (const payload of run.steps.values()) {
        const step = payload.event
          ? activityStep(payload.event)
          : { id: payload.itemId, title: '思考过程', detail: payload.delta, isTool: false, status: 'done' };
        if (step.isTool) run.reply.toolCount++;
        if (run.reply.steps.length < 50) {
          if (step.status === 'running') step.status = status === 'completed' ? 'done' : 'interrupted';
          step.detail = step.detail.slice(0, 4000);
          run.reply.steps.push(step);
        }
      }
      run.reply.status = ['completed', 'interrupted'].includes(status) ? status : 'error';
      run.reply.activity =
        status === 'completed' ? '已完成' : status === 'interrupted' ? '回复未完成' : '回复失败';
      run.reply.errorDetail = typeof error?.message === 'string' ? error.message.slice(0, 4000) : '';
      run.reply.meta = new Date().toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' });
      run.conversation.updatedAt = Date.now();
      run.conversation.revision++;
      await historyWriter.saveFinal(run.conversation);
      run.ready = true;
    })();
    return run.saved;
  }

  async function endThreadStream(threadId, status, error, readTitle = false) {
    const run = sessions.get(threadId)?.historyTurn;
    const responses = run?.clients || streams.get(threadId) || [];
    try {
      await finishHistoryTurn(run, status, error);
      // Persist the complete answer before the optional thread-title read can
      // wait on the app-server. A title timeout must never delay reply storage.
      if (readTitle) await publishThreadName(threadId, run);
      for (const response of responses) {
        if (!response.destroyed && !response.writableEnded) {
          response.end(`data: ${JSON.stringify(run ? completion(run) : { type: 'done' })}\n\n`);
        }
      }
    } catch (failure) {
      console.error('Could not save completed reply:', failure.message);
      for (const response of responses) {
        if (!response.destroyed && !response.writableEnded) {
          response.end(`data: ${JSON.stringify({ type: 'error', message: '暂时无法保存回复' })}\n\n`);
        }
      }
    } finally {
      run?.resolveFinished();
    }
  }

  async function publishThreadName(threadId, run) {
    if (run?.conversation.customTitle) return;
    try {
      const result = await rpc('thread/read', { threadId, includeTurns: false }, 3000);
      const name = result?.thread?.name;
      if (typeof name === 'string' && name.trim()) {
        if (run) run.conversation.title = name.trim().slice(0, 120);
        if (sessions.get(threadId)?.historyTurn === run)
          sendToThread(threadId, { type: 'thread-name', threadId, name: name.trim() });
      }
    } catch (error) {
      console.error('Could not read Codex thread name:', error.message);
    }
  }

  async function saveReplyDetails(request, response, user, id) {
    const { revision, activity, meta, steps } = await readJson(request, 1_000_000);
    const [details] = cleanConversation({ id, title: '', messages: [{ activity, meta, steps }] }).messages;
    const savedRevision = await historyWriter.enqueue(() => {
      const conversation = historyStore.get(user.id, id);
      const run = historyTurns.get(`${user.id}/${id}`);
      const reply = conversation?.messages.at(-1);
      if (!reply || reply.role !== 'assistant' || conversation.revision !== revision || (run && !run.ready))
        return null;
      Object.assign(reply, { activity: details.activity, meta: details.meta, steps: details.steps });
      conversation.revision++;
      historyStore.save([conversation], { indexText: false });
      return conversation.revision;
    });
    if (savedRevision === null) {
      response.writeHead(409, { 'Content-Type': 'application/json; charset=utf-8' });
      response.end(JSON.stringify({ error: '这条对话已在其他页面更新' }));
      return;
    }
    response.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    response.end(JSON.stringify({ revision: savedRevision }));
  }

  function beginHistoryTurn(user, id, revision, threadId, prompt, attachments, quote) {
    if (typeof id !== 'string' || !id || id.length > 100) throw new Error('无效的对话 ID');
    const key = `${user.id}/${id}`;
    let conversation = historyStore.get(user.id, id);
    if (!conversation && historyStore.wasDeleted(user.id, id)) throw new Error('这条对话已删除，请开启新对话');
    if (archiveOperations.has(key) || historyStore.hasArchiveJob(user.id, id))
      throw new Error('归档状态正在同步，请稍后重试');
    if (conversation?.archived) throw new Error('请在「我的空间 → 归档目录」恢复会话后继续');
    if (historyTurns.has(key) || historyWriter.hasPending({ ownerId: user.id, id })) {
      throw new Error('这条对话仍在处理中或等待保存，请稍后重试');
    }
    if ((conversation?.revision ?? 0) !== revision || (conversation?.threadId ?? null) !== (threadId ?? null)) {
      throw new Error('这条对话已更新，请刷新页面后再发送');
    }
    const now = Date.now();
    if (!conversation) {
      conversation = {
        id,
        ownerId: user.id,
        title: prompt.slice(0, 64),
        threadId: null,
        createdAt: now,
        updatedAt: now,
        revision: 0,
        messages: [],
      };
    }
    const [question, assistant] = cleanConversation({
      id,
      title: conversation.title,
      messages: [
        { role: 'user', text: prompt, attachments, createdAt: now },
        { role: 'assistant', status: 'running', activity: '正在生成', createdAt: now },
      ],
    }).messages;
    if (quote) question.quote = quote;
    conversation.messages.push(question, assistant);
    conversation.updatedAt = now;
    conversation.revision++;
    let resolveFinished;
    const finished = new Promise((resolve) => {
      resolveFinished = resolve;
    });
    const run = {
      key,
      conversation,
      reply: assistant,
      hadThread: Boolean(threadId),
      parts: new Map(),
      steps: new Map(),
      steerMessages: [],
      clients: new Set(),
      finished,
      resolveFinished,
    };
    historyTurns.set(key, run);
    return run;
  }

  return { finishHistoryTurn, endThreadStream, saveReplyDetails, beginHistoryTurn };
}
export { createTurns, completion };
