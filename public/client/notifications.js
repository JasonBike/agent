import { session, pendingStarts } from './state.js';
import { $ } from './dom.js';
import { notifyCat } from '../tools.js';

export function createNotifications({ commands: { openConversation, updateNotes } }) {
  let statusTimer;

  let statusRequest;

  const unread = new Map();

  const newReplyLabel = '有新消息';

  function updateHistoryStatus(row) {
    const id = row.dataset.id;
    const status =
      session.activeReply?.conversation.id === id
        ? session.activeReply.approvals.size
          ? '待确认'
          : '生成中'
        : session.backgroundReplies.get(id) || unread.get(id);
    const badge = $('.reply-status', row);
    badge.hidden = !status;
    badge.textContent = status || '';
    badge.classList.toggle('waiting', status === '待确认');
    badge.classList.toggle('has-reply', status === newReplyLabel);
  }

  function updateUnread(id, label) {
    if (label) unread.set(id, label);
    else if (!unread.delete(id)) return;
    const opener = $('#open-sidebar');
    const count = [...unread.values()].filter((value) => value === newReplyLabel).length;
    opener.classList.toggle('has-reply', count > 0);
    opener.setAttribute('aria-label', count ? `打开侧栏，${count} 个对话有新消息` : '打开侧栏');
    for (const row of document.querySelectorAll('#history .history-row')) {
      if (row.dataset.id === id) updateHistoryStatus(row);
    }
  }

  let hiddenReply;
  document.addEventListener('visibilitychange', () => {
    if (document.hidden || !hiddenReply) return;
    const { id, title } = hiddenReply;
    hiddenReply = null;
    if (unread.get(id) === newReplyLabel) notifyReply(id, title);
  });

  function notifyReply(id, title) {
    updateUnread(id, newReplyLabel);
    if (document.hidden) {
      hiddenReply = { id, title };
      return;
    }
    notifyCat(`「${(title || '对话').slice(0, 16)}」有新消息，点击查看`, () =>
      openConversation(id, { latest: true })
    );
  }

  function scheduleReplyStatus() {
    clearTimeout(statusTimer);
    if (session.backgroundReplies.size) statusTimer = setTimeout(refreshReplyStatus, 2500);
  }

  async function refreshReplyStatus() {
    if (!session.currentUser) return;
    statusRequest?.abort();
    const request = new AbortController();
    statusRequest = request;
    try {
      const query = new URLSearchParams();
      for (const id of session.backgroundReplies.keys()) query.append('watch', id);
      const response = await fetch('/api/codex/runs?' + query, { signal: request.signal });
      if (!response.ok) return;
      const data = await response.json();
      const runs = data.runs || data;
      if (request.signal.aborted) return;
      const next = new Map(runs.map((run) => [run.id, run.waiting ? '待确认' : '生成中']));
      for (const id of pendingStarts.keys()) next.set(id, '生成中');
      if (session.activeReply) next.delete(session.activeReply.conversation.id);
      for (const { id, status, title } of data.ended || []) {
        if (next.has(id) || !session.backgroundReplies.has(id) || id === session.activeConversationId) continue;
        if (status === 'completed') {
          notifyReply(id, title);
          continue;
        }
        const label = { interrupted: '已停止', error: '失败' }[status];
        if (!label) continue;
        updateUnread(id, label);
        notifyCat(
          '「' + (title || '对话').slice(0, 16) + '」' + label + '，点此查看',
          () => openConversation(id),
          'waiting'
        );
      }
      for (const [id, status] of next) {
        if (status === '待确认' && session.backgroundReplies.get(id) !== status)
          notifyCat('后台对话需要你确认', () => openConversation(id), 'waiting');
      }
      session.backgroundReplies = next;
      updateNotes();
      for (const row of document.querySelectorAll('#history .history-row')) updateHistoryStatus(row);
    } catch (error) {
      if (!request.signal.aborted) console.warn('无法获取后台回复状态', error);
    } finally {
      if (!request.signal.aborted) scheduleReplyStatus();
    }
  }

  function clearNotifications() {
    unread.clear();
    hiddenReply = null;
    $('#open-sidebar').classList.remove('has-reply');
    $('#open-sidebar').setAttribute('aria-label', '打开侧栏');
    clearTimeout(statusTimer);
    statusRequest?.abort();
  }
  function cancelStatus() {
    statusRequest?.abort();
  }
  return {
    newReplyLabel,
    updateUnread,
    updateHistoryStatus,
    cancelStatus,
    scheduleReplyStatus,
    notifyReply,
    unread,
    refreshReplyStatus,
    clearNotifications,
  };
}
