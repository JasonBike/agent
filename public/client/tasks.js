import { navigate, workspacePath } from './routes.js';
import { $, makeIcon, formatCount } from './dom.js';
import { session } from './state.js';
import { notifyCat } from '../tools.js';
import { preview } from '../preview.js';

const labels = { waiting: '等你确认', running: '进行中', completed: '已完成', error: '失败', interrupted: '已停止' };
const date = new Intl.DateTimeFormat('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });

function node(tag, className, text) {
  const element = document.createElement(tag);
  element.className = className;
  if (text != null) element.textContent = text;
  return element;
}

function elapsed(ms) {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  if (seconds < 60) return seconds + ' 秒';
  if (seconds < 3600) return Math.floor(seconds / 60) + ' 分 ' + seconds % 60 + ' 秒';
  return Math.floor(seconds / 3600) + ' 小时 ' + Math.floor(seconds / 60) % 60 + ' 分';
}

export function createTasks({ openConversation, notifications }) {
  const live = $('#live-tasks'), records = $('#finished-tasks'), status = $('#task-status');
  const more = $('#task-more');
  let request, filter = '', next, timer, liveKey, unreadKey;
  const visible = () => !$('#desk-tasks').hidden && $('#app').dataset.page === 'workspace';

  function card(item, running) {
    const state = running ? (item.waiting ? 'waiting' : 'running') : item.status;
    const row = node('article', 'task-row');
    row.dataset.status = state;
    const head = node('button', 'task-head');
    head.type = 'button';
    head.onclick = () => openConversation(item.id, running ? { latest: true } : { position: item.position, readRevision: item.revision });
    const icon = { waiting: 'circle-help', running: 'loader-circle', completed: 'circle-check', error: 'circle-alert', interrupted: 'circle-stop' };
    const flag = node('span', 'task-state', labels[state]);
    flag.prepend(makeIcon(icon[state]));
    const text = node('span', 'task-copy');
    const name = node('strong', '', item.title || '新对话');
    name.title = name.textContent;
    if (item.unread) name.prepend(node('span', 'unread-dot', '未读'));
    const meta = [date.format(item.started), item.model];
    if (running) {
      const step = item.steps?.at(-1);
      meta.push(item.waiting ? '打开对话处理' : item.writing ? '正在回复' : step?.title);
    } else {
      if (item.tools) meta.push(item.tools + ' 次工具');
      if (item.tokens != null) meta.push(formatCount.format(item.tokens) + ' tokens');
    }
    text.append(name, node('small', '', meta.filter(Boolean).join(' · ')));
    const time = node('span', 'task-time', item.duration == null ? '' : elapsed(item.duration));
    if (running) time.dataset.started = item.started;
    head.append(flag, text, time, makeIcon('chevron-right'));
    row.append(head);
    if (item.steps?.length) {
      const steps = node('details', 'task-steps');
      steps.dataset.key = item.id + '-' + item.started;
      const summary = node('summary', '', (item.stepCount || item.steps.length) + ' 步');
      summary.prepend(makeIcon('chevron-right'));
      const timeline = node('ol', '');
      for (const step of item.steps) {
        const line = node('li', 'task-step', step.title);
        line.dataset.status = step.status;
        line.append(node('small', '', step.durationMs == null ? '' : elapsed(step.durationMs)));
        timeline.append(line);
      }
      steps.append(summary, timeline);
      row.append(steps);
    }
    if (item.files?.length) {
      const files = node('div', 'task-files');
      for (const file of item.files) {
        const url = '/api/uploads/' + file.id + file.extension;
        const group = node('div', 'task-file');
        const fileButton = node('button', '', file.name);
        fileButton.title = file.name;
        fileButton.prepend(makeIcon('file-text'));
        fileButton.onclick = () => preview(file.name, url);
        const download = node('a', 'tool-button');
        download.href = url;
        download.download = file.name;
        download.title = download.ariaLabel = '下载 ' + file.name;
        download.append(makeIcon('download'));
        group.append(fileButton, download);
        files.append(group);
      }
      row.append(files);
    }
    return row;
  }
  function tick() {
    for (const time of live.querySelectorAll('[data-started]'))
      time.textContent = elapsed(Date.now() - Number(time.dataset.started));
  }
  function renderLive() {
    const rows = [...notifications.live.values()].sort((a, b) => Number(b.waiting) - Number(a.waiting) || b.started - a.started);
    const key = JSON.stringify(rows);
    if (key === liveKey) return;
    liveKey = key;
    const expanded = new Set([...live.querySelectorAll('details[open]')].map(el => el.dataset.key));
    live.replaceChildren(...rows.map(row => card(row, true)));
    for (const el of live.querySelectorAll('details')) el.open = expanded.has(el.dataset.key);
    const waiting = rows.filter(row => row.waiting).length;
    $('#task-live-count').textContent = rows.length
      ? `${rows.length - waiting} 项进行中 · ${waiting} 项等你确认`
      : '现在没有正在运行的任务';
    tick();
    clearInterval(timer);
    if (rows.length) timer = setInterval(tick, 1000);
  }
  async function load(append = false) {
    request?.abort();
    const controller = new AbortController();
    request = controller;
    const offset = append ? next : 0;
    more.hidden = true;
    $('#tasks-empty').hidden = true;
    status.textContent = '正在读取任务…';
    try {
      const response = await fetch('/api/tasks?' + new URLSearchParams({ filter, offset }), {
        signal: controller.signal, cache: 'no-store',
      });
      if (!response.ok) throw new Error('暂时无法加载任务，请刷新重试。');
      const data = await response.json();
      if (controller.signal.aborted || !visible()) return;
      if (!append) records.replaceChildren();
      records.append(...data.items.map(item => card(item, false)));
      next = data.next;
      more.hidden = next == null;
      const empty = !records.childElementCount;
      status.textContent = empty && filter ? '没有符合条件的任务。' : '';
      $('#tasks-empty').hidden = !empty || !!filter;
    } catch (error) {
      if (!controller.signal.aborted) status.textContent = error.message;
    }
  }
  function refresh() {
    void notifications.refreshReplyStatus();
    void load();
  }
  function update(finished) {
    if (!visible()) return;
    renderLive();
    const key = [...notifications.unread.keys()].join(',');
    if (finished || (unreadKey !== undefined && key !== unreadKey)) void load();
    unreadKey = key;
  }
  $('#task-refresh').onclick = refresh;
  $('#tasks-start').onclick = () => $('#sea-home').click();
  $('#tasks-files').onclick = () => $('#sea-files').click();
  $('#task-filters').onclick = event => {
    const button = event.target.closest('button');
    if (!button || button.dataset.filter === filter) return;
    filter = button.dataset.filter;
    navigate(workspacePath('tasks', { filter }));
    for (const el of $('#task-filters').children) el.setAttribute('aria-pressed', String(button === el));
    void load();
  };
  more.onclick = () => load(true);
  function hide() {
    clearInterval(timer);
    request?.abort();
    liveKey = unreadKey = undefined;
    live.replaceChildren();
    records.replaceChildren();
    status.textContent = '';
    more.hidden = true;
  }
  function show() {
    const requested = new URLSearchParams(location.search).get('filter');
    const buttons = [...$('#task-filters').children];
    filter = buttons.find(button => button.dataset.filter === requested)?.dataset.filter || '';
    for (const button of buttons) button.setAttribute('aria-pressed', String(button.dataset.filter === filter));
    notifyCat();
    notifications.updateAlerts();
    renderLive();
    refresh();
  }
  return { show, hide, update };
}
