import { session, navigationBlocked } from './state.js';
import { $, workspaceView, input, makeIcon } from './dom.js';
import { closeConversationMenu, historyIconButton } from './menus.js';
import { pendingHistory } from './save-queue.js';

export function createHistory({
  commands: { openConversation, openArchivedConversation, manageHistory, openConversationMenu },
  notifications,
}) {
  let historyLoadFailed = false;
  let historyListRequest = null;
  let historyNextOffset = null;
  let historySearchTimer = null;

  async function loadHistoryPage({ more = false } = {}) {
    if (!session.currentUser || (more && historyNextOffset === null)) return;
    historyListRequest?.abort();
    const request = new AbortController();
    historyListRequest = request;
    historyLoadFailed = false;
    renderHistory();
    const query = new URLSearchParams({
      q: $('#history-search').value.trim(),
      offset: more ? String(historyNextOffset) : '0',
    });
    try {
      const response = await fetch(`/api/conversations?${query}`, { cache: 'no-store', signal: request.signal });
      if (!response.ok) throw new Error('无法读取历史对话');
      const result = await response.json();
      if (request.signal.aborted) return;
      const page = Array.isArray(result.conversations) ? result.conversations : [];
      session.conversations = more
        ? [...new Map([...session.conversations, ...page].map((item) => [item.id, item])).values()]
        : page;
      historyNextOffset = result.nextOffset ?? null;
    } catch {
      if (!request.signal.aborted) {
        historyLoadFailed = true;
        if (!more) {
          session.conversations = [];
          historyNextOffset = null;
        }
      }
    } finally {
      if (historyListRequest === request) {
        historyListRequest = null;
        renderHistory();
      }
    }
  }

  async function loadConversationHistory() {
    const selectedId = workspaceView.hidden ? session.activeConversationId : null;
    if (selectedId) {
      await Promise.all([loadHistoryPage(), openConversation(selectedId, { focus: false })]);
      return;
    }
    await loadHistoryPage();
    if (!workspaceView.hidden || !session.currentUser || session.activeReply) return;
    if (!session.activeConversationId && (input.value || session.draftQuote || session.selectedAttachments.length))
      return;
    const id = session.activeConversationId ?? session.conversations[0]?.id;
    if (id) await openConversation(id, { focus: false });
  }
  function renderHistory() {
    closeConversationMenu();
    const history = $('#history');
    history.replaceChildren();
    const query = $('#history-search').value.trim().toLocaleLowerCase();
    let previousGroup;
    for (const conversation of session.conversations) {
      const group = query ? '搜索结果' : conversation.pinned ? '置顶' : '最近对话';
      if (group !== previousGroup) {
        const heading = document.createElement('h2');
        heading.textContent = group;
        history.append(heading);
        previousGroup = group;
      }
      history.append(historyRow(conversation));
    }
    if (!session.conversations.length) {
      const empty = document.createElement('p');
      empty.className = 'history-empty';
      empty.textContent =
        historyListRequest || session.historyLoading
          ? '正在加载对话…'
          : historyLoadFailed
            ? '暂时无法加载对话'
            : query
              ? '没有找到匹配的对话'
              : '还没有对话';
      empty.prepend(makeIcon(query ? 'search' : 'cat'));
      history.append(empty);
    }
    if (historyNextOffset !== null) {
      const next = document.createElement('button');
      next.type = 'button';
      next.className = 'history-more';
      next.disabled = Boolean(historyListRequest);
      next.textContent = historyListRequest ? '加载中…' : '加载更多';
      next.addEventListener('click', () => void loadHistoryPage({ more: true }));
      history.append(next);
    }
  }

  function historyRow(conversation) {
    const row = document.createElement('div');
    const selected =
      workspaceView.hidden && !conversation.archived && conversation.id === session.activeConversationId;
    row.className = 'history-row';
    row.classList.toggle('selected', selected);
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'history-item';
    const title = document.createElement('span');
    title.textContent = conversation.title || '新对话';
    if (conversation.excerpt) {
      const snippet = document.createElement('small');
      snippet.textContent = conversation.excerpt.replace(/\s+/g, ' ');
      title.append(snippet);
    }
    const time = document.createElement('time');
    time.textContent = new Date(conversation.updatedAt || conversation.createdAt).toLocaleDateString('zh-CN', {
      month: 'numeric',
      day: 'numeric',
    });
    const badge = document.createElement('small');
    badge.className = 'reply-status';
    button.append(title, badge);
    if (conversation.locked) button.append(makeIcon('lock-keyhole'));
    button.append(time);
    button.title = `${title.textContent} · ${time.textContent}`;
    if (selected) button.setAttribute('aria-current', 'true');
    button.onclick = () =>
      conversation.archived
        ? openArchivedConversation(conversation.id, { query: $('#archive-search').value.trim() })
        : openConversation(conversation.id, { query: $('#history-search').value.trim() });
    const pin = historyIconButton(
      conversation.pinned ? '取消置顶' : '置顶',
      conversation.pinned ? 'pin-off' : 'pin'
    );
    pin.classList.toggle('pinned', Boolean(conversation.pinned));
    pin.setAttribute('aria-pressed', String(Boolean(conversation.pinned)));
    pin.onclick = () => void manageHistory(conversation, { pinned: !conversation.pinned });
    const more = historyIconButton(`${title.textContent}的更多操作`, 'ellipsis');
    more.dataset.conversationMenu = '';
    more.setAttribute('aria-expanded', 'false');
    more.setAttribute('aria-controls', 'conversation-menu');
    more.onclick = () => openConversationMenu(conversation, more);
    row.dataset.id = conversation.id;
    for (const control of [button, pin, more]) control.disabled = navigationBlocked();
    row.append(button, pin, more);
    notifications.updateHistoryStatus(row);
    return row;
  }

  $('#history-search').addEventListener('input', () => {
    historyListRequest?.abort();
    historyNextOffset = null;
    clearTimeout(historySearchTimer);
    historySearchTimer = setTimeout(() => void loadHistoryPage(), 200);
  });

  function clearHistory() {
    historyListRequest?.abort();
    clearTimeout(historySearchTimer);
    historyNextOffset = null;

    $('#history').replaceChildren();
    $('#history-search').value = '';

    pendingHistory.clear();
  }
  return { loadHistoryPage, historyRow, renderHistory, loadConversationHistory, clearHistory };
}
