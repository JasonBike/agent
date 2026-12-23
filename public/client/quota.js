import { $ } from './dom.js';
import { notifyCat } from '../tools.js';
import { session } from './state.js';

export function createQuota({ commands: { showWorkspacePage } }) {
  let usageUpdatedAt = null;

  let usageRefreshTimer = null;

  let usageRefreshRequest = null;

  function getUsageWindows(payload) {
    const snapshots = payload.rateLimits?.rateLimitsByLimitId || {};
    const snapshot =
      snapshots.codex ||
      Object.values(snapshots).find((value) => value?.limitId === 'codex') ||
      payload.rateLimits?.rateLimits;
    const windows = [snapshot?.primary, snapshot?.secondary].filter(Boolean);
    return {
      fiveHour: windows.find((window) => Number(window.windowDurationMins) === 300) || null,
      weekly: windows.find((window) => Number(window.windowDurationMins) === 10080) || null,
    };
  }

  function remainingPercent(window) {
    if (window?.usedPercent === null || window?.usedPercent === undefined) return null;
    const used = Number(window?.usedPercent);
    return Number.isFinite(used) ? Math.max(0, Math.min(100, Math.round(100 - used))) : null;
  }

  function usageResetText(window) {
    const seconds = Number(window?.resetsAt);
    if (!Number.isFinite(seconds) || seconds <= 0) return '重置时间暂不可用';
    const time = new Date(seconds * 1000);
    if (Number.isNaN(time.getTime())) return '重置时间暂不可用';
    return `重置：${time.toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })}`;
  }

  function renderUsageWindow(prefix, window, missingText = '暂不可用') {
    const remaining = remainingPercent(window);
    const label = remaining === null ? missingText : `剩余 ${remaining}%`;
    $(`#usage-${prefix}-summary`).textContent = remaining === null ? '—' : `${remaining}%`;
    $(`#usage-${prefix}-label`).textContent = label;
    $(`#usage-${prefix}-progress`).style.width = remaining === null ? '0%' : `${remaining}%`;
    $(`#usage-${prefix}-reset`).textContent = window ? usageResetText(window) : missingText;
    $(`#usage-${prefix}-summary`).title = window ? usageResetText(window) : missingText;
    $(`#space-${prefix}-label`).textContent = label;
    const progress = $(`#space-${prefix}-progress`);
    progress.hidden = remaining === null;
    progress.value = remaining ?? 0;
    progress.setAttribute('aria-label', `${prefix === 'five' ? '5 小时' : '周'}额度剩余百分比`);
    $(`#space-${prefix}-reset`).textContent = window ? usageResetText(window) : '';
  }

  function updateQuotaStatus(message) {
    $('#usage-updated').textContent = message;
    $('#space-quota-status').textContent = message;
  }

  function renderUsageUnavailable(message = '额度暂不可用，请稍后重试。') {
    $('#usage-five-summary').parentElement.hidden = false;
    renderUsageWindow('five', null);
    renderUsageWindow('week', null);
    updateQuotaStatus(message);
  }

  let weeklySamples = [];
  function checkQuotaDrop(weekly, time) {
    const value = remainingPercent(weekly);
    if (!weekly?.resetsAt || value === null) return;
    weeklySamples = weeklySamples.filter(
      (sample) => sample.reset === weekly.resetsAt && time - sample.time <= 30 * 60000
    );
    const drop = weeklySamples[0]?.value - value;
    if (drop >= 3) {
      weeklySamples = [];
      notifyCat(
        '近半小时共享周额度已下降 ' + drop + ' 个百分点，点此查看用量',
        () => showWorkspacePage(true),
        'waiting'
      );
    }
    weeklySamples.push({ reset: weekly.resetsAt, time, value });
  }

  function loadUsageStatus(forceRefresh = false) {
    if (!session.currentUser) return Promise.resolve();
    if (usageRefreshRequest) return usageRefreshRequest;
    const button = $('#usage-refresh');
    button.disabled = true;
    $('#workspace-usage').disabled = true;
    usageRefreshRequest = (async () => {
      try {
        const response = await fetch(`/api/status${forceRefresh ? '?refresh=1' : ''}`, { cache: 'no-store' });
        const result = await response.json();
        if (!response.ok) throw new Error(result.error || '额度暂不可用');
        if (!session.currentUser) return;
        const { fiveHour, weekly } = getUsageWindows(result);
        const noFiveHourWindow = !fiveHour && weekly;
        $('#usage-five-summary').parentElement.hidden = Boolean(noFiveHourWindow);
        renderUsageWindow('five', fiveHour, noFiveHourWindow ? '当前没有此时段' : '暂不可用');
        renderUsageWindow('week', weekly, '暂不可用');
        const updatedAt = Number(result.fetchedAt) || Date.now();
        if (updatedAt !== usageUpdatedAt) checkQuotaDrop(weekly, updatedAt);
        usageUpdatedAt = updatedAt;
        updateQuotaStatus(
          `更新于 ${new Date(updatedAt).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })} · 每分钟自动更新`
        );
      } catch {
        if (session.currentUser && usageUpdatedAt) {
          updateQuotaStatus(
            `刷新失败 · 上次更新于 ${new Date(usageUpdatedAt).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })}`
          );
        } else if (session.currentUser) renderUsageUnavailable();
      } finally {
        button.disabled = false;
        $('#workspace-usage').disabled = false;
        usageRefreshRequest = null;
      }
    })();
    return usageRefreshRequest;
  }

  function startUsagePolling() {
    $('#usage-details').hidden = false;
    renderUsageUnavailable('正在读取额度…');
    void loadUsageStatus();
    if (!usageRefreshTimer)
      usageRefreshTimer = setInterval(() => {
        if (!document.hidden) void loadUsageStatus();
      }, 60_000);
  }

  function stopUsagePolling() {
    clearInterval(usageRefreshTimer);
    usageRefreshTimer = null;
    usageUpdatedAt = null;
    weeklySamples = [];
    $('#usage-details').hidden = true;
    $('#usage-details').open = false;
    renderUsageUnavailable('登录后查看额度');
  }

  $('#usage-refresh').addEventListener('click', (event) => {
    event.preventDefault();
    void loadUsageStatus(true);
  });
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && session.currentUser) void loadUsageStatus();
  });
  document.addEventListener('click', (event) => {
    if (!event.target.closest('#usage-details')) $('#usage-details').open = false;
  });

  $('#workspace-usage').addEventListener('click', () => void loadUsageStatus(true));

  return { startUsagePolling, stopUsagePolling };
}
