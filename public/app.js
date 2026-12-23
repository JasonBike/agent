import { createApprovalCard, clearQuestionDrafts } from './questions.js';
import { followFiles } from './review.js';
import { installLibrary } from './library.js';
import { preview, closePreview } from './preview.js';
import { notifyCat, updateMeter, installSelection, installBreakReminder, locate } from './tools.js';
import { activityStep } from './activity.js';
import { createQuestionIndex } from './question-index.js';
import { setCatPose, setWelcome, startReplyCat } from './bilu.js';

const $ = (selector, root = document) => root.querySelector(selector);
const messages = $('#messages');
const input = $('#input');
const form = $('#form');
const scroll = $('#chat-scroll');
const newContent = $('#new-content');
const questions = createQuestionIndex(scroll, jumpToQuestion);
let followingLatest = true;
let lastScrollTop = 0;
let sendAnimation;
const workspaceView = $('#workspace-view');
const sidebar = $('#sidebar');
const compactLayout = window.matchMedia('(max-width: 800px)');
const archiveDirectory = $('#archive-directory');
const attachmentDialog = $('#attachment-dialog');
// Only the selected conversation subscribes to a stream. The server owns the turn.
let activeReply = null;
const pendingStarts = new Map();
const pendingSteers = new Map();
let availableModels = [];
let conversations = [];
let backgroundReplies = new Map();
let statusTimer;
let statusRequest;
let currentUser = null;
let authMode = 'login';
let activeConversationId = null;
let activeConversation = null;
const pendingHistory = new Map();
let historySave = Promise.resolve(true);
let historyLoading = false;
let historyLoadFailed = false;
let historyListRequest = null;
let historyNextOffset = null;
let historySearchTimer = null;
let historyMenuTrigger = null;
let historyDialogAction = null;
let historyActionPending = false;
let archiveListRequest = null;
let archivePreviewRequest = null;
let archiveSearchTimer = null;
let archiveNextOffset = null;
const drafts = new Map();
const unread = new Map();
const newReplyLabel = '有新消息';
let draftQuote = null;
const quoteCard = $('#draft-quote');
function fillQuote(card, quote) {
  const labels = { assistant: '比鲁的回复', user: '我的消息', tool: '执行记录', conversation: '对话片段' };
  $('.quote-source', card).textContent = quote ? labels[quote.source] : '';
  const content = $('.quote-text', card);
  content.textContent = quote?.text || '';
  content.scrollTop = 0;
}
function setDraftQuote(quote) {
  draftQuote = quote || null;
  quoteCard.hidden = !draftQuote;
  fillQuote(quoteCard, draftQuote);
}
function sentQuote(quote) {
  const card = document.createElement('div');
  card.className = 'quote-card';
  card.append($('.quote-body', quoteCard).cloneNode(true));
  card.firstChild.removeAttribute('aria-live');
  fillQuote(card, quote);
  return card;
}
installSelection(quote => {
  setDraftQuote(quote);
  saveDraft();
});
$('#remove-quote').onclick = () => {
  setDraftQuote(null);
  saveDraft();
  input.focus({ preventScroll: true });
};
installBreakReminder();
const library = installLibrary(async file => {
  if (navigationBlocked()) return;
  if (!activeConversation && activeConversationId) {
    const id = activeConversationId;
    await openConversation(id);
    if (activeConversation?.id !== id) return;
  }
  if (activeReply) return showHistoryAction('请先切到空闲对话，或新建对话后引用文件。', true);
  if (selectedAttachments.length >= 5) return showHistoryAction('每条消息最多添加 5 个附件。', true);
  if (!selectedAttachments.some(item => item.id === file.id)) selectedAttachments.push(file);
  closePreview();
  showWorkspacePage(false, {focus:true});
  renderAttachmentList();
  saveDraft();
});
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

const themeDialog = $('#theme-dialog');
const themeOptions = Array.from(themeDialog.querySelectorAll('[data-skin]'));

function applyTheme(name) {
  const selected = themeOptions.find(option => option.dataset.skin === name) || themeOptions[0];
  document.documentElement.dataset.theme = selected.dataset.skin;
  $('#theme-name').textContent = $('.theme-label', selected).textContent;
  for (const option of themeOptions) option.setAttribute('aria-pressed', String(option === selected));
}

applyTheme(document.documentElement.dataset.theme);
for (const trigger of document.querySelectorAll('.theme-trigger')) {
  trigger.addEventListener('click', () => {
    themeDialog.showModal();
    $('[aria-pressed="true"]', themeDialog).focus();
  });
}
for (const option of themeOptions) {
  option.addEventListener('click', () => {
    applyTheme(option.dataset.skin);
    themeDialog.close();
    try {
      localStorage.setItem('bilu:theme', option.dataset.skin);
    } catch {
      showHistoryAction('皮肤已切换，浏览器未能保存偏好。', true);
    }
  });
}
$('#close-theme').addEventListener('click', () => themeDialog.close());
themeDialog.addEventListener('click', event => {
  if (event.target !== themeDialog) return;
  const bounds = themeDialog.getBoundingClientRect();
  if (event.clientX < bounds.left || event.clientX > bounds.right ||
      event.clientY < bounds.top || event.clientY > bounds.bottom) themeDialog.close();
});
window.addEventListener('storage', event => {
  if (event.key === 'bilu:theme' || event.key === null) applyTheme(event.newValue);
});

function makeIcon(name) {
  const icon = document.createElement('i');
  icon.className = `icon-${name}`;
  icon.setAttribute('aria-hidden', 'true');
  return icon;
}

const effortLabels = { none: '关闭', minimal: '最少', low: '轻量', medium: '中等', high: '高', xhigh: '极高', max: '最高', ultra: 'Ultra', persistent: '持续' };
const featuredModelIds = ['gpt-6.3-astra', 'gpt-6.2-sol', 'gpt-6.1-terra', 'gpt-6-luna'];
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
  const position = view.position ?? activeConversation.messages.indexOf(record);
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
      footer.append(replyButton('分享', 'share', () => shareReply(activeConversationId, position)));
    }
  }
  const more = replyButton('更多', 'ellipsis', () => {
    const actions = [];
    if (hasText) actions.push(['引用追问', 'text-quote', () => {
      if (text.length > input.maxLength) return showHistoryAction('回复过长，请选中要引用的部分。');
      setDraftQuote({source:'assistant',text});
      saveDraft();
      input.focus();
    }]);
    if (activeConversation.messages[position-1]?.role === 'user') {
      actions.push(['重新生成','rotate-ccw',()=>rewriteQuestion(row,true)]);
    }
    actions.push([summary ? '接续总结' : '创建分支', 'git-branch', () => startBranch(row, summary)]);
    if (!record.inherited && (record.usage || record.durationMs != null || record.toolCount != null)) {
      actions.push(['执行报告', 'chart-no-axes-column', () => openReport(record)]);
    }
    showActionMenu(more, [actions]);
  });
  more.dataset.conversationMenu = '';
  more.setAttribute('aria-expanded','false');
  more.setAttribute('aria-controls','conversation-menu');
  footer.append(more);
}

async function shareReply(id, position) {
  const dialog = $('#reply-share');
  const preview = $('#reply-share-preview');
  const link = $('#reply-share-url');
  const status = $('#reply-share-status');
  const confirm = $('#reply-share-confirm');
  const revoke = $('#reply-unshare');
  const close = $('#reply-share-close');
  const url = '/api/reply-share?' + new URLSearchParams({ id, position });
  const session = new AbortController();
  function dismiss() {
    session.abort();
    preview.textContent = link.value = '';
    dialog.close();
  }
  link.hidden = revoke.hidden = true;
  confirm.textContent = '生成公开链接';
  confirm.disabled = true;
  status.textContent = '正在读取回答…';
  close.textContent = '取消';
  close.disabled = false;
  close.onclick = dismiss;
  dialog.showModal();
  let revision;
  async function request(method) {
    const changing = method !== 'GET';
    confirm.disabled = revoke.disabled = true;
    if (changing) {
      close.disabled = true;
      status.textContent = '正在处理…';
    }
    try {
      const response = await fetch(url, { method, signal:session.signal,
        ...(method === 'POST' ? {headers:{'Content-Type':'application/json'}, body:JSON.stringify({revision})} : {}) });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || '暂时无法分享。');
      if (session.signal.aborted) return;
      revision = data.revision;
      preview.textContent = data.text;
      link.hidden = revoke.hidden = !data.token;
      link.value = data.token ? new URL('/share/' + data.token, location.origin).href : '';
      confirm.textContent = data.token ? '复制链接' : '生成公开链接';
      close.textContent = data.token ? '完成' : '取消';
      status.textContent = method === 'DELETE' ? '公开链接已撤销。' : '';
    } catch (error) {
      if (!session.signal.aborted) status.textContent = error.message;
    } finally {
      if (!session.signal.aborted) {
        close.disabled = revoke.disabled = false;
        confirm.disabled = revision == null;
      }
    }
  }
  dialog.oncancel = event => { event.preventDefault(); if (!close.disabled) dismiss(); };
  revoke.onclick = () => request('DELETE');
  confirm.onclick = async () => {
    if (link.hidden) return request('POST');
    link.select();
    try { await copyText(link.value); status.textContent = '已复制公开链接。'; }
    catch { status.textContent = '请手动复制上方链接。'; }
  };
  await request('GET');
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
  const icon = makeIcon('file-text');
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
  if (!$('#archive-preview').open && !renderingArchive) {
    const button = document.createElement('button');
    button.type = 'button';
    button.title = '预览或下载';
    button.onclick = () => preview(attachment.name, url);
    return button;
  }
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
    const show = document.createElement('button');
    show.type = 'button';
    show.className = 'code-preview';
    show.textContent = '预览';
    show.onclick = () => preview('比鲁.' + (language || 'txt'), null, code.textContent);
    head.append(label);
    if (!renderingArchive) head.append(show);
    head.append(copy);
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

function queueConversationSave({ conversation, record: reply }) {
  const steps = reply.steps.slice(0, 50).map(step => ({ ...step, detail: step.detail.slice(0, 4000) }));
  pendingHistory.set(conversation.id, {
    revision: conversation.revision, activity: reply.activity, meta: reply.meta, steps,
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
        if (activeConversation?.id === id && activeConversation.revision === details.revision) activeConversation.revision = revision;
      } catch {
        pendingHistory.set(id, details);
      }
    }
    $('#history-save-status').hidden = !pendingHistory.size;
    if (conflict) showHistoryAction('对话已更新，重新打开可查看最新内容。');
    return !pendingHistory.size;
  });
  return historySave;
}
$('#history-save-status').addEventListener('click', () => void flushHistory());
function rememberSelection() {
  localStorage.setItem(userStorageKey('activeConversationId'), activeConversationId || '');
  const url = new URL(location.href);
  if (url.searchParams.has('conversation')) {
    if (activeConversationId) url.searchParams.set('conversation', activeConversationId);
    else url.searchParams.delete('conversation');
    window.history.replaceState(null, '', url);
  }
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
  if (!workspaceView.hidden || !currentUser || activeReply) return;
  if (!activeConversationId && (input.value || draftQuote || selectedAttachments.length)) return;
  const id = activeConversationId ?? conversations[0]?.id;
  if (id) await openConversation(id, { focus: false });
}
function renderHistory() {
  closeConversationMenu();
  const history = $('#history'); history.replaceChildren();
  const query = $('#history-search').value.trim().toLocaleLowerCase();
  let previousGroup;
  for (const conversation of conversations) {
    const group = query ? '搜索结果' : conversation.pinned ? '置顶' : '最近对话';
    if (group !== previousGroup) {
      const heading = document.createElement('h2');
      heading.textContent = group;
      history.append(heading);
      previousGroup = group;
    }
    history.append(historyRow(conversation));
  }
  if (!conversations.length) {
    const empty = document.createElement('p');
    empty.className = 'history-empty';
    empty.textContent = historyListRequest || historyLoading ? '正在加载对话…' : historyLoadFailed ? '暂时无法加载对话' : query ? '没有找到匹配的对话' : '还没有对话';
    empty.prepend(makeIcon(query ? 'search' : 'cat'));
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

function updateHistoryStatus(row) {
  const id = row.dataset.id;
  const status = activeReply?.conversation.id === id
    ? (activeReply.approvals.size ? '待确认' : '生成中')
    : backgroundReplies.get(id) || unread.get(id);
  const badge = $('.reply-status', row);
  badge.hidden = !status;
  badge.textContent = status || '';
  badge.classList.toggle('waiting', status === '待确认');
  badge.classList.toggle('has-reply', status === newReplyLabel);
}

function updateUnread(id, label) {
  if (label) unread.set(id, label);
  else if (!unread.delete(id)) return;
  const opener = $('#open-sidebar');
  const count = [...unread.values()].filter(value => value === newReplyLabel).length;
  opener.classList.toggle('has-reply', count > 0);
  opener.setAttribute('aria-label', count ? `打开侧栏，${count} 个对话有新消息` : '打开侧栏');
  for (const row of document.querySelectorAll('#history .history-row')) {
    if (row.dataset.id === id) updateHistoryStatus(row);
  }
}

let hiddenReply;
document.addEventListener('visibilitychange', () => {
  if (document.hidden || !hiddenReply) return;
  const { id, title } = hiddenReply;
  hiddenReply = null;
  if (unread.get(id) === newReplyLabel) notifyReply(id, title);
});

function notifyReply(id, title) {
  updateUnread(id, newReplyLabel);
  if (document.hidden) {
    hiddenReply = { id, title };
    return;
  }
  notifyCat(`「${(title || '对话').slice(0,16)}」有新消息，点击查看`, () => openConversation(id, { latest: true }));
}

function scheduleReplyStatus() {
  clearTimeout(statusTimer);
  if (backgroundReplies.size) statusTimer = setTimeout(refreshReplyStatus, 2500);
}

async function refreshReplyStatus() {
  if (!currentUser) return;
  statusRequest?.abort();
  const request = new AbortController();
  statusRequest = request;
  try {
    const query = new URLSearchParams();
    for (const id of backgroundReplies.keys()) query.append('watch', id);
    const response = await fetch('/api/codex/runs?' + query, { signal: request.signal });
    if (!response.ok) return;
    const data = await response.json();
    const runs = data.runs || data;
    if (request.signal.aborted) return;
    const next = new Map(runs.map(run => [run.id, run.waiting ? '待确认' : '生成中']));
    for (const id of pendingStarts.keys()) next.set(id, '生成中');
    if (activeReply) next.delete(activeReply.conversation.id);
    for (const { id, status, title } of data.ended || []) {
      if (next.has(id) || !backgroundReplies.has(id) || id === activeConversationId) continue;
      if (status === 'completed') {
        notifyReply(id, title);
        continue;
      }
      const label = { interrupted: '已停止', error: '失败' }[status];
      if (!label) continue;
      updateUnread(id, label);
      notifyCat('「' + (title || '对话').slice(0, 16) + '」' + label + '，点此查看', () => openConversation(id), 'waiting');
    }
    for (const [id, status] of next) {
      if (status === '待确认' && backgroundReplies.get(id) !== status) notifyCat('后台对话需要你确认', () => openConversation(id), 'waiting');
    }
    backgroundReplies = next;
    for (const row of document.querySelectorAll('#history .history-row')) updateHistoryStatus(row);
  } catch (error) {
    if (!request.signal.aborted) console.warn('无法获取后台回复状态', error);
  } finally {
    if (!request.signal.aborted) scheduleReplyStatus();
  }
}

function historyRow(conversation) {
  const row = document.createElement('div');
  const selected = workspaceView.hidden && !conversation.archived && conversation.id === activeConversationId;
  row.className = 'history-row';
  row.classList.toggle('selected', selected);
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'history-item';
  const title = document.createElement('span');
  title.textContent = conversation.title || '新对话';
  if (conversation.excerpt) {
    const snippet = document.createElement('small');
    snippet.textContent = conversation.excerpt.replace(/\s+/g, ' ');
    title.append(snippet);
  }
  const time = document.createElement('time');
  time.textContent = new Date(conversation.updatedAt || conversation.createdAt).toLocaleDateString('zh-CN', { month: 'numeric', day: 'numeric' });
  const badge = document.createElement('small');
  badge.className = 'reply-status';
  button.append(title, badge);
  if (conversation.locked) button.append(makeIcon('lock-keyhole'));
  button.append(time);
  button.title = `${title.textContent} · ${time.textContent}`;
  if (selected) button.setAttribute('aria-current', 'true');
  button.onclick = () => conversation.archived
    ? openArchivedConversation(conversation.id, { query: $('#archive-search').value.trim() })
    : openConversation(conversation.id, { query: $('#history-search').value.trim() });
  const pin = historyIconButton(conversation.pinned ? '取消置顶' : '置顶', conversation.pinned ? 'pin-off' : 'pin');
  pin.classList.toggle('pinned', Boolean(conversation.pinned));
  pin.setAttribute('aria-pressed', String(Boolean(conversation.pinned)));
  pin.onclick = () => void manageHistory(conversation, { pinned: !conversation.pinned });
  const more = historyIconButton(`${title.textContent}的更多操作`, 'ellipsis');
  more.dataset.conversationMenu = '';
  more.setAttribute('aria-expanded', 'false');
  more.setAttribute('aria-controls', 'conversation-menu');
  more.onclick = () => openConversationMenu(conversation, more);
  row.dataset.id = conversation.id;
  for (const control of [button, pin, more]) control.disabled = navigationBlocked();
  row.append(button, pin, more);
  updateHistoryStatus(row);
  return row;
}

function historyIconButton(label, icon) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'history-row-action';
  button.setAttribute('aria-label', label);
  button.title = label;
  button.append(makeIcon(icon));
  return button;
}

function closeConversationMenu(restoreFocus = false) {
  $('#conversation-menu').hidden = true;
  historyMenuTrigger?.setAttribute('aria-expanded', 'false');
  if (restoreFocus) historyMenuTrigger?.focus();
  historyMenuTrigger = null;
}

function openConversationMenu(conversation, trigger) {
  const locked = Boolean(conversation.locked);
  const running = activeReply?.conversation.id === conversation.id || backgroundReplies.has(conversation.id);
  const waitForReply = running && '请等当前回复保存后再操作';
  const groups = [
    [
      [conversation.pinned ? '取消置顶' : '置顶', conversation.pinned ? 'pin-off' : 'pin', () => manageHistory(conversation, { pinned: !conversation.pinned })],
      ['重命名', 'pencil', () => confirmHistoryAction(conversation, 'rename', trigger), locked],
    ],
    [
      [conversation.shareToken ? '复制公开链接' : '公开分享', 'share', () => conversation.shareToken
        ? copyConversationLink(conversation, true) : confirmHistoryAction(conversation, 'share', trigger), !conversation.shareToken && waitForReply],
      ['复制会话链接', 'link', () => copyConversationLink(conversation)],
    ],
    [
      [locked ? '解锁' : '锁定', locked ? 'lock-keyhole-open' : 'lock-keyhole', () => manageHistory(conversation, { locked: !locked })],
    ],
    [
      [conversation.archived ? '恢复到最近' : '归档', conversation.archived ? 'archive-restore' : 'archive', () => manageHistory(conversation, { archived: !conversation.archived }), locked || waitForReply],
      ['删除', 'trash-2', () => confirmHistoryAction(conversation, 'delete', trigger), locked || waitForReply, true],
    ],
  ];
  if (conversation.shareToken) groups[1].push(['撤销公开分享', 'link-2-off', () => manageHistory(conversation, { shared: false })]);
  showActionMenu(trigger, groups);
}

function showActionMenu(trigger, groups) {
  if (historyMenuTrigger === trigger) return closeConversationMenu(true);
  closeConversationMenu();
  const menu = $('#conversation-menu');
  historyMenuTrigger = trigger;
  trigger.setAttribute('aria-expanded', 'true');
  menu.replaceChildren(...groups.map(actions => {
    const group = document.createElement('div');
    group.className = 'conversation-menu-group';
    for (const [label, icon, action, disabled, danger] of actions) {
      const button = document.createElement('button');
      button.type = 'button';
      button.disabled = Boolean(disabled);
      if (disabled) button.title = disabled === true ? '请先解锁这条对话' : disabled;
      button.classList.toggle('danger', Boolean(danger));
      button.append(makeIcon(icon), label);
      button.onclick = () => { closeConversationMenu(true); void action(); };
      group.append(button);
    }
    return group;
  }));
  menu.hidden = false;
  const anchor = trigger.getBoundingClientRect();
  const rect = menu.getBoundingClientRect();
  menu.style.left = `${Math.max(8, Math.min(anchor.left, innerWidth - rect.width - 8))}px`;
  menu.style.top = `${Math.max(8, Math.min(anchor.bottom + 4, innerHeight - rect.height - 8))}px`;
  $('button:not(:disabled)', menu)?.focus({ preventScroll: true });
}

function showHistoryAction(message, error = false) {
  const status = $(archiveDirectory.open && !workspaceView.hidden ? '#archive-action-status' : '#history-action-status');
  status.hidden = false;
  status.textContent = message;
  status.classList.toggle('error', error);
  clearTimeout(status.dismiss);
  status.dismiss = setTimeout(() => { status.hidden = true; }, error ? 6500 : 3500);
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
  share: ['公开分享会话', '生成公开链接', '任何拿到链接的人都能看这份文字副本。副本只包含当前标题和消息文字，可以在会话菜单撤销。'],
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
  if (rename) { field.focus(); field.select(); }
  else $('#conversation-action-cancel').focus();
}

async function manageHistory(conversation, change) {
  if (historyActionPending) return;
  historyActionPending = true;
  updateControls();
  try {
    await pendingStarts.get(conversation.id);
    const response = await fetch(`/api/conversations/${encodeURIComponent(conversation.id)}/settings`, {
      method: change.remove ? 'DELETE' : 'PATCH',
      ...(change.remove ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(change) }),
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || '会话操作失败');
    if (activeConversation?.id === conversation.id) {
      if (change.remove || change.archived === true) reset();
      else {
        // Settings may have been read before a newer reply revision or thread ID.
        const { title, customTitle, locked, pinned, shareToken } = result.conversation;
        Object.assign(activeConversation, { title, customTitle, locked, pinned, shareToken });
        $('#chat-title').textContent = activeConversation.title;
      }
    }
    if (change.remove || change.archived) updateUnread(conversation.id);
    if (change.remove) {
      forgetDraft(conversation.id);
      localStorage.removeItem(userStorageKey('position:' + conversation.id));
      pendingHistory.delete(conversation.id);
      $('#history-save-status').hidden = !pendingHistory.size;
    }
    if (change.shared === true) await copyConversationLink(result.conversation, true);
    else if (change.shared === false) showHistoryAction('已撤销公开分享');
    else if (change.remove) showHistoryAction('已删除会话');
    else if (change.archived !== undefined) showHistoryAction(change.archived ? '已归档，可在「我的空间 → 归档目录」查看' : '已恢复到最近的对话');
    else {
      $('#history-action-status').hidden = true;
      $('#archive-action-status').hidden = true;
    }
    await Promise.all([
      loadHistoryPage(),
      (conversation.archived || change.archived === true) && loadArchivePage(),
    ]);
  } catch (error) {
    showHistoryAction(error.message, true);
  } finally {
    historyActionPending = false;
    updateControls();
  }
}

async function loadArchivePage({ more = false } = {}) {
  if (!currentUser || workspaceView.hidden || !archiveDirectory.open || (more && archiveNextOffset === null)) return;
  archiveListRequest?.abort();
  closeConversationMenu();
  const request = new AbortController();
  archiveListRequest = request;
  const button = $('#archive-more');
  const status = $('#archive-list-status');
  button.disabled = true;
  status.hidden = false;
  status.textContent = '正在加载归档会话…';
  const query = $('#archive-search').value.trim();
  const params = new URLSearchParams({ archived: '1', q: query, offset: more ? String(archiveNextOffset) : '0' });
  try {
    const response = await fetch(`/api/conversations?${params}`, { cache: 'no-store', signal: request.signal });
    if (!response.ok) throw new Error('无法读取归档会话');
    const result = await response.json();
    if (request.signal.aborted) return;
    const list = $('#archive-list');
    const rows = result.conversations.map(historyRow);
    if (more) list.append(...rows);
    else list.replaceChildren(...rows);
    archiveNextOffset = result.nextOffset;
    button.hidden = archiveNextOffset === null;
    status.hidden = Boolean(list.firstElementChild);
    status.textContent = query ? '没有找到匹配的归档会话' : '还没有归档会话';
  } catch {
    if (!request.signal.aborted) status.textContent = '暂时无法加载归档会话';
  } finally {
    if (archiveListRequest === request) {
      archiveListRequest = null;
      button.disabled = false;
    }
  }
}

let renderingArchive = false;
function showArchivedTranscript(conversation) {
  renderingArchive = true;
  const dialog = $('#archive-preview');
  $('#archive-preview-title').textContent = conversation.title;
  const transcript = $('#archive-transcript');
  transcript.replaceChildren();
  for (const message of conversation.messages) {
    const article = document.createElement('article');
    const byline = document.createElement('h3');
    byline.textContent = message.role === 'user' ? '你' : '比鲁';
    const content = document.createElement('div');
    content.className = 'answer';
    if (message.role === 'user') content.textContent = message.text;
    else renderMarkdown(content, message.text);
    article.append(byline);
    if (message.quote) article.append(sentQuote(message.quote));
    article.append(content);
    const attachments = message.attachments || [];
    if (attachments.length) {
      const files = document.createElement('div');
      files.className = 'archive-files';
      for (const attachment of attachments) {
        const file = attachmentControl(attachment);
        file.className = 'user-attachment';
        file.textContent = attachment.name;
        files.append(file);
      }
      article.append(files);
    }
    transcript.append(article);
  }
  renderingArchive = false;
  if (!dialog.open) dialog.showModal();
  transcript.scrollTop = 0;
}

async function openArchivedConversation(id, { position, query } = {}) {
  archivePreviewRequest?.abort();
  const request = new AbortController();
  archivePreviewRequest = request;
  try {
    const response = await fetch(`/api/conversations/${encodeURIComponent(id)}`, { cache: 'no-store', signal: request.signal });
    if (!response.ok) throw new Error('暂时无法打开这条归档会话');
    const { conversation } = await response.json();
    if (request.signal.aborted) return;
    if (!conversation.archived) throw new Error('这条会话已恢复，可以从最近对话打开');
    showArchivedTranscript(conversation);
    locate($('#archive-transcript'), position, query)?.scrollIntoView({ block: 'center' });
  } catch (error) {
    if (!request.signal.aborted) showHistoryAction(error.message, true);
  } finally {
    if (archivePreviewRequest === request) archivePreviewRequest = null;
  }
}

archiveDirectory.addEventListener('toggle', () => {
  if (archiveDirectory.open) void loadArchivePage();
  else archiveListRequest?.abort();
});
$('#archive-search').addEventListener('input', () => {
  archiveListRequest?.abort();
  clearTimeout(archiveSearchTimer);
  archiveNextOffset = null;
  $('#archive-more').hidden = true;
  archiveSearchTimer = setTimeout(() => void loadArchivePage(), 200);
});
$('#archive-more').onclick = () => void loadArchivePage({ more: true });
$('#close-archive-preview').onclick = () => $('#archive-preview').close();
$('#conversation-action-form').addEventListener('submit', (event) => {
  event.preventDefault();
  if (!historyDialogAction) return;
  const { conversation, action } = historyDialogAction;
  const title = $('#conversation-title-input').value.trim();
  if (action === 'rename' && !title) { $('#conversation-title-input').focus(); return; }
  $('#conversation-dialog').close();
  void manageHistory(conversation, action === 'rename' ? { title } : action === 'share' ? { shared: true } : { remove: true });
});
$('#conversation-action-cancel').onclick = () => $('#conversation-dialog').close();
$('#conversation-dialog').addEventListener('close', () => {
  historyDialogAction?.trigger.focus();
  historyDialogAction = null;
});
$('#history').addEventListener('scroll', () => closeConversationMenu());
workspaceView.addEventListener('scroll', () => closeConversationMenu());
window.addEventListener('resize', () => closeConversationMenu());
document.addEventListener('click', (event) => {
  if (historyMenuTrigger && !event.target.closest('#conversation-menu, [data-conversation-menu]')) closeConversationMenu();
});
document.addEventListener('keydown', (event) => {
  if (historyMenuTrigger && event.key === 'Escape') {
    event.preventDefault();
    closeConversationMenu(true);
  }
});
$('#conversation-menu').addEventListener('keydown', (event) => {
  if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
  const items = Array.from(event.currentTarget.querySelectorAll('button:not(:disabled)'));
  const index = items.indexOf(document.activeElement);
  const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1
    : (index + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
  event.preventDefault();
  items[next]?.focus();
});
async function openConversation(id, { focus = true, position, query, latest = false } = {}) {
  if (navigationBlocked() || !currentUser) return;
  if (activeReply && activeConversationId === id) {
    if (!workspaceView.hidden) showWorkspacePage(false);
    closeMobileSidebar();
    const row = locate(messages, position, query);
    if (row) jumpToQuestion(row);
    return;
  }
  historyLoading = true;
  updateControls();
  let result;
  try {
    // A rapid switch back can precede the initial POST reaching the server.
    await pendingStarts.get(id);
    const response = await fetch(`/api/conversations/${encodeURIComponent(id)}`, { cache: 'no-store' });
    if (response.status === 404 && !focus && id === activeConversationId) {
      activeConversation = null;
      activeConversationId = null;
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
    updateControls();
  }
  if (result.conversation.archived) {
    if (id === activeConversationId) {
      activeConversation = null;
      activeConversationId = null;
      rememberSelection();
      renderTranscript(null);
      $('#chat-title').textContent = '新对话';
    }
    showWorkspacePage(true);
    archiveDirectory.open = true;
    showArchivedTranscript(result.conversation);
    return;
  }
  const preservePosition = !focus && activeConversation?.id === id;
  if (activeConversation || id !== activeConversationId) saveDraft();
  savePosition();
  const jumpToReply = latest || (!query && position == null && unread.get(id) === newReplyLabel);
  updateUnread(id);
  detachReply();
  $('#hint').textContent = '';
  activeConversation = result.conversation;
  activeConversationId = activeConversation.id;
  backgroundReplies.delete(id);
  rememberSelection();
  if (!workspaceView.hidden) showWorkspacePage(false);
  renderHistory();
  const view = renderTranscript(activeConversation, preservePosition, result.running);
  restoreDraft();
  const row = locate(messages, position, query);
  if (row) jumpToQuestion(row);
  else if (jumpToReply) jumpToAnswer();
  else if (!preservePosition) restorePosition();
  $('#chat-title').textContent = activeConversation.title;
  closeMobileSidebar();
  if (focus && !compactLayout.matches) input.focus({ preventScroll: true });
  if (view) void reconnectReply(view);
}
function clearTranscript() {
  closePreview();
  closeConversationMenu();
  notifyCat();
  updateMeter(null);
  sendAnimation?.cancel();
  questions.clear();
  messages.replaceChildren();
}

function renderTranscript(conversation, preservePosition = false, running = false) {
  const position = scroll.scrollTop;
  newContent.hidden = true;
  clearTranscript();
  const hasMessages = Boolean(conversation?.messages?.length);
  setWelcome(!hasMessages);
  if (!hasMessages) return;
  let liveView;
  for (const [position, message] of conversation.messages.entries()) {
    if (message.role === 'user') {
      userMessage(message.text, false, message.attachments || [], null, message.quote);
      continue;
    }
    const live = running && message === conversation.messages.at(-1);
    const view = assistantMessage(null, live);
    for (const step of message.steps || []) addStep(view, step);
    view.toolCount = Math.max(view.toolCount, message.toolCount || 0);
    view.stepCount = message.stepCount || 0;
    renderMarkdown(view.answer, message.text || '');
    if (message.errorDetail) appendErrorDetails(view.answer, message.errorDetail);
    if (!live) {
      view.record = message;
      view.position = position;
      addReplyActions(view, message.text);
      addFiles(view);
      addChanges(view);
      view.record = null;
    }
    view.meta.textContent = message.meta === 'Codex 本机会话' ? '' : (message.meta || '');
    const incomplete = message.status === 'running' || message.status === 'interrupted';
    setActivity(view, live ? '正在接回回复' : incomplete ? '回复未完成' : message.activity || '已完成', live);
    if (!live && !view.steps.size && (!message.status || message.status === 'completed')) view.activity.remove();
    if (live) {
      view.record = message;
      liveView = view;
    }
  }
  if (preservePosition && !followingLatest) {
    scroll.scrollTo({ top: position, behavior: 'instant' });
    signalNewContent();
  } else jumpToLatest();
  updateMeter(conversation, running);
  questions.sync();
  return liveView;
}

function selectedModel() {
  return availableModels.find((model) => model.id === $('#model-select').value)
    || availableModels.find((model) => model.isDefault) || availableModels[0];
}

function modelLabel(model) {
  return model.displayName?.replace(/^(GPT-[\d.]+)-/, '$1 ') || model.model || model.id;
}

function renderModelChoices() {
  const featured = featuredModelIds.map((id) => availableModels.find((model) => model.id === id)).filter(Boolean);
  const defaultModel = availableModels.find((model) => model.isDefault) || availableModels[0];
  if (!featured.includes(defaultModel)) featured.unshift(defaultModel);
  const legacy = availableModels.filter((model) => !featured.includes(model));
  const choice = (label, id) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'model-choice';
    button.dataset.model = id;
    button.textContent = label;
    return button;
  };
  $('#featured-models').replaceChildren(choice('默认', ''), ...featured.map((model) => choice(modelLabel(model), model.id)));
  $('#legacy-model-options').replaceChildren(...legacy.map((model) => choice(modelLabel(model), model.id)));
  $('#legacy-models').hidden = !legacy.length;
}

function renderReasoningValue() {
  const model = selectedModel();
  const options = $('#effort-select');
  const slider = $('#reasoning-slider');
  const label = options.selectedOptions[0]?.textContent || '默认';
  const modelName = modelLabel(model);
  $('#model-trigger-name').textContent = modelName;
  const triggerEffort = $('#model-trigger-effort');
  $('#effort-trigger').hidden = options.disabled;
  $('#effort-trigger').setAttribute('aria-label', `选择推理强度，当前为${label}`);
  $('#model-trigger').setAttribute('aria-label', `选择模型，当前为${modelName}`);
  triggerEffort.textContent = label;
  $('#reasoning-current').textContent = label;
  slider.value = Math.max(0, options.selectedIndex);
  slider.setAttribute('aria-valuetext', label);
  const progress = slider.max > 0 ? 100 * Number(slider.value) / Number(slider.max) : 0;
  $('#reasoning-scale').style.setProperty('--reasoning-progress', `${progress}%`);
  for (const choice of $('#model-panel').querySelectorAll('[data-model]')) {
    choice.setAttribute('aria-pressed', String(choice.dataset.model === $('#model-select').value));
  }
}

function renderEfforts(preferred) {
  const model = selectedModel();
  const options = $('#effort-select');
  const efforts = model.supportedReasoningEfforts || [];
  options.replaceChildren(...efforts.map((entry) => {
    const option = new Option(effortLabels[entry.reasoningEffort] || entry.reasoningEffort, entry.reasoningEffort);
    option.title = entry.description || '';
    return option;
  }));
  options.disabled = !efforts.length;
  if (options.disabled) options.add(new Option('默认', ''));
  else {
    const supported = efforts.some(entry => entry.reasoningEffort === preferred);
    options.value = supported ? preferred : model.defaultReasoningEffort;
    if (options.selectedIndex < 0) options.selectedIndex = 0;
  }
  const slider = $('#reasoning-slider');
  slider.max = Math.max(0, efforts.length - 1);
  slider.disabled = efforts.length < 2;
  $('#reasoning-scale').hidden = slider.disabled;
  const endpoints = $('#reasoning-endpoints');
  endpoints.hidden = slider.disabled;
  $('#reasoning-ticks').replaceChildren(...efforts.map(() => document.createElement('span')));
  if (!slider.disabled) {
    endpoints.replaceChildren(...[options.options[0], options.options[options.length - 1]].map((option) => {
      const label = document.createElement('span');
      label.textContent = option.textContent;
      return label;
    }));
  }
  renderReasoningValue();
}

const modelPopover = $('#model-popover');
let pickerTrigger = null;

function positionPicker() {
  if (!pickerTrigger) return;
  const anchor = pickerTrigger.getBoundingClientRect();
  const viewport = window.visualViewport;
  const topEdge = (viewport?.offsetTop || 0) + 12;
  const bottomEdge = (viewport?.height || innerHeight) + topEdge - 24;
  const above = anchor.top - topEdge - 8;
  const below = bottomEdge - anchor.bottom - 8;
  const openAbove = above >= Math.min(380, modelPopover.scrollHeight) || above >= below;
  const space = openAbove ? above : below;
  modelPopover.style.maxHeight = `${Math.max(0, space)}px`;
  const rect = modelPopover.getBoundingClientRect();
  modelPopover.style.top = `${openAbove ? anchor.top - 8 - rect.height : anchor.bottom + 8}px`;
  modelPopover.style.left = `${Math.max(12, Math.min(anchor.left, innerWidth - rect.width - 12))}px`;
}

function closeModelPicker(restoreFocus = false) {
  modelPopover.hidden = true;
  pickerTrigger?.setAttribute('aria-expanded', 'false');
  if (restoreFocus) pickerTrigger?.focus({ preventScroll: true });
  pickerTrigger = null;
}

function togglePicker(trigger) {
  if (pickerTrigger === trigger) return closeModelPicker();
  closeModelPicker();
  pickerTrigger = trigger;
  const models = trigger.id === 'model-trigger';
  $('#model-panel').hidden = !models;
  $('#reasoning-panel').hidden = models;
  modelPopover.hidden = false;
  trigger.setAttribute('aria-expanded', 'true');
  const selected = $('#model-panel [aria-pressed="true"]');
  $('#legacy-models').open = $('#legacy-model-options').contains(selected);
  modelPopover.scrollTop = 0;
  positionPicker();
  if (models) {
    selected?.focus({ preventScroll: true });
    if (selected && selected.getBoundingClientRect().bottom > modelPopover.getBoundingClientRect().bottom) {
      modelPopover.scrollTop = selected.offsetTop - 24;
    }
  } else $('#reasoning-slider').focus({ preventScroll: true });
}

for (const trigger of document.querySelectorAll('.picker-trigger')) {
  trigger.addEventListener('click', () => togglePicker(trigger));
}
$('#legacy-models').addEventListener('toggle', positionPicker);
window.addEventListener('resize', positionPicker);
window.visualViewport?.addEventListener('resize', positionPicker);
$('#model-panel').addEventListener('keydown', (event) => {
  if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
  const choices = Array.from(event.currentTarget.querySelectorAll('button, summary')).filter(item => item.offsetWidth);
  const index = choices.indexOf(document.activeElement);
  const next = event.key === 'Home' ? 0 : event.key === 'End' ? choices.length - 1
    : (index + (event.key === 'ArrowDown' ? 1 : -1) + choices.length) % choices.length;
  event.preventDefault();
  choices[next]?.focus();
});
$('#model-panel').addEventListener('click', (event) => {
  const choice = event.target.closest('[data-model]');
  if (!choice) return;
  const select = $('#model-select');
  if (select.value !== choice.dataset.model) {
    select.value = choice.dataset.model;
    select.dispatchEvent(new Event('change'));
  }
  closeModelPicker(true);
});
$('#reasoning-slider').addEventListener('input', (event) => {
  const select = $('#effort-select');
  select.selectedIndex = Number(event.target.value);
  select.dispatchEvent(new Event('change'));
});
document.addEventListener('click', (event) => {
  if (!$('#model-popover').hidden && !event.target.closest('.model-controls')) closeModelPicker();
});
$('#model-popover').closest('.model-controls').addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && !$('#model-popover').hidden) {
    event.preventDefault();
    closeModelPicker(true);
  }
});

async function loadModels() {
  const modelSelect = $('#model-select');
  const effortSelect = $('#effort-select');
  const trigger = $('#model-trigger');
  try {
    const response = await fetch('/api/models');
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || '无法读取模型列表');
    availableModels = result.models || [];
    if (!availableModels.length) throw new Error('当前账号没有可用模型');
    modelSelect.replaceChildren(new Option('默认', ''), ...availableModels.map((model) => new Option(modelLabel(model), model.id)));
    const storedModel = localStorage.getItem(userStorageKey('model'));
    modelSelect.value = availableModels.some((model) => model.id === storedModel) ? storedModel : '';
    modelSelect.disabled = false;
    renderModelChoices();
    renderEfforts(localStorage.getItem(userStorageKey('effort')));
    trigger.disabled = false;
    modelSelect.onchange = () => {
      localStorage.setItem(userStorageKey('model'), modelSelect.value);
      renderEfforts();
      localStorage.setItem(userStorageKey('effort'), effortSelect.value);
    };
    effortSelect.onchange = () => {
      localStorage.setItem(userStorageKey('effort'), effortSelect.value);
      renderReasoningValue();
    };
  } catch (error) {
    trigger.disabled = modelSelect.disabled = effortSelect.disabled = true;
    $('#model-trigger-name').textContent = '模型暂不可用';
    $('#effort-trigger').hidden = true;
    closeModelPicker();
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
  $('#usage-five-summary').parentElement.hidden = false;
  renderUsageWindow('five', null);
  renderUsageWindow('week', null);
  updateQuotaStatus(message);
}

let weeklySamples = [];
function checkQuotaDrop(weekly, time) {
  const value = remainingPercent(weekly);
  if (!weekly?.resetsAt || value === null) return;
  weeklySamples = weeklySamples.filter(sample => sample.reset === weekly.resetsAt && time - sample.time <= 30 * 60000);
  const drop = weeklySamples[0]?.value - value;
  if (drop >= 3) {
    weeklySamples = [];
    notifyCat('近半小时共享周额度已下降 ' + drop + ' 个百分点，点此查看用量', () => showWorkspacePage(true), 'waiting');
  }
  weeklySamples.push({ reset: weekly.resetsAt, time, value });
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
      $('#usage-five-summary').parentElement.hidden = Boolean(noFiveHourWindow);
      renderUsageWindow('five', fiveHour, noFiveHourWindow ? '当前没有此时段' : '暂不可用');
      renderUsageWindow('week', weekly, '暂不可用');
      const updatedAt = Number(result.fetchedAt) || Date.now();
      if (updatedAt !== usageUpdatedAt) checkQuotaDrop(weekly, updatedAt);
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
  renderUsageUnavailable('正在读取额度…');
  void loadUsageStatus();
  if (!usageRefreshTimer) usageRefreshTimer = setInterval(() => { if (!document.hidden) void loadUsageStatus(); }, 60_000);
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

$('#usage-refresh').addEventListener('click', (event) => { event.preventDefault(); void loadUsageStatus(true); });
document.addEventListener('visibilitychange', () => { if (!document.hidden && currentUser) void loadUsageStatus(); });
document.addEventListener('click', (event) => { if (!event.target.closest('#usage-details')) $('#usage-details').open = false; });

function showPassword(visible) {
  $('#auth-password').type = visible ? 'text' : 'password';
  const button = $('#password-visibility');
  button.setAttribute('aria-label', visible ? '隐藏密码' : '显示密码');
  button.replaceChildren(makeIcon(visible ? 'eye-off' : 'eye'));
}

$('#password-visibility').addEventListener('click', () => showPassword($('#auth-password').type === 'password'));

function selectAuthMode(mode) {
  authMode = mode;
  const registering = mode === 'register';
  showPassword(false);
  $('#show-register').hidden = registering;
  $('#show-login').hidden = !registering;
  $('#auth-code-row').hidden = !registering;
  $('#auth-code').required = registering;
  $('#auth-username').placeholder = registering ? '2 至 32 个字符' : '请输入用户名';
  $('#auth-password').autocomplete = registering ? 'new-password' : 'current-password';
  $('#auth-password').placeholder = registering ? '至少 8 位' : '请输入密码';
  $('#auth-heading').textContent = registering ? '创建账户' : '欢迎回来';
  $('#auth-subtitle').textContent = registering ? '使用邀请码加入比鲁' : '登录比鲁，继续你的对话';
  $('#auth-submit span').textContent = registering ? '创建账户' : '登录';
  $('#auth-error').hidden = true;
}

async function enterWorkspace(user) {
  currentUser = user;
  $('#open-admin').hidden = !user.isAdmin;
  activeConversationId = new URLSearchParams(location.search).get('conversation') || localStorage.getItem(userStorageKey('activeConversationId'));
  const name = user.name || user.username;
  $('#profile-name').textContent = name;
  $('#profile-avatar').textContent = Array.from(name)[0]?.toUpperCase() || 'C';
  $('#auth-screen').hidden = true;
  $('#app').classList.remove('auth-locked');
  updateSidebar();
  showWorkspacePage(location.pathname === '/workspace', { updateHistory: false });
  startUsagePolling();
  void refreshReplyStatus();
  if (!activeConversationId) restoreDraft();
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
  error.hidden = true;
  submit.disabled = true;
  submit.setAttribute('aria-busy', 'true');
  $('i', submit).className = 'icon-loader-circle';
  const switchButton = $('.auth-switch:not([hidden]) button');
  switchButton.disabled = true;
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
  } finally {
    submit.disabled = false;
    submit.removeAttribute('aria-busy');
    $('i', submit).className = 'icon-arrow-right';
    switchButton.disabled = false;
  }
});
$('#logout').addEventListener('click', async () => {
  if (navigationBlocked() || !(await flushHistory())) return;
  const response = await fetch('/api/auth/logout', { method: 'POST' }).catch(() => null);
  if (!response?.ok) return;
  savePosition();
  saveDraft();
  detachReply();
  unread.clear();
  hiddenReply = null;
  $('#open-sidebar').classList.remove('has-reply');
  $('#open-sidebar').setAttribute('aria-label', '打开侧栏');
  clearTimeout(statusTimer);
  statusRequest?.abort();
  stopUsagePolling();
  $('#open-admin').hidden = true;
  closeMobileSidebar();
  closeModelPicker();
  closeConversationMenu();
  setWelcome(true);
  $('#chat-title').textContent = '新对话';
  document.title = '比鲁';
  $('#hint').textContent = '';
  $('#archive-transcript').replaceChildren();
  window.history.replaceState(null, '', '/');
  currentUser = null; conversations = []; activeConversation = null; activeConversationId = null;
  backgroundReplies.clear();
  pendingStarts.clear();
  pendingSteers.clear();
  historyListRequest?.abort();
  clearTimeout(historySearchTimer);
  historyNextOffset = null;
  workspaceRequest?.abort();
  workspaceStats = null;
  library.clear();
  clearQuestionDrafts();
  drafts.clear();
  setDraftQuote(null);
  input.value = '';
  input.style.height = 'auto';
  $('#history-search').value = '';
  archiveListRequest?.abort();
  archivePreviewRequest?.abort();
  clearTimeout(archiveSearchTimer);
  archiveDirectory.open = false;
  archiveNextOffset = null;
  $('#archive-list').replaceChildren();
  $('#archive-search').value = '';
  $('#archive-action-status').hidden = true;
  $('#history-action-status').hidden = true;
  selectedAttachments = []; renderAttachmentList();
  newContent.hidden = true;
  clearTranscript(); $('#history').replaceChildren(); $('#auth-screen').hidden = false; $('#app').classList.add('auth-locked');
  $('#auth-form').reset(); selectAuthMode('login');
});

function contentBelowViewport() {
  return scroll.scrollHeight - scroll.clientHeight - scroll.scrollTop > 2;
}

function jumpToLatest() {
  followingLatest = true;
  newContent.hidden = true;
  scroll.scrollTop = scroll.scrollHeight;
  lastScrollTop = scroll.scrollTop;
}

function questionTop(row) {
  return scroll.scrollTop + row.getBoundingClientRect().top - scroll.getBoundingClientRect().top - 24;
}

function showSentQuestion(row) {
  sendAnimation?.cancel();
  const top = questionTop(row);
  const distance = top - scroll.scrollTop;
  scroll.scrollTo({ top, behavior: 'instant' });
  lastScrollTop = scroll.scrollTop;
  // A very long prompt may itself exceed the viewport. Keep its first line visible.
  followingLatest = !contentBelowViewport();
  newContent.hidden = true;
  questions.sync();

  // Move the transcript visually from its previous position. The actual scroll
  // position is already settled, so streamed content can't interrupt the slide.
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const entering = distance < 1 || distance > scroll.clientHeight;
  const lift = entering ? Math.min(160, scroll.clientHeight * 0.35) : distance;
  sendAnimation = messages.animate([
    { transform: `translateY(${lift}px)`, opacity: entering ? 0.4 : 1 },
    { transform: 'translateY(0)', opacity: 1 },
  ], { duration: 200, easing: 'cubic-bezier(.25, .65, .35, 1)' });
}

function jumpToQuestion(row) {
  sendAnimation?.cancel();
  const top = questionTop(row);
  const atEnd = top >= scroll.scrollHeight - scroll.clientHeight - 2;
  // Pause following before the first frame of a smooth scroll, even during streaming.
  followingLatest = atEnd && !contentBelowViewport();
  const behavior = window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth';
  scroll.scrollTo({ top, behavior });
}

function signalNewContent(complete = false) {
  if (followingLatest) return;
  if (newContent.hidden || complete !== newContent.classList.contains('has-reply')) {
    newContent.classList.toggle('has-reply', complete);
    $('span', newContent).textContent = complete ? newReplyLabel : '有新内容';
    newContent.title = complete ? '跳到新回答' : '跳到最新消息';
    newContent.hidden = false;
  }
}

function jumpToAnswer(fromPrompt = false) {
  const row = locate(messages, activeConversation.messages.length - 1);
  newContent.hidden = true;
  updateUnread(activeConversationId);
  // Land at the beginning of a long answer unless the reader is already in it.
  if (!row || (fromPrompt && questionTop(row) <= scroll.scrollTop)) {
    jumpToLatest();
  } else if (fromPrompt) {
    jumpToQuestion(row);
  } else {
    // A freshly opened chat just scrolled to its end. Settle the destination
    // before the queued scroll/resize events can resume auto-follow.
    scroll.scrollTo({ top: questionTop(row), behavior: 'instant' });
    followingLatest = !contentBelowViewport();
    lastScrollTop = scroll.scrollTop;
  }
  questions.sync();
}

scroll.addEventListener('scroll', () => {
  if (!scroll.clientHeight) return;
  if (!contentBelowViewport()) {
    followingLatest = true;
    newContent.hidden = true;
    if (workspaceView.hidden && !document.hidden) updateUnread(activeConversationId);
  } else if (scroll.scrollTop < lastScrollTop) {
    followingLatest = false;
  }
  lastScrollTop = scroll.scrollTop;
  questions.sync();
}, { passive: true });

// Follow changes in rendered height, including images, code blocks and the composer.
const chatResize = new ResizeObserver(() => {
  if (!scroll.clientHeight || !messages.childElementCount) return;
  if (followingLatest) jumpToLatest();
  questions.sync();
});
chatResize.observe(messages);
chatResize.observe(scroll);

newContent.addEventListener('click', () => {
  scroll.focus({ preventScroll: true });
  if (newContent.classList.contains('has-reply')) jumpToAnswer(true);
  else { jumpToLatest(); questions.sync(); }
});
function navigationBlocked() {
  return historyActionPending || uploadingCount > 0 || historyLoading;
}

function updateControls() {
  const generating = Boolean(activeReply);
  updateMeter(activeConversation, generating || navigationBlocked());
  const runningTurn = activeReply?.turn;
  const sendButton = $('#send');
  $('#stop').classList.toggle('hidden', !generating);
  const sendLabel = generating ? '发送补充内容' : '发送消息';
  sendButton.setAttribute('aria-label', sendLabel);
  sendButton.title = sendLabel;
  sendButton.disabled = activeReply?.record?.action === 'compact' || (generating && !runningTurn) || pendingSteers.has(activeConversationId) || navigationBlocked();
  input.placeholder = generating ? '补充要求，发送到当前任务…' : '输入消息，或拖入文件和图片…';
  $('#attach-button').disabled = generating || uploadingCount > 0 || historyLoading;
  $('#new-chat').disabled = navigationBlocked();
  $('#reset').disabled = $('#new-chat').disabled;
  for (const button of document.querySelectorAll('#history .history-row button, #archive-list .history-row button')) {
    button.disabled = navigationBlocked();
  }
  const selected = $('#history .history-row.selected');
  if (selected) updateHistoryStatus(selected);
  $('#stop').disabled = !runningTurn || Boolean(activeReply.stopping);
}
function userMessage(text, persist = true, attachments = [], liveReply = null, quote = null) {
  const row = document.createElement('article');
  row.className = 'message user';
  const card = document.createElement('div'); card.className = 'user-message-card';
  const bubble = document.createElement('div'); bubble.className = 'user-bubble'; bubble.textContent = text;
  if (quote) card.append(sentQuote(quote));
  card.append(bubble);
  if (attachments.length) {
    const list = document.createElement('div'); list.className = 'user-attachment-list';
    for (const attachment of attachments) {
      const chip = attachmentControl(attachment);
      chip.className = 'user-attachment';
      const icon = makeIcon(attachment.mime?.startsWith('image/') ? 'image' : 'file-text');
      const details = document.createElement('span'); details.className = 'user-attachment-details';
      const name = document.createElement('strong'); name.className = 'user-attachment-name'; name.textContent = attachment.name;
      const kind = document.createElement('small'); kind.textContent = attachment.mime?.startsWith('image/') ? '图片附件' : `${(attachment.extension || '').replace('.', '').toUpperCase() || '文件'} 附件`;
      details.append(name, kind); chip.append(icon, details); list.append(chip);
    }
    card.append(list);
  }
  const branch = actionButton('分支', 'git-branch', () => startBranch(row));
  const controls = document.createElement('div');
  controls.className = 'user-branch';
  controls.append(actionButton('编辑','square-pen',()=>rewriteQuestion(row,false)),branch);
  card.append(controls);
  row.append(card);
  if (liveReply) {
    // A follow-up shares the live reply. Only the newest prompt owns the space.
    const turn = liveReply.closest('.reply-turn');
    if (turn) turn.before(turn.firstElementChild);
    liveReply.before(row);
  } else messages.append(row);
  questions.add(row, text, attachments);
  if (persist && activeConversation) {
    activeConversation.messages.push({ role: 'user', text, attachments, quote });
  }
  return row;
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
  const activity = $('.activity', row);
  const header = $('.activity-header', activity);
  const prompt = messages.lastElementChild;
  if (running && prompt?.classList.contains('user')) {
    const turn = document.createElement('div');
    turn.className = 'reply-turn';
    messages.append(turn);
    turn.append(prompt, row);
  } else messages.append(row);
  const view = { row, activity, header, cat: running ? startReplyCat(row) : null,
    list: $('.activity-list', activity), answer: $('.answer', row), meta: $('.message-meta', row),
    approvals: new Map(), steps: new Map(), stepTiming: new Map(), messageParts: new Map(), record,
    toolCount: 0, stepCount: 0, hasThinking: false, activeSteps: new Map(), writing: false,
    activityElapsedMs: 0, activityStartedAt: running ? Date.now() : null, timer: null };
  header.addEventListener('click', () => toggleActivity(view, header.getAttribute('aria-expanded') !== 'true'));
  return view;
}

function displayActivitySteps(view) {
  const expanded = view.header.getAttribute('aria-expanded') === 'true';
  const live = view.activity.classList.contains('running') ? [...view.activeSteps.values()].at(-1) : null;
  if (view.currentStep !== live) {
    view.currentStep?.classList.remove('current-step');
    view.currentStep = live;
    live?.classList.add('current-step');
  }
  view.list.hidden = !expanded && !live;
}

function toggleActivity(view, expanded) {
  view.header.setAttribute('aria-expanded', String(expanded));
  displayActivitySteps(view);
  if (expanded) updateTimers(view);
  else {
    for (const step of view.list.querySelectorAll('details[open]')) step.open = false;
  }
}

function startReplyOutput(view) {
  if (view.writing) return;
  view.writing = true;
  if (!view.approvals.size) setCatPose(view, 'typing');
  view.activity.classList.remove('running');
  toggleActivity(view, false);
  $('.activity-current', view.activity).hidden = true;
}
function formatDuration(milliseconds) {
  const seconds = Math.max(0, milliseconds) / 1000;
  if (seconds < 60) return `${seconds.toFixed(1)}s`;
  const minutes = Math.floor(seconds / 60);
  return `${minutes} 分 ${String(Math.floor(seconds % 60)).padStart(2, '0')} 秒`;
}
function updateTimers(view) {
  const now = Date.now();
  const currentRunMs = view.activityStartedAt === null ? 0 : now - view.activityStartedAt;
  const totalMs = view.activityElapsedMs + currentRunMs;
  $('.activity-duration', view.activity).textContent = !view.steps.size && totalMs >= 1000 ? formatDuration(totalMs) : '';
  if (view.list.hidden) return;
  for (const [id, timing] of view.stepTiming) {
    const element = view.steps.get(id);
    if (!element || (timing.startedAtMs == null && timing.durationMs == null)) continue;
    if (view.header.getAttribute('aria-expanded') !== 'true' && element !== view.currentStep) continue;
    const elapsed = timing.durationMs ?? Math.max(0, (timing.completedAtMs ?? now) - timing.startedAtMs);
    const duration = $('.step-duration', element);
    const label = formatDuration(elapsed);
    if (duration.textContent !== label) duration.textContent = label;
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
function setActivity(view, text, running = true) {
  text = friendlyActivity(text);
  if (view.approvals.size && running) {
    text = '需要你选择';
    running = false;
  }
  const now = Date.now();
  if (view.activityStartedAt !== null && !running) {
    view.activityElapsedMs += now - view.activityStartedAt;
    view.activityStartedAt = null;
  } else if (view.activityStartedAt === null && running) view.activityStartedAt = now;
  const count = Math.max(view.stepCount, view.steps.size, view.toolCount);
  view.header.hidden = !count;
  let title = view.toolCount ? '工具执行记录' : '处理过程';
  if (view.hasThinking) title = view.toolCount ? '思考和工具执行' : '思考记录';
  $('.activity-prefix', view.header).hidden = !view.hasThinking || !view.toolCount;
  $('.activity-kind', view.header).textContent = title;
  $('.activity-count', view.activity).textContent = count ? `${count} 步` : '';
  view.header.title = `共 ${count} 步，使用工具 ${view.toolCount} 次`;
  const current = $('.activity-current', view.activity);
  const waiting = text === '需要你选择';
  current.hidden = running ? view.writing || view.activeSteps.size > 0 || text === '正在继续'
    : view.approvals.size > 0 || text === '已完成' || text === '正在保存回复';
  $('.activity-label', current).textContent = text;
  view.activity.classList.toggle('running', running && !view.writing);
  view.activity.classList.toggle('waiting', waiting);
  displayActivitySteps(view);
  const usingTool = view.currentStep && !view.currentStep.classList.contains('step-thinking');
  if (waiting) setCatPose(view, 'waiting');
  else if (running) setCatPose(view, view.writing || usingTool ? 'typing' : 'thinking');
  updateTimers(view);
  if (running && !view.timer) view.timer = setInterval(() => updateTimers(view), 100);
  if (!running && view.timer) { clearInterval(view.timer); view.timer = null; updateTimers(view); }
  if (view.record) view.record.activity = text;
}
// Records saved before tool types were stored only have their display titles.
const legacyTools = new Set(['执行操作', '执行命令', '更新内容', '文件变更', '查找资料', '查看内容', '整理信息', '生成图片']);
const stepIcons = {
  '执行命令': 'square-terminal', '执行操作': 'square-terminal', '思考过程': 'brain', '思考中': 'brain',
  '读取文件': 'file-text', '查看目录': 'folder-open', '搜索文件': 'file-search', '搜索网页': 'globe',
  '修改文件': 'file-pen-line', '生成图片': 'image', '查看图片': 'image', '整理步骤': 'list-checks', '等待': 'clock',
};
const stepStates = { running: 'loader-circle', error: 'circle-alert', interrupted: 'circle-stop', done: 'check' };

function addStep(view, data) {
  const { id, title, subject = '', status = 'done', startedAtMs, completedAtMs, durationMs } = data;
  const isTool = data.isTool ?? (legacyTools.has(title) || title?.startsWith('调用工具'));
  const thinking = title === '思考过程' || title === '思考中';
  let step = view.steps.get(id);
  if (!step) {
    step = document.createElement('details'); step.className = 'step';
    const summary = document.createElement('summary');
    const dot = document.createElement('span'); dot.className = 'step-state';
    const label = document.createElement('span'); label.className = 'step-label';
    const duration = document.createElement('span'); duration.className = 'step-duration';
    summary.append(dot);
    if (thinking) {
      view.hasThinking = true;
      step.classList.add('step-thinking');
    } else summary.append(makeIcon(stepIcons[title] || 'wrench'));
    summary.append(label, duration, makeIcon('chevron-right'));
    step.append(summary);
    view.list.append(step);
    view.steps.set(id, step);
    if (isTool) view.toolCount++;
  }
  if ((isTool || thinking) && status === 'running') view.activeSteps.set(id, step);
  else if (view.activeSteps.delete(id) && !view.activeSteps.size) toggleActivity(view, false);
  if (step.dataset.status !== status) {
    step.dataset.status = status;
    $('.step-state', step).replaceChildren(makeIcon(stepStates[status] || 'check'));
  }
  const shell = title === '执行命令' || title === '执行操作';
  const label = thinking ? '思考过程' : shell ? '执行 Shell 命令' : subject ? `${title} · ${subject}` : title;
  $('.step-label', step).textContent = label;
  $('summary', step).title = subject || label;
  const previousTiming = view.stepTiming.get(id) || {};
  const timing = { ...previousTiming };
  for (const [key, value] of Object.entries({ startedAtMs, completedAtMs, durationMs })) if (value != null) timing[key] = value;
  if (status === 'running' && timing.startedAtMs == null) timing.startedAtMs = Date.now();
  if (status !== 'running' && timing.startedAtMs != null && timing.durationMs == null) timing.completedAtMs = timing.completedAtMs || Date.now();
  view.stepTiming.set(id, timing);
  let content = $('.step-content', step);
  const detail = data.detail?.trim() ? data.detail : content?.textContent || '';
  step.inert = !detail;
  if (thinking && status === 'done' && !detail) $('.step-label', step).textContent = '思考过程 · 未返回摘要';
  if (detail) {
    if (!content) {
      content = document.createElement('div');
      content.className = 'step-content';
      step.append(content);
      if (thinking && status === 'running' && view === activeReply) step.open = true;
    }
    content.textContent = detail;
  }
  if (view.record) {
    const existing = view.record.steps.find((item) => item.id === id);
    const saved = { id, title, isTool, subject, detail, status, ...timing };
    if (existing) Object.assign(existing, saved);
    else view.record.steps.push(saved);
    view.record.toolCount = view.toolCount;
    signalNewContent();
  }
}
function finish(view, label = '已完成') {
  for (const step of view.record?.steps || []) {
    if (step.status === 'running') addStep(view, { ...step, status: label === '已完成' ? 'done' : 'interrupted' });
  }
  setActivity(view, label, false);
  setCatPose(view, label === '已完成' ? 'happy' : 'idle');
  toggleActivity(view, false);
  view.meta.textContent = new Date().toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' });
  if (view.record) view.record.meta = view.meta.textContent;
  signalNewContent();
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
    renderMarkdown(target, prefix);
    painted = prefix;
    signalNewContent();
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
  if (text && text !== view.record.text) startReplyOutput(view);
  view.playback.update(text);
  if (view.record) view.record.text = text;
}
function collapseApproval(view, requestId, decision) {
  const card = view.approvals.get(requestId);
  if (!card) return;
  card.dispose(false);
  view.approvals.delete(requestId);
  updateControls();
  const state = { accept: '已允许', acceptForSession: '本次会话已允许', decline: '已拒绝', cancel: '已取消', submit: '已提交', skip: '已跳过' };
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
  else if (view.turn) setActivity(view, '正在继续');
}

function showApproval(view, approval) {
  const { requestId } = approval;
  if (view.approvals.has(requestId)) return;
  async function decide(decision, values) {
    if (view !== activeReply || !view.approvals.has(requestId)) return;
    const response = await fetch('/api/approval', {
      method:'POST', headers:{'Content-Type':'application/json'},
      body:JSON.stringify({ requestId, decision, values }),
    });
    if (response.status === 410) return collapseApproval(view, requestId);
    if (!response.ok) {
      const result = await response.json().catch(()=>({}));
      throw new Error(result.error || '提交失败，请重试。');
    }
    collapseApproval(view, requestId, decision);
  }
  const card = createApprovalCard(approval, decide, () => {
    if (view === activeReply) $('#stop').click();
  });
  view.approvals.set(requestId, card);
  $('.approval-slot', view.row).append(card);
  setActivity(view, '需要你选择', false);
  updateControls();
  signalNewContent();
}
async function runCodex(view, prompt, attachments, quote) {
  setActivity(view, '正在准备');
  return fetch('/api/codex', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      prompt, quote, action: view.record.action,
      sessionId: view.conversation.threadId,
      conversationId: view.conversation.id,
      revision: view.conversation.revision || 0,
      model: $('#model-select').value,
      effort: $('#effort-select').value || undefined,
      attachments,
    }),
    signal: view.controller.signal,
  });
}

async function readCodexStream(view, response) {
  if (!response.ok) throw new Error((await response.json().catch(() => ({}))).error || `请求失败（${response.status}）`);
  const reader = response.body.getReader(); const decoder = new TextDecoder(); let buffer = ''; let doneReceived = false; let interrupted = false;
  let streamError;
  while (true) {
    const chunk = await reader.read();
    if (activeReply !== view) return;
    if (chunk.done) break;
    buffer += decoder.decode(chunk.value, { stream: true });
    let boundary;
    while ((boundary = buffer.indexOf('\n\n')) >= 0) {
      const block = buffer.slice(0, boundary); buffer = buffer.slice(boundary + 2);
      const line = block.split('\n').find(part => part.startsWith('data: ')); if (!line) continue;
      const payload = JSON.parse(line.slice(6));
      if (payload.type === 'changes' || payload.type === 'word-snapshot') {
        if (payload.type === 'changes') view.record.changes = payload.changes;
        else view.snapshot = payload;
        followFiles(view);
        continue;
      }
      if (payload.type === 'usage') {
        view.record.usage = payload.usage;
        view.record.context = payload.context;
        updateMeter(view.conversation, true);
        continue;
      }
      if (payload.type === 'reply-snapshot') {
        view.messageParts = new Map(payload.parts);
        const text = [...view.messageParts.values()].filter(Boolean).join('\n\n');
        view.record.text = text;
        view.playback.seed(text);
        continue;
      }
      if (payload.type === 'steer') {
        const message = payload.message;
        if (message && !view.conversation.messages.some(item => item.steerId === message.steerId)) {
          view.conversation.messages.splice(view.conversation.messages.indexOf(view.record), 0, message);
          const question = userMessage(message.text, false, [], view.row, message.quote);
          if (followingLatest || pendingSteers.has(view.conversation.id)) showSentQuestion(question);
          else signalNewContent();
        }
        continue;
      }
      if (payload.type === 'thread-name') {
        if (!view.conversation.customTitle && view.conversation.threadId === payload.threadId && payload.name) {
          view.conversation.title = payload.name.slice(0, 120);
          $('#chat-title').textContent = view.conversation.title;
          const entry = conversations.find(item => item.id === view.conversation.id);
          if (entry) entry.title = view.conversation.title;
          renderHistory();
        }
        continue;
      }
      if (payload.type === 'session') {
        view.conversation.threadId = payload.sessionId;
        continue;
      }
      if (payload.type === 'approval') { showApproval(view, payload); continue; }
      if (payload.type === 'approval-resolved') {
        collapseApproval(view, payload.requestId, payload.decision);
        continue;
      }
      if (payload.type === 'delta') {
        const previous = view.messageParts.get(payload.itemId) || '';
        view.messageParts.set(payload.itemId, previous + payload.delta);
        renderMessageParts(view);
        continue;
      }
      if (payload.type === 'reasoning-delta') {
        const current = view.steps.get(payload.itemId);
        const detail = (current?.querySelector('.step-content')?.textContent || '') + payload.delta;
        view.writing = false;
        addStep(view, { id: payload.itemId, title: '思考过程', detail, status: 'running', isTool: false });
        setActivity(view, '正在思考');
        continue;
      }
      if (payload.type === 'error') { streamError = new Error(payload.message); continue; }
      if (payload.type === 'done') {
        doneReceived = true;
        Object.assign(view.record, payload.report || {});
        view.stepCount = view.record.stepCount || 0;
        view.record.attachments = payload.files || [];
        view.snapshot = null;
        followFiles(view);
        if (payload.compacted) {
          view.record.context = null;
          view.record.text = '上下文已精简，原来的消息仍可回顾。';
          view.playback.seed(view.record.text);
        }
        if (Number.isSafeInteger(payload.revision)) {
          view.savedRevision = payload.revision;
          view.conversation.revision = payload.revision;
        }
        continue;
      }
      const event = payload.event;
      if (!event) continue;
      if (event.type === 'turn.started') {
        if (event.turnId && view.conversation.threadId) view.turn = { threadId: view.conversation.threadId, turnId: event.turnId };
        updateControls();
        setActivity(view, '正在思考');
      }
      if (event.type === 'turn.interrupted') { interrupted = true; view.turn = null; updateControls(); finish(view, '已停止'); continue; }
      if (event.type === 'turn.completed') {
        view.turn = null;
        updateControls();
        toggleActivity(view, false);
        setActivity(view, '正在保存回复', false);
      }
      if (event.type === 'turn.failed' || event.type === 'error') {
        streamError = new Error(event.error?.message || event.message || '请求暂时没有完成。');
        continue;
      }
      if (!event.item) continue;
      const item = event.item;
      if (item.type === 'userMessage' || item.type === 'user_message') continue;
      if (item.type === 'agentMessage' || item.type === 'agent_message') {
        if (item.text) { view.messageParts.set(item.id, item.text); renderMessageParts(view); }
        continue;
      }
      const step = activityStep(event);
      step.id ??= `${item.type}-${view.steps.size}`;
      const running = step.status === 'running';
      if (running && !view.steps.has(step.id)) view.writing = false;
      addStep(view, step);
      const label = item.type === 'reasoning' ? '正在思考' : `正在${step.title}`;
      setActivity(view, running ? label : '正在继续');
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
  if (activeReply !== view) return;
  if (!interrupted) finish(view);
  if (!interrupted && !view.steps.size) view.activity.remove();
}
async function reconnectReply(view) {
  const id = activeConversation.id;
  await followReply(view, () => fetch(`/api/codex/stream?conversationId=${encodeURIComponent(id)}`, {
    cache: 'no-store',
    signal: view.controller.signal,
  }));
}

async function send(text, action) {
  if (draftQuote && !text.trim() && !selectedAttachments.length) {
    showHistoryAction('请写下想追问的问题。');
    input.focus();
    return;
  }
  if (activeReply) return steerCurrentTurn(text);
  text = text.trim();
  if (!text && selectedAttachments.length) text = '请查看附件并帮助我处理。';
  if (!text || pendingSteers.has(activeConversationId) || navigationBlocked() || !currentUser) return;
  updateUnread(activeConversationId);
  const quote = draftQuote;
  setDraftQuote(null);
  const attachments = selectedAttachments.slice();
  selectedAttachments = []; renderAttachmentList();
  forgetDraft(activeConversationId);
  $('#hint').textContent = '';
  setWelcome(false); input.value = ''; input.style.height = 'auto';
  if (!activeConversation) {
    activeConversation = { id: createConversationId(), threadId: null, title: text.slice(0, 64), createdAt: Date.now(), messages: [] };
    activeConversationId = activeConversation.id;
    if (!$('#history-search').value.trim()) {
      const { id, title, createdAt } = activeConversation;
      const firstRecent = conversations.findIndex(item => !item.pinned);
      conversations.splice(firstRecent < 0 ? conversations.length : firstRecent, 0, { id, title, createdAt });
    }
  }
  rememberSelection();
  $('#chat-title').textContent = activeConversation.title;
  closeModelPicker();
  const question = userMessage(text, true, attachments, null, quote);
  const record = { role: 'assistant', action, text: '', activity: '正在准备', steps: [], meta: '', status: 'running', attachments: [] };
  activeConversation.messages.push(record); renderHistory();
  const view = assistantMessage(record);
  input.focus({ preventScroll: true });
  showSentQuestion(question);
  view.submitting = true;
  await followReply(view, () => runCodex(view, text, attachments, quote));
}

async function steerCurrentTurn(text) {
  const view = activeReply;
  const { turn, conversation: { id } } = view;
  const prompt = text.trim();
  const quote = draftQuote;
  if (!turn || !prompt || pendingSteers.has(id) || navigationBlocked() || !currentUser) return;
  pendingSteers.set(id, view);
  updateControls();
  try {
    const response = await fetch('/api/codex/steer', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...turn, prompt, quote }),
    });
    if (!response.ok) throw new Error((await response.json().catch(() => ({}))).error || '补充内容发送失败，请重试。');
    if (pendingSteers.get(id) !== view) return;
    if (activeConversationId !== id) {
      const draft = drafts.get(id);
      if (draft?.text === text && draft.quote === quote) forgetDraft(id);
      return;
    }
    if (input.value === text && draftQuote === quote) {
      input.value = '';
      setDraftQuote(null);
      saveDraft();
      input.style.height = 'auto';
    }
    if (view !== activeReply) return;
    $('#hint').textContent = '补充内容已发送';
    $('#hint').classList.remove('error');
    if (document.activeElement === $('#send')) input.focus({ preventScroll: true });
  } catch (error) {
    if (activeReply === view) showHistoryMessage(error.message);
  } finally {
    if (pendingSteers.get(id) === view) {
      pendingSteers.delete(id);
      updateControls();
    }
  }
}

function releaseReply(view) {
  activeReply = null;
  // Never cancel a new POST before the server acknowledges the saved prompt.
  if (view.connected) view.controller.abort();
  clearInterval(view.timer);
  view.playback.dispose();
  view.follow?.remove();
  setCatPose(view, 'idle');
  for (const card of view.approvals.values()) {
    card.dispose(!view.savedRevision && Boolean(view.turn));
    card.remove();
  }
  view.approvals.clear();
  updateControls();
}

function detachReply() {
  if (!activeReply) return;
  const view = activeReply;
  statusRequest?.abort();
  backgroundReplies.set(view.conversation.id, view.approvals.size ? '待确认' : '生成中');
  releaseReply(view);
  scheduleReplyStatus();
}

async function followReply(view, openConnection) {
  const { record } = view;
  const conversation = activeConversation;
  activeReply = view;
  view.conversation = conversation;
  view.inputs = turnInputs(conversation.messages, conversation.messages.indexOf(record));
  view.follow = actionButton('跟随修改','file-diff',()=>followFiles(view,true));
  view.follow.classList.add('follow-changes');
  view.row.querySelector('.message-heading').append(view.follow);
  if (view.inputs.some(file=>file.extension==='.docx') && matchMedia('(min-width:1081px)').matches &&
      $('#preview').hidden && workspaceView.hidden) followFiles(view,true);
  view.playback = createReplyPlayback(view.answer);
  view.controller = new AbortController();
  updateControls();
  let refreshHistory = false;
  try {
    const opening = openConnection();
    pendingStarts.set(conversation.id, opening);
    const response = await opening.finally(() => {
      if (pendingStarts.get(conversation.id) === opening) pendingStarts.delete(conversation.id);
    });
    view.connected = true;
    if (activeReply !== view) {
      view.controller.abort();
      return;
    }
    if (!response.ok && view.submitting) {
      const { error } = await response.json().catch(() => ({ error: '发送失败，请重试。' }));
      if (activeReply !== view) return;
      const sent = conversation.messages.at(-2);
      conversation.messages.splice(-2);
      releaseReply(view);
      if (!conversation.messages.length) {
        activeConversation = null;
        activeConversationId = null;
        rememberSelection();
        $('#chat-title').textContent = '新对话';
      }
      renderTranscript(activeConversation, true);
      if (!input.value && !draftQuote && !selectedAttachments.length && !record.action) {
        setDraftQuote(sent.quote);
        input.value = sent.text;
        selectedAttachments = sent.attachments;
        renderAttachmentList();
        input.dispatchEvent(new Event('input'));
      }
      showHistoryAction(error, true);
      if (response.status !== 429 && activeConversation) await openConversation(conversation.id, { focus: false });
      void loadHistoryPage();
      return;
    }
    if (response.status === 204) refreshHistory = true;
    else await readCodexStream(view, response);
  } catch (error) {
    if (activeReply !== view) return;
    await view.playback.drain();
    if (activeReply !== view) return;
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
  }
  // A → B → A may reuse the same conversation ID, but never the same view.
  if (activeReply !== view) return;
  if (view.savedRevision !== undefined) {
    queueConversationSave(view);
    await flushHistory();
    if (activeReply !== view) return;
  }
  releaseReply(view);
  if (record.text || view.savedRevision !== undefined) addReplyActions(view, record.text);
  addFiles(view);
  if (view.savedRevision !== undefined) addChanges(view);
  if (!workspaceView.hidden) library.refresh();
  if (record.action === 'summary' && record.status === 'completed' && !refreshHistory && workspaceView.hidden && !input.value && !draftQuote) {
    await startBranch(view.row, true);
    return;
  }
  const completed = !refreshHistory && record.status === 'completed' && view.savedRevision !== undefined;
  if (completed && (!workspaceView.hidden || document.hidden)) notifyReply(conversation.id, conversation.title);
  else if (completed && !followingLatest) updateUnread(conversation.id, newReplyLabel);
  signalNewContent(completed);
  if (!workspaceView.hidden) void loadWorkspaceSummary();
  if (refreshHistory) await openConversation(conversation.id, { focus: false });
  else if (view.savedRevision !== undefined) void loadHistoryPage();
}
form.addEventListener('submit', event => { event.preventDefault(); send(input.value); });
input.addEventListener('keydown', event => { if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) { event.preventDefault(); form.requestSubmit(); } });
input.addEventListener('input', () => {
  saveDraft();
  input.style.height = 'auto';
  input.style.height = `${input.scrollHeight}px`;
});
$('#stop').addEventListener('click', async () => {
  const view = activeReply;
  const turn = view?.turn;
  if (!turn || view.stopping) return;
  view.stopping = true;
  const button = $('#stop');
  button.disabled = true;
  try {
    const response = await fetch('/api/codex/stop', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(turn),
    });
    if (!response.ok) throw new Error('停止失败');
  } catch {
    if (activeReply !== view || view.turn !== turn) return;
    view.stopping = false;
    $('#hint').textContent = '暂时无法停止，请重试。';
    $('#hint').classList.add('error');
    button.disabled = false;
  }
});
function reset() {
  if (uploadingCount || historyLoading) return;
  savePosition();
  if (activeConversation) saveDraft();
  detachReply();
  activeConversation = null; activeConversationId = null;
  if (!workspaceView.hidden) showWorkspacePage(false);
  closeModelPicker();
  followingLatest = true;
  newContent.hidden = true;
  rememberSelection(); renderHistory(); clearTranscript();
  setWelcome(true); $('#chat-title').textContent = '新对话';
  closeMobileSidebar();
  $('#hint').textContent = '';
  restoreDraft();
  input.focus();
}
function forgetDraft(id) {
  drafts.delete(id);
  try { localStorage.removeItem(userStorageKey('draft:' + (id || 'new'))); } catch {}
}
function saveDraft() {
  if (!currentUser || (!activeConversation && activeConversationId)) return;
  if (input.value || draftQuote || selectedAttachments.length) {
    drafts.set(activeConversationId, { text: input.value, attachments: selectedAttachments, quote: draftQuote });
    try {
      localStorage.setItem(userStorageKey('draft:' + (activeConversationId || 'new')), JSON.stringify(drafts.get(activeConversationId)));
    } catch { $('#hint').textContent = '本机存储空间不足，草稿仅保存在本页'; }
  } else forgetDraft(activeConversationId);
}
function restoreDraft() {
  let draft = drafts.get(activeConversationId);
  try { draft ??= JSON.parse(localStorage.getItem(userStorageKey('draft:' + (activeConversationId || 'new')))); } catch {}
  setDraftQuote(draft?.quote);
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
  if (visible) savePosition();
  if (visible || !workspaceView.hidden) closePreview();
  workspaceView.hidden = !visible;
  $('#chat-view').hidden = visible;
  questions.close();
  $('#chat-title').hidden = visible;
  const nav = $('#nav-home');
  if (visible) nav.setAttribute('aria-current', 'page');
  else nav.removeAttribute('aria-current');
  closeMobileSidebar();
  closeModelPicker();
  renderHistory();
  document.title = visible ? '我的空间 · 比鲁' : '比鲁';
  if (visible) {
    syncWorkspacePreferences();
    library.refresh();
    void loadWorkspaceSummary();
    if (archiveDirectory.open) void loadArchivePage();
    if (focus) $('#workspace-title').focus();
  } else {
    workspaceRequest?.abort();
    archiveListRequest?.abort();
    archivePreviewRequest?.abort();
    if (focus) input.focus();
    if (!activeConversation && activeConversationId) void openConversation(activeConversationId, { focus });
    else if (activeConversation && unread.get(activeConversationId) === newReplyLabel) {
      notifyCat();
      jumpToAnswer();
    }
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
      ? `输入 ${formatCount.format(day.inputTokens)} · 输出 ${formatCount.format(day.outputTokens)} token · ${day.measuredTurns} 轮`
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
    button.addEventListener('mouseleave', () => {
      if (selected) detail.textContent = selected.title;
    });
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
$('#close-attachment').addEventListener('click', () => attachmentDialog.close());
$('#attachment-image').addEventListener('error', event => {
  event.target.hidden = true;
  $('#attachment-preview-error').hidden = false;
});
attachmentDialog.addEventListener('close', () => $('#attachment-image').removeAttribute('src'));
let sidebarCollapsed = localStorage.getItem('yunjian:sidebar') === 'collapsed';

function updateSidebar(mobileOpen = false) {
  const mobile = compactLayout.matches;
  const expanded = mobile ? mobileOpen : !sidebarCollapsed;
  sidebar.inert = !expanded;
  sidebar.classList.toggle('open', mobile && mobileOpen);
  $('#app').classList.toggle('collapsed', !mobile && sidebarCollapsed);
  $('#open-sidebar').hidden = expanded;
  $('.sidebar-scrim').hidden = !(mobile && mobileOpen);
  $('.main').inert = mobile && mobileOpen;
  closeConversationMenu();
  closeModelPicker();
}

function closeMobileSidebar() {
  if (sidebar.classList.contains('open')) updateSidebar();
}

function toggleSidebar(expanded) {
  if (!compactLayout.matches) {
    sidebarCollapsed = !expanded;
    localStorage.setItem('yunjian:sidebar', expanded ? 'expanded' : 'collapsed');
  }
  updateSidebar(expanded);
  $(expanded ? '#close-sidebar' : '#open-sidebar').focus();
}

compactLayout.addEventListener('change', () => updateSidebar());
$('#open-sidebar').addEventListener('click', () => toggleSidebar(true));
$('#close-sidebar').addEventListener('click', () => toggleSidebar(false));
$('.sidebar-scrim').addEventListener('click', () => toggleSidebar(false));

document.addEventListener('keydown', event => {
  if (!currentUser || event.defaultPrevented || event.isComposing || $('dialog[open]')) return;
  if (event.key === 'Escape') {
    if (!accountMenu.hidden) {
      accountMenu.hidden = true;
      accountButton.setAttribute('aria-expanded', 'false');
      accountButton.focus();
    } else if ($('#usage-details').open) {
      $('#usage-details').open = false;
      $('.usage-summary').focus();
    } else if (sidebar.classList.contains('open') && !$('#history-search:focus')?.value) toggleSidebar(false);
    return;
  }
  if (!(event.metaKey || event.ctrlKey)) return;
  const key = event.key.toLowerCase();
  if (key === 'k') {
    event.preventDefault();
    reset();
  }
  if (key === 'f' && event.shiftKey) {
    event.preventDefault();
    toggleSidebar(true);
    $('#history-search').select();
  }
});

function renderAttachmentList() {
  const container = $('#attachment-row'); container.replaceChildren();
  container.hidden = selectedAttachments.length === 0;
  for (const [index, attachment] of selectedAttachments.entries()) {
    const chip = document.createElement('span'); chip.className = 'attachment-chip';
    const icon = makeIcon(attachment.mime?.startsWith('image/') ? 'image' : 'file-text');
    const name = document.createElement('span'); name.className = 'attachment-name'; name.textContent = attachment.name;
    const remove = document.createElement('button'); remove.type = 'button'; remove.setAttribute('aria-label', `移除 ${attachment.name}`); remove.append(makeIcon('x'));
    remove.onclick = () => { selectedAttachments.splice(index, 1); renderAttachmentList(); saveDraft(); };
    chip.append(icon, name, remove); container.append(chip);
  }
}

$('#attach-button').addEventListener('click', () => $('#file-input').click());
async function uploadFiles(files) {
  files = [...files];
  if (!files.length || activeReply || uploadingCount || historyLoading || !currentUser) return;
  if (selectedAttachments.length + files.length > 5) { $('#hint').textContent = '每条消息最多添加 5 个附件'; return; }
  uploadingCount++;
  $('#hint').textContent = '正在添加附件…'; $('#hint').classList.remove('error'); updateControls();
  try {
    for (const file of files) {
      if (file.size > 20 * 1024 * 1024) throw new Error(`${file.name} 超过 20 MB`);
      const response = await fetch('/api/uploads', { method: 'POST', headers: { 'Content-Type': file.type || 'application/octet-stream', 'X-File-Name': encodeURIComponent(file.name), 'X-File-Type': file.type || 'application/octet-stream' }, body: file });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || `无法添加 ${file.name}`);
      selectedAttachments.push(result);
    }
    $('#hint').textContent = ''; $('#hint').classList.remove('error');
  } catch (error) {
    $('#hint').textContent = error.message;
    $('#hint').classList.add('error');
  } finally {
    uploadingCount--;
    renderAttachmentList();
    saveDraft();
    updateControls();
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
  } else if (activeReply || historyLoading) {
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
  event.dataTransfer.dropEffect = currentUser && !activeReply && !uploadingCount && !historyLoading ? 'copy' : 'none';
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
  if (activeReply || historyLoading || uploadingCount) {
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

function savePosition() {
  if (!activeConversation || !scroll.clientHeight || !currentUser) return;
  const key = userStorageKey('position:' + activeConversation.id);
  try {
    if (followingLatest) { localStorage.removeItem(key); return; }
    const top = scroll.getBoundingClientRect().top;
    const rows = [...messages.querySelectorAll('.message')];
    const index = rows.findIndex(row => row.getBoundingClientRect().bottom > top);
    if (index >= 0) localStorage.setItem(key, JSON.stringify([index, rows[index].getBoundingClientRect().top - top]));
  } catch {}
}
function restorePosition() {
  try {
    const saved = localStorage.getItem(userStorageKey('position:' + activeConversation.id));
    if (!saved) return;
    const [index, offset] = JSON.parse(saved);
    const row = messages.querySelectorAll('.message')[index];
    if (row) {
      followingLatest = false;
      scroll.scrollTop += row.getBoundingClientRect().top - scroll.getBoundingClientRect().top - offset;
      lastScrollTop = scroll.scrollTop;
    }
  } catch {}
}
window.addEventListener('pagehide', savePosition);

function actionButton(label, icon, handler) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'reply-action';
  button.title = button.ariaLabel = label;
  button.append(makeIcon(icon), label);
  button.onclick = handler;
  return button;
}
function addFiles(view) {
  for (const file of view.record?.attachments || []) {
    const chip = attachmentControl(file);
    chip.className = 'user-attachment';
    chip.append(makeIcon('file-text'), file.name);
    view.answer.after(chip);
  }
}

function messagePosition(row) {
  return [...messages.querySelectorAll('.message')].indexOf(row);
}

async function startBranch(row, summary = false) {
  if (navigationBlocked() || !row.isConnected || !activeConversation) return;
  const position = messagePosition(row);
  const source = activeConversation;
  if (position < 0 || !source.messages[position]) return;
  if (!summary && !confirm('在新对话中接着聊？首次发送会带上截至这里的文字，附件内容需重新添加。')) return;
  if (!(await flushHistory()) || source !== activeConversation) return;
  try {
    const response = await fetch('/api/branch', { method:'POST', headers:{'Content-Type':'application/json'},
      body: JSON.stringify({ id:source.id, position, summary }) });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error);
    if (source === activeConversation && workspaceView.hidden) await openConversation(data.id);
    if (currentUser) void loadHistoryPage();
  } catch (error) { showHistoryAction(error.message, true); }
}

for (const button of document.querySelectorAll('#context-card [data-action]')) {
  button.onclick = () => {
    if (activeReply || !activeConversation?.threadId || navigationBlocked()) return;
    $('#context-card').hidePopover();
    if (input.value || draftQuote || selectedAttachments.length) return showHistoryAction('请先处理输入框中的草稿、引用和附件。');
    const action = button.dataset.action;
    void send(action === 'compact' ? '精简当前上下文' :
      '请只用文字为新会话总结当前任务，列出目标、已确认的需求、已有进度、关键文件、待办和风险。不要执行操作，不要包含密钥或凭据。', action);
  };
}

function turnInputs(items, position) {
  const files=[];
  for (let i=position-1; i>=0 && items[i].role==='user'; i--) files.unshift(...(items[i].attachments || []));
  return files;
}
function addChanges(view) {
  const record=view.record;
  if (record.inherited) return;
  const position=view.position ?? activeConversation.messages.indexOf(record);
  const inputs=view.inputs ?? turnInputs(activeConversation.messages,position);
  const changes=record.changes?.files || [];
  const documents=(record.attachments || []).filter(file=>file.extension==='.docx');
  if (changes.length || documents.length) {
    const files=document.createElement('div');
    files.className='change-summary';
    for (const doc of documents) {
      const before=inputs.find(file=>file.id===doc.sourceId);
      const label=before?'对比原稿 · ':'查看文档 · ';
      files.append(actionButton(label+doc.name,'file-text',()=>followFiles({
        record:{...record,changes:null,attachments:[doc]},inputs
      },true)));
    }
    if(changes.length) {
      const sum=key=>changes.reduce((n,file)=>n+file[key],0);
      const label=changes.length+' 项变更　+'+sum('additions')+'  −'+sum('deletions')+(record.changes.partial?'（部分）':'');
      files.append(actionButton(label,'file-diff',()=>followFiles({record:{...record,attachments:[]}},true)));
    }
    view.meta.parentElement.before(files);
  }
}

function openReport(record) {
  const usage=record.usage;
  const dialog=$('#turn-dialog');
  const report=$('.turn-report',dialog);
  const head=document.createElement('p');
  const status={completed:'已完成',interrupted:'已中断',running:'未完成',error:'失败'}[record.status] || '执行报告';
  const fmt=value=>value==null?'—':formatCount.format(value);
  const summary=[status, record.durationMs==null?'':formatDuration(record.durationMs),record.toolCount==null?'':record.toolCount+' 次工具',
    '↑ '+fmt(usage?.inputTokens),'↓ '+fmt(usage?.outputTokens)];
  head.textContent=summary.filter(Boolean).join('  ·  ');
  const list=document.createElement('dl');
  for(const [name,value] of [
    ['模型',record.model || '—'],['本轮总 Token',fmt(usage?.totalTokens)],['输入（含缓存）',fmt(usage?.inputTokens)],
    ['缓存输入',fmt(usage?.cachedInputTokens)],['缓存命中率',usage?.inputTokens?(100*usage.cachedInputTokens/usage.inputTokens).toFixed(1)+'%':'—'],
    ['输出（含推理）',fmt(usage?.outputTokens)],['推理 Token',fmt(usage?.reasoningOutputTokens)],
    ['耗时（含等待）',record.durationMs==null?'—':formatDuration(record.durationMs)]
  ]) {
    const term=document.createElement('dt'),amount=document.createElement('dd');
    term.textContent=name;amount.textContent=value;list.append(term,amount);
  }
  report.replaceChildren(head,list);
  $('button',dialog).onclick=()=>dialog.close();
  dialog.showModal();
}

async function rewriteQuestion(row,regenerate) {
  if(navigationBlocked() || !activeConversation) return;
  const source=activeConversation;
  let position=messagePosition(row);
  if(regenerate) {
    position--;
    while(position>0 && source.messages[position-1].role==='user') position--;
  }
  const prompt=source.messages[position];
  if(prompt?.role!=='user') return showHistoryAction('找不到原始问题，请新建分支继续。');
  let text=prompt.text;
  if(regenerate){
    const additions=source.messages.slice(position+1,messagePosition(row)).map(item=>
      (item.quote?'> '+item.quote.text+'\n':'')+item.text);
    text=[text,...additions].join('\n\n');
    if(text.length>input.maxLength)return showHistoryAction('原问题和补充较长，请编辑后发送。');
    if(!confirm('在新分支重新生成？会调用模型，原对话保持不变。'))return;
  }
  if(!(await flushHistory()) || activeConversation!==source)return;
  historyActionPending=true;
  updateControls();
  let id;
  try {
    const response=await fetch('/api/branch',{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({id:source.id,position,rewrite:true})});
    const data=await response.json();
    if(!response.ok)throw new Error(data.error);
    id=data.id;
  } catch(error){showHistoryAction(error.message,true);return;}
  finally{historyActionPending=false;updateControls();}
  drafts.set(id,{text,quote:prompt.quote,attachments:[...(prompt.attachments||[])]});
  await openConversation(id);
  void loadHistoryPage();
  if(activeConversationId!==id)return;
  if(regenerate) await send(input.value);
  else {
    input.focus();
    input.setSelectionRange(text.length,text.length);
    showHistoryAction('已打开分支，编辑后发送即可。');
  }
}
