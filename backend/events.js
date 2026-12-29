import { approvalMethods } from './approvals.js';
import { turnChanges } from '../documents.js';

function createEventHandler({
  sessions,
  streams,
  pendingApprovals,
  historyTurns,
  writeRpc,
  jokeGenerator,
  titleGenerator,
  skillGenerator,
  invalidateSkills,
  sendToThread,
  recordReplyText,
  recordTurnUsage,
  endThreadStream,
  approvalRequest,
  resolveApproval,
  reset,
}) {
  const generators = [titleGenerator, jokeGenerator, skillGenerator];
  function handleAppServerMessage(message) {
    if (message.method === 'skills/changed') return invalidateSkills();
    if (message.id !== undefined && typeof message.method === 'string') {
      if (generators.some(generator => generator.owns(message.params?.threadId))) {
        writeRpc({ id: message.id, error: { code: -32601, message: 'Tools unavailable for background generation' } });
        return;
      }
      if (approvalMethods.has(message.method)) approvalRequest(message);
      else writeRpc({ id: message.id, error: { code: -32601, message: 'Unsupported client request' } });
      return;
    }
    if (typeof message.method !== 'string') return;
    const threadId = message.params?.threadId || message.params?.thread?.id;
    if (!threadId) return;
    if (generators.some(generator => generator.handle(threadId, message.method, message.params))) return;
    if (message.method === 'serverRequest/resolved') {
      const request = [...pendingApprovals.values()].find(
        (a) => a.params.threadId === threadId && a.id === message.params.requestId
      );
      if (request) resolveApproval(request);
      return;
    }
    if (message.method === 'turn/diff/updated') {
      const session = sessions.get(threadId);
      const run = session?.historyTurn;
      if (
        run &&
        !run.saved &&
        session.turnId === message.params.turnId &&
        typeof message.params.diff === 'string'
      ) {
        run.patch = message.params.diff.slice(0, 300001);
        sendToThread(threadId, { type: 'changes', changes: turnChanges(run) });
      }
      return;
    }
    if (message.method === 'thread/tokenUsage/updated') {
      recordTurnUsage(sessions.get(threadId), message.params);
      return;
    }
    if (message.method === 'turn/completed' || message.method === 'turn/failed') {
      for (const approval of pendingApprovals.values()) {
        if (approval.params.threadId === threadId) resolveApproval(approval);
      }
    }
    if (message.method === 'turn/completed') {
      const turn = message.params?.turn || {};
      const session = sessions.get(threadId);
      if (session && session.turnId === turn.id) session.turnId = null;
      const eventType =
        turn.status === 'completed'
          ? 'turn.completed'
          : turn.status === 'interrupted'
            ? 'turn.interrupted'
            : 'turn.failed';
      sendToThread(threadId, {
        type: 'event',
        event: {
          type: eventType,
          status: turn.status,
          ...(turn.status === 'completed' ? {} : { error: turn.error }),
          usage: turn.usage,
        },
      });
      const run = session?.historyTurn;
      if (run) run.outcome = { status: turn.status, error: turn.error };
      void endThreadStream(threadId, turn.status, turn.error);
      return;
    }
    if (message.method === 'turn/failed') {
      const session = sessions.get(threadId);
      if (session) session.turnId = null;
      sendToThread(threadId, { type: 'event', event: { type: 'turn.failed', error: message.params?.error } });
      if (session?.historyTurn) session.historyTurn.outcome = { status: 'error', error: message.params?.error };
      void endThreadStream(threadId, 'error', message.params?.error);
      return;
    }
    if (message.method === 'turn/started') {
      const turnId = message.params.turn?.id;
      const session = sessions.get(threadId);
      if (session) session.turnId = turnId;
      sendToThread(threadId, { type: 'event', event: { type: 'turn.started', turnId } });
      return;
    }
    if (message.method === 'thread/name/updated' && typeof message.params?.threadName === 'string') {
      const run = sessions.get(threadId)?.historyTurn;
      // Hold provider suggestions until the first reply has actually succeeded.
      if (run?.titleModel && !run.saved) run.suggestedTitle = message.params.threadName.trim();
      else if (!run) sendToThread(threadId, { type: 'thread-name', threadId, name: message.params.threadName });
      return;
    }
    if (message.method === 'item/agentMessage/delta' && typeof message.params?.delta === 'string') {
      recordReplyText(sessions.get(threadId)?.historyTurn, message.params.itemId, message.params.delta, true);
      sendToThread(threadId, { type: 'delta', itemId: message.params.itemId, delta: message.params.delta });
      return;
    }
    if (message.method === 'item/reasoning/summaryTextDelta' && typeof message.params?.delta === 'string') {
      sendToThread(threadId, {
        type: 'reasoning-delta',
        itemId: message.params.itemId,
        summaryIndex: message.params.summaryIndex ?? 0,
        delta: message.params.delta,
      });
      return;
    }
    if (message.method === 'item/commandExecution/outputDelta') {
      const { itemId, delta } = message.params;
      const previous = sessions.get(threadId)?.historyTurn?.steps.get(itemId)?.event?.item;
      if (!previous || typeof delta !== 'string') return;
      const aggregatedOutput = ((previous.aggregatedOutput || '') + delta).slice(-4000);
      sendToThread(threadId, {
        type: 'event',
        event: { type: 'item.updated', item: { id: itemId, aggregatedOutput } },
      });
      return;
    }
    const itemEvents = {
      'item/started': 'item.started',
      'item/updated': 'item.updated',
      'item/completed': 'item.completed',
    };
    if (itemEvents[message.method] && message.params?.item) {
      const item = message.params.item;
      if (item.type === 'reasoning') {
        const { id, type, summary, status, startedAtMs, completedAtMs, durationMs } = item;
        sendToThread(threadId, {
          type: 'event',
          event: {
            type: itemEvents[message.method],
            item: { id, type, summary, status, startedAtMs, completedAtMs, durationMs },
          },
        });
        return;
      }
      if (message.method === 'item/completed' && item.type === 'agentMessage' && item.text) {
        recordReplyText(sessions.get(threadId)?.historyTurn, item.id, item.text, false);
      }
      sendToThread(threadId, {
        type: 'event',
        event: { type: itemEvents[message.method], item: message.params.item },
      });
      const run = sessions.get(threadId)?.historyTurn;
      if (run && run.patch === undefined && message.method === 'item/completed' && item.type === 'fileChange') {
        sendToThread(threadId, { type: 'changes', changes: turnChanges(run) });
      }
    }
  }

  function onDisconnect(error) {
    reset();
    invalidateSkills();
    for (const generator of generators) generator.disconnect();
    pendingApprovals.clear();

    for (const run of historyTurns.values()) {
      run.outcome ||= { status: 'interrupted', error };
      if (run.conversation.threadId && sessions.get(run.conversation.threadId)?.historyTurn === run) {
        sendToThread(run.conversation.threadId, { type: 'event', event: { type: 'turn.interrupted' } });
        void endThreadStream(run.conversation.threadId, run.outcome.status, run.outcome.error);
      }
    }
    for (const clients of streams.values())
      for (const response of clients) {
        if (!response.writableEnded) {
          response.write(`data: ${JSON.stringify({ type: 'error', message: error.message })}\n\n`);
          response.end();
        }
      }
    streams.clear();
  }
  return { onMessage: handleAppServerMessage, onDisconnect };
}
export { createEventHandler };
