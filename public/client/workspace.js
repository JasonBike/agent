import { navigate, workspacePath } from './routes.js';
import { $, formatCount, workspaceView } from './dom.js';
import { session } from './state.js';

let workspaceDays = 7;
let workspaceRequest = null;
let workspaceStats = null;

function renderWorkspaceSummary(summary, notice = '') {
  $('#space-conversations').textContent = summary ? formatCount.format(summary.conversations) : '—';
  $('#space-prompts').textContent = summary ? formatCount.format(summary.prompts) : '—';
  $('#space-attachments').textContent = summary ? formatCount.format(summary.attachments) : '—';
  const measured = summary?.measuredTurns > 0;
  const writeValue = (id, number) => {
    $(`#${id}`).textContent = measured ? formatCount.format(number) : '—';
  };
  writeValue('space-total-tokens', summary?.usage.totalTokens);
  writeValue('space-input-tokens', summary?.usage.inputTokens);
  writeValue('space-cached-tokens', summary?.usage.cachedInputTokens);
  writeValue('space-output-tokens', summary?.usage.outputTokens);
  writeValue('space-reasoning-tokens', summary?.usage.reasoningOutputTokens);
  writeValue('space-chart-input-total', summary?.usage.inputTokens);
  writeValue('space-chart-output-total', summary?.usage.outputTokens);
  const composition = $('#space-breakdown-bar');
  const usageSum = (summary?.usage.inputTokens || 0) + (summary?.usage.outputTokens || 0);
  composition.hidden = !measured || !usageSum;
  if (usageSum) composition.firstElementChild.style.width = `${(100 * summary.usage.inputTokens) / usageSum}%`;
  const coverage = measured
    ? `近 ${workspaceDays} 天 · ${formatCount.format(summary.measuredTurns)} 轮有用量记录`
    : `近 ${workspaceDays} 天 · 暂无用量记录`;
  $('#space-coverage').textContent =
    notice || (summary?.unmeasuredTurns ? `${coverage}。较早或未上报用量的回复不计入。` : coverage);
  const chart = $('#space-chart');
  const detail = $('#space-chart-detail');
  const empty = $('#space-chart-empty');
  chart.replaceChildren();
  chart.hidden = !measured;
  $('#space-chart-key').hidden = !measured;
  detail.hidden = !measured;
  empty.hidden = measured;
  $('#space-export').disabled = !measured;
  if (!measured) {
    empty.textContent = notice || '发送新消息后，Codex 上报的用量会出现在这里。';
    return;
  }

  const largestDay = Math.max(1, ...summary.daily.map((day) => day.inputTokens + day.outputTokens));
  let selected;
  for (const day of summary.daily) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'space-chart-day';
    const date = day.date.slice(5).replace('-', '/');
    const usage = day.measuredTurns
      ? `输入 ${formatCount.format(day.inputTokens)} · 输出 ${formatCount.format(day.outputTokens)} token · ${day.measuredTurns} 轮`
      : '无记录';
    const label = `${date} · ${usage}`;
    button.setAttribute('aria-label', label);
    button.title = label;
    const bar = document.createElement('span');
    bar.className = 'space-chart-bar';
    const volume = day.inputTokens + day.outputTokens;
    bar.style.height = `${volume > 0 ? Math.max(3, (volume / largestDay) * 100) : 0}%`;
    bar.style.setProperty('--input-share', `${volume > 0 ? (day.inputTokens / volume) * 100 : 0}%`);
    const caption = document.createElement('small');
    caption.textContent = date;
    button.append(bar, caption);
    button.addEventListener('mouseenter', () => {
      detail.textContent = label;
    });
    button.addEventListener('mouseleave', () => {
      if (selected) detail.textContent = selected.title;
    });
    button.addEventListener('focus', () => {
      detail.textContent = label;
    });
    button.addEventListener('click', () => {
      selected?.classList.remove('selected');
      selected = button;
      selected.classList.add('selected');
      detail.textContent = label;
    });
    chart.append(button);
    if (day.measuredTurns) selected = button;
  }
  selected?.click();
  chart.classList.toggle('dense', workspaceDays === 30);
}

async function loadWorkspaceSummary() {
  if (!session.currentUser || workspaceView.hidden || workspaceView.dataset.tab !== 'usage' || workspaceView.classList.contains('files-only')) return;
  const days = new URLSearchParams(location.search).get('days') === '30' ? 30 : 7;
  if (days !== workspaceDays) {
    workspaceStats = null;
    workspaceDays = days;
    for (const item of document.querySelectorAll('[data-workspace-days]'))
      item.setAttribute('aria-pressed', String(Number(item.dataset.workspaceDays) === days));
  }
  workspaceRequest?.abort();
  const request = new AbortController();
  workspaceRequest = request;
  const previous = workspaceStats;
  if (!previous) renderWorkspaceSummary(null, '正在读取用量…');
  const query = new URLSearchParams({
    days: String(workspaceDays),
    timeZone: new Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
  });
  try {
    const response = await fetch(`/api/workspace?${query}`, { cache: 'no-store', signal: request.signal });
    if (!response.ok) throw new Error('用量暂不可用');
    const summary = await response.json();
    if (request.signal.aborted) return;
    workspaceStats = summary;
    renderWorkspaceSummary(summary);
  } catch {
    if (!request.signal.aborted)
      renderWorkspaceSummary(previous, previous ? '更新失败，显示上次读取的数据。' : '暂时无法读取用量，请重试。');
  } finally {
    if (workspaceRequest === request) workspaceRequest = null;
  }
}

function exportWorkspaceUsage() {
  if (!workspaceStats?.measuredTurns) return;
  const lines = [
    '日期,总Token,上行Token（输入）,其中缓存输入Token,下行Token（输出）,其中推理输出Token,已记录轮数',
  ];
  for (const day of workspaceStats.daily) {
    if (!day.measuredTurns) continue;
    lines.push(
      [
        day.date,
        day.totalTokens,
        day.inputTokens,
        day.cachedInputTokens,
        day.outputTokens,
        day.reasoningOutputTokens,
        day.measuredTurns,
      ].join(',')
    );
  }
  const url = URL.createObjectURL(new Blob(['\uFEFF', lines.join('\r\n')], { type: 'text/csv;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = `codex-usage-${workspaceDays}d.csv`;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

document.addEventListener('visibilitychange', () => {
  if (!document.hidden) void loadWorkspaceSummary();
});
$('#space-export').addEventListener('click', exportWorkspaceUsage);
for (const button of document.querySelectorAll('[data-workspace-days]')) {
  button.addEventListener('click', () => {
    const days = Number(button.dataset.workspaceDays);
    navigate(workspacePath('usage', { days: days === 30 ? days : '' }));
    void loadWorkspaceSummary();
  });
}

function cancelWorkspace() {
  workspaceRequest?.abort();
}
function clearWorkspace() {
  cancelWorkspace();
  workspaceStats = null;
}
export { loadWorkspaceSummary, cancelWorkspace, clearWorkspace };
