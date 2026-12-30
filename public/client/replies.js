import { navigate, chatPath } from './routes.js';
import { readWithReconnect, StreamDisconnected } from './event-stream.js';
import { session, pendingSteers, navigationBlocked, drafts, pendingStarts } from './state.js';
import { showHistoryAction } from './menus.js';
import { setChatTitle, input, $, actionButton, workspaceView } from './dom.js';
import { setWelcome, setCatPose } from '../bilu.js';
import { rememberSelection, showHistoryMessage, queueConversationSave, flushHistory } from './save-queue.js';
import { closeModelPicker } from './models.js';
import { followFiles } from '../review.js';
import { appendErrorDetails } from './markdown.js';
import { loadWorkspaceSummary } from './workspace.js';

export function createReplies({
  notifications,
  composer,
  messageView,
  history,
  progress,
  viewport,
  stream,
  controls,
  replyActions,
  playback,
  transcript,
  commands: { openConversation },
}) {
  async function openStream(view) {
    const id = view.conversation.id;
    try {
      return await fetch(`/api/codex/stream?conversationId=${encodeURIComponent(id)}`, {
        cache: 'no-store',
        signal: view.controller.signal,
      });
    } catch (error) {
      throw new StreamDisconnected('暂时无法接回回复', { cause: error });
    }
  }
  function reconnectReply(view) {
    return followReply(view, () => openStream(view));
  }

  async function send(text, action) {
    if (session.draftQuote && !text.trim() && !session.selectedAttachments.length) {
      showHistoryAction('请写下想追问的问题。');
      input.focus();
      return;
    }
    if (session.activeReply) return steerCurrentTurn(text);
    const draftText = text;
    text = text.trim();
    if (!text && session.selectedAttachments.length) text = '请查看附件并帮助我处理。';
    if (!text || pendingSteers.has(session.activeConversationId) || navigationBlocked() || !session.currentUser)
      return;
    if (notifications.draining) {
      composer.saveDraft();
      notifications.showDrainError();
      return;
    }
    const startPage = session.activeConversation ? null : $('#app').dataset.page;
    notifications.updateUnread(session.activeConversationId);
    const quote = session.draftQuote;
    const skill = composer.skillPicker.selected;
    composer.skillPicker.restore(null);
    composer.setDraftQuote(null);
    const attachments = session.selectedAttachments.slice();
    session.selectedAttachments = [];
    composer.renderAttachmentList();
    composer.forgetDraft(session.activeConversationId);
    $('#hint').textContent = '';
    setWelcome(false);
    input.value = '';
    input.style.height = 'auto';
    if (!session.activeConversation) {
      session.activeConversation = {
        id: messageView.createConversationId(),
        threadId: null,
        title: text.slice(0, 64),
        createdAt: Date.now(),
        messages: [],
      };
      session.activeConversationId = session.activeConversation.id;
      if (!$('#history-search').value.trim()) {
        const { id, title, createdAt } = session.activeConversation;
        const firstRecent = session.conversations.findIndex((item) => !item.pinned);
        session.conversations.splice(firstRecent < 0 ? session.conversations.length : firstRecent, 0, {
          id,
          title,
          createdAt,
        });
      }
    }
    rememberSelection();
    navigate(chatPath(session.activeConversationId));
    setChatTitle(session.activeConversation.title);
    closeModelPicker();
    const question = messageView.userMessage(text, true, attachments, null, quote, skill?.name);
    const record = {
      role: 'assistant',
      action,
      text: '',
      activity: '正在准备',
      steps: [],
      meta: '',
      status: 'running',
      attachments: [],
    };
    if (action || (attachments.length && text === '请查看附件并帮助我处理。'))
      session.activeConversation.messages.at(-1).automatic = true;
    session.activeConversation.messages.push(record);
    history.renderHistory();
    const view = progress.assistantMessage(record);
    input.focus({ preventScroll: true });
    viewport.showSentQuestion(question);
    view.submission = { draftText, startPage };
    view.skill = skill;
    await followReply(view, () => stream.runCodex(view, text, attachments, quote));
  }

  async function steerCurrentTurn(text) {
    const view = session.activeReply;
    const {
      turn,
      conversation: { id },
    } = view;
    const prompt = text.trim();
    const quote = session.draftQuote;
    if (!turn || !prompt || pendingSteers.has(id) || navigationBlocked() || !session.currentUser) return;
    pendingSteers.set(id, view);
    controls.updateControls();
    try {
      const response = await fetch('/api/codex/steer', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...turn, prompt, quote }),
      });
      if (!response.ok)
        throw new Error((await response.json().catch(() => ({}))).error || '补充内容发送失败，请重试。');
      if (pendingSteers.get(id) !== view) return;
      if (session.activeConversationId !== id) {
        const draft = drafts.get(id);
        if (draft?.text === text && draft.quote === quote) composer.forgetDraft(id);
        return;
      }
      if (input.value === text && session.draftQuote === quote) {
        input.value = '';
        composer.setDraftQuote(null);
        composer.saveDraft();
        input.style.height = 'auto';
      }
      if (view !== session.activeReply) return;
      $('#hint').textContent = '补充内容已发送';
      $('#hint').classList.remove('error');
      if (document.activeElement === $('#send')) input.focus({ preventScroll: true });
    } catch (error) {
      if (session.activeReply === view) showHistoryMessage(error.message);
    } finally {
      if (pendingSteers.get(id) === view) {
        pendingSteers.delete(id);
        controls.updateControls();
      }
    }
  }

  function releaseReply(view) {
    if (view.reconnecting) $('#hint').textContent = '';
    session.activeReply = null;
    // Never cancel a new POST before the server acknowledges the saved prompt.
    if (view.connected) view.controller.abort();
    clearInterval(view.timer);
    view.playback.dispose();
    view.follow?.remove();
    setCatPose(view, 'idle');
    for (const card of view.approvals.values()) {
      card.dispose(!view.savedRevision && Boolean(view.turn));
      card.remove();
    }
    view.approvals.clear();
    controls.updateControls();
  }

  function detachReply() {
    if (!session.activeReply) return;
    const view = session.activeReply;

    notifications.cancelStatus();
    session.backgroundReplies.set(view.conversation.id, view.approvals.size ? '待确认' : '生成中');
    releaseReply(view);
    notifications.scheduleReplyStatus();
  }

  async function followReply(view, openConnection) {
    const { record } = view;
    const conversation = session.activeConversation;
    const owner = session.currentUser;
    session.activeReply = view;
    notifications.scheduleReplyStatus();
    view.conversation = conversation;
    view.inputs = replyActions.turnInputs(conversation.messages, conversation.messages.indexOf(record));
    view.follow = actionButton('跟随修改', 'file-diff', () => followFiles(view, true));
    view.follow.classList.add('follow-changes');
    view.row.querySelector('.message-heading').append(view.follow);
    if (
      view.inputs.some((file) => file.extension === '.docx') &&
      matchMedia('(min-width:1081px)').matches &&
      $('#preview').hidden &&
      workspaceView.hidden
    )
      followFiles(view, true);
    view.playback = playback.createReplyPlayback(view.answer);
    view.controller = new AbortController();
    controls.updateControls();
    let refreshHistory = false;
    try {
      const opening = openConnection();
      pendingStarts.set(conversation.id, opening);
      const response = await opening.finally(() => {
        if (pendingStarts.get(conversation.id) === opening) pendingStarts.delete(conversation.id);
      });
      if (!response.ok && view.submission) {
        const { error, draining, drainDeadline } = await response.json().catch(() => ({ error: '发送失败，请重试。' }));
        if (session.currentUser !== owner) return;
        const restarting = response.status === 503 && draining === true;
        const { startPage, draftText } = view.submission;
        const sent = conversation.messages.at(-2);
        if (restarting) {
          notifications.markDraining(drainDeadline);
          if (startPage) {
            session.conversations = session.conversations.filter(item => item.id !== conversation.id);
            session.backgroundReplies.delete(conversation.id);
            history.renderHistory();
          }
        }
        if (session.activeReply !== view) {
          if (!restarting) return;
          // The user switched chats before admission. Restore only this draft,
          // never a newer edit or the contents of an unrelated composer.
          const id = startPage ? null : conversation.id;
          if (!record.action && !drafts.has(id) && !pendingStarts.has(id)) {
            const draft = { text: draftText, quote: sent.quote, attachments: sent.attachments, skill: view.skill };
            composer.storeDraft(id, drafts.get(conversation.id) || draft);
            if (id === session.activeConversationId && !session.activeReply && !input.value) composer.restoreDraft();
          }
          if (startPage) composer.forgetDraft(conversation.id);
          return;
        }
        conversation.messages.splice(-2);
        releaseReply(view);
        if (startPage) {
          session.activeConversation = null;
          session.activeConversationId = null;
          rememberSelection();
          navigate(chatPath(null, null, startPage === 'chat'), true);
          setChatTitle();
          composer.forgetDraft(conversation.id);
        }
        transcript.renderTranscript(session.activeConversation, true);
        if (startPage === 'chat') setWelcome(false);
        if (!input.value && !session.draftQuote && !session.selectedAttachments.length &&
            !composer.skillPicker.selected && !record.action) {
          composer.skillPicker.restore(view.skill);
          composer.setDraftQuote(sent.quote);
          input.value = restarting ? draftText : sent.text;
          session.selectedAttachments = sent.attachments;
          composer.renderAttachmentList();
          input.dispatchEvent(new Event('input'));
        }
        // The server rejected admission before writing a turn. Keep the local
        // transcript and draft intact and never re-open or replay the request.
        if (restarting) {
          if (startPage) composer.saveDraft();
          notifications.showDrainError(error);
          return;
        }
        if (response.status !== 429 && session.activeConversation)
          await openConversation(conversation.id, { focus: false });
        if (view.skill) showHistoryMessage(error);
        else showHistoryAction(error, true);
        void history.loadHistoryPage();
        return;
      }
      view.connected = true;
      if (session.activeReply !== view) {
        view.controller.abort();
        return;
      }
      refreshHistory = await readWithReconnect(
        response,
        (response) => stream.readCodexStream(view, response),
        () => openStream(view),
        () => session.activeReply === view,
        () => {
          $('#hint').textContent = '连接中断，正在接回回复…';
          view.reconnecting = true;
        }
      );
    } catch (error) {
      if (session.activeReply !== view) return;
      await view.playback.drain();
      if (session.activeReply !== view) return;
      const saved = view.savedRevision !== undefined;
      progress.finish(view, saved ? '暂时没有完成' : '回复连接已断开');
      record.errorDetail = error.message;
      if (saved) {
        record.status = 'error';
        if (!record.text) record.text = '这次没有完成，请稍后重试。';
      }
      const note = document.createElement('p');
      note.className = 'error';
      note.textContent = saved ? '这次没有完成，请稍后重试。' : '暂时无法显示后续回复，刷新页面可查看最新进度。';
      view.answer.append(note);
      appendErrorDetails(view.answer, record.errorDetail);
    }
    // A → B → A may reuse the same conversation ID, but never the same view.
    if (session.activeReply !== view) return;
    if (view.savedRevision !== undefined) {
      queueConversationSave(view);
      await flushHistory();
      if (session.activeReply !== view) return;
    }
    releaseReply(view);
    if (record.text || view.savedRevision !== undefined) replyActions.addReplyActions(view, record.text);
    messageView.addFiles(view);
    if (view.savedRevision !== undefined) replyActions.addChanges(view);
    if (!workspaceView.hidden) composer.library.refresh();
    if (
      record.action === 'summary' &&
      record.status === 'completed' &&
      !refreshHistory &&
      workspaceView.hidden &&
      !input.value &&
      !session.draftQuote
    ) {
      await replyActions.startBranch(view.row, true);
      return;
    }
    const completed = !refreshHistory && record.status === 'completed' && view.savedRevision !== undefined;
    if (completed) notifications.replyCompleted(conversation, view.savedRevision, viewport);
    viewport.signalNewContent(completed);
    void notifications.refreshReplyStatus();
    if (!$('#desk-tasks').hidden) notifications.refreshTasks();
    if (!workspaceView.hidden) void loadWorkspaceSummary();
    if (refreshHistory) await openConversation(conversation.id, { focus: false });
    else if (view.savedRevision !== undefined) void history.loadHistoryPage();
  }

  $('#stop').addEventListener('click', async () => {
    const view = session.activeReply;
    const turn = view?.turn;
    if (!turn || view.stopping) return;
    view.stopping = true;
    const button = $('#stop');
    button.disabled = true;
    try {
      const response = await fetch('/api/codex/stop', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(turn),
      });
      if (!response.ok) throw new Error('停止失败');
    } catch {
      if (session.activeReply !== view || view.turn !== turn) return;
      view.stopping = false;
      $('#hint').textContent = '暂时无法停止，请重试。';
      $('#hint').classList.add('error');
      button.disabled = false;
    }
  });

  return { send, detachReply, reconnectReply };
}
