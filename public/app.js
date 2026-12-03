const $ = (selector, root = document) => root.querySelector(selector);
const messages = $('#messages');
const input = $('#input');
const form = $('#form');
const scroll = $('#chat-scroll');
let controller = null;
let busy = false;
let availableModels = [];
let conversations = [];
let currentUser = null;
let authMode = 'login';
let activeConversationId = null;
let activeConversation = null;
let codexSessionId = null;
let historySaveTimer = null;
let selectedAttachments = [];
let uploadingCount = 0;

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
  if (!markdownRenderer) { target.textContent = text; return; }
  target.innerHTML = markdownRenderer.render(text);
  decorateFileCitations(target);
  decorateCodeBlocks(target);
  target.highlightTimer = setTimeout(() => highlightCodeBlocks(target), 180);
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
  const chip = document.createElement('span'); chip.className = 'file-citation';
  const icon = document.createElement('span'); icon.className = 'file-citation-icon'; icon.textContent = '▤';
  const copy = document.createElement('span'); copy.className = 'file-citation-copy';
  const kind = document.createElement('small'); kind.textContent = label;
  const name = document.createElement('strong'); name.textContent = fileName;
  copy.append(kind, name); chip.append(icon, copy);
  return chip;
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
        await navigator.clipboard.writeText(code.textContent || '');
        copy.textContent = '已复制';
        setTimeout(() => { copy.textContent = '复制代码'; }, 1300);
      } catch { copy.textContent = '复制失败'; }
    });
    head.append(label, copy); card.append(head, pre); pre.replaceWith(card);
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

function persistConversations() {
  conversations = conversations.slice(0, 30);
  if (activeConversation) {
    activeConversation.updatedAt = Date.now();
    conversations.sort((a, b) => b.updatedAt - a.updatedAt);
  }
  if (currentUser) localStorage.setItem(userStorageKey('activeConversationId'), activeConversationId || '');
  clearTimeout(historySaveTimer);
  historySaveTimer = setTimeout(() => {
    fetch('/api/conversations', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ conversations }) }).catch(() => {});
  }, 250);
}
async function loadConversationHistory() {
  try {
    const response = await fetch('/api/conversations');
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || '无法读取历史对话');
    conversations = Array.isArray(result.conversations) ? result.conversations : [];
  } catch (error) {
    $('#hint').textContent = `历史记录读取失败：${error.message}`;
    $('#hint').classList.add('error');
  }
  activeConversation = conversations.find((conversation) => conversation.id === activeConversationId)
    || conversations[0] || null;
  activeConversationId = activeConversation?.id || null;
  codexSessionId = activeConversation?.threadId || null;
  renderHistory();
  renderTranscript(activeConversation);
  $('#chat-title').textContent = activeConversation?.title || '新对话';
  if (activeConversation && activeConversationId !== localStorage.getItem(userStorageKey('activeConversationId'))) persistConversations();
}
function renderHistory() {
  const history = $('#history'); history.replaceChildren();
  for (const conversation of conversations) {
    const button = document.createElement('button');
    button.className = `history-item${conversation.id === activeConversationId ? ' selected' : ''}`;
    button.textContent = conversation.title || '新对话';
    button.title = conversation.title || '';
    button.onclick = () => openConversation(conversation.id);
    history.append(button);
  }
  $('.nav-count').textContent = String(conversations.length).padStart(2, '0');
}
function openConversation(id) {
  if (busy) return;
  activeConversationId = id;
  activeConversation = conversations.find((conversation) => conversation.id === id) || null;
  codexSessionId = activeConversation?.threadId || null;
  persistConversations(); renderHistory(); renderTranscript(activeConversation);
  $('#chat-title').textContent = activeConversation?.title || '新对话';
  $('#sidebar').classList.remove('open');
}
function renderTranscript(conversation) {
  messages.replaceChildren();
  const hasMessages = Boolean(conversation?.messages?.length);
  $('#welcome').classList.toggle('hidden', hasMessages);
  if (!hasMessages) return;
  for (const message of conversation.messages) {
    if (message.role === 'user') {
      userMessage(message.text, false, message.attachments || []);
      continue;
    }
    const view = assistantMessage(message, false);
    for (const step of message.steps || []) addStep(view, step.id, step.title, step.detail, step.status, false, { startedAtMs: step.startedAtMs, completedAtMs: step.completedAtMs, durationMs: step.durationMs });
    renderMarkdown(view.answer, message.text || '');
    view.meta.textContent = message.meta || '';
    setActivity(view, message.activity || '本轮任务已完成', false);
    view.activity.open = false;
  }
  keepBottom();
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
    modelSelect.replaceChildren(new Option('模型列表不可用', ''));
    effortSelect.replaceChildren(new Option('不可用', ''));
    $('#hint').textContent = error.message;
    $('#hint').classList.add('error');
  }
}

function selectAuthMode(mode) {
  authMode = mode;
  const registering = mode === 'register';
  $('#auth-code-row').hidden = !registering;
  $('#auth-code').required = registering;
  $('#auth-username').autocomplete = registering ? 'username' : 'username';
  $('#auth-password').autocomplete = registering ? 'new-password' : 'current-password';
  $('#auth-heading').textContent = registering ? '创建你的账户' : '欢迎回来';
  $('#auth-eyebrow').textContent = registering ? 'A NEW SPACE OF YOUR OWN' : 'WELCOME BACK';
  $('#auth-subtitle').textContent = registering ? '创建账户，开始使用本机 Codex 工作台。' : '登录后继续你的对话与工作。';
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
  await Promise.all([loadModels(), loadConversationHistory()]);
}

async function initializeAuth() {
  try {
    const response = await fetch('/api/auth/me', { cache: 'no-store' });
    const result = await response.json();
    if (result.user) await enterWorkspace(result.user);
    else $('#auth-screen').hidden = false;
  } catch {
    $('#auth-screen').hidden = false;
    $('#auth-error').textContent = '无法连接本地服务，请重新加载页面。';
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
  if (busy) return;
  await fetch('/api/auth/logout', { method: 'POST' }).catch(() => {});
  currentUser = null; conversations = []; activeConversation = null; activeConversationId = null; codexSessionId = null;
  selectedAttachments = []; renderAttachmentList();
  messages.replaceChildren(); $('#history').replaceChildren(); $('#auth-screen').hidden = false; $('#app').classList.add('auth-locked');
  $('#auth-form').reset(); selectAuthMode('login');
});

function keepBottom() { scroll.scrollTop = scroll.scrollHeight; }
function setBusy(value) {
  busy = value;
  $('#send').classList.toggle('hidden', value);
  $('#stop').classList.toggle('hidden', !value);
  $('#send').disabled = value || uploadingCount > 0;
  $('#attach-button').disabled = value || uploadingCount > 0;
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
      const chip = document.createElement('span'); chip.className = 'user-attachment';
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
    persistConversations();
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
  activity.innerHTML = '<summary class="activity-header"><span class="spark">✧</span><span class="activity-label">正在连接 Codex</span><span class="activity-count"></span><span class="activity-duration"></span><span class="chevron">›</span></summary><div class="activity-list"></div>';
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
function setActivity(view, text, running = true) {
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
  if (view.record) { view.record.activity = text; persistConversations(); }
}
function addStep(view, id, title, detail = '', status = 'done', persist = true, incomingTiming = {}) {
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
    if (persist) persistConversations();
  }
  let content = $('.step-content', step);
  if (detail) { if (!content) { content = document.createElement('div'); content.className = 'step-content'; step.append(content); } content.textContent = detail; }
  $('.activity-count', view.activity).textContent = `${view.steps.size} 步`;
  keepBottom();
}
function finish(view, label = '本轮任务已完成') {
  setActivity(view, label, false); view.activity.open = false;
  view.meta.textContent = new Date().toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' });
  if (view.record) view.record.meta = view.meta.textContent;
  persistConversations(); keepBottom();
}
function renderMessageParts(view) {
  const text = [...view.messageParts.values()].filter(Boolean).join('\n\n');
  if (view.renderFrame) cancelAnimationFrame(view.renderFrame);
  view.renderFrame = requestAnimationFrame(() => { view.renderFrame = null; renderMarkdown(view.answer, text); });
  if (view.record) view.record.text = text;
  persistConversations(); keepBottom();
}
function eventDetail(item) {
  const typeMap = { agentMessage: 'agent_message', commandExecution: 'command_execution', fileChange: 'file_change', mcpToolCall: 'mcp_tool_call', webSearch: 'web_search', todoList: 'todo_list' };
  const type = typeMap[item.type] || item.type;
  if (type === 'agent_message') return ['回复', item.text || ''];
  if (type === 'reasoning') {
    const summary = Array.isArray(item.summary) ? item.summary.map((part) => part.text || part.summary || '').filter(Boolean).join('\n') : item.summary;
    const content = Array.isArray(item.content) ? item.content.map((part) => part.text || '').filter(Boolean).join('\n') : item.content;
    return ['思考过程', summary || content || item.text || 'Codex 完成了一个思考步骤。'];
  }
  if (type === 'command_execution') return ['执行命令', [item.command, item.cwd && `目录：${item.cwd}`, item.aggregatedOutput || item.aggregated_output, (item.exitCode ?? item.exit_code) != null && `退出码：${item.exitCode ?? item.exit_code}`].filter(Boolean).join('\n\n')];
  if (type === 'mcp_tool_call') return [`调用工具 ${item.tool || ''}`.trim(), JSON.stringify({ arguments: item.arguments, result: item.result, error: item.error }, null, 2)];
  if (type === 'web_search') return ['搜索资料', item.query || ''];
  if (type === 'file_change') return ['文件变更', JSON.stringify(item.changes || item, null, 2)];
  if (type === 'todo_list') return ['任务计划', JSON.stringify(item.items || item, null, 2)];
  if (type === 'error') return ['运行错误', item.message || ''];
  return [type, JSON.stringify(item, null, 2)];
}
function showApproval(view, approval) {
  const { requestId, method, params = {} } = approval;
  const card = document.createElement('section'); card.className = 'plan-card approval-card';
  const isFile = method === 'item/fileChange/requestApproval';
  const isPermissions = method === 'item/permissions/requestApproval';
  const title = isFile ? 'Codex 请求应用文件修改' : isPermissions ? 'Codex 请求额外权限' : 'Codex 请求执行命令';
  const permissionDetails = [];
  const fileSystem = params.permissions?.fileSystem;
  for (const entry of fileSystem?.entries || []) {
    const target = entry.path?.path || entry.path?.pattern || entry.path?.value?.kind || '项目路径';
    permissionDetails.push(`${entry.access === 'write' ? '写入' : entry.access === 'read' ? '读取' : '限制'}：${target}`);
  }
  for (const target of fileSystem?.write || []) permissionDetails.push(`写入：${target}`);
  for (const target of fileSystem?.read || []) permissionDetails.push(`读取：${target}`);
  if (params.permissions?.network?.enabled) permissionDetails.push('允许网络访问');
  const detail = [params.command, params.cwd && `工作目录：${params.cwd}`, params.reason, params.grantRoot && `请求写入：${params.grantRoot}`, ...permissionDetails].filter(Boolean).join('\n');
  const decisions = Array.isArray(params.availableDecisions) ? params.availableDecisions : [];
  const approvedDecision = isPermissions ? 'accept' : decisions.includes('accept') ? 'accept' : decisions.includes('acceptForSession') ? 'acceptForSession' : 'accept';
  const rejectedDecision = decisions.includes('decline') ? 'decline' : decisions.includes('cancel') ? 'cancel' : 'decline';
  const rejectedLabel = isPermissions ? '拒绝' : rejectedDecision === 'cancel' ? '拒绝并停止' : '拒绝';
  setActivity(view, '等待你确认', false);
  card.innerHTML = `<div class="plan-head">${title}<span>${isPermissions ? '只对本轮生效' : '操作前需要你确认'}</span></div><div class="plan-main"><p class="approval-detail"></p><div class="plan-actions"><button class="primary" type="button">${isPermissions ? '允许本轮' : approvedDecision === 'acceptForSession' ? '本会话都允许' : '批准一次'}</button><button type="button">${rejectedLabel}</button></div></div>`;
  $('.approval-detail', card).textContent = detail || (isFile ? 'Codex 希望应用本轮生成的文件修改。' : isPermissions ? 'Codex 请求对工作区进行额外访问。' : 'Codex 希望执行一项受权限策略限制的操作。');
  $('.activity-slot', view.row).after(card); keepBottom();
  const buttons = card.querySelectorAll('button');
  return new Promise(resolve => {
    let settled = false;
    const decide = async (decision) => {
      if (settled) return;
      settled = true; buttons.forEach(button => { button.disabled = true; });
      try {
        const response = await fetch('/api/approval', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ requestId, decision }) });
        if (!response.ok) throw new Error((await response.json().catch(() => ({}))).error || '审批提交失败');
        card.querySelector('.plan-head span').textContent = decision === 'accept' ? '已批准，Codex 继续执行' : '已拒绝，Codex 将按结果继续';
        card.querySelector('.plan-actions').remove();
        resolve(true);
      } catch (error) {
        settled = false; buttons.forEach(button => { button.disabled = false; });
        card.querySelector('.plan-head span').textContent = error.message;
      }
    };
    buttons[0].onclick = () => decide(approvedDecision);
    buttons[1].onclick = () => decide(rejectedDecision);
    controller.signal.addEventListener('abort', () => { if (!settled) { settled = true; card.remove(); resolve(false); } }, { once: true });
  });
}
async function runCodex(view, prompt, attachments) {
  setActivity(view, '正在连接本机 Codex');
  const response = await fetch('/api/codex', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ prompt, sessionId: codexSessionId, model: $('#model-select').value, effort: $('#effort-select').value || undefined, attachments }), signal: controller.signal });
  if (!response.ok) throw new Error((await response.json().catch(() => ({}))).error || `请求失败（${response.status}）`);
  const reader = response.body.getReader(); const decoder = new TextDecoder(); let buffer = ''; let doneReceived = false; let interrupted = false;
  while (true) {
    const chunk = await reader.read(); if (chunk.done) break;
    buffer += decoder.decode(chunk.value, { stream: true });
    let boundary;
    while ((boundary = buffer.indexOf('\n\n')) >= 0) {
      const block = buffer.slice(0, boundary); buffer = buffer.slice(boundary + 2);
      const line = block.split('\n').find(part => part.startsWith('data: ')); if (!line) continue;
      const payload = JSON.parse(line.slice(6));
      if (payload.type === 'thread-name') {
        if (activeConversation && activeConversation.threadId === payload.threadId && payload.name) {
          activeConversation.title = payload.name.slice(0, 120);
          $('#chat-title').textContent = activeConversation.title;
          persistConversations(); renderHistory();
        }
        continue;
      }
      if (payload.type === 'session') {
        codexSessionId = payload.sessionId;
        if (activeConversation) { activeConversation.threadId = codexSessionId; persistConversations(); }
        continue;
      }
      if (payload.type === 'approval') { await showApproval(view, payload); continue; }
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
      if (payload.type === 'error') throw new Error(payload.message);
      if (payload.type === 'done') { doneReceived = true; continue; }
      const event = payload.event;
      if (event.type === 'turn.started') setActivity(view, '正在思考和处理');
      if (event.type === 'turn.interrupted') { interrupted = true; finish(view, '你已拒绝操作，任务已停止'); continue; }
      if (event.type === 'turn.failed' || event.type === 'error') throw new Error(event.error?.message || event.message || 'Codex 运行失败');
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
      addStep(view, item.id || `${item.type}-${view.steps.size}`, title, detail, error ? 'error' : running ? 'running' : 'done', true, {
        startedAtMs: item.startedAtMs,
        completedAtMs: item.completedAtMs,
        durationMs: item.durationMs ?? item.duration_ms,
      });
      setActivity(view, running ? `正在${title}` : '正在思考和处理');
    }
  }
  if (!doneReceived) throw new Error('连接提前中断，请重试');
  if (view.record) view.record.status = interrupted ? 'interrupted' : 'completed';
  if (!view.steps.size) view.activity.remove(); else if (!interrupted) finish(view);
  if (!view.answer.textContent) renderMarkdown(view.answer, '本轮没有返回文字结果。');
  view.meta.textContent = 'Codex 本机会话';
}
async function send(text) {
  text = text.trim();
  if (!text && selectedAttachments.length) text = '请查看附件并帮助我处理。';
  if (!text || busy || uploadingCount) return;
  const attachments = selectedAttachments.slice();
  selectedAttachments = []; renderAttachmentList();
  $('#welcome').classList.add('hidden'); input.value = ''; input.style.height = 'auto';
  if (!activeConversation) {
    activeConversation = { id: createConversationId(), threadId: codexSessionId, title: text.slice(0, 64), createdAt: Date.now(), messages: [] };
    activeConversationId = activeConversation.id;
    conversations.unshift(activeConversation);
  } else if (!activeConversation.messages.length) activeConversation.title = text.slice(0, 64);
  $('#chat-title').textContent = activeConversation.title;
  userMessage(text, true, attachments);
  const record = { role: 'assistant', text: '', activity: '正在连接本机 Codex', steps: [], meta: '', status: 'running', attachments: [] };
  activeConversation.messages.push(record); persistConversations(); renderHistory();
  const view = assistantMessage(record);
  controller = new AbortController(); setBusy(true); keepBottom();
  try { await runCodex(view, text, attachments); }
  catch (error) {
    finish(view, error.name === 'AbortError' ? '已停止' : '运行遇到问题');
    record.status = error.name === 'AbortError' ? 'interrupted' : 'error';
    if (error.name !== 'AbortError') { record.text = error.message; const note = document.createElement('p'); note.className = 'error'; note.textContent = error.message; view.answer.append(note); }
    else if (!view.answer.textContent) { record.text = '已停止当前任务。'; renderMarkdown(view.answer, record.text); }
    persistConversations();
  } finally { controller = null; setBusy(false); keepBottom(); input.focus(); }
}
form.addEventListener('submit', event => { event.preventDefault(); send(input.value); });
input.addEventListener('keydown', event => { if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) { event.preventDefault(); form.requestSubmit(); } });
input.addEventListener('input', () => { input.style.height = 'auto'; input.style.height = `${Math.min(input.scrollHeight, 140)}px`; });
$('#stop').addEventListener('click', () => controller?.abort());
document.querySelectorAll('[data-prompt]').forEach(button => button.addEventListener('click', () => send(button.dataset.prompt)));
function reset() {
  if (busy) return;
  codexSessionId = null; activeConversation = null; activeConversationId = null;
  selectedAttachments = []; renderAttachmentList();
  persistConversations(); renderHistory(); messages.replaceChildren();
  $('#welcome').classList.remove('hidden'); $('#chat-title').textContent = '新对话';
  input.value = ''; input.focus(); $('#sidebar').classList.remove('open');
}
$('#new-chat').addEventListener('click', reset); $('#reset').addEventListener('click', reset); $('#nav-home').addEventListener('click', () => $('#sidebar').classList.remove('open'));
$('#open-sidebar').addEventListener('click', () => $('#sidebar').classList.add('open')); $('#close-sidebar').addEventListener('click', () => $('#sidebar').classList.remove('open'));
document.addEventListener('keydown', event => { if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') { event.preventDefault(); reset(); } });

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
$('#file-input').addEventListener('change', async (event) => {
  const files = [...event.target.files]; event.target.value = '';
  if (selectedAttachments.length + files.length > 5) { $('#hint').textContent = '每条消息最多添加 5 个附件'; return; }
  uploadingCount++;
  $('#hint').textContent = '正在添加附件…'; $('#send').disabled = true;
  try {
    for (const file of files) {
      if (file.size > 20 * 1024 * 1024) throw new Error(`${file.name} 超过 20 MB`);
      const response = await fetch('/api/uploads', { method: 'POST', headers: { 'Content-Type': file.type || 'application/octet-stream', 'X-File-Name': encodeURIComponent(file.name), 'X-File-Type': file.type || 'application/octet-stream' }, body: file });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || `无法添加 ${file.name}`);
      selectedAttachments.push(result);
    }
    renderAttachmentList();
    $('#hint').textContent = 'Enter 发送 · Shift + Enter 换行'; $('#hint').classList.remove('error');
  } catch (error) {
    $('#hint').textContent = error.message;
    $('#hint').classList.add('error');
  } finally {
    uploadingCount--;
    $('#send').disabled = busy || uploadingCount > 0;
    $('#attach-button').disabled = busy || uploadingCount > 0;
  }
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
