const $ = selector => document.querySelector(selector);
const period = $('#admin-period');
const owner = $('#admin-owner');
const jokeOwner = $('#joke-owner');
const refresh = $('#admin-refresh');
const status = $('#admin-status');
const formatNumber = new Intl.NumberFormat('zh-CN');
const formatDate = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'short', timeStyle: 'short' });
const statusLabels = { running: '生成中', completed: '已完成', interrupted: '已中断', timeout: '超时', error: '失败' };
let offset = 0;
let jokeOffset = 0;
let pageSize;
let request = null;
let authorized = true;

function restoreTheme() {
  document.documentElement.dataset.theme = localStorage.getItem('bilu:theme') || 'mint';
}

function startMinute() {
  const days = Number(period.value);
  if (!days) return 0;
  const date = new Date();
  date.setHours(0, 0, 0, 0);
  date.setDate(date.getDate() - days + 1);
  return Math.floor(date.getTime() / 60000);
}

function cell(row, label, text, className = '') {
  const td = row.insertCell();
  td.dataset.label = label;
  td.className = className;
  td.textContent = text;
  return td;
}

function addUsage(row, usage) {
  const value = field => usage ? formatNumber.format(usage[field]) : '—';
  cell(row, '输入', value('inputTokens'), 'number');
  cell(row, '输出', value('outputTokens'), 'number');
  cell(row, '总 Token', value('totalTokens'), 'number total');
}

function showOwner(id) {
  owner.value = id;
  offset = 0;
  $('#admin-conversations').replaceChildren();
  $('#admin-empty').hidden = true;
  $('#conversation-pages').hidden = true;
  status.textContent = '正在读取用量…';
  void load();
}

function accountRow(account) {
  const row = document.createElement('tr');
  const name = cell(row, '账号', '', 'account');
  const button = document.createElement('button');
  button.type = 'button';
  button.textContent = account.username;
  button.title = '查看该账号的会话';
  button.addEventListener('click', () => {
    showOwner(account.id);
    $('#admin-activity').scrollIntoView({ block: 'start' });
    owner.focus({ preventScroll: true });
  });
  name.append(button);
  if (account.running) {
    const indicator = document.createElement('span');
    indicator.className = 'admin-live';
    indicator.textContent = `${account.running} 条生成中`;
    name.append(indicator);
  }
  cell(row, '最近的会话', account.latestTitle || '—', 'topic');
  cell(row, '会话更新时间', account.updatedAt ? formatDate.format(account.updatedAt) : '—');
  const calls = cell(row, '冷笑话调用', '', 'joke-count');
  if (account.jokeCount) {
    const details = document.createElement('button');
    details.type = 'button';
    details.textContent = formatNumber.format(account.jokeCount) + ' 次';
    details.setAttribute('aria-label', `查看${account.username}的 ${account.jokeCount} 次冷笑话调用`);
    details.onclick = () => {
      showJokes(account.id);
      $('#admin-jokes').scrollIntoView({ block: 'start' });
      jokeOwner.focus({ preventScroll: true });
    };
    calls.append(details);
  } else calls.textContent = '0 次';
  addUsage(row, account.usage);
  return row;
}

function conversationRow(conversation) {
  const row = document.createElement('tr');
  cell(row, '账号', conversation.username, 'account');
  cell(row, '会话标题', conversation.title || '新对话', 'topic');
  cell(row, '更新时间', formatDate.format(conversation.updatedAt));
  const label = conversation.archived ? '已归档' : statusLabels[conversation.status] || '—';
  cell(row, '状态', label, conversation.status === 'running' ? 'admin-live' : '');
  addUsage(row, conversation.usage);
  return row;
}

function jokeRow(call) {
  const row = document.createElement('tr');
  cell(row, '账号', call.username, 'account');
  cell(row, '模型', call.model, 'topic');
  cell(row, '请求时间', formatDate.format(call.started));
  cell(row, '状态', statusLabels[call.status] || '—', call.status === 'running' ? 'admin-live' : '');
  cell(row, '耗时', call.duration == null ? '—' : (call.duration / 1000).toFixed(1) + ' 秒');
  addUsage(row, call.totalTokens == null ? null : call);
  return row;
}

function renderPages(id, current, next) {
  $(id + '-prev').parentElement.hidden = current === 0 && next === null;
  $(id + '-page').textContent = `第 ${current / pageSize + 1} 页`;
  $(id + '-prev').disabled = current === 0;
  $(id + '-next').disabled = next === null;
}

function clearJokes() {
  jokeOffset = 0;
  $('#joke-calls').replaceChildren();
  $('#joke-summary').textContent = '';
  $('#joke-empty').hidden = true;
  $('#joke-pages').hidden = true;
}

function render(data) {
  const { users, conversations } = data;
  pageSize = data.pageSize;
  const measured = users.filter(user => user.usage);
  const total = measured.reduce((sum, user) => sum + user.usage.totalTokens, 0);
  $('#admin-count').textContent = formatNumber.format(users.length);
  $('#admin-running').textContent = formatNumber.format(users.reduce((sum, user) => sum + user.running, 0));
  $('#admin-total').textContent = measured.length ? formatNumber.format(total) : '—';
  $('#admin-coverage').textContent = `${measured.length} 个账号有用量记录`;
  $('#admin-users').replaceChildren(...users.map(accountRow));
  const sorted = [...users].sort((a, b) => a.username.localeCompare(b.username, 'zh-CN'));
  for (const select of [owner, jokeOwner]) {
    const selected = select.value;
    select.replaceChildren(new Option('全部账号', ''), ...sorted.map(user => new Option(user.username, user.id)));
    select.value = selected;
  }
  $('#admin-conversations').replaceChildren(...conversations.map(conversationRow));
  $('#admin-empty').hidden = conversations.length > 0;
  renderPages('#admin', offset, data.nextOffset);
  const { jokes } = data;
  const tokens = jokes.measured ? formatNumber.format(jokes.totalTokens) : '—';
  $('#joke-summary').textContent = `共 ${jokes.calls} 次 · 成功 ${jokes.completed} · 生成中 ${jokes.running} · 未完成 ${jokes.calls - jokes.completed - jokes.running} · ${jokes.measured} 次上报用量，共 ${tokens} Token`;
  $('#joke-calls').replaceChildren(...jokes.rows.map(jokeRow));
  $('#joke-empty').hidden = jokes.rows.length > 0;
  renderPages('#joke', jokeOffset, jokes.nextOffset);
  status.textContent = `更新于 ${formatDate.format(data.fetchedAt)} · 每 15 秒刷新`;
}

function clearPanel() {
  clearJokes();
  jokeOwner.replaceChildren(new Option('全部账号', ''));
  $('#admin-users').replaceChildren();
  $('#admin-conversations').replaceChildren();
  owner.replaceChildren(new Option('全部账号', ''));
  for (const metric of document.querySelectorAll('#admin-metrics strong')) metric.textContent = '—';
  $('#admin-coverage').textContent = '';
  $('#conversation-pages').hidden = true;
  $('#admin-empty').hidden = true;
}

async function load() {
  if (!authorized) return;
  request?.abort();
  const pending = new AbortController();
  request = pending;
  refresh.disabled = true;
  status.classList.remove('error');
  const params = new URLSearchParams({ since: startMinute(), offset, owner: owner.value, jokeOffset, jokeOwner: jokeOwner.value });
  try {
    const response = await fetch(`/api/admin/overview?${params}`, { cache: 'no-store', signal: pending.signal });
    if (pending.signal.aborted) return;
    if (response.status === 401 || response.status === 403) {
      authorized = false;
      clearPanel();
      jokeOwner.disabled = owner.disabled = period.disabled = true;
      throw new Error('当前登录已失效或没有管理员权限，请返回我的空间。');
    }
    if (!response.ok) throw new Error('暂时无法读取用量，请刷新重试。');
    const data = await response.json();
    if (!pending.signal.aborted) render(data);
  } catch (error) {
    if (!pending.signal.aborted) {
      status.textContent = error.message;
      status.classList.add('error');
    }
  } finally {
    if (request === pending) {
      request = null;
      refresh.disabled = !authorized;
    }
  }
}

period.addEventListener('change', () => {
  clearJokes();
  $('#admin-users').replaceChildren();
  $('#admin-total').textContent = '—';
  $('#admin-coverage').textContent = '';
  showOwner(owner.value);
});
owner.addEventListener('change', () => showOwner(owner.value));
refresh.addEventListener('click', () => void load());
function showJokes(id) {
  jokeOwner.value = id;
  clearJokes();
  void load();
}
jokeOwner.addEventListener('change', () => showJokes(jokeOwner.value));
for (const id of ['admin', 'joke']) {
  for (const [action, direction] of [['prev', -1], ['next', 1]]) {
    $(`#${id}-${action}`).addEventListener('click', () => {
      if (request) return;
      const delta = direction * pageSize;
      if (id === 'admin') offset += delta;
      else jokeOffset += delta;
      void load();
    });
  }
}
window.addEventListener('storage', restoreTheme);
window.addEventListener('pagehide', () => { request?.abort(); clearPanel(); });
window.addEventListener('pageshow', () => void load());
document.addEventListener('visibilitychange', () => { if (!document.hidden) void load(); });
setInterval(() => { if (!document.hidden && !request) void load(); }, 15000);
restoreTheme();
