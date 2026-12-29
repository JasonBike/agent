import { session, pendingStarts, userStorageKey } from './state.js';
import { showActionMenu, showHistoryAction } from './menus.js';
import { setChatTitle, copyText, $ } from './dom.js';
import { pendingHistory } from './save-queue.js';
import { chooseProject } from './projects.js';

export function createConversationActions({
  controls,
  commands: { reset, loadArchivePage, openSkillDraft },
  notifications,
  composer,
  history,
}) {
  let historyDialogAction = null;

  function openConversationMenu(conversation, trigger) {
    const locked = Boolean(conversation.locked);
    const running =
      session.activeReply?.conversation.id === conversation.id || session.backgroundReplies.has(conversation.id);
    const waitForReply = running && '请等当前回复保存后再操作';
    const groups = [
      [
        [
          conversation.pinned ? '取消置顶' : '置顶',
          conversation.pinned ? 'pin-off' : 'pin',
          () => manageHistory(conversation, { pinned: !conversation.pinned }),
        ],
        ['重命名', 'pencil', () => confirmHistoryAction(conversation, 'rename', trigger), locked],
        ['从对话创建技能', 'blocks', () => openSkillDraft(conversation.id), waitForReply],
        ['所属项目', 'folder-open', () => chooseProject('chat', conversation.id, trigger), waitForReply],
      ],
      [
        [
          conversation.shareToken ? '复制公开链接' : '公开分享',
          'share',
          () =>
            conversation.shareToken
              ? copyConversationLink(conversation, true)
              : confirmHistoryAction(conversation, 'share', trigger),
          !conversation.shareToken && waitForReply,
        ],
        ['复制会话链接', 'link', () => copyConversationLink(conversation)],
      ],
      [
        [
          locked ? '解锁' : '锁定',
          locked ? 'lock-keyhole-open' : 'lock-keyhole',
          () => manageHistory(conversation, { locked: !locked }),
        ],
      ],
      [
        [
          conversation.archived ? '恢复到最近' : '归档',
          conversation.archived ? 'archive-restore' : 'archive',
          () => manageHistory(conversation, { archived: !conversation.archived }),
          locked || waitForReply,
        ],
        [
          '删除',
          'trash-2',
          () => confirmHistoryAction(conversation, 'delete', trigger),
          locked || waitForReply,
          true,
        ],
      ],
    ];
    if (conversation.shareToken)
      groups[1].push(['撤销公开分享', 'link-2-off', () => manageHistory(conversation, { shared: false })]);
    showActionMenu(trigger, groups);
  }

  async function copyConversationLink(conversation, shared = false) {
    const url = new URL(shared ? `/share/${conversation.shareToken}` : '/', location.origin);
    if (!shared) url.searchParams.set('conversation', conversation.id);
    try {
      await copyText(url.href);
      showHistoryAction(shared ? '已复制公开链接' : '已复制会话链接');
    } catch {
      showHistoryAction('暂时无法写入剪贴板，请重试', true);
    }
  }

  const historyActionLabels = {
    rename: ['重命名会话', '保存'],
    delete: ['删除会话', '删除', '将从 Agent Web 删除这条会话和它的公开副本。'],
    share: [
      '公开分享会话',
      '生成公开链接',
      '任何拿到链接的人都能看这份文字副本。副本只包含当前标题和消息文字，可以在会话菜单撤销。',
    ],
  };

  function confirmHistoryAction(conversation, action, trigger) {
    const dialog = $('#conversation-dialog');
    const [title, submit, description] = historyActionLabels[action];
    historyDialogAction = { conversation, action, trigger };
    $('#conversation-dialog-title').textContent = title;
    $('#conversation-dialog-description').textContent = description || '';
    $('#conversation-dialog-description').hidden = !description;
    const rename = action === 'rename';
    const field = $('#conversation-title-input');
    $('#conversation-title-field').hidden = !rename;
    field.disabled = !rename;
    field.required = rename;
    field.value = rename ? conversation.title : '';
    const button = $('#conversation-action-submit');
    button.textContent = submit;
    button.classList.toggle('danger', action === 'delete');
    dialog.showModal();
    if (rename) {
      field.focus();
      field.select();
    } else $('#conversation-action-cancel').focus();
  }

  async function manageHistory(conversation, change) {
    if (session.historyActionPending) return;
    session.historyActionPending = true;
    controls.updateControls();
    try {
      await pendingStarts.get(conversation.id);
      const response = await fetch(`/api/conversations/${encodeURIComponent(conversation.id)}/settings`, {
        method: change.remove ? 'DELETE' : 'PATCH',
        ...(change.remove
          ? {}
          : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(change) }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || '会话操作失败');
      if (session.activeConversation?.id === conversation.id) {
        if (change.remove || change.archived === true) reset();
        else {
          // Settings may have been read before a newer reply revision or thread ID.
          const { title, customTitle, locked, pinned, shareToken } = result.conversation;
          Object.assign(session.activeConversation, { title, customTitle, locked, pinned, shareToken });
          setChatTitle(session.activeConversation.title);
        }
      }
      if (change.remove || change.archived) notifications.updateUnread(conversation.id);
      if (change.remove) {
        composer.forgetDraft(conversation.id);
        localStorage.removeItem(userStorageKey('position:' + conversation.id));
        pendingHistory.delete(conversation.id);
        $('#history-save-status').hidden = !pendingHistory.size;
      }
      if (change.shared === true) await copyConversationLink(result.conversation, true);
      else if (change.shared === false) showHistoryAction('已撤销公开分享');
      else if (change.remove) showHistoryAction('已删除会话');
      else if (change.archived !== undefined)
        showHistoryAction(change.archived ? '已归档，可在「我的空间 → 归档目录」查看' : '已恢复到最近的对话');
      else {
        $('#history-action-status').hidden = true;
        $('#archive-action-status').hidden = true;
      }
      await Promise.all([
        history.loadHistoryPage(),
        (conversation.archived || change.archived === true) && loadArchivePage(),
      ]);
    } catch (error) {
      showHistoryAction(error.message, true);
    } finally {
      session.historyActionPending = false;
      controls.updateControls();
    }
  }

  $('#conversation-action-form').addEventListener('submit', (event) => {
    event.preventDefault();
    if (!historyDialogAction) return;
    const { conversation, action } = historyDialogAction;
    const title = $('#conversation-title-input').value.trim();
    if (action === 'rename' && !title) {
      $('#conversation-title-input').focus();
      return;
    }
    $('#conversation-dialog').close();
    void manageHistory(
      conversation,
      action === 'rename' ? { title } : action === 'share' ? { shared: true } : { remove: true }
    );
  });
  $('#conversation-action-cancel').onclick = () => $('#conversation-dialog').close();
  $('#conversation-dialog').addEventListener('close', () => {
    historyDialogAction?.trigger.focus();
    historyDialogAction = null;
  });

  return { manageHistory, openConversationMenu };
}
