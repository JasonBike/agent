import { session, pendingStarts, userStorageKey } from './state.js';
import { setChatTitle, $ } from './dom.js';
import { notifyCat } from '../tools.js';
import { setBackgroundPose } from '../bilu.js';

export function createNotifications({ commands: { openConversation, updateNotes, updateTasks, renderHistory } }) {
  const unread = new Map();
  const live = new Map();
  const revisions = new Map();
  const newReplyLabel = '有新消息';
  const acknowledged = new Map();
  let pendingTitles = false;
  let statusTimer, statusRequest, hiddenReply, lastFinished, initialized = false;
  const alerts = $('#task-alerts');
  const taskNotice = (...args) => {
    if ($('#desk-tasks').hidden) notifyCat(...args);
  };
  const canNotify = () => typeof Notification !== 'undefined' && window.isSecureContext;
  function optedIn() {
    return canNotify() && Notification.permission === 'granted' && localStorage.getItem(userStorageKey('notify')) === '1';
  }
  function updateAlerts() {
    alerts.hidden = !canNotify();
    const on = optedIn();
    alerts.setAttribute('aria-pressed', String(on));
    alerts.lastChild.textContent = on ? '已开启完成通知' : '开启完成通知';
  }
  alerts.onclick = async () => {
    const owner = session.currentUser;
    const enable = !optedIn();
    if (enable && await Notification.requestPermission().catch(() => 'denied') !== 'granted') {
      $('#task-status').textContent = '浏览器未允许通知，仍会在页面内提醒。';
      return;
    }
    if (owner !== session.currentUser) return;
    localStorage.setItem(userStorageKey('notify'), enable ? '1' : '0');
    updateAlerts();
  };

  function updateHistoryStatus(row) {
    const id = row.dataset.id;
    const status = session.activeReply?.conversation.id === id
      ? session.activeReply.approvals.size ? '待确认' : '生成中'
      : session.backgroundReplies.get(id) || unread.get(id);
    const badge = $('.reply-status', row);
    badge.hidden = !status;
    badge.textContent = status || '';
    badge.classList.toggle('waiting', status === '待确认');
    badge.classList.toggle('has-reply', status === newReplyLabel);
  }

  function repaint() {
    const unreadCount = [...unread.values()].filter(v => v === newReplyLabel).length;
    const opener = $('#open-sidebar');
    opener.classList.toggle('has-reply', unreadCount > 0);
    opener.ariaLabel = unreadCount ? `打开侧栏，${unreadCount} 个对话有新消息` : '打开侧栏';
    const waiting = [...live.values()].filter(row => row.waiting).length;
    const badge = $('#task-badge');
    badge.hidden = !unreadCount && !live.size;
    badge.textContent = waiting ? '!' : unreadCount ? String(unreadCount) : '';
    badge.classList.toggle('working', !waiting && !unreadCount && !!live.size);
    $('#sea-tasks').ariaLabel = '任务中心，' + waiting + ' 项待确认，' + unreadCount + ' 个对话未读';
    for (const row of document.querySelectorAll('#history .history-row')) updateHistoryStatus(row);
    updateNotes();
  }

  function updateUnread(id, label) {
    if (label) unread.set(id, label);
    else if (!unread.delete(id)) return;
    repaint();
  }

  // Only clear revisions the browser has actually loaded. A delayed write
  // from another device must not acknowledge a newer turn.
  function readThrough(id, revision) {
    if (!id || !revision || id !== session.activeConversationId || document.hidden || $('#app').dataset.page !== 'chat' || !$('#chat-scroll').clientHeight) return;
    if ((revisions.get(id) || 0) <= revision) updateUnread(id);
    if ((acknowledged.get(id) || 0) >= revision) return;
    acknowledged.set(id, revision);
    const owner = session.currentUser;
    fetch('/api/tasks/read', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id, revision }), keepalive: true,
    }).then(response => {
      if (!response.ok) throw new Error('已读位置未保存');
    }).catch(() => {
      if (session.currentUser === owner && acknowledged.get(id) === revision) acknowledged.delete(id);
    });
  }

  function notifyReply(id, title) {
    const fresh = unread.get(id) !== newReplyLabel;
    updateUnread(id, newReplyLabel);
    if (document.hidden) {
      hiddenReply = { id, title };
      if (fresh && optedIn()) {
        try {
          const owner = session.currentUser;
          const notice = new Notification('比鲁已完成任务', { body: '回到比鲁查看新回复', tag: 'bilu-' + id });
          notice.onclick = () => {
            if (session.currentUser !== owner) return;
            window.focus();
            openConversation(id, { latest: true });
          };
        } catch { /* The in-page indicator works on browsers without desktop alerts. */ }
      }
      return;
    }
    taskNotice(`「${(title || '对话').slice(0, 16)}」有新消息，点击查看`, () =>
      openConversation(id, { latest: true })
    );
  }

  function scheduleReplyStatus() {
    clearTimeout(statusTimer);
    if (!session.currentUser) return;
    const busy = pendingTitles || session.backgroundReplies.size || session.activeReply || !$('#desk-tasks').hidden;
    statusTimer = setTimeout(refreshReplyStatus, busy ? 2500 : 15000);
  }

  async function refreshReplyStatus() {
    if (!session.currentUser) return;
    statusRequest?.abort();
    const request = statusRequest = new AbortController();
    try {
      const query = new URLSearchParams({ details: '1' });
      for (const id of session.backgroundReplies.keys()) query.append('watch', id);
      const response = await fetch('/api/codex/runs?' + query, { signal: request.signal, cache: 'no-store' });
      if (!response.ok) return;
      const data = await response.json();
      if (request.signal.aborted) return;
      pendingTitles = data.pendingTitles;
      let renamed = false;
      for (const { id, title } of data.titles || []) {
        const active = session.activeConversation;
        if (active?.id === id && !active.customTitle && active.title !== title) {
          active.title = title;
          setChatTitle(title);
        }
        const entry = session.conversations.find(item => item.id === id);
        if (entry && !entry.customTitle && entry.title !== title) {
          entry.title = title;
          renamed = true;
        }
      }
      if (renamed) renderHistory();
      const runs = data.runs || data;
      const next = new Map();
      live.clear();
      for (const run of runs) {
        live.set(run.id, run);
        next.set(run.id, run.waiting ? '待确认' : '生成中');
      }
      for (const id of pendingStarts.keys()) next.set(id, '生成中');
      if (session.activeReply) next.delete(session.activeReply.conversation.id);
      let finished = initialized && Boolean(data.latest && lastFinished !== data.latest);
      lastFinished = data.latest;
      const activeId = session.activeConversationId;
      for (const { id, status, title } of data.ended || []) {
        if (next.has(id) || !session.backgroundReplies.has(id) || id === activeId) continue;
        finished = true;
        if (status === 'completed') {
          if (!data.unread || data.unread.some(item => item.id === id)) notifyReply(id, title);
          continue;
        }
        const label = { interrupted: '已停止', error: '失败' }[status];
        if (!label) continue;
        unread.set(id, label);
        taskNotice('「' + (title || '对话').slice(0, 16) + '」' + label + '，点此查看',
          () => openConversation(id), 'waiting');
      }
      for (const [id, status] of next) {
        if (status === '待确认' && session.backgroundReplies.get(id) !== status)
          taskNotice('后台对话需要你确认', () => openConversation(id), 'waiting');
      }
      session.backgroundReplies = next;
      if (data.unread) {
        const pending = new Set();
        for (const item of data.unread) {
          const { id, revision } = item;
          if ((acknowledged.get(id) || 0) >= revision) continue;
          pending.add(id);
          if (id === activeId && session.activeReply) continue;
          if (initialized && (revisions.get(id) || 0) < revision && unread.get(id) !== newReplyLabel) {
            finished = true;
            notifyReply(id, item.title);
          }
          revisions.set(id, revision);
          unread.set(id, newReplyLabel);
        }
        for (const id of revisions.keys()) {
          if (pending.has(id)) continue;
          revisions.delete(id);
          if (unread.get(id) === newReplyLabel) unread.delete(id);
        }
      }
      initialized = true;
      repaint();
      updateTasks(finished || renamed);
      const background = [...live.values()].filter(row => row.id !== activeId);
      const pose = background.some(row => row.waiting) ? 'waiting'
        : background.some(row => row.writing) ? 'typing'
        : background.some(row => row.steps?.at(-1)?.title?.startsWith('搜索')) ? 'searching'
        : background.length ? 'thinking' : finished ? 'happy' : 'idle';
      setBackgroundPose(pose);
    } catch (error) {
      if (!request.signal.aborted) console.warn('无法获取后台回复状态', error);
    } finally {
      if (!request.signal.aborted) scheduleReplyStatus();
    }
  }

  document.addEventListener('visibilitychange', () => {
    if (document.hidden || !session.currentUser) return;
    const scroll = $('#chat-scroll');
    const active = session.activeConversation;
    if (active && !session.activeReply && scroll.scrollHeight - scroll.clientHeight - scroll.scrollTop < 2)
      readThrough(active.id, active.revision);
    if (hiddenReply) {
      const { id, title } = hiddenReply;
      hiddenReply = null;
      if (unread.get(id) === newReplyLabel) notifyReply(id, title);
    }
    void refreshReplyStatus();
  });

  function clearNotifications() {
    unread.clear();
    live.clear();
    revisions.clear();
    acknowledged.clear();
    lastFinished = null;
    pendingTitles = false;
    initialized = false;
    hiddenReply = null;
    clearTimeout(statusTimer);
    statusRequest?.abort();
    setBackgroundPose('idle');
    repaint();
  }
  function cancelStatus() {
    statusRequest?.abort();
    scheduleReplyStatus();
  }
  return {
    newReplyLabel, updateUnread, readThrough, updateAlerts, updateHistoryStatus, cancelStatus, scheduleReplyStatus,
    notifyReply, unread, live, refreshReplyStatus, clearNotifications, refreshTasks: () => updateTasks(true),
  };
}
