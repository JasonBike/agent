import { navigate, chatPath, workspacePath } from './routes.js';
import { navigationBlocked, session, pendingStarts } from './state.js';
import { setChatTitle, workspaceView, messages, syncPage, $, archiveDirectory, compactLayout, input } from './dom.js';
import { locate, notifyCat } from '../tools.js';
import { rememberSelection, showHistoryMessage } from './save-queue.js';
import { closeModelPicker, syncWorkspacePreferences } from './models.js';
import { setWelcome } from '../bilu.js';
import { closePreview } from '../preview.js';
import { loadWorkspaceSummary, cancelWorkspace } from './workspace.js';

export function createNavigation({
  desk,
  composer,
  sidebar,
  viewport,
  controls,
  transcript,
  history,
  archive,
  notifications,
  replies,
}) {
  let loading;
  function cancelLoading() {
    if (!loading) return;
    loading.abort();
    loading = null;
    session.historyLoading = false;
    controls.updateControls();
  }

  async function openConversation(id, { focus = true, position, query, latest = false, readRevision, replace = !focus } = {}) {
    if (navigationBlocked() || !session.currentUser) return;
    function enterChat() {
      if (!workspaceView.hidden) showWorkspacePage(false, { updateHistory: false });
      navigate(chatPath(id, position), replace);
    }
    if (session.activeReply && session.activeConversationId === id) {
      enterChat();
      sidebar.closeMobileSidebar();
      const row = locate(messages, position, query);
      if (row) viewport.jumpToQuestion(row);
      else if (latest) viewport.jumpToAnswer();
      if (row && readRevision) notifications.readThrough(id, readRevision);
      return;
    }
    const request = new AbortController();
    loading = request;
    session.historyLoading = true;
    controls.updateControls();
    let result;
    try {
      // A rapid switch back can precede the initial POST reaching the server.
      await pendingStarts.get(id);
      if (request.signal.aborted) return;
      const response = await fetch(`/api/conversations/${encodeURIComponent(id)}`, { cache: 'no-store', signal: request.signal });
      if (request.signal.aborted) return;
      if (response.status === 404 && !focus && id === session.activeConversationId) {
        session.activeConversation = null;
        session.activeConversationId = null;
        rememberSelection();
        navigate(chatPath(null), true);
        showHistoryMessage('会话不存在或无权访问。');
        transcript.renderTranscript(null);
        setChatTitle();
        history.renderHistory();
        return;
      }
      if (!response.ok) throw new Error('暂时无法打开这条对话，请重试。');
      result = await response.json();
      if (request.signal.aborted) return;
    } catch (error) {
      if (request.signal.aborted) return;
      if (replace && !session.activeConversation && id === session.activeConversationId) session.activeConversationId = null;
      if (replace) navigate(chatPath(session.activeConversationId), true);
      showHistoryMessage(error.message);
      return;
    } finally {
      if (loading === request) {
        loading = null;
        session.historyLoading = false;
        controls.updateControls();
      }
    }
    if (result.conversation.archived) {
      if (id === session.activeConversationId) {
        session.activeConversation = null;
        session.activeConversationId = null;
        rememberSelection();
        transcript.renderTranscript(null);
        setChatTitle();
      }
      showWorkspacePage(true, { updateHistory: false });
      navigate(workspacePath('usage', { archive: id }), replace);
      archiveDirectory.open = true;
      archive.showArchivedTranscript(result.conversation);
      return;
    }
    const preservePosition = !focus && session.activeConversation?.id === id;
    if (session.activeConversation || id !== session.activeConversationId) composer.saveDraft();
    viewport.savePosition();
    const jumpToReply =
      latest || (!query && position == null && notifications.unread.get(id) === notifications.newReplyLabel);
    replies.detachReply();
    $('#hint').textContent = '';
    session.activeConversation = result.conversation;
    session.activeConversationId = session.activeConversation.id;
    session.backgroundReplies.delete(id);
    rememberSelection();
    enterChat();
    history.renderHistory();
    const view = transcript.renderTranscript(session.activeConversation, preservePosition, result.running);
    desk.sync();
    sidebar.closeMobileSidebar();
    composer.restoreDraft();
    const row = locate(messages, position, query);
    if (row) viewport.jumpToQuestion(row);
    else if (jumpToReply) viewport.jumpToAnswer();
    else if (!preservePosition) viewport.restorePosition();
    setChatTitle(session.activeConversation.title);
    if (focus && !compactLayout.matches) input.focus({ preventScroll: true });
    if (view) void replies.reconnectReply(view);
    if (row && readRevision) notifications.readThrough(id, readRevision);
    else if (!view && (position == null || position === result.conversation.messages.length - 1))
      notifications.readThrough(id, result.conversation.revision);
  }

  function reset({ focus = true, emptyChat = false } = {}) {
    if (session.uploadingCount || session.historyLoading) return;
    viewport.savePosition();
    if (session.activeConversation) composer.saveDraft();
    replies.detachReply();
    session.activeConversation = null;
    session.activeConversationId = null;
    if (!workspaceView.hidden) showWorkspacePage(false, { updateHistory: false });
    navigate(chatPath(null, null, emptyChat));
    closeModelPicker();

    viewport.resetScroll();
    rememberSelection();
    history.renderHistory();
    transcript.clearTranscript();
    setWelcome(!emptyChat);
    setChatTitle();
    sidebar.closeMobileSidebar();
    $('#hint').textContent = '';
    composer.restoreDraft();
    desk.sync();
    if (focus) input.focus();
  }

  function showWorkspacePage(visible, { updateHistory = true, focus = false, files = false, tab = 'usage' } = {}) {
    if (!session.currentUser) return;
    if (visible) cancelLoading();
    desk.select(visible && !files ? tab : 'usage');
    tab = workspaceView.dataset.tab;
    if (updateHistory) navigate(visible ? workspacePath(files ? 'files' : tab)
      : chatPath(session.activeConversationId, null, $('#welcome').classList.contains('hidden')));
    if (visible) {
      viewport.savePosition();
      composer.inputHistory.cancel();
    }
    if (visible || !workspaceView.hidden) closePreview();
    const wasFiles = workspaceView.classList.contains('files-only');
    workspaceView.classList.toggle('files-only', visible && files);
    workspaceView.hidden = !visible;
    const heading = files ? '我的文件' : '我的空间';
    $('#space-heading').textContent = heading;
    if (visible) archive.cancelArchive();
    if (wasFiles && !files) $('#library').open = false;
    workspaceView.scrollTop = 0;
    $('#chat-view').hidden = visible;
    viewport.questions.close();
    $('#chat-title').hidden = visible;
    const nav = $('#nav-home');
    if (visible) nav.setAttribute('aria-current', 'page');
    else nav.removeAttribute('aria-current');
    sidebar.closeMobileSidebar();
    closeModelPicker();
    syncPage();
    history.renderHistory();
    if (visible) {
      if (files) {
        cancelWorkspace();
        archive.cancelArchive();
        if ($('#library').open) composer.library.refresh();
        else $('#library').open = true;
      } else if (tab !== 'usage') {
        cancelWorkspace();
        archive.cancelArchive();
        desk.show(tab);
      } else {
        syncWorkspacePreferences();
        composer.library.refresh();
        void loadWorkspaceSummary();
        if (archiveDirectory.open) void archive.loadArchivePage();
      }
      if (focus) $('#workspace-title').focus();
    } else {
      cancelWorkspace();
      archive.cancelArchive();
      if (focus) input.focus();
      if (updateHistory && !session.activeConversation && session.activeConversationId && !session.historyLoading)
        void openConversation(session.activeConversationId, { focus });
      else if (
        session.activeConversation &&
        notifications.unread.get(session.activeConversationId) === notifications.newReplyLabel
      ) {
        notifyCat();
        viewport.jumpToAnswer();
      }
    }
  }

  function showFiles() {
    if (!session.uploadingCount && !session.historyLoading)
      showWorkspacePage(true, { files: true, focus: true });
  }

  function goHome() {
    if (!navigationBlocked()) reset({ focus: false });
  }

  function showChat() {
    if (navigationBlocked()) return;
    sidebar.closeMobileSidebar();
    if (!workspaceView.hidden) showWorkspacePage(false);
    closePreview();
    if (!$('#welcome').classList.contains('hidden')) {
      // Home drafts belong to a new conversation, never to an older thread.
      const hasDraft = input.value || session.draftQuote || session.selectedAttachments.length || composer.skillPicker.selected;
      const id = !hasDraft && !session.activeConversationId && history.resumeId();
      setWelcome(false);
      if (id) return openConversation(id);
      if (!session.activeConversationId) navigate(chatPath(null, null, true));
    }
    if (!compactLayout.matches) input.focus({ preventScroll: true });
  }

  $('#sea-talk').onclick = showChat;
  $('#sea-files').onclick = showFiles;
  $('#sea-brand').onclick = $('#sea-home').onclick = goHome;
  $('#sea-profile').onclick = () => showWorkspacePage(true, { focus: true });
  $('#new-chat').addEventListener('click', reset);
  $('#reset').addEventListener('click', reset);
  $('#nav-home').addEventListener('click', () => showWorkspacePage(true, { focus: true }));
  $('#close-workspace').addEventListener('click', () => showWorkspacePage(false, { focus: true }));
  function restoreLocation(initial = false) {
    if (!session.currentUser) return;
    cancelLoading();
    const params = new URLSearchParams(location.search);
    const tab = params.get('view');
    if (location.pathname === '/workspace') {
      showWorkspacePage(true, { updateHistory: false, files: tab === 'files', tab });
      if (!tab && params.get('archive')) {
        archiveDirectory.open = true;
        void archive.openArchivedConversation(params.get('archive'));
      }
      return;
    }
    const id = params.get('conversation') || (initial && session.activeConversationId);
    if (!initial && navigationBlocked()) {
      navigate(chatPath(session.activeConversationId), true);
      return;
    }
    showWorkspacePage(false, { updateHistory: false });
    if (id) {
      const value = params.get('position');
      const position = /^\d+$/.test(value) && Number.isSafeInteger(Number(value)) ? Number(value) : undefined;
      void openConversation(id, { focus: false, position });
    } else if (initial) {
      setWelcome(tab !== 'chat');
      navigate(chatPath(null, null, tab === 'chat'), true);
    } else reset({ focus: false, emptyChat: tab === 'chat' });
  }
  window.addEventListener('popstate', () => restoreLocation());

  return { showWorkspacePage, openConversation, reset, restoreLocation };
}
