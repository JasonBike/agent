import { activityStep } from '../public/activity.js';
import { turnChanges } from '../documents.js';
import { clientRequest } from './approvals.js';

function writeStreamEvent(response, payload) {
  if (!response.destroyed && !response.writableEnded) response.write(`data: ${JSON.stringify(payload)}\n\n`);
}

function openReplyStream(response) {
  response.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    'X-Accel-Buffering': 'no',
  });
  response.flushHeaders();
}

function attachReplyStream(run, response) {
  run.clients.add(response);
  const heartbeat = setInterval(() => {
    if (!response.destroyed && !response.writableEnded) response.write(': keepalive\n\n');
  }, 15000);
  response.once('close', () => {
    clearInterval(heartbeat);
    run.clients.delete(response);
  });
}

function createStreams({ sessions, streams, pendingApprovals, historyTurns, historyStore, historyWriter }) {
  function sendToThread(threadId, payload) {
    const run = sessions.get(threadId)?.historyTurn;
    if (run) {
      if (payload.type === 'reasoning-delta') {
        const previous = run.steps.get(payload.itemId);
        const prefix = previous?.delta || '';
        if (prefix && payload.summaryIndex != null && previous.summaryIndex !== payload.summaryIndex) {
          payload.delta = '\n\n' + payload.delta;
        }
        run.steps.set(payload.itemId, { ...payload, delta: prefix + payload.delta });
      } else if (
        payload.event?.item &&
        !['agentMessage', 'userMessage', 'agent_message', 'user_message'].includes(payload.event.item.type)
      ) {
        const id = payload.event.item.id;
        const previous = run.steps.get(id);
        // Some providers send the readable summary only in deltas. Preserve it
        // when the completion item omits that text, including for disconnected clients.
        if (previous && payload.event.item.type === 'reasoning' && !activityStep(payload.event).detail.trim()) {
          payload.event.item.summary =
            previous.type === 'reasoning-delta' ? [previous.delta] : previous.event.item.summary;
        }
        if (previous?.event?.item) {
          payload.event.item = { ...previous.event.item, ...payload.event.item };
        }
        run.steps.set(
          id,
          previous?.type === 'reasoning-delta' && payload.event.type !== 'item.completed' ? previous : payload
        );
      }
    }
    for (const response of run?.clients || streams.get(threadId) || []) writeStreamEvent(response, payload);
  }

  function recordReplyText(run, itemId, text, append) {
    if (!run || run.saved) return;
    run.parts.set(itemId, append ? (run.parts.get(itemId) || '') + text : text);
    run.reply.text = [...run.parts.values()].filter(Boolean).join('\n\n');
    run.conversation.updatedAt = Date.now();
    scheduleHistoryCheckpoint(run);
  }

  function scheduleHistoryCheckpoint(run) {
    if (!run.saved && !run.checkpoint && !run.checkpointWriting) {
      run.checkpoint = setTimeout(() => {
        run.checkpoint = null;
        run.checkpointWriting = true;
        void historyWriter
          .enqueue(() => {
            if (!run.saved) historyStore.checkpoint(run);
          })
          .catch((error) => {
            console.error('Could not save reply in progress:', error.message);
          })
          .finally(() => {
            run.checkpointWriting = false;
          });
      }, 350);
    }
  }

  function reconnectHistoryTurn(response, user, conversationId) {
    const run = historyTurns.get(`${user.id}/${conversationId}`);
    if (!run) {
      response.writeHead(204, { 'Cache-Control': 'no-store' }).end();
      return;
    }
    openReplyStream(response);
    attachReplyStream(run, response);
    writeStreamEvent(response, { type: 'usage', usage: run.reply.usage, context: run.reply.context });
    if (run.liveDoc) writeStreamEvent(response, run.liveDoc);
    writeStreamEvent(response, { type: 'changes', changes: turnChanges(run) });
    writeStreamEvent(response, { type: 'reply-snapshot', parts: [...run.parts] });
    const threadId = run.conversation.threadId;
    if (threadId) writeStreamEvent(response, { type: 'session', sessionId: threadId });
    const turnId = sessions.get(threadId)?.turnId;
    if (turnId) writeStreamEvent(response, { type: 'event', event: { type: 'turn.started', turnId } });
    for (const message of run.steerMessages) writeStreamEvent(response, { type: 'steer', message });
    for (const payload of run.steps.values()) writeStreamEvent(response, payload);
    if (run.outcome) {
      const { status, error } = run.outcome;
      const type =
        status === 'completed' ? 'turn.completed' : status === 'interrupted' ? 'turn.interrupted' : 'turn.failed';
      writeStreamEvent(response, { type: 'event', event: { type, error } });
    } else if (threadId) {
      for (const approval of pendingApprovals.values()) {
        if (approval.params.threadId === threadId) {
          writeStreamEvent(response, clientRequest(approval));
        }
      }
    }
  }

  // The sidebar only needs live state, never the contents of background chats.
  function activeReplies(ownerId, detailed = false) {
    const waiting = new Set(Array.from(pendingApprovals.values(), (approval) => approval.params.threadId));
    const replies = [];
    for (const { conversation, reply, steps, ready } of historyTurns.values()) {
      if (conversation.ownerId !== ownerId || ready) continue;
      const row = { id: conversation.id, waiting: waiting.has(conversation.threadId) };
      if (detailed) {
        row.title = conversation.title;
        row.started = reply.createdAt;
        row.model = reply.model;
        row.stepCount = steps.size;
        row.writing = Boolean(reply.text);
        row.steps = [];
        for (const { event } of [...steps.values()].slice(-50)) {
          // A tool's subject, arguments and raw output stay in the transcript.
          const step = event ? activityStep(event) : { title: '思考过程', status: 'running' };
          row.steps.push({ title: step.title, status: step.status, durationMs: step.durationMs });
        }
      }
      replies.push(row);
    }
    return replies;
  }

  return { sendToThread, recordReplyText, scheduleHistoryCheckpoint, reconnectHistoryTurn, activeReplies };
}
export { writeStreamEvent, openReplyStream, attachReplyStream, createStreams };
