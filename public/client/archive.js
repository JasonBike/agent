import { navigate, workspacePath } from './routes.js';
import { session } from './state.js';
import { workspaceView, archiveDirectory, $ } from './dom.js';
import { closeConversationMenu, showHistoryAction } from './menus.js';
import { withArchivedTranscript, renderMarkdown, attachmentControl } from './markdown.js';
import { closePreview } from '../preview.js';
import { locate } from '../tools.js';

export function createArchive({ history, composer }) {
  let archiveListRequest = null;
  let archivePreviewRequest = null;
  let archiveSearchTimer = null;
  let archiveNextOffset = null;

  async function loadArchivePage({ more = false } = {}) {
    if (
      !session.currentUser ||
      workspaceView.hidden ||
      !archiveDirectory.open ||
      (more && archiveNextOffset === null)
    )
      return;
    archiveListRequest?.abort();
    closeConversationMenu();
    const request = new AbortController();
    archiveListRequest = request;
    const button = $('#archive-more');
    const status = $('#archive-list-status');
    button.disabled = true;
    status.hidden = false;
    status.textContent = '正在加载归档会话…';
    const query = $('#archive-search').value.trim();
    const params = new URLSearchParams({
      archived: '1',
      q: query,
      offset: more ? String(archiveNextOffset) : '0',
    });
    try {
      const response = await fetch(`/api/conversations?${params}`, { cache: 'no-store', signal: request.signal });
      if (!response.ok) throw new Error('无法读取归档会话');
      const result = await response.json();
      if (request.signal.aborted) return;
      const list = $('#archive-list');
      const rows = result.conversations.map(history.historyRow);
      if (more) list.append(...rows);
      else list.replaceChildren(...rows);
      archiveNextOffset = result.nextOffset;
      button.hidden = archiveNextOffset === null;
      status.hidden = Boolean(list.firstElementChild);
      status.textContent = query ? '没有找到匹配的归档会话' : '还没有归档会话';
    } catch {
      if (!request.signal.aborted) status.textContent = '暂时无法加载归档会话';
    } finally {
      if (archiveListRequest === request) {
        archiveListRequest = null;
        button.disabled = false;
      }
    }
  }

  function showArchivedTranscript(conversation) {
    return withArchivedTranscript(() => {
      const dialog = $('#archive-preview');
      $('#archive-preview-title').textContent = conversation.title;
      const transcript = $('#archive-transcript');
      transcript.replaceChildren();
      for (const message of conversation.messages) {
        const article = document.createElement('article');
        const byline = document.createElement('h3');
        byline.textContent = message.role === 'user' ? '你' : '比鲁';
        const content = document.createElement('div');
        content.className = 'answer';
        if (message.role === 'user') content.textContent = message.text;
        else renderMarkdown(content, message.text);
        article.append(byline);
        if (message.quote) article.append(composer.sentQuote(message.quote));
        article.append(content);
        const attachments = message.attachments || [];
        if (attachments.length) {
          const files = document.createElement('div');
          files.className = 'archive-files';
          for (const attachment of attachments) {
            const file = attachmentControl(attachment);
            file.className = 'user-attachment';
            file.textContent = attachment.name;
            files.append(file);
          }
          article.append(files);
        }
        transcript.append(article);
      }

      closePreview();
      dialog.hidden = false;
      workspaceView.scrollTop = 0;
      $('#close-archive-preview').focus({ preventScroll: true });
      transcript.scrollTop = 0;
    });
  }
  async function openArchivedConversation(id, { position, query } = {}) {
    archivePreviewRequest?.abort();
    const request = new AbortController();
    archivePreviewRequest = request;
    try {
      const response = await fetch(`/api/conversations/${encodeURIComponent(id)}`, {
        cache: 'no-store',
        signal: request.signal,
      });
      if (!response.ok) throw new Error('暂时无法打开这条归档会话');
      const { conversation } = await response.json();
      if (request.signal.aborted) return;
      if (!conversation.archived) throw new Error('这条会话已恢复，可以从最近对话打开');
      navigate(workspacePath('usage', { archive: id }));
      showArchivedTranscript(conversation);
      locate($('#archive-transcript'), position, query)?.scrollIntoView({ block: 'center' });
    } catch (error) {
      if (!request.signal.aborted) showHistoryAction(error.message, true);
    } finally {
      if (archivePreviewRequest === request) archivePreviewRequest = null;
    }
  }

  archiveDirectory.addEventListener('toggle', () => {
    if (archiveDirectory.open) void loadArchivePage();
    else archiveListRequest?.abort();
  });
  $('#archive-search').addEventListener('input', () => {
    archiveListRequest?.abort();
    clearTimeout(archiveSearchTimer);
    archiveNextOffset = null;
    $('#archive-more').hidden = true;
    archiveSearchTimer = setTimeout(() => void loadArchivePage(), 200);
  });
  $('#archive-more').onclick = () => void loadArchivePage({ more: true });
  $('#close-archive-preview').onclick = () => {
    closePreview();
    $('#archive-preview').hidden = true;
    navigate(workspacePath('usage'));
    $('#archive-directory summary').focus();
  };

  function cancelArchive() {
    $('#archive-preview').hidden = true;
    archiveListRequest?.abort();
    archivePreviewRequest?.abort();
  }
  function clearArchive() {
    $('#archive-preview').hidden = true;
    archiveListRequest?.abort();
    archivePreviewRequest?.abort();
    clearTimeout(archiveSearchTimer);
    archiveDirectory.open = false;
    archiveNextOffset = null;
    $('#archive-list').replaceChildren();
    $('#archive-search').value = '';
    $('#archive-action-status').hidden = true;
  }
  return { openArchivedConversation, loadArchivePage, showArchivedTranscript, cancelArchive, clearArchive };
}
