import { readEvents, StreamDisconnected } from './event-stream.js';
import { $ } from './dom.js';
import { session, pendingSteers } from './state.js';
import { followFiles } from '../review.js';
import { updateMeter } from '../tools.js';
import { activityStep } from '../activity.js';
import { renderMarkdown } from './markdown.js';
import { draftProjectId, projectStarted } from './projects.js';

export function createStream({ progress, messageView, viewport, history, approvalView, playback, controls }) {
  async function runCodex(view, prompt, attachments, quote) {
    progress.setActivity(view, '正在准备');
    return fetch('/api/codex', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        prompt,
        quote,
        action: view.record.action,
        sessionId: view.conversation.threadId,
        conversationId: view.conversation.id,
        projectId: draftProjectId(view.conversation),
        revision: view.conversation.revision || 0,
        model: $('#model-select').value,
        effort: $('#effort-select').value || undefined,
        attachments,
      }),
      signal: view.controller.signal,
    });
  }

  async function readCodexStream(view, response) {
    if (!response.ok)
      throw new Error((await response.json().catch(() => ({}))).error || `请求失败（${response.status}）`);
    let doneReceived = false,
      interrupted = false,
      streamError;
    for await (const payload of readEvents(response.body)) {
      if (session.activeReply !== view) return;
      if (payload.type === 'changes' || payload.type === 'word-snapshot') {
        if (payload.type === 'changes') view.record.changes = payload.changes;
        else view.snapshot = payload;
        followFiles(view);
        continue;
      }
      if (payload.type === 'usage') {
        view.record.usage = payload.usage;
        view.record.context = payload.context;
        updateMeter(view.conversation, true);
        continue;
      }
      if (payload.type === 'reply-snapshot') {
        view.messageParts = new Map(payload.parts);
        if (view.reconnecting) {
          view.reconnecting = false;
          $('#hint').textContent = '';
          for (const step of view.steps.values()) {
            if (step.dataset.status === 'running' && step.classList.contains('step-thinking'))
              step.querySelector('.step-content')?.remove();
          }
        }
        // An approval can be resolved from another tab during a disconnect.
        for (const card of view.approvals.values()) {
          card.dispose(true);
          card.remove();
        }
        view.approvals.clear();
        controls.updateControls();
        const text = [...view.messageParts.values()].filter(Boolean).join('\n\n');
        view.record.text = text;
        view.playback.seed(text);
        continue;
      }
      if (payload.type === 'steer') {
        const message = payload.message;
        if (message && !view.conversation.messages.some((item) => item.steerId === message.steerId)) {
          view.conversation.messages.splice(view.conversation.messages.indexOf(view.record), 0, message);
          const question = messageView.userMessage(message.text, false, [], view.row, message.quote);
          if (viewport.isFollowing() || pendingSteers.has(view.conversation.id))
            viewport.showSentQuestion(question);
          else viewport.signalNewContent();
        }
        continue;
      }
      if (payload.type === 'thread-name') {
        if (!view.conversation.customTitle && view.conversation.threadId === payload.threadId && payload.name) {
          view.conversation.title = payload.name.slice(0, 120);
          $('#chat-title').textContent = view.conversation.title;
          const entry = session.conversations.find((item) => item.id === view.conversation.id);
          if (entry) entry.title = view.conversation.title;
          history.renderHistory();
        }
        continue;
      }
      if (payload.type === 'session') {
        view.conversation.threadId = payload.sessionId;
        projectStarted(view.conversation);
        continue;
      }
      if (payload.type === 'approval') {
        approvalView.showApproval(view, payload);
        continue;
      }
      if (payload.type === 'approval-resolved') {
        approvalView.collapseApproval(view, payload.requestId, payload.decision);
        continue;
      }
      if (payload.type === 'delta') {
        const previous = view.messageParts.get(payload.itemId) || '';
        view.messageParts.set(payload.itemId, previous + payload.delta);
        playback.renderMessageParts(view);
        continue;
      }
      if (payload.type === 'reasoning-delta') {
        const current = view.steps.get(payload.itemId);
        const detail = (current?.querySelector('.step-content')?.textContent || '') + payload.delta;
        view.writing = false;
        progress.addStep(view, {
          id: payload.itemId,
          title: '思考过程',
          detail,
          status: 'running',
          isTool: false,
        });
        progress.setActivity(view, '正在思考');
        continue;
      }
      if (payload.type === 'error') {
        streamError = new Error(payload.message);
        continue;
      }
      if (payload.type === 'done') {
        doneReceived = true;
        Object.assign(view.record, payload.report || {});
        view.stepCount = view.record.stepCount || 0;
        view.record.attachments = payload.files || [];
        view.snapshot = null;
        followFiles(view);
        if (payload.compacted) {
          view.record.context = null;
          view.record.text = '上下文已精简，原来的消息仍可回顾。';
          view.playback.seed(view.record.text);
        }
        if (Number.isSafeInteger(payload.revision)) {
          view.savedRevision = payload.revision;
          view.conversation.revision = payload.revision;
        }
        continue;
      }
      const event = payload.event;
      if (!event) continue;
      if (event.type === 'turn.started') {
        if (event.turnId && view.conversation.threadId)
          view.turn = { threadId: view.conversation.threadId, turnId: event.turnId };
        controls.updateControls();
        progress.setActivity(view, '正在思考');
      }
      if (event.type === 'turn.interrupted') {
        interrupted = true;
        view.turn = null;
        controls.updateControls();
        progress.finish(view, '已停止');
        continue;
      }
      if (event.type === 'turn.completed') {
        view.turn = null;
        controls.updateControls();
        progress.toggleActivity(view, false);
        progress.setActivity(view, '正在保存回复', false);
      }
      if (event.type === 'turn.failed' || event.type === 'error') {
        streamError = new Error(event.error?.message || event.message || '请求暂时没有完成。');
        continue;
      }
      if (!event.item) continue;
      const item = event.item;
      if (item.type === 'userMessage' || item.type === 'user_message') continue;
      if (item.type === 'agentMessage' || item.type === 'agent_message') {
        if (item.text) {
          view.messageParts.set(item.id, item.text);
          playback.renderMessageParts(view);
        }
        continue;
      }
      const step = activityStep(event);
      step.id ??= `${item.type}-${view.steps.size}`;
      const running = step.status === 'running';
      if (running && !view.steps.has(step.id)) view.writing = false;
      progress.addStep(view, step);
      const label = item.type === 'reasoning' ? '正在思考' : `正在${step.title}`;
      progress.setActivity(view, running ? label : '正在继续');
    }
    if (streamError) throw streamError;
    if (!doneReceived) throw new StreamDisconnected('连接提前中断，已生成的内容可在历史中查看。');
    if (view.record) view.record.status = interrupted ? 'interrupted' : 'completed';
    if (view.record.text) await view.playback.drain();
    else {
      view.record.text = interrupted ? '已停止生成。' : '这次没有生成文字内容。';
      renderMarkdown(view.answer, view.record.text);
    }
    if (session.activeReply !== view) return;
    if (!interrupted) progress.finish(view);
    if (!interrupted && !view.steps.size) view.activity.remove();
  }

  return { runCodex, readCodexStream };
}
