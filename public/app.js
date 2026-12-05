const $ = (selector, root = document) => root.querySelector(selector);
const messages = $('#messages');
const input = $('#input');
const form = $('#form');
const scroll = $('#chat-scroll');
const workspaceView = $('#workspace-view');
const attachmentDialog = $('#attachment-dialog');
let controller = null;
let busy = false;
let availableModels = [];
let conversations = [];
let runningConversationIds = new Set();
let currentUser = null;
let authMode = 'login';
let activeConversationId = null;
let activeConversation = null;
let codexSessionId = null;
const pendingHistory = new Map();
let historySave = Promise.resolve(true);
let historyLoading = false;
let historyLoadFailed = false;
let historyListRequest = null;
let historyNextOffset = null;
let historySearchTimer = null;
const drafts = new Map();
let runningTurn = null;
let usageUpdatedAt = null;
let selectedAttachments = [];
let uploadingCount = 0;
let usageRefreshTimer = null;
let usageRefreshRequest = null;
let workspaceDays = 7;
let workspaceRequest = null;
let workspaceStats = null;
const formatCount = new Intl.NumberFormat('zh-CN');

function userStorageKey(key) { return `codex:${currentUser?.id || 'anonymous'}:${key}`; }

const effortLabels = { minimal: '最少', low: '较低', medium: '中等', high: '较高', xhigh: '很高', max: '最大', ultra: '极高' };
let markdownRenderer = null;
if (window.markdownit && window.texmath && window.katex) {
  markdownRenderer = window.markdownit({
    html: false,
    linkify: true,
    breaks: false,
  }).use(window.texmath, {
    engine: window.katex,
    delimiters: ['dollars', 'brackets', 'beg_end'],
    katexOptions: { throwOnError: false, strict: 'ignore' },
  });
}

function renderMarkdown(target, text) {
  clearTimeout(target.highlightTimer);
  target.highlightController?.abort();
  try {
    if (!markdownRenderer) throw new Error('Markdown unavailable');
    target.innerHTML = markdownRenderer.render(text);
    target.classList.remove('answer-plain');
  } catch {
    target.classList.add('answer-plain');
    target.textContent = text;
    return;
  }
  decorateFileCitations(target);
  decorateCodeBlocks(target);
  target.highlightTimer = setTimeout(() => highlightCodeBlocks(target), 180);
}

function appendErrorDetails(target, detail) {
  const disclosure = document.createElement('details'); disclosure.className = 'error-details';
  const summary = document.createElement('summary'); summary.textContent = '查看详情';
  const output = document.createElement('pre'); output.textContent = detail;
  disclosure.append(summary, output); target.append(disclosure);
}

async function copyText(text) {
  if (navigator.clipboard?.writeText && window.isSecureContext) {
    try { return await navigator.clipboard.writeText(text); } catch { /* Try the HTTP-compatible copy path. */ }
  }
  const previousFocus = document.activeElement;
  const temporary = document.createElement('textarea');
  temporary.value = text;
  temporary.className = 'clipboard-buffer';
  temporary.readOnly = true;
  document.body.append(temporary);
  try {
    temporary.select();
    if (!document.execCommand('copy')) throw new Error('Copy unavailable');
  } finally {
    temporary.remove();
    previousFocus?.focus({ preventScroll: true });
  }
}

function addReplyCopy(view, text) {
  if (!text?.trim() || $('.reply-copy', view.row)) return;
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'reply-copy';
  button.textContent = '复制回复';
  button.addEventListener('click', async () => {
    try {
      await copyText(text);
      button.textContent = '已复制';
    } catch {
      button.textContent = '复制失败';
    }
    clearTimeout(button.copyTimer);
    button.copyTimer = setTimeout(() => { button.textContent = '复制回复'; }, 1500);
  });
  view.meta.insertAdjacentElement('afterend', button);
}

function decorateFileCitations(target) {
  const walker = document.createTreeWalker(target, NodeFilter.SHOW_TEXT);
  const textNodes = [];
  while (walker.nextNode()) {
    const node = walker.currentNode;
    if (!node.parentElement?.closest('pre, code')) textNodes.push(node);
  }
  for (const node of textNodes) {
    const source = node.textContent || '';
    const citations = [...source.matchAll(/:codex-file-citation\{path="([^"]+)"(?:\s+purpose="([^"]*)")?\}/g)];
    if (!citations.length) continue;
    const fragment = document.createDocumentFragment();
    let offset = 0;
    for (const citation of citations) {
      fragment.append(document.createTextNode(source.slice(offset, citation.index)));
      fragment.append(makeFileCitation(citation[1], citation[2] || ''));
      offset = citation.index + citation[0].length;
    }
    fragment.append(document.createTextNode(source.slice(offset)));
    node.replaceWith(fragment);
  }
}

function makeFileCitation(filePath, purpose) {
  const storedName = filePath.split(/[\\/]/).pop() || '';
  const fileId = storedName.replace(/\.[^.]+$/, '');
  const uploadedFile = activeConversation?.messages
    ?.flatMap((message) => message.attachments || [])
    .find((attachment) => attachment.id === fileId);
  const fallbackName = /^[0-9a-f-]{36}$/i.test(fileId)
    ? `附件${storedName.slice(fileId.length)}`
    : storedName || '附件';
  const fileName = uploadedFile?.name || fallbackName;
  const label = purpose === 'source' ? '参考文件' : purpose === 'generated' ? '生成文件' : '文件引用';
  const chip = uploadedFile ? attachmentControl(uploadedFile) : document.createElement('span');
  chip.className = 'file-citation';
  const icon = document.createElement('span'); icon.className = 'file-citation-icon'; icon.textContent = '▤';
  const copy = document.createElement('span'); copy.className = 'file-citation-copy';
  const kind = document.createElement('small'); kind.textContent = label;
  const name = document.createElement('strong'); name.textContent = fileName;
  copy.append(kind, name); chip.append(icon, copy);
  return chip;
}

function attachmentControl(attachment) {
  const extension = attachment.extension?.toLowerCase() || '';
  if (!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(attachment.id || '') || !/^\.[a-z0-9]{1,10}$/.test(extension)) {
    return document.createElement('span');
  }
  const url = `/api/uploads/${attachment.id}${extension}`;
  if (!/^\.(png|jpe?g|gif|webp)$/.test(extension)) {
    const link = document.createElement('a');
    link.href = url;
    link.download = attachment.name;
    link.title = '下载附件';
    return link;
  }
  const button = document.createElement('button');
  button.type = 'button';
  button.title = '预览图片';
  button.addEventListener('click', () => {
    const image = $('#attachment-image');
    image.alt = attachment.name;
    image.hidden = false;
    $('#attachment-preview-error').hidden = true;
    $('#attachment-title').textContent = attachment.name;
    const download = $('#attachment-download');
    download.href = url;
    download.download = attachment.name;
    image.src = `${url}?preview=1`;
    attachmentDialog.showModal();
  });
  return button;
}

function decorateCodeBlocks(target) {
  for (const pre of target.querySelectorAll('pre')) {
    if (pre.parentElement?.classList.contains('code-card')) continue;
    const code = pre.querySelector('code');
    if (!code) continue;
    const languageClass = [...code.classList].find((name) => name.startsWith('language-')) || '';
    const language = languageClass.slice('language-'.length).replace(/[^\w+#.-]/g, '').toLowerCase();
    const card = document.createElement('section'); card.className = 'code-card';
    const head = document.createElement('div'); head.className = 'code-card-head';
    const label = document.createElement('span'); label.className = 'code-language'; label.textContent = language || 'CODE';
    const copy = document.createElement('button'); copy.className = 'code-copy'; copy.type = 'button'; copy.textContent = '复制代码';
    copy.addEventListener('click', async () => {
      try {
        await copyText(code.textContent || '');
        copy.textContent = '已复制';
        setTimeout(() => { copy.textContent = '复制代码'; }, 1300);
      } catch { copy.textContent = '复制失败'; }
    });
    head.append(label, copy);
    pre.replaceWith(card);
    card.append(head, pre);
  }
}

async function highlightCodeBlocks(target) {
  const blocks = [...target.querySelectorAll('.code-card code')];
  if (!blocks.length) return;
  const controller = new AbortController();
  target.highlightController = controller;
  await Promise.all(blocks.map(async (code) => {
    const source = code.textContent || '';
    if (!source.trim() || source.length > 100000) return;
    const languageClass = [...code.classList].find((name) => name.startsWith('language-')) || '';
    const language = languageClass.slice('language-'.length).replace(/[^\w+#.-]/g, '').toLowerCase();
    try {
      const response = await fetch('/api/highlight', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code: source, language }),
        signal: controller.signal,
      });
      const result = await response.json();
      if (response.ok && code.isConnected && code.textContent === source && typeof result.html === 'string') {
        code.innerHTML = result.html;
        code.classList.add('hljs');
      }
    } catch (error) { if (error.name !== 'AbortError') console.warn('Code highlighting unavailable:', error); }
  }));
}

function queueConversationSave() {
  if (!activeConversation) return;
  const reply = activeConversation.messages.at(-1);
  const steps = reply.steps.slice(0, 50).map(step => ({ ...step, detail: step.detail.slice(0, 4000) }));
  pendingHistory.set(activeConversation.id, {
    revision: activeConversation.revision, activity: reply.activity, meta: reply.meta, steps,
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
          method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(details),
        });
        if (response.status === 409) { conflict = true; continue; }
        if (!response.ok) throw new Error('无法同步回复详情');
        const { revision } = await response.json();
        if (activeConversation?.id === id) activeConversation.revision = revision;
      } catch {
        pendingHistory.set(id, details);
      }
    }
    $('#history-save-status').hidden = !pendingHistory.size;
    if (conflict) showHistoryMessage('对话已更新，重新打开可查看最新内容。');
    return !pendingHistory.size;
  });
  return historySave;
}
$('#history-save-status').addEventListener('click', () => void flushHistory());
function rememberSelection() {
  localStorage.setItem(userStorageKey('activeConversationId'), activeConversationId || '');
}
function showHistoryMessage(message) {
  $('#hint').textContent = message;
  $('#hint').classList.add('error');
}

async function loadHistoryPage({ more = false } = {}) {
  if (!currentUser || (more && historyNextOffset === null)) return;
  historyListRequest?.abort();
  const request = new AbortController();
  historyListRequest = request;
  historyLoadFailed = false;
  renderHistory();
  const query = new URLSearchParams({ q: $('#history-search').value.trim(), offset: more ? String(historyNextOffset) : '0' });
  try {
    const response = await fetch(`/api/conversations?${query}`, { cache: 'no-store', signal: request.signal });
    if (!response.ok) throw new Error('无法读取历史对话');
    const result = await response.json();
    if (request.signal.aborted) return;
    const page = Array.isArray(result.conversations) ? result.conversations : [];
    conversations = more
      ? [...new Map([...conversations, ...page].map(item => [item.id, item])).values()]
      : page;
    historyNextOffset = result.nextOffset ?? null;
  } catch {
    if (!request.signal.aborted) {
      historyLoadFailed = true;
      if (!more) { conversations = []; historyNextOffset = null; }
    }
  } finally {
    if (historyListRequest === request) {
      historyListRequest = null;
      renderHistory();
    }
  }
}

async function loadConversationHistory() {
  const selectedId = workspaceView.hidden ? activeConversationId : null;
  if (selectedId) {
    await Promise.all([loadHistoryPage(), openConversation(selectedId, { focus: false })]);
    return;
  }
  await loadHistoryPage();
  if (!workspaceView.hidden || !currentUser || busy) return;
  const id = activeConversationId ?? conversations[0]?.id;
  if (id) await openConversation(id, { focus: false });
}
function renderHistory() {
  const history = $('#history'); history.replaceChildren();
  const query = $('#history-search').value.trim().toLocaleLowerCase();
  for (const conversation of conversations) {
    const button = document.createElement('button');
    button.className = `history-item${conversation.id === activeConversationId ? ' selected' : ''}`;
    const title = document.createElement('span');
    title.textContent = conversation.title || '新对话';
    const time = document.createElement('time');
    time.textContent = new Date(conversation.updatedAt || conversation.createdAt).toLocaleDateString('zh-CN', { month: 'numeric', day: 'numeric' });
    button.append(title, time);
    button.title = conversation.title || '';
    button.disabled = busy || uploadingCount > 0 || historyLoading;
    if (conversation.id === activeConversationId) button.setAttribute('aria-current', 'true');
    button.onclick = () => openConversation(conversation.id);
    history.append(button);
  }
  if (!conversations.length) {
    const empty = document.createElement('p');
    empty.className = 'history-empty';
    empty.textContent = historyListRequest || historyLoading ? '正在加载对话…' : historyLoadFailed ? '暂时无法加载对话' : query ? '没有找到匹配的对话' : '还没有对话';
    history.append(empty);
  }
  if (historyNextOffset !== null) {
    const next = document.createElement('button');
    next.type = 'button';
    next.className = 'history-more';
    next.disabled = Boolean(historyListRequest);
    next.textContent = historyListRequest ? '加载中…' : '加载更多';
    next.addEventListener('click', () => void loadHistoryPage({ more: true }));
    history.append(next);
  }
}
async function openConversation(id, { focus = true } = {}) {
  if (busy || uploadingCount || historyLoading || !currentUser) return;
  historyLoading = true;
  setBusy(busy);
  let result;
  try {
    const response = await fetch(`/api/conversations/${encodeURIComponent(id)}`, { cache: 'no-store' });
    if (response.status === 404 && !focus && id === activeConversationId) {
      activeConversation = null;
      activeConversationId = null;
      codexSessionId = null;
      rememberSelection();
      renderTranscript(null);
      $('#chat-title').textContent = '新对话';
      renderHistory();
      return;
    }
    if (!response.ok) throw new Error('暂时无法打开这条对话，请重试。');
    result = await response.json();
  } catch (error) {
    showHistoryMessage(error.message);
    return;
  } finally {
    historyLoading = false;
    setBusy(busy);
  }
  if (id !== activeConversationId) saveDraft();
  activeConversation = result.conversation;
  activeConversationId = activeConversation.id;
  runningConversationIds = new Set(result.running ? [id] : []);
  codexSessionId = activeConversation.threadId || null;
  rememberSelection();
  if (!workspaceView.hidden) showWorkspacePage(false);
  renderHistory();
  const view = renderTranscript(activeConversation);
  restoreDraft();
  $('#chat-title').textContent = activeConversation.title;
  $('#sidebar').classList.remove('open');
  if (focus) input.focus();
  if (view) void reconnectReply(view);
}
function renderTranscript(conversation) {
  messages.replaceChildren();
  const hasMessages = Boolean(conversation?.messages?.length);
  $('#welcome').classList.toggle('hidden', hasMessages);
  if (!hasMessages) return;
  let liveView;
  for (const message of conversation.messages) {
    if (message.role === 'user') {
      userMessage(message.text, false, message.attachments || []);
      continue;
    }
    const live = runningConversationIds.has(conversation.id) && message === conversation.messages.at(-1);
    const view = assistantMessage(null, live);
    for (const step of message.steps || []) addStep(view, step.id, step.title, step.detail, step.status, { startedAtMs: step.startedAtMs, completedAtMs: step.completedAtMs, durationMs: step.durationMs });
    renderMarkdown(view.answer, message.text || '');
    if (message.errorDetail) appendErrorDetails(view.answer, message.errorDetail);
    if (!live) addReplyCopy(view, message.text);
    view.meta.textContent = message.meta === 'Codex 本机会话' ? '' : (message.meta || '');
    const incomplete = message.status === 'running' || message.status === 'interrupted';
    setActivity(view, live ? '正在接回回复' : incomplete ? '回复未完成' : message.activity || '已完成', live);
    if (!live && !view.steps.size && (!message.status || message.status === 'completed')) view.activity.remove();
    view.activity.open = false;
    if (live) {
      view.record = message;
      liveView = view;
    }
  }
  keepBottom();
  return liveView;
}

async function loadModels() {
  const modelSelect = $('#model-select');
  const effortSelect = $('#effort-select');
  try {
    const response = await fetch('/api/models');
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || '无法读取模型列表');
    availableModels = result.models || [];
    if (!availableModels.length) throw new Error('当前账号没有可用模型');
    modelSelect.replaceChildren(...availableModels.map((model) => {
      const option = document.createElement('option');
      option.value = model.id;
      option.textContent = model.displayName || model.model || model.id;
      return option;
    }));
    const storedModel = localStorage.getItem(userStorageKey('model'));
    const selected = availableModels.find((model) => model.id === storedModel) || availableModels.find((model) => model.isDefault) || availableModels[0];
    modelSelect.value = selected.id;
    modelSelect.disabled = false;
    const renderEfforts = (preferred) => {
      const model = availableModels.find((item) => item.id === modelSelect.value);
      const efforts = model?.supportedReasoningEfforts || [];
      effortSelect.replaceChildren(...efforts.map((entry) => {
        const option = document.createElement('option');
        option.value = entry.reasoningEffort;
        option.textContent = effortLabels[entry.reasoningEffort] || entry.reasoningEffort;
        option.title = entry.description || '';
        return option;
      }));
      if (efforts.length) {
        effortSelect.value = efforts.some((entry) => entry.reasoningEffort === preferred) ? preferred : model.defaultReasoningEffort;
        effortSelect.disabled = false;
      } else {
        effortSelect.add(new Option('默认', ''));
        effortSelect.disabled = true;
      }
    };
    renderEfforts(localStorage.getItem(userStorageKey('effort')) || selected.defaultReasoningEffort);
    modelSelect.onchange = () => {
      localStorage.setItem(userStorageKey('model'), modelSelect.value);
      const model = availableModels.find((item) => item.id === modelSelect.value);
      renderEfforts(model?.defaultReasoningEffort);
      localStorage.setItem(userStorageKey('effort'), effortSelect.value);
    };
    effortSelect.onchange = () => localStorage.setItem(userStorageKey('effort'), effortSelect.value);
  } catch (error) {
    modelSelect.replaceChildren(new Option('暂不可用', ''));
    effortSelect.replaceChildren(new Option('默认', ''));
    $('#hint').textContent = '暂时无法加载模型，请稍后重试。';
    $('#hint').classList.add('error');
  }
}

function getUsageWindows(payload) {
  const snapshots = payload.rateLimits?.rateLimitsByLimitId || {};
  const snapshot = snapshots.codex || Object.values(snapshots).find((value) => value?.limitId === 'codex') || payload.rateLimits?.rateLimits;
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
  renderUsageWindow('five', null);
  renderUsageWindow('week', null);
  updateQuotaStatus(message);
}

function loadUsageStatus(forceRefresh = false) {
  if (!currentUser) return Promise.resolve();
  if (usageRefreshRequest) return usageRefreshRequest;
  const button = $('#usage-refresh');
  button.disabled = true;
  $('#workspace-usage').disabled = true;
  usageRefreshRequest = (async () => {
    try {
      const response = await fetch(`/api/status${forceRefresh ? '?refresh=1' : ''}`, { cache: 'no-store' });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || '额度暂不可用');
      if (!currentUser) return;
      const { fiveHour, weekly } = getUsageWindows(result);
      const noFiveHourWindow = !fiveHour && weekly;
      renderUsageWindow('five', fiveHour, noFiveHourWindow ? '当前没有此时段' : '暂不可用');
      renderUsageWindow('week', weekly, '暂不可用');
      const updatedAt = Number(result.fetchedAt) || Date.now();
      usageUpdatedAt = updatedAt;
      updateQuotaStatus(`更新于 ${new Date(updatedAt).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })} · 每分钟自动更新`);
    } catch {
      if (currentUser && usageUpdatedAt) {
        updateQuotaStatus(`刷新失败 · 上次更新于 ${new Date(usageUpdatedAt).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })}`);
      } else if (currentUser) renderUsageUnavailable();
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
  void loadUsageStatus();
  if (!usageRefreshTimer) usageRefreshTimer = setInterval(() => { if (!document.hidden) void loadUsageStatus(); }, 60_000);
}

function stopUsagePolling() {
  clearInterval(usageRefreshTimer);
  usageRefreshTimer = null;
  usageUpdatedAt = null;
  $('#usage-details').hidden = true;
  $('#usage-details').open = false;
  renderUsageUnavailable('登录后查看额度');
}

$('#usage-refresh').addEventListener('click', (event) => { event.preventDefault(); void loadUsageStatus(true); });
document.addEventListener('visibilitychange', () => { if (!document.hidden && currentUser) void loadUsageStatus(); });
document.addEventListener('click', (event) => { if (!event.target.closest('#usage-details')) $('#usage-details').open = false; });

function selectAuthMode(mode) {
  authMode = mode;
  const registering = mode === 'register';
  $('#auth-code-row').hidden = !registering;
  $('#auth-code').required = registering;
  $('#auth-username').autocomplete = registering ? 'username' : 'username';
  $('#auth-password').autocomplete = registering ? 'new-password' : 'current-password';
  $('#auth-heading').textContent = registering ? '创建你的账户' : '欢迎回来';
  $('#auth-eyebrow').textContent = registering ? '创建账户' : '账户登录';
  $('#auth-subtitle').textContent = registering ? '填写信息，开始记录灵感与计划。' : '登录后继续你的对话与工作。';
  $('#auth-submit').textContent = registering ? '创建账户' : '登录';
  $('#auth-error').hidden = true;
  document.querySelectorAll('[data-auth-mode]').forEach((button) => button.classList.toggle('active', button.dataset.authMode === mode));
}

async function enterWorkspace(user) {
  currentUser = user;
  activeConversationId = localStorage.getItem(userStorageKey('activeConversationId'));
  const name = user.name || user.username;
  $('#profile-name').textContent = name;
  $('#profile-email').textContent = user.username || '已登录';
  $('#profile-avatar').textContent = Array.from(name)[0]?.toUpperCase() || 'C';
  $('#auth-screen').hidden = true;
  $('#app').classList.remove('auth-locked');
  $('#workspace-user').textContent = user.username || user.name;
  $('#workspace-avatar').textContent = $('#profile-avatar').textContent;
  showWorkspacePage(location.pathname === '/workspace', { updateHistory: false });
  startUsagePolling();
  await Promise.all([loadModels(), loadConversationHistory()]);
  if (!workspaceView.hidden) syncWorkspacePreferences();
}

async function initializeAuth() {
  try {
    const response = await fetch('/api/auth/me', { cache: 'no-store' });
    const result = await response.json();
    if (result.user) await enterWorkspace(result.user);
    else $('#auth-screen').hidden = false;
  } catch {
    $('#auth-screen').hidden = false;
    $('#auth-error').textContent = '暂时无法连接，请刷新页面重试。';
    $('#auth-error').hidden = false;
  }
}

document.querySelectorAll('[data-auth-mode]').forEach((button) => button.addEventListener('click', () => selectAuthMode(button.dataset.authMode)));
$('#auth-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const submit = $('#auth-submit'); const error = $('#auth-error');
  error.hidden = true; submit.disabled = true;
  const body = { username: $('#auth-username').value, password: $('#auth-password').value };
  if (authMode === 'register') body.registrationCode = $('#auth-code').value;
  try {
    const response = await fetch(`/api/auth/${authMode}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || '登录失败');
    $('#auth-form').reset();
    await enterWorkspace(result.user);
  } catch (err) {
    error.textContent = err.message;
    error.hidden = false;
  } finally { submit.disabled = false; }
});
$('#logout').addEventListener('click', async () => {
  if (busy || uploadingCount || historyLoading || !(await flushHistory())) return;
  const response = await fetch('/api/auth/logout', { method: 'POST' }).catch(() => null);
  if (!response?.ok) return;
  stopUsagePolling();
  currentUser = null; conversations = []; activeConversation = null; activeConversationId = null; codexSessionId = null;
  runningConversationIds.clear();
  historyListRequest?.abort();
  clearTimeout(historySearchTimer);
  historyNextOffset = null;
  workspaceRequest?.abort();
  workspaceStats = null;
  drafts.clear();
  input.value = '';
  $('#history-search').value = '';
  selectedAttachments = []; renderAttachmentList();
  messages.replaceChildren(); $('#history').replaceChildren(); $('#auth-screen').hidden = false; $('#app').classList.add('auth-locked');
  $('#auth-form').reset(); selectAuthMode('login');
});

function keepBottom() { scroll.scrollTop = scroll.scrollHeight; }
function setBusy(value) {
  busy = value;
  $('#send').classList.toggle('hidden', value);
  $('#stop').classList.toggle('hidden', !value);
  $('#send').disabled = value || uploadingCount > 0 || historyLoading;
  $('#attach-button').disabled = value || uploadingCount > 0 || historyLoading;
  $('#new-chat').disabled = value || uploadingCount > 0 || historyLoading;
  $('#reset').disabled = $('#new-chat').disabled;
  for (const button of $('#history').querySelectorAll('button')) button.disabled = $('#new-chat').disabled;
  $('#stop').disabled = !runningTurn;
}
function userMessage(text, persist = true, attachments = []) {
  const row = document.createElement('article');
  row.className = 'message user';
  const card = document.createElement('div'); card.className = 'user-message-card';
  const bubble = document.createElement('div'); bubble.className = 'user-bubble'; bubble.textContent = text;
  card.append(bubble);
  if (attachments.length) {
    const list = document.createElement('div'); list.className = 'user-attachment-list';
    for (const attachment of attachments) {
      const chip = attachmentControl(attachment);
      chip.className = 'user-attachment';
      const icon = document.createElement('span'); icon.className = 'user-attachment-icon'; icon.textContent = attachment.mime?.startsWith('image/') ? '▧' : '▤';
      const details = document.createElement('span'); details.className = 'user-attachment-details';
      const name = document.createElement('strong'); name.className = 'user-attachment-name'; name.textContent = attachment.name;
      const kind = document.createElement('small'); kind.textContent = attachment.mime?.startsWith('image/') ? '图片附件' : `${(attachment.extension || '').replace('.', '').toUpperCase() || '文件'} 附件`;
      details.append(name, kind); chip.append(icon, details); list.append(chip);
    }
    card.append(list);
  }
  row.append(card);
  messages.append(row);
  if (persist && activeConversation) {
    activeConversation.messages.push({ role: 'user', text, attachments });
  }
}
function createConversationId() {
  if (typeof globalThis.crypto?.randomUUID === 'function') return globalThis.crypto.randomUUID();
  const bytes = new Uint8Array(16);
  let filled = false;
  try {
    if (typeof globalThis.crypto?.getRandomValues === 'function') { globalThis.crypto.getRandomValues(bytes); filled = true; }
  } catch {}
  if (!filled) for (let index = 0; index < bytes.length; index++) bytes[index] = Math.floor(Math.random() * 256);
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
function assistantMessage(record = null, running = true) {
  const row = $('#assistant-template').content.firstElementChild.cloneNode(true);
  const activity = document.createElement('details'); activity.className = 'activity running';
  activity.innerHTML = '<summary class="activity-header"><span class="spark">✧</span><span class="activity-label">正在准备</span><span class="activity-count"></span><span class="activity-duration"></span><span class="chevron">›</span></summary><div class="activity-list"></div>';
  $('.activity-slot', row).append(activity); messages.append(row);
  const view = { row, activity, list: $('.activity-list', activity), answer: $('.answer', row), meta: $('.message-meta', row), steps: new Map(), stepTiming: new Map(), messageParts: new Map(), record, activityElapsedMs: 0, activityStartedAt: running ? Date.now() : null, timer: null };
  if (running) view.timer = setInterval(() => updateTimers(view), 100);
  return view;
}
function formatDuration(milliseconds) {
  const seconds = Math.max(0, milliseconds) / 1000;
  if (seconds < 60) return `${Math.floor(seconds)} 秒`;
  const minutes = Math.floor(seconds / 60);
  return `${minutes} 分 ${String(Math.floor(seconds % 60)).padStart(2, '0')} 秒`;
}
function updateTimers(view) {
  const now = Date.now();
  const currentRunMs = view.activityStartedAt === null ? 0 : now - view.activityStartedAt;
  const totalMs = view.activityElapsedMs + currentRunMs;
  $('.activity-duration', view.activity).textContent = totalMs ? formatDuration(totalMs) : '';
  for (const [id, timing] of view.stepTiming) {
    const element = view.steps.get(id);
    if (!element || timing.startedAtMs === null) continue;
    const elapsed = timing.durationMs ?? Math.max(0, (timing.completedAtMs ?? now) - timing.startedAtMs);
    $('.step-duration', element).textContent = formatDuration(elapsed);
  }
}
function friendlyActivity(text) {
  const knownLabels = {
    '正在连接本机 Codex': '正在准备',
    '正在思考和处理': '正在思考',
    '等待你确认': '需要你选择',
    '本轮任务已完成': '已完成',
    '你已拒绝操作，任务已停止': '已取消，任务已停止',
  };
  return knownLabels[text] || text;
}
function friendlyStepTitle(title) {
  const knownTitles = {
    '思考过程': '思考中',
    '执行命令': '执行操作',
    '文件变更': '更新内容',
    '任务计划': '整理步骤',
    '运行错误': '遇到问题',
  };
  if (knownTitles[title]) return knownTitles[title];
  if (String(title).startsWith('调用工具')) return '整理信息';
  return title;
}
function setActivity(view, text, running = true) {
  text = friendlyActivity(text);
  const now = Date.now();
  if (view.activityStartedAt !== null && !running) {
    view.activityElapsedMs += now - view.activityStartedAt;
    view.activityStartedAt = null;
  } else if (view.activityStartedAt === null && running) view.activityStartedAt = now;
  $('.activity-label', view.activity).textContent = text;
  view.activity.classList.toggle('running', running);
  updateTimers(view);
  if (running && !view.timer) view.timer = setInterval(() => updateTimers(view), 100);
  if (!running && view.timer) { clearInterval(view.timer); view.timer = null; updateTimers(view); }
  if (view.record) view.record.activity = text;
}
function addStep(view, id, title, detail = '', status = 'done', incomingTiming = {}) {
  title = friendlyStepTitle(title);
  let step = view.steps.get(id);
  if (!step) {
    step = document.createElement('details'); step.className = 'step';
    const summary = document.createElement('summary');
    const dot = document.createElement('span'); dot.className = 'step-dot';
    const label = document.createElement('span'); label.className = 'step-label';
    const duration = document.createElement('span'); duration.className = 'step-duration';
    summary.append(dot, label, duration); step.append(summary); view.list.append(step); view.steps.set(id, step);
  }
  $('.step-dot', step).textContent = status === 'running' ? '◌' : status === 'error' ? '!' : '✓';
  $('.step-label', step).textContent = title;
  const previousTiming = view.stepTiming.get(id) || {};
  const timing = { ...previousTiming };
  for (const [key, value] of Object.entries(incomingTiming)) if (value !== null && value !== undefined) timing[key] = value;
  if (status === 'running' && timing.startedAtMs == null) timing.startedAtMs = Date.now();
  if (status !== 'running' && timing.startedAtMs != null && timing.durationMs == null) timing.completedAtMs = timing.completedAtMs || Date.now();
  view.stepTiming.set(id, timing);
  updateTimers(view);
  if (view.record) {
    const existing = view.record.steps.find((item) => item.id === id);
    const savedTiming = { startedAtMs: timing.startedAtMs || null, completedAtMs: timing.completedAtMs || null, durationMs: timing.durationMs || null };
    if (existing) Object.assign(existing, { title, detail, status, ...savedTiming });
    else view.record.steps.push({ id, title, detail, status, ...savedTiming });
  }
  let content = $('.step-content', step);
  if (detail) { if (!content) { content = document.createElement('div'); content.className = 'step-content'; step.append(content); } content.textContent = detail; }
  $('.activity-count', view.activity).textContent = `${view.steps.size} 步`;
  keepBottom();
}
function finish(view, label = '已完成') {
  setActivity(view, label, false); view.activity.open = false;
  view.meta.textContent = new Date().toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' });
  if (view.record) view.record.meta = view.meta.textContent;
  keepBottom();
}

function createReplyPlayback(target) {
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  const segmenter = typeof Intl.Segmenter === 'function' ? new Intl.Segmenter(undefined, { granularity: 'grapheme' }) : null;
  let text = '';
  let segments;
  let visible = 0;
  let painted = '';
  let frame = null;
  let previousTime = null;
  let credit = 0;
  const baseSpeed = 34;
  let speed = baseSpeed;
  let onDrained;

  function paint() {
    const prefix = text.slice(0, visible);
    if (prefix === painted) return;
    const follow = scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight < 72;
    renderMarkdown(target, prefix);
    painted = prefix;
    if (follow) scroll.scrollTo({ top: scroll.scrollHeight, behavior: 'instant' });
  }

  function settle() {
    previousTime = null;
    credit = 0;
    speed = baseSpeed;
    onDrained?.();
    onDrained = undefined;
  }

  function showRemaining() {
    if (frame !== null) cancelAnimationFrame(frame);
    frame = null;
    visible = text.length;
    paint();
    settle();
  }

  function tick(time) {
    frame = null;
    if (reducedMotion.matches || document.hidden) {
      showRemaining();
      return;
    }
    const elapsed = previousTime === null ? 16 : Math.min(time - previousTime, 32);
    previousTime = time;
    const targetSpeed = Math.min(118, baseSpeed + (text.length - visible) * 0.35);
    speed += (targetSpeed - speed) * (1 - Math.exp(-elapsed / 145));
    // Limit each frame so slow frames and large network chunks never cause a jump.
    credit = Math.min(2, credit + speed * elapsed / 1000);

    while (credit >= 1 && visible < text.length) {
      const segment = segments?.containing(visible);
      visible = segment
        ? segment.index + segment.segment.length
        : visible + (text.codePointAt(visible) > 0xffff ? 2 : 1);
      credit--;
    }
    paint();
    if (visible < text.length) frame = requestAnimationFrame(tick);
    else settle();
  }

  function onVisibilityChange() {
    if (document.hidden && frame !== null) showRemaining();
  }
  document.addEventListener('visibilitychange', onVisibilityChange);
  return {
    seed(nextText) {
      text = nextText;
      showRemaining();
    },
    update(nextText) {
      if (nextText === text) return;
      text = nextText;
      segments = segmenter?.segment(text);
      visible = Math.min(visible, text.length);
      if (reducedMotion.matches || document.hidden) showRemaining();
      else if (frame === null) frame = requestAnimationFrame(tick);
    },
    drain() {
      return frame === null ? Promise.resolve() : new Promise(resolve => { onDrained = resolve; });
    },
    dispose() {
      document.removeEventListener('visibilitychange', onVisibilityChange);
      if (frame !== null) cancelAnimationFrame(frame);
      frame = null;
      settle();
    },
  };
}

function renderMessageParts(view) {
  const text = [...view.messageParts.values()].filter(Boolean).join('\n\n');
  view.playback.update(text);
  if (view.record) view.record.text = text;
}
function eventDetail(item) {
  const typeMap = { agentMessage: 'agent_message', commandExecution: 'command_execution', fileChange: 'file_change', mcpToolCall: 'mcp_tool_call', webSearch: 'web_search', todoList: 'todo_list', imageGeneration: 'image_generation' };
  const type = typeMap[item.type] || item.type;
  if (type === 'agent_message') return ['回复', item.text || ''];
  if (type === 'reasoning') {
    const summary = Array.isArray(item.summary) ? item.summary.map((part) => part.text || part.summary || '').filter(Boolean).join('\n') : item.summary;
    const content = Array.isArray(item.content) ? item.content.map((part) => part.text || '').filter(Boolean).join('\n') : item.content;
    return ['思考中', summary || content || item.text || '正在整理思路。'];
  }
  if (type === 'command_execution') return ['执行操作', [item.command && `操作内容：${item.command}`, item.cwd && `位置：${item.cwd}`, item.aggregatedOutput || item.aggregated_output, (item.exitCode ?? item.exit_code) != null && `结果：${item.exitCode ?? item.exit_code}`].filter(Boolean).join('\n\n')];
  if (type === 'mcp_tool_call') {
    const toolName = String(item.tool || '');
    const title = /search|browser|web/i.test(toolName) ? '查找资料' : /file|read/i.test(toolName) ? '查看内容' : '整理信息';
    return [title, JSON.stringify({ arguments: item.arguments, result: item.result, error: item.error }, null, 2)];
  }
  if (type === 'web_search') return ['查找资料', item.query || ''];
  if (type === 'image_generation') return ['生成图片', item.prompt || item.description || ''];
  if (type === 'file_change') return ['更新内容', JSON.stringify(item.changes || item, null, 2)];
  if (type === 'todo_list') return ['整理步骤', JSON.stringify(item.items || item, null, 2)];
  if (type === 'error') return ['遇到问题', item.message || ''];
  return ['处理内容', JSON.stringify(item, null, 2)];
}
function showApproval(view, approval) {
  const { requestId, method, params = {} } = approval;
  const card = document.createElement('section'); card.className = 'plan-card approval-card';
  const isFile = method === 'item/fileChange/requestApproval';
  const isPermissions = method === 'item/permissions/requestApproval';
  const title = isFile ? '准备更新文件' : isPermissions ? '需要访问更多内容' : '准备进行一项操作';
  const permissionDetails = [];
  const fileSystem = params.permissions?.fileSystem;
  for (const entry of fileSystem?.entries || []) {
    const target = entry.path?.path || entry.path?.pattern || entry.path?.value?.kind || '相关内容';
    permissionDetails.push(`${entry.access === 'write' ? '修改' : entry.access === 'read' ? '查看' : '访问'}：${target}`);
  }
  for (const target of fileSystem?.write || []) permissionDetails.push(`修改：${target}`);
  for (const target of fileSystem?.read || []) permissionDetails.push(`查看：${target}`);
  if (params.permissions?.network?.enabled) permissionDetails.push('访问网络');
  const detail = [params.command && `操作内容：${params.command}`, params.cwd && `位置：${params.cwd}`, params.grantRoot && `涉及位置：${params.grantRoot}`, ...permissionDetails].filter(Boolean).join('\n');
  const decisions = Array.isArray(params.availableDecisions) ? params.availableDecisions : [];
  const approvedDecision = isPermissions ? 'accept' : decisions.includes('accept') ? 'accept' : decisions.includes('acceptForSession') ? 'acceptForSession' : 'accept';
  const rejectedDecision = decisions.includes('decline') ? 'decline' : decisions.includes('cancel') ? 'cancel' : 'decline';
  const rejectedLabel = rejectedDecision === 'cancel' ? '停止任务' : '暂不';
  const acceptedLabel = approvedDecision === 'acceptForSession' ? '记住此选择' : isPermissions ? '允许这次' : '继续';
  setActivity(view, '需要你选择', false);
  card.innerHTML = `<div class="plan-head">${title}<span>${isPermissions ? '仅对当前任务有效' : '选择如何继续'}</span></div><div class="plan-main"><p class="approval-summary"></p>${detail ? '<details class="approval-expand"><summary>查看操作内容</summary><p class="approval-detail"></p></details>' : ''}<div class="plan-actions"><button class="primary" type="button">${acceptedLabel}</button><button type="button">${rejectedLabel}</button></div></div>`;
  $('.approval-summary', card).textContent = params.reason || (isFile ? '将应用本次生成的文件修改。' : isPermissions ? '此操作需要访问当前任务之外的内容。' : '即将执行一项操作。');
  if (detail) $('.approval-detail', card).textContent = detail;
  $('.activity-slot', view.row).after(card); keepBottom();
  const buttons = card.querySelectorAll('button');
  return new Promise(resolve => {
    let settled = false;
    const decide = async (decision) => {
      if (settled) return;
      settled = true; buttons.forEach(button => { button.disabled = true; });
      try {
        const response = await fetch('/api/approval', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ requestId, decision }) });
        if (!response.ok) throw new Error('暂时无法保存你的选择，请重试。');
        card.querySelector('.plan-head span').textContent = decision === 'accept' || decision === 'acceptForSession' ? '正在继续' : '这一步已取消';
        card.querySelector('.plan-actions').remove();
        resolve(true);
      } catch (error) {
        settled = false; buttons.forEach(button => { button.disabled = false; });
        card.querySelector('.plan-head span').textContent = error.message || '暂时无法保存你的选择，请重试。';
      }
    };
    buttons[0].onclick = () => decide(approvedDecision);
    buttons[1].onclick = () => decide(rejectedDecision);
    controller.signal.addEventListener('abort', () => { if (!settled) { settled = true; card.remove(); resolve(false); } }, { once: true });
  });
}
async function runCodex(view, prompt, attachments) {
  setActivity(view, '正在准备');
  return fetch('/api/codex', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      prompt,
      sessionId: codexSessionId,
      conversationId: activeConversation.id,
      revision: activeConversation.revision || 0,
      model: $('#model-select').value,
      effort: $('#effort-select').value || undefined,
      attachments,
    }),
    signal: controller.signal,
  });
}

async function readCodexStream(view, response) {
  if (!response.ok) throw new Error((await response.json().catch(() => ({}))).error || `请求失败（${response.status}）`);
  const reader = response.body.getReader(); const decoder = new TextDecoder(); let buffer = ''; let doneReceived = false; let interrupted = false;
  let streamError;
  while (true) {
    const chunk = await reader.read(); if (chunk.done) break;
    buffer += decoder.decode(chunk.value, { stream: true });
    let boundary;
    while ((boundary = buffer.indexOf('\n\n')) >= 0) {
      const block = buffer.slice(0, boundary); buffer = buffer.slice(boundary + 2);
      const line = block.split('\n').find(part => part.startsWith('data: ')); if (!line) continue;
      const payload = JSON.parse(line.slice(6));
      if (payload.type === 'reply-snapshot') {
        view.messageParts = new Map(payload.parts);
        const text = [...view.messageParts.values()].filter(Boolean).join('\n\n');
        view.record.text = text;
        view.playback.seed(text);
        continue;
      }
      if (payload.type === 'thread-name') {
        if (activeConversation && activeConversation.threadId === payload.threadId && payload.name) {
          activeConversation.title = payload.name.slice(0, 120);
          $('#chat-title').textContent = activeConversation.title;
          const entry = conversations.find(item => item.id === activeConversation.id);
          if (entry) entry.title = activeConversation.title;
          renderHistory();
        }
        continue;
      }
      if (payload.type === 'session') {
        codexSessionId = payload.sessionId;
        activeConversation.threadId = codexSessionId;
        continue;
      }
      if (payload.type === 'approval') { void showApproval(view, payload); continue; }
      if (payload.type === 'delta') {
        const previous = view.messageParts.get(payload.itemId) || '';
        view.messageParts.set(payload.itemId, previous + payload.delta);
        renderMessageParts(view);
        continue;
      }
      if (payload.type === 'reasoning-delta') {
        const current = view.steps.get(payload.itemId);
        const detail = ($('.step-content', current)?.textContent || '') + payload.delta;
        addStep(view, payload.itemId, '思考过程', detail, 'running');
        setActivity(view, '正在思考');
        continue;
      }
      if (payload.type === 'error') { streamError = new Error(payload.message); continue; }
      if (payload.type === 'done') {
        doneReceived = true;
        if (Number.isSafeInteger(payload.revision)) {
          view.savedRevision = payload.revision;
          activeConversation.revision = payload.revision;
        }
        continue;
      }
      const event = payload.event;
      if (!event) continue;
      if (event.type === 'turn.started') {
        if (event.turnId && codexSessionId) runningTurn = { threadId: codexSessionId, turnId: event.turnId };
        setBusy(true);
        setActivity(view, '正在思考');
      }
      if (event.type === 'turn.interrupted') { interrupted = true; runningTurn = null; setBusy(true); finish(view, '已停止'); continue; }
      if (event.type === 'turn.completed') {
        runningTurn = null;
        setBusy(true);
        setActivity(view, '正在保存回复', false);
      }
      if (event.type === 'turn.failed' || event.type === 'error') {
        streamError = new Error(event.error?.message || event.message || '请求暂时没有完成。');
        continue;
      }
      if (!event.item) continue;
      const item = event.item;
      if (item.type === 'userMessage' || item.type === 'user_message') continue;
      const [title, detail] = eventDetail(item);
      if (item.type === 'agentMessage' || item.type === 'agent_message') {
        if (item.text) { view.messageParts.set(item.id, item.text); renderMessageParts(view); }
        continue;
      }
      const running = !['item/completed', 'item.completed'].includes(event.type);
      const error = item.status === 'failed' || item.status === 'declined' || item.type === 'error';
      addStep(view, item.id || `${item.type}-${view.steps.size}`, title, detail, error ? 'error' : running ? 'running' : 'done', {
        startedAtMs: item.startedAtMs,
        completedAtMs: item.completedAtMs,
        durationMs: item.durationMs ?? item.duration_ms,
      });
      setActivity(view, running ? (title === '思考中' ? '正在思考' : `正在${title}`) : '正在继续');
    }
  }
  if (streamError) throw streamError;
  if (!doneReceived) throw new Error('连接提前中断，已生成的内容可在历史中查看。');
  if (view.record) view.record.status = interrupted ? 'interrupted' : 'completed';
  if (view.record.text) await view.playback.drain();
  else {
    view.record.text = interrupted ? '已停止生成。' : '这次没有生成文字内容。';
    renderMarkdown(view.answer, view.record.text);
  }
  if (!interrupted) finish(view);
  if (!interrupted && !view.steps.size) view.activity.remove();
}
async function reconnectReply(view) {
  const id = activeConversation.id;
  await followReply(view, () => fetch(`/api/codex/stream?conversationId=${encodeURIComponent(id)}`, {
    cache: 'no-store',
    signal: controller.signal,
  }));
}

async function send(text) {
  text = text.trim();
  if (!text && selectedAttachments.length) text = '请查看附件并帮助我处理。';
  if (!text || busy || uploadingCount || historyLoading || !currentUser) return;
  const attachments = selectedAttachments.slice();
  selectedAttachments = []; renderAttachmentList();
  drafts.delete(activeConversationId);
  $('#welcome').classList.add('hidden'); input.value = ''; input.style.height = 'auto';
  if (!activeConversation) {
    activeConversation = { id: createConversationId(), threadId: codexSessionId, title: text.slice(0, 64), createdAt: Date.now(), messages: [] };
    activeConversationId = activeConversation.id;
    if (!$('#history-search').value.trim()) {
      const { id, title, createdAt } = activeConversation;
      conversations.unshift({ id, title, createdAt });
    }
  } else if (!activeConversation.messages.length) activeConversation.title = text.slice(0, 64);
  rememberSelection();
  $('#chat-title').textContent = activeConversation.title;
  setBusy(true);
  userMessage(text, true, attachments);
  const record = { role: 'assistant', text: '', activity: '正在准备', steps: [], meta: '', status: 'running', attachments: [] };
  activeConversation.messages.push(record); renderHistory();
  const view = assistantMessage(record);
  await followReply(view, () => runCodex(view, text, attachments));
}

async function followReply(view, openConnection) {
  const { record } = view;
  const conversationId = activeConversationId;
  let refreshHistory = false;
  view.playback = createReplyPlayback(view.answer);
  controller = new AbortController();
  setBusy(true);
  keepBottom();
  try {
    const response = await openConnection();
    if (response.status === 204) {
      refreshHistory = true;
      runningConversationIds.delete(conversationId);
    } else {
      await readCodexStream(view, response);
    }
  }
  catch (error) {
    await view.playback.drain();
    const saved = view.savedRevision !== undefined;
    finish(view, saved ? '暂时没有完成' : '回复连接已断开');
    record.errorDetail = error.message;
    if (saved) {
      record.status = 'error';
      if (!record.text) record.text = '这次没有完成，请稍后重试。';
    }
    const note = document.createElement('p');
    note.className = 'error';
    note.textContent = saved ? '这次没有完成，请稍后重试。' : '暂时无法显示后续回复，刷新页面可查看最新进度。';
    view.answer.append(note);
    appendErrorDetails(view.answer, record.errorDetail);
  } finally {
    view.playback.dispose();
    controller?.abort();
    controller = null;
    runningTurn = null;
    if (view.savedRevision !== undefined) {
      runningConversationIds.delete(conversationId);
      queueConversationSave();
      await flushHistory();
    }
    if (record.text) addReplyCopy(view, record.text);
    setBusy(false);
    keepBottom();
    if (workspaceView.hidden && !attachmentDialog.open) input.focus();
    if (!workspaceView.hidden) void loadWorkspaceSummary();
  }
  if (refreshHistory) await loadConversationHistory();
  else if (view.savedRevision !== undefined) void loadHistoryPage();
}
form.addEventListener('submit', event => { event.preventDefault(); send(input.value); });
input.addEventListener('keydown', event => { if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) { event.preventDefault(); form.requestSubmit(); } });
input.addEventListener('input', () => { input.style.height = 'auto'; input.style.height = `${Math.min(input.scrollHeight, 140)}px`; });
$('#stop').addEventListener('click', async () => {
  const turn = runningTurn;
  if (!turn) return;
  const button = $('#stop');
  button.disabled = true;
  try {
    const response = await fetch('/api/codex/stop', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(turn),
    });
    if (!response.ok) throw new Error('停止失败');
  } catch {
    if (runningTurn !== turn) return;
    $('#hint').textContent = '暂时无法停止，请重试。';
    $('#hint').classList.add('error');
    button.disabled = false;
  }
});
function reset() {
  if (busy || uploadingCount || historyLoading) return;
  if (!workspaceView.hidden) showWorkspacePage(false);
  if (activeConversationId) saveDraft();
  codexSessionId = null; activeConversation = null; activeConversationId = null;
  rememberSelection(); renderHistory(); messages.replaceChildren();
  $('#welcome').classList.remove('hidden'); $('#chat-title').textContent = '新对话';
  restoreDraft(); input.focus(); $('#sidebar').classList.remove('open');
}
function saveDraft() {
  if (input.value || selectedAttachments.length) {
    drafts.set(activeConversationId, { text: input.value, attachments: selectedAttachments });
  } else drafts.delete(activeConversationId);
}
function restoreDraft() {
  const draft = drafts.get(activeConversationId);
  input.value = draft?.text || '';
  selectedAttachments = draft?.attachments || [];
  renderAttachmentList();
  input.dispatchEvent(new Event('input'));
}
function syncWorkspacePreferences() {
  for (const [sourceId, targetId] of [['model-select', 'workspace-model'], ['effort-select', 'workspace-effort']]) {
    const source = $(`#${sourceId}`);
    const target = $(`#${targetId}`);
    target.replaceChildren(...Array.from(source.options, option => option.cloneNode(true)));
    target.value = source.value;
    target.disabled = source.disabled;
  }
}
function showWorkspacePage(visible, { updateHistory = true, focus = false } = {}) {
  if (!currentUser) return;
  const path = visible ? '/workspace' : '/';
  if (updateHistory && location.pathname !== path) window.history.pushState(null, '', path);
  workspaceView.hidden = !visible;
  $('#chat-view').hidden = visible;
  $('#chat-title').hidden = visible;
  $('#chat-title-divider').hidden = visible;
  const nav = $('#nav-home');
  if (visible) nav.setAttribute('aria-current', 'page');
  else nav.removeAttribute('aria-current');
  $('#sidebar').classList.remove('open');
  document.title = visible ? '我的空间 · Codex 助手' : 'Codex 助手';
  if (visible) {
    syncWorkspacePreferences();
    void loadWorkspaceSummary();
    if (focus) $('#workspace-title').focus();
  } else {
    workspaceRequest?.abort();
    if (focus) input.focus();
    if (!activeConversation && activeConversationId) void openConversation(activeConversationId, { focus });
  }
}

function renderWorkspaceSummary(summary, notice = '') {
  $('#space-conversations').textContent = summary ? formatCount.format(summary.conversations) : '—';
  $('#space-prompts').textContent = summary ? formatCount.format(summary.prompts) : '—';
  $('#space-attachments').textContent = summary ? formatCount.format(summary.attachments) : '—';
  const measured = summary?.measuredTurns > 0;
  const writeValue = (id, number) => { $(`#${id}`).textContent = measured ? formatCount.format(number) : '—'; };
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
  if (usageSum) composition.firstElementChild.style.width = `${100 * summary.usage.inputTokens / usageSum}%`;
  const coverage = measured ? `近 ${workspaceDays} 天 · ${formatCount.format(summary.measuredTurns)} 轮有用量记录` : `近 ${workspaceDays} 天 · 暂无用量记录`;
  $('#space-coverage').textContent = notice || (summary?.unmeasuredTurns
    ? `${coverage}。较早或未上报用量的回复不计入。` : coverage);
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

  const largestDay = Math.max(1, ...summary.daily.map(day => day.inputTokens + day.outputTokens));
  let selected;
  for (const day of summary.daily) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'space-chart-day';
    const date = day.date.slice(5).replace('-', '/');
    const usage = day.measuredTurns
      ? `上行 ${formatCount.format(day.inputTokens)} · 下行 ${formatCount.format(day.outputTokens)} token · ${day.measuredTurns} 轮`
      : '无记录';
    const label = `${date} · ${usage}`;
    button.setAttribute('aria-label', label);
    button.title = label;
    const bar = document.createElement('span');
    bar.className = 'space-chart-bar';
    const volume = day.inputTokens + day.outputTokens;
    bar.style.height = `${volume > 0 ? Math.max(3, volume / largestDay * 100) : 0}%`;
    bar.style.setProperty('--input-share', `${volume > 0 ? day.inputTokens / volume * 100 : 0}%`);
    const caption = document.createElement('small');
    caption.textContent = date;
    button.append(bar, caption);
    button.addEventListener('mouseenter', () => { detail.textContent = label; });
    button.addEventListener('focus', () => { detail.textContent = label; });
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
  if (!currentUser || workspaceView.hidden) return;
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
    if (!request.signal.aborted) renderWorkspaceSummary(previous, previous ? '更新失败，显示上次读取的数据。' : '暂时无法读取用量，请重试。');
  } finally {
    if (workspaceRequest === request) workspaceRequest = null;
  }
}

function exportWorkspaceUsage() {
  if (!workspaceStats?.measuredTurns) return;
  const lines = ['日期,总Token,上行Token（输入）,其中缓存输入Token,下行Token（输出）,其中推理输出Token,已记录轮数'];
  for (const day of workspaceStats.daily) {
    if (!day.measuredTurns) continue;
    lines.push([day.date, day.totalTokens, day.inputTokens, day.cachedInputTokens, day.outputTokens, day.reasoningOutputTokens, day.measuredTurns].join(','));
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
$('#new-chat').addEventListener('click', reset);
$('#reset').addEventListener('click', reset);
$('#nav-home').addEventListener('click', () => showWorkspacePage(true, { focus: true }));
$('#open-workspace').addEventListener('click', () => showWorkspacePage(true, { focus: true }));
$('#close-workspace').addEventListener('click', () => showWorkspacePage(false, { focus: true }));
window.addEventListener('popstate', () => showWorkspacePage(location.pathname === '/workspace', { updateHistory: false }));
document.addEventListener('visibilitychange', () => { if (!document.hidden) void loadWorkspaceSummary(); });
$('#space-export').addEventListener('click', exportWorkspaceUsage);
for (const button of document.querySelectorAll('[data-workspace-days]')) {
  button.addEventListener('click', () => {
    const days = Number(button.dataset.workspaceDays);
    if (days !== workspaceDays) {
      workspaceStats = null;
      workspaceDays = days;
    }
    for (const item of document.querySelectorAll('[data-workspace-days]')) item.setAttribute('aria-pressed', String(item === button));
    void loadWorkspaceSummary();
  });
}
$('#workspace-model').addEventListener('change', event => {
  const select = $('#model-select');
  select.value = event.target.value;
  select.dispatchEvent(new Event('change'));
  syncWorkspacePreferences();
});
$('#workspace-effort').addEventListener('change', event => {
  const select = $('#effort-select');
  select.value = event.target.value;
  select.dispatchEvent(new Event('change'));
});
$('#workspace-usage').addEventListener('click', () => void loadUsageStatus(true));
$('#history-search').addEventListener('input', () => {
  historyListRequest?.abort();
  historyNextOffset = null;
  clearTimeout(historySearchTimer);
  historySearchTimer = setTimeout(() => void loadHistoryPage(), 200);
});
$('#welcome-history').addEventListener('click', () => {
  $('#sidebar').classList.add('open');
  $('#history-search').focus();
});
$('#close-attachment').addEventListener('click', () => attachmentDialog.close());
$('#attachment-image').addEventListener('error', event => {
  event.target.hidden = true;
  $('#attachment-preview-error').hidden = false;
});
attachmentDialog.addEventListener('close', () => $('#attachment-image').removeAttribute('src'));
$('#open-sidebar').addEventListener('click', () => $('#sidebar').classList.add('open')); $('#close-sidebar').addEventListener('click', () => $('#sidebar').classList.remove('open'));
document.addEventListener('keydown', event => { if (currentUser && !attachmentDialog.open && (event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') { event.preventDefault(); reset(); } });

function renderAttachmentList() {
  const container = $('#attachment-row'); container.replaceChildren();
  container.hidden = selectedAttachments.length === 0;
  for (const [index, attachment] of selectedAttachments.entries()) {
    const chip = document.createElement('span'); chip.className = 'attachment-chip';
    const icon = document.createElement('span'); icon.textContent = attachment.mime.startsWith('image/') ? '▧' : '▤';
    const name = document.createElement('span'); name.className = 'attachment-name'; name.textContent = attachment.name;
    const remove = document.createElement('button'); remove.type = 'button'; remove.setAttribute('aria-label', `移除 ${attachment.name}`); remove.textContent = '×';
    remove.onclick = () => { selectedAttachments.splice(index, 1); renderAttachmentList(); };
    chip.append(icon, name, remove); container.append(chip);
  }
}

$('#attach-button').addEventListener('click', () => $('#file-input').click());
async function uploadFiles(files) {
  files = [...files];
  if (!files.length || busy || uploadingCount || historyLoading || !currentUser) return;
  if (selectedAttachments.length + files.length > 5) { $('#hint').textContent = '每条消息最多添加 5 个附件'; return; }
  uploadingCount++;
  $('#hint').textContent = '正在添加附件…'; $('#hint').classList.remove('error'); setBusy(false);
  try {
    for (const file of files) {
      if (file.size > 20 * 1024 * 1024) throw new Error(`${file.name} 超过 20 MB`);
      const response = await fetch('/api/uploads', { method: 'POST', headers: { 'Content-Type': file.type || 'application/octet-stream', 'X-File-Name': encodeURIComponent(file.name), 'X-File-Type': file.type || 'application/octet-stream' }, body: file });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || `无法添加 ${file.name}`);
      selectedAttachments.push(result);
    }
    $('#hint').textContent = 'Enter 发送 · Shift + Enter 换行'; $('#hint').classList.remove('error');
  } catch (error) {
    $('#hint').textContent = error.message;
    $('#hint').classList.add('error');
  } finally {
    uploadingCount--;
    renderAttachmentList();
    setBusy(busy);
  }
}

$('#file-input').addEventListener('change', (event) => {
  const files = [...event.target.files]; event.target.value = '';
  void uploadFiles(files);
});

let fileDragDepth = 0;
const fileDropOverlay = $('#file-drop-overlay');
function hasDraggedFiles(event) {
  return Array.from(event.dataTransfer?.types || []).includes('Files');
}
function updateFileDropOverlay() {
  const title = $('#file-drop-title');
  const description = $('#file-drop-description');
  if (!currentUser) {
    title.textContent = '登录后即可上传';
    description.textContent = '登录后可添加图片和文档';
  } else if (busy || historyLoading) {
    title.textContent = '等当前回复完成';
    description.textContent = '完成后就可以添加附件';
  } else if (uploadingCount) {
    title.textContent = '正在添加附件';
    description.textContent = '请稍等片刻';
  } else {
    title.textContent = '松开即可上传';
    description.textContent = '最多添加 5 个文件，每个不超过 20 MB';
  }
  fileDropOverlay.hidden = false;
}

document.addEventListener('dragenter', event => {
  if (!hasDraggedFiles(event)) return;
  event.preventDefault();
  fileDragDepth++;
  updateFileDropOverlay();
});
document.addEventListener('dragover', event => {
  if (!hasDraggedFiles(event)) return;
  event.preventDefault();
  event.dataTransfer.dropEffect = currentUser && !busy && !uploadingCount && !historyLoading ? 'copy' : 'none';
  if (fileDropOverlay.hidden) updateFileDropOverlay();
});
document.addEventListener('dragleave', event => {
  if (!hasDraggedFiles(event)) return;
  fileDragDepth = Math.max(0, fileDragDepth - 1);
  if (fileDragDepth === 0 || event.relatedTarget === null) {
    fileDragDepth = 0;
    fileDropOverlay.hidden = true;
  }
});
document.addEventListener('drop', event => {
  if (!hasDraggedFiles(event)) return;
  event.preventDefault();
  fileDragDepth = 0;
  fileDropOverlay.hidden = true;
  const files = [...(event.dataTransfer?.files || [])];
  if (!files.length) return;
  if (!currentUser) {
    $('#auth-error').textContent = '登录后即可上传文件。';
    $('#auth-error').hidden = false;
    return;
  }
  if (busy || historyLoading || uploadingCount) {
    $('#hint').textContent = uploadingCount ? '附件正在添加，请稍等。' : '回复完成后即可添加附件。';
    return;
  }
  if (selectedAttachments.length + files.length > 5) {
    $('#hint').textContent = '每条消息最多添加 5 个附件';
    $('#hint').classList.add('error');
    return;
  }
  if (!workspaceView.hidden) showWorkspacePage(false);
  void uploadFiles(files);
});

input.addEventListener('paste', (event) => {
  const images = [...(event.clipboardData?.items || [])]
    .filter((item) => item.kind === 'file' && item.type.startsWith('image/'))
    .map((item) => item.getAsFile()).filter(Boolean);
  if (!images.length) return;
  event.preventDefault();
  const files = images.map((file, index) => new File([file], file.name || `screenshot-${Date.now()}-${index + 1}.png`, { type: file.type }));
  const transfer = new DataTransfer(); files.forEach((file) => transfer.items.add(file));
  const inputElement = $('#file-input'); inputElement.files = transfer.files; inputElement.dispatchEvent(new Event('change'));
});

const accountButton = $('#account-menu-button'); const accountMenu = $('#account-menu');
accountButton.addEventListener('click', () => {
  const open = accountMenu.hidden;
  accountMenu.hidden = !open; accountButton.setAttribute('aria-expanded', String(open));
});
document.addEventListener('click', (event) => {
  if (!event.target.closest('.account-menu-wrap')) { accountMenu.hidden = true; accountButton.setAttribute('aria-expanded', 'false'); }
});

initializeAuth();
