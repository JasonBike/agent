import { session, navigationBlocked, pendingSteers } from './state.js';
import { updateMeter } from '../tools.js';
import { $, input } from './dom.js';

export function createControls({ notifications }) {
  function updateControls() {
    const generating = Boolean(session.activeReply);
    updateMeter(session.activeConversation, generating || navigationBlocked());
    const runningTurn = session.activeReply?.turn;
    const sendButton = $('#send');
    $('#stop').classList.toggle('hidden', !generating);
    const sendLabel = generating ? '发送补充内容' : '发送消息';
    sendButton.setAttribute('aria-label', sendLabel);
    sendButton.title = sendLabel;
    sendButton.disabled =
      session.activeReply?.record?.action === 'compact' ||
      (generating && !runningTurn) ||
      pendingSteers.has(session.activeConversationId) ||
      navigationBlocked();
    input.placeholder = generating
      ? '补充要求，发送到当前任务…'
      : session.activeConversation ? '继续追问，或拖入文件…' : '今天，想让比鲁帮你做点什么？';
    $('#attach-button').disabled = generating || session.uploadingCount > 0 || session.historyLoading;
    $('#skill-trigger').disabled = generating || navigationBlocked();
    $('#new-chat').disabled = navigationBlocked();
    $('#reset').disabled = $('#new-chat').disabled;
    for (const button of document.querySelectorAll(
      '#history .history-row button, #archive-list .history-row button'
    )) {
      button.disabled = navigationBlocked();
    }
    const selected = $('#history .history-row.selected');
    if (selected) notifications.updateHistoryStatus(selected);
    $('#stop').disabled = !runningTurn || Boolean(session.activeReply.stopping);
  }

  return { updateControls };
}
