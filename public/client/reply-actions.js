import { messageLinkButton } from './message-view.js';
import { makeIcon, $, copyText, input, messagePosition, workspaceView, actionButton, formatCount } from './dom.js';
import { session, navigationBlocked, drafts } from './state.js';
import { showHistoryAction, showActionMenu } from './menus.js';
import { shareReply } from './share-reply.js';
import { flushHistory } from './save-queue.js';
import { followFiles } from '../review.js';

export function createReplyActions({
  composer,
  commands: { openConversation, send },
  history,
  progress,
  controls,
}) {
  function replyButton(label, icon, handler) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'reply-button';
    button.setAttribute('aria-label', label);
    button.append(makeIcon(icon));
    button.onclick = handler;
    return button;
  }

  function addReplyActions(view, text) {
    const { row, record } = view;
    const footer = view.meta.parentElement;
    if ($('.reply-button', footer)) return;
    const hasText = Boolean(text?.trim());
    const summary = record.action === 'summary' && record.status === 'completed';
    const position = view.position ?? session.activeConversation.messages.indexOf(record);
    if (hasText) {
      const copy = replyButton('复制', 'copy', async () => {
        try {
          await copyText(text);
          copy.replaceChildren(makeIcon('check'));
          copy.setAttribute('aria-label', '已复制');
        } catch {
          showHistoryAction('复制失败，请手动选择文字。', true);
        }
        clearTimeout(copy.copyTimer);
        copy.copyTimer = setTimeout(() => {
          copy.replaceChildren(makeIcon('copy'));
          copy.setAttribute('aria-label', '复制');
        }, 1500);
      });
      footer.append(copy);
      if (!record.status || record.status === 'completed') {
        footer.append(replyButton('分享', 'share', () => shareReply(session.activeConversationId, position)));
      }
    }
    footer.append(messageLinkButton(row));
    const more = replyButton('更多', 'ellipsis', () => {
      const actions = [];
      if (hasText)
        actions.push([
          '引用追问',
          'text-quote',
          () => {
            if (text.length > input.maxLength) return showHistoryAction('回复过长，请选中要引用的部分。');
            composer.setDraftQuote({ source: 'assistant', text });
            composer.saveDraft();
            input.focus();
          },
        ]);
      if (session.activeConversation.messages[position - 1]?.role === 'user') {
        actions.push(['重新生成', 'rotate-ccw', () => rewriteQuestion(row, true)]);
      }
      actions.push([summary ? '接续总结' : '创建分支', 'git-branch', () => startBranch(row, summary)]);
      if (!record.inherited && (record.usage || record.durationMs != null || record.toolCount != null)) {
        actions.push(['执行报告', 'chart-no-axes-column', () => openReport(record, row)]);
      }
      showActionMenu(more, [actions]);
    });
    more.dataset.conversationMenu = '';
    more.setAttribute('aria-expanded', 'false');
    more.setAttribute('aria-controls', 'conversation-menu');
    footer.append(more);
  }

  async function startBranch(row, summary = false) {
    if (navigationBlocked() || !row.isConnected || !session.activeConversation) return;
    const position = messagePosition(row);
    const source = session.activeConversation;
    if (position < 0 || !source.messages[position]) return;
    if (!summary && !confirm('在新对话中接着聊？首次发送会带上截至这里的文字，附件内容需重新添加。')) return;
    if (!(await flushHistory()) || source !== session.activeConversation) return;
    try {
      const response = await fetch('/api/branch', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: source.id, position, summary }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error);
      if (source === session.activeConversation && workspaceView.hidden) await openConversation(data.id);
      if (session.currentUser) void history.loadHistoryPage();
    } catch (error) {
      showHistoryAction(error.message, true);
    }
  }

  for (const button of document.querySelectorAll('#context-card [data-action]')) {
    button.onclick = () => {
      if (session.activeReply || !session.activeConversation?.threadId || navigationBlocked()) return;
      $('#context-card').hidePopover();
      if (input.value || session.draftQuote || session.selectedAttachments.length || composer.skillPicker.selected)
        return showHistoryAction('请先处理输入框中的草稿、引用、附件和技能。');
      const action = button.dataset.action;
      void send(
        action === 'compact'
          ? '精简当前上下文'
          : '请只用文字为新会话总结当前任务，列出目标、已确认的需求、已有进度、关键文件、待办和风险。不要执行操作，不要包含密钥或凭据。',
        action
      );
    };
  }

  function turnInputs(items, position) {
    const files = [];
    for (let i = position - 1; i >= 0 && items[i].role === 'user'; i--)
      files.unshift(...(items[i].attachments || []));
    return files;
  }
  function addChanges(view) {
    const record = view.record;
    if (record.inherited) return;
    const position = view.position ?? session.activeConversation.messages.indexOf(record);
    const inputs = view.inputs ?? turnInputs(session.activeConversation.messages, position);
    const changes = record.changes?.files || [];
    const documents = (record.attachments || []).filter((file) => file.extension === '.docx');
    if (changes.length || documents.length) {
      const files = document.createElement('div');
      files.className = 'change-summary';
      for (const doc of documents) {
        const before = inputs.find((file) => file.id === doc.sourceId);
        const label = before ? '对比原稿 · ' : '查看文档 · ';
        files.append(
          actionButton(label + doc.name, 'file-text', () =>
            followFiles(
              {
                record: { ...record, changes: null, attachments: [doc] },
                inputs,
              },
              true
            )
          )
        );
      }
      if (changes.length) {
        const sum = (key) => changes.reduce((n, file) => n + file[key], 0);
        const label =
          changes.length +
          ' 项变更　+' +
          sum('additions') +
          '  −' +
          sum('deletions') +
          (record.changes.partial ? '（部分）' : '');
        files.append(
          actionButton(label, 'file-diff', () => followFiles({ record: { ...record, attachments: [] } }, true))
        );
      }
      view.meta.parentElement.before(files);
    }
  }

  function openReport(record, row) {
    const usage = record.usage;
    $('.inline-report')?.remove();
    const dialog = $('#report-template').content.firstElementChild.cloneNode(true);
    const report = $('.turn-report', dialog);
    const head = document.createElement('p');
    const status =
      { completed: '已完成', interrupted: '已中断', running: '未完成', error: '失败' }[record.status] ||
      '执行报告';
    const fmt = (value) => (value == null ? '—' : formatCount.format(value));
    const summary = [
      status,
      record.durationMs == null ? '' : progress.formatDuration(record.durationMs),
      record.toolCount == null ? '' : record.toolCount + ' 次工具',
      '↑ ' + fmt(usage?.inputTokens),
      '↓ ' + fmt(usage?.outputTokens),
    ];
    head.textContent = summary.filter(Boolean).join('  ·  ');
    const list = document.createElement('dl');
    for (const [name, value] of [
      ['模型', record.model || '—'],
      ['本轮总 Token', fmt(usage?.totalTokens)],
      ['输入（含缓存）', fmt(usage?.inputTokens)],
      ['缓存输入', fmt(usage?.cachedInputTokens)],
      [
        '缓存命中率',
        usage?.inputTokens ? ((100 * usage.cachedInputTokens) / usage.inputTokens).toFixed(1) + '%' : '—',
      ],
      ['输出（含推理）', fmt(usage?.outputTokens)],
      ['推理 Token', fmt(usage?.reasoningOutputTokens)],
      ['耗时（含等待）', record.durationMs == null ? '—' : progress.formatDuration(record.durationMs)],
    ]) {
      const term = document.createElement('dt'),
        amount = document.createElement('dd');
      term.textContent = name;
      amount.textContent = value;
      list.append(term, amount);
    }
    report.replaceChildren(head, list);
    const close = $('button', dialog);
    close.onclick = () => {
      dialog.remove();
      $('[data-conversation-menu]', row)?.focus({ preventScroll: true });
    };
    dialog.onkeydown = (event) => {
      if (event.key === 'Escape') close.click();
    };
    row.append(dialog);
    close.focus({ preventScroll: true });
    dialog.scrollIntoView({ block: 'nearest' });
  }

  async function rewriteQuestion(row, regenerate) {
    if (navigationBlocked() || !session.activeConversation) return;
    const source = session.activeConversation;
    let position = messagePosition(row);
    if (regenerate) {
      position--;
      while (position > 0 && source.messages[position - 1].role === 'user') position--;
    }
    const prompt = source.messages[position];
    if (prompt?.role !== 'user') return showHistoryAction('找不到原始问题，请新建分支继续。');
    let text = prompt.text;
    if (regenerate) {
      const additions = source.messages
        .slice(position + 1, messagePosition(row))
        .map((item) => (item.quote ? '> ' + item.quote.text + '\n' : '') + item.text);
      text = [text, ...additions].join('\n\n');
      if (text.length > input.maxLength) return showHistoryAction('原问题和补充较长，请编辑后发送。');
      if (!confirm('在新分支重新生成？会调用模型，原对话保持不变。')) return;
    }
    if (!(await flushHistory()) || session.activeConversation !== source) return;
    session.historyActionPending = true;
    controls.updateControls();
    let id;
    try {
      const response = await fetch('/api/branch', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: source.id, position, rewrite: true }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error);
      id = data.id;
    } catch (error) {
      showHistoryAction(error.message, true);
      return;
    } finally {
      session.historyActionPending = false;
      controls.updateControls();
    }
    drafts.set(id, { text, quote: prompt.quote, attachments: [...(prompt.attachments || [])] });
    await openConversation(id);
    void history.loadHistoryPage();
    if (session.activeConversationId !== id) return;
    if (regenerate) await send(input.value);
    else {
      input.focus();
      input.setSelectionRange(text.length, text.length);
      showHistoryAction('已打开分支，编辑后发送即可。');
    }
  }

  return { startBranch, rewriteQuestion, addReplyActions, addChanges, turnInputs };
}
