import { replyPreview } from './reply-preview.js';
import { session, pendingStarts, userStorageKey } from './state.js';
import { setChatTitle, $ } from './dom.js';
import { showHistoryMessage } from './save-queue.js';
import { notifyCat } from '../tools.js';
import { setBackgroundPose } from '../bilu.js';

export function createNotifications({ commands: { openConversation, updateNotes, updateTasks, renderHistory } }) {
  const unread = new Map();
  const live = new Map();
  const revisions = new Map();
  const newReplyLabel = '有新消息';
  const acknowledged = new Map();
  let pendingTitles = false;
  const desktopAlerts = new Set();
  let statusTimer, statusRequest, hiddenReply, lastFinished, initialized = false;
  const alerts = $('#task-alerts');
  const drainNotice = $('#drain-notice');
  const drainText = $('span', drainNotice);
  let drainError;

  function updateDrain(draining, deadline) {
    let text = '';
    if (draining) {
      text = '服务准备重启，暂停新任务';
      if (Number.isFinite(deadline) && deadline > Date.now()) {
        const time = new Date(deadline).toLocaleTimeString('zh-CN', { hour12: false });
        text += ' · 最晚等到 ' + time;
      }
    } else if (drainError) {
      const hint = $('#hint');
      if (hint.textContent === drainError) {
        hint.textContent = '';
        hint.classList.remove('error');
      }
      drainError = null;
    }
    drainNotice.hidden = !draining;
    if (drainText.textContent !== text) drainText.textContent = text;
  }

  function markDraining(deadline) {
    if (drainNotice.hidden) {
      // A rejected POST may arrive before the first draining status poll.
      updateDrain(true, deadline);
      cancelStatus();
    }
  }

  function showDrainError(error = '服务准备重启，暂不接收新任务，请稍后再试。') {
    drainError = error;
    showHistoryMessage(error);
  }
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
    alerts.lastChild.textContent = on ? '已开启桌面通知' : '开启桌面通知';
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

  function replyDetails(id, title, preview) {
    return { id, title: title?.replace(/\s+/g, ' ').trim() || '新对话', preview: preview || '点击查看完整回复' };
  }

  function showReplyToast(reply) {
    notifyCat('有新消息', () => openConversation(reply.id, { latest: true }), 'happy', { reply });
  }

  async function notifyReply(id, title, revision, preview) {
    if (revision && (acknowledged.get(id) || 0) >= revision) return;
    if (revision) revisions.set(id, revision);
    updateUnread(id, newReplyLabel);
    const owner = session.currentUser;
    if (preview === undefined && revision) {
      try {
        const query = new URLSearchParams({ id, revision });
        const response = await fetch('/api/tasks/preview?' + query, { cache: 'no-store', signal: AbortSignal.timeout(2500) });
        if (response.ok) preview = (await response.json()).preview;
      } catch { /* Still show the title if the preview request fails. */ }
      if (owner !== session.currentUser || revisions.get(id) !== revision || unread.get(id) !== newReplyLabel) return;
    }
    const reply = replyDetails(id, title, preview);
    if (!document.hidden) return showReplyToast(reply);

    hiddenReply = reply;
    if (!optedIn()) return;
    try {
      const notice = new Notification(reply.title, {
        body: reply.preview, tag: 'bilu-' + owner.id + '-' + id, requireInteraction: false,
      });
      const close = () => {
        if (desktopAlerts.delete(close)) notice.close();
        clearTimeout(timer);
      };
      const timer = setTimeout(close, 5000);
      desktopAlerts.add(close);
      notice.onclose = () => {
        clearTimeout(timer);
        desktopAlerts.delete(close);
      };
      notice.onshow = () => {
        if (hiddenReply === reply) hiddenReply = null;
      };
      notice.onclick = () => {
        close();
        if (session.currentUser !== owner) return;
        window.focus();
        openConversation(id, { latest: true });
      };
    } catch { /* Fall back to the in-page toast when the user returns. */ }
  }

  function replyCompleted(conversation, revision, viewport) {
    const { id, title } = conversation;
    const preview = replyPreview(conversation.messages.at(-1)?.text);
    if (document.hidden || $('#app').dataset.page !== 'chat' || !$('#chat-scroll').clientHeight) {
      void notifyReply(id, title, revision, preview);
      return;
    }
    // Showing a toast is independent of reading the answer. Never scroll a
    // reader away from an earlier message or focus the input on completion.
    const following = viewport.isFollowing();
    if (following) readThrough(id, revision);
    else {
      revisions.set(id, revision);
      updateUnread(id, newReplyLabel);
    }
    notifyCat('已回复', following ? null : () => viewport.jumpToAnswer(true), 'happy',
      { reply: replyDetails(id, title, preview) });
  }

  function scheduleReplyStatus() {
    clearTimeout(statusTimer);
    if (!session.currentUser) return;
    const busy = !drainNotice.hidden || pendingTitles || session.backgroundReplies.size ||
      session.activeReply || !$('#desk-tasks').hidden;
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
      updateDrain(data.draining, data.drainDeadline);
      pendingTitles = data.pendingTitles;
      let renamed = false;
      for (const { id, title } of data.titles || []) {
        // A first-turn summary may arrive while the provisional title is on screen.
        const heading = $('#cat-note-text strong');
        if (heading?.dataset.replyId === id && heading.textContent !== title) heading.textContent = title;
        if (hiddenReply?.id === id) hiddenReply.title = title;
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
          // The detailed response below has the saved revision for deduplication.
          if (!data.unread) void notifyReply(id, title);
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
      const watched = session.backgroundReplies;
      session.backgroundReplies = next;
      if (data.unread) {
        const pending = new Set();
        for (const item of data.unread) {
          const { id, revision } = item;
          if ((acknowledged.get(id) || 0) >= revision) continue;
          pending.add(id);
          if (id === activeId && session.activeReply) continue;
          if ((initialized || watched.has(id)) && (revisions.get(id) || 0) < revision) {
            finished = true;
            void notifyReply(id, item.title, revision);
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
    for (const close of desktopAlerts) close();
    if (hiddenReply) {
      const reply = hiddenReply;
      hiddenReply = null;
      if (unread.get(reply.id) === newReplyLabel) showReplyToast(reply);
    }
    if (active && !session.activeReply && scroll.scrollHeight - scroll.clientHeight - scroll.scrollTop < 2)
      readThrough(active.id, active.revision);
    void refreshReplyStatus();
  });

  function clearNotifications() {
    updateDrain(false);
    for (const close of desktopAlerts) close();
    notifyCat();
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
    get draining() { return !drainNotice.hidden; },
    markDraining, showDrainError,
    newReplyLabel, updateUnread, readThrough, updateAlerts, updateHistoryStatus, cancelStatus, scheduleReplyStatus,
    replyCompleted, unread, live, refreshReplyStatus, clearNotifications, refreshTasks: () => updateTasks(true),
  };
}
