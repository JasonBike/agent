import { navigationBlocked, session, pendingStarts } from './state.js';
import { workspaceView, messages, syncPage, $, archiveDirectory, compactLayout, input } from './dom.js';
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
  async function openConversation(id, { focus = true, position, query, latest = false, readRevision } = {}) {
    if (navigationBlocked() || !session.currentUser) return;
    if (session.activeReply && session.activeConversationId === id) {
      if (!workspaceView.hidden) showWorkspacePage(false);
      sidebar.closeMobileSidebar();
      const row = locate(messages, position, query);
      if (row) viewport.jumpToQuestion(row);
      else if (latest) viewport.jumpToAnswer();
      if (row && readRevision) notifications.readThrough(id, readRevision);
      return;
    }
    session.historyLoading = true;
    controls.updateControls();
    let result;
    try {
      // A rapid switch back can precede the initial POST reaching the server.
      await pendingStarts.get(id);
      const response = await fetch(`/api/conversations/${encodeURIComponent(id)}`, { cache: 'no-store' });
      if (response.status === 404 && !focus && id === session.activeConversationId) {
        session.activeConversation = null;
        session.activeConversationId = null;
        rememberSelection();
        transcript.renderTranscript(null);
        $('#chat-title').textContent = '新对话';
        history.renderHistory();
        return;
      }
      if (!response.ok) throw new Error('暂时无法打开这条对话，请重试。');
      result = await response.json();
    } catch (error) {
      showHistoryMessage(error.message);
      return;
    } finally {
      session.historyLoading = false;
      controls.updateControls();
    }
    if (result.conversation.archived) {
      if (id === session.activeConversationId) {
        session.activeConversation = null;
        session.activeConversationId = null;
        rememberSelection();
        transcript.renderTranscript(null);
        $('#chat-title').textContent = '新对话';
      }
      showWorkspacePage(true);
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
    if (!workspaceView.hidden) showWorkspacePage(false);
    history.renderHistory();
    const view = transcript.renderTranscript(session.activeConversation, preservePosition, result.running);
    desk.sync();
    sidebar.closeMobileSidebar();
    composer.restoreDraft();
    const row = locate(messages, position, query);
    if (row) viewport.jumpToQuestion(row);
    else if (jumpToReply) viewport.jumpToAnswer();
    else if (!preservePosition) viewport.restorePosition();
    $('#chat-title').textContent = session.activeConversation.title;
    if (focus && !compactLayout.matches) input.focus({ preventScroll: true });
    if (view) void replies.reconnectReply(view);
    if (row && readRevision) notifications.readThrough(id, readRevision);
    else if (!view && (position == null || position === result.conversation.messages.length - 1))
      notifications.readThrough(id, result.conversation.revision);
  }

  function reset({ focus = true } = {}) {
    if (session.uploadingCount || session.historyLoading) return;
    viewport.savePosition();
    if (session.activeConversation) composer.saveDraft();
    replies.detachReply();
    session.activeConversation = null;
    session.activeConversationId = null;
    if (!workspaceView.hidden) showWorkspacePage(false);
    closeModelPicker();

    viewport.resetScroll();
    rememberSelection();
    history.renderHistory();
    transcript.clearTranscript();
    setWelcome(true);
    $('#chat-title').textContent = '新对话';
    sidebar.closeMobileSidebar();
    $('#hint').textContent = '';
    composer.restoreDraft();
    desk.sync();
    if (focus) input.focus();
  }

  function showWorkspacePage(visible, { updateHistory = true, focus = false, files = false, tab = 'usage' } = {}) {
    if (!session.currentUser) return;
    desk.select(visible && !files ? tab : 'usage');
    tab = workspaceView.dataset.tab;
    const viewName = files ? 'files' : tab === 'usage' ? '' : tab;
    const path = visible ? '/workspace' + (viewName ? '?view=' + viewName : '') : '/';
    if (updateHistory && location.pathname + location.search !== path) window.history.pushState(null, '', path);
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
    if (visible) $('#archive-preview').hidden = true;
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
    document.title = visible ? heading + ' · 比鲁' : '比鲁';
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
      if (!session.activeConversation && session.activeConversationId && !session.historyLoading)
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
      const hasDraft = input.value || session.draftQuote || session.selectedAttachments.length;
      const id = !hasDraft && !session.activeConversationId && history.resumeId();
      setWelcome(false);
      if (id) return openConversation(id);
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
  window.addEventListener('popstate', () =>
    showWorkspacePage(location.pathname === '/workspace', {
      updateHistory: false, files: new URLSearchParams(location.search).get('view') === 'files',
      tab: new URLSearchParams(location.search).get('view'),
    })
  );

  return { showWorkspacePage, openConversation, reset };
}
