import { session, userStorageKey } from './state.js';
import { $ } from './dom.js';
import { showHistoryAction } from './menus.js';

const pendingHistory = new Map();
let historySave = Promise.resolve(true);

function queueConversationSave({ conversation, record: reply }) {
  const steps = reply.steps.slice(0, 50).map((step) => ({ ...step, detail: step.detail.slice(0, 4000) }));
  pendingHistory.set(conversation.id, {
    revision: conversation.revision,
    activity: reply.activity,
    meta: reply.meta,
    steps,
  });
}

function flushHistory() {
  if (!pendingHistory.size) return historySave;
  const changes = [...pendingHistory];
  pendingHistory.clear();
  historySave = historySave.then(async () => {
    let conflict = false;
    for (const [id, details] of changes) {
      try {
        const response = await fetch(`/api/conversations/${encodeURIComponent(id)}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(details),
        });
        if (response.status === 409) {
          conflict = true;
          continue;
        }
        if (!response.ok) throw new Error('无法同步回复详情');
        const { revision } = await response.json();
        if (session.activeConversation?.id === id && session.activeConversation.revision === details.revision)
          session.activeConversation.revision = revision;
      } catch {
        pendingHistory.set(id, details);
      }
    }
    $('#history-save-status').hidden = !pendingHistory.size;
    if (conflict) showHistoryAction('对话已更新，重新打开可查看最新内容。');
    return !pendingHistory.size;
  });
  return historySave;
}
$('#history-save-status').addEventListener('click', () => void flushHistory());
function rememberSelection() {
  localStorage.setItem(userStorageKey('activeConversationId'), session.activeConversationId || '');
  const url = new URL(location.href);
  if (url.searchParams.has('conversation')) {
    if (session.activeConversationId) url.searchParams.set('conversation', session.activeConversationId);
    else url.searchParams.delete('conversation');
    window.history.replaceState(null, '', url);
  }
}
function showHistoryMessage(message) {
  $('#hint').textContent = message;
  $('#hint').classList.add('error');
}

export { pendingHistory, flushHistory, rememberSelection, showHistoryMessage, queueConversationSave };
