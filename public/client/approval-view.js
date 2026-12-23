import { makeIcon, $ } from './dom.js';
import { session } from './state.js';
import { createApprovalCard } from '../questions.js';

export function createApprovalView({ controls, progress, viewport }) {
  function collapseApproval(view, requestId, decision) {
    const card = view.approvals.get(requestId);
    if (!card) return;
    card.dispose(false);
    view.approvals.delete(requestId);
    controls.updateControls();
    const state = {
      accept: '已允许',
      acceptForSession: '本次会话已允许',
      decline: '已拒绝',
      cancel: '已取消',
      submit: '已提交',
      skip: '已跳过',
    };
    const result = document.createElement('details');
    result.className = 'approval-result';
    const summary = document.createElement('summary');
    const allowed = decision === 'accept' || decision === 'acceptForSession' || decision === 'submit';
    const label = document.createElement('span');
    label.textContent = state[decision] || '已结束';
    const reason = document.createElement('span');
    reason.textContent = card.summaryText;
    summary.append(makeIcon(allowed ? 'check' : 'minus'), label, reason, makeIcon('chevron-down'));
    const detail = document.createElement('p');
    detail.className = 'approval-detail';
    detail.textContent = [reason.textContent, $('.approval-detail', card)?.textContent].filter(Boolean).join('\n');
    result.append(summary, detail);
    card.replaceWith(result);
    const pending = $('.approval-card', view.row);
    if (pending) pending.before(result);
    else if (view.turn) progress.setActivity(view, '正在继续');
  }

  function showApproval(view, approval) {
    const { requestId } = approval;
    if (view.approvals.has(requestId)) return;
    async function decide(decision, values) {
      if (view !== session.activeReply || !view.approvals.has(requestId)) return;
      const response = await fetch('/api/approval', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ requestId, decision, values }),
      });
      if (response.status === 410) return collapseApproval(view, requestId);
      if (!response.ok) {
        const result = await response.json().catch(() => ({}));
        throw new Error(result.error || '提交失败，请重试。');
      }
      collapseApproval(view, requestId, decision);
    }
    const card = createApprovalCard(approval, decide, () => {
      if (view === session.activeReply) $('#stop').click();
    });
    view.approvals.set(requestId, card);
    $('.approval-slot', view.row).append(card);
    progress.setActivity(view, '需要你选择', false);
    controls.updateControls();
    viewport.signalNewContent();
  }

  return { showApproval, collapseApproval };
}
