const $ = selector => document.querySelector(selector);
const number = value => value == null ? '—' : value.toLocaleString('zh-CN');
const meter = $('#context-meter');
const panel = $('#context-card');
const note = $('#cat-note');
let noteTimer;
const warned = new Set();

export function notifyCat(message, click, pose = 'happy', { reply } = {}) {
  clearTimeout(noteTimer);
  note.classList.toggle('reply-notice', Boolean(reply));
  note.hidden = !message;
  note.querySelector('bilu-cat').dataset.pose = pose;
  const text = $('#cat-note-text');
  if (reply) {
    const heading = document.createElement('strong');
    heading.dataset.replyId = reply.id;
    heading.textContent = reply.title;
    const status = document.createElement('small');
    status.textContent = message;
    const preview = document.createElement('span');
    preview.textContent = reply.preview;
    text.replaceChildren(heading, status, preview);
  } else text.textContent = message || '';
  text.onclick = () => { notifyCat(); click?.(); };
  note.lastElementChild.onclick = () => notifyCat();
  if (message) noteTimer = setTimeout(() => notifyCat(), reply ? 4000 : 10000);
}

export function updateMeter(conversation, busy) {
  meter.hidden = !conversation?.messages.length;
  if (meter.hidden) { panel.hidePopover(); return; }
  const reply = conversation.messages.findLast(message => message.role === 'assistant' && !message.inherited);
  const context = reply?.context;
  const usage = reply?.usage;
  const percent = context?.window ? Math.round(context.tokens * 100 / context.window) : null;
  meter.querySelector('span').textContent = percent == null ? '—' : percent + '%';
  meter.style.setProperty('--arc', (percent || 0) + '%');
  meter.classList.toggle('high', percent >= 80);
  if (percent >= 80 && !warned.has(conversation.id)) {
    warned.add(conversation.id);
    notifyCat('上下文约占 ' + percent + '%，可以考虑精简啦', () => {
      if (meter.offsetWidth && !panel.matches(':popover-open')) panel.showPopover();
    }, 'waiting');
  }
  const progress = panel.querySelector('progress');
  progress.hidden = percent == null;
  progress.value = percent || 0;
  $('#context-size').textContent = context
    ? '最近一次请求约 ' + number(context.tokens) + ' / ' + number(context.window) + ' Token'
    : '暂无上下文快照，等待模型上报';
  const list = $('#context-stats');
  list.replaceChildren();
  for (const [label, value] of [
    ['本轮新增输入', usage ? Math.max(0, usage.inputTokens - usage.cachedInputTokens) : null],
    ['缓存输入', usage?.cachedInputTokens], ['输出', usage?.outputTokens],
  ]) {
    const term = document.createElement('dt'), amount = document.createElement('dd');
    term.textContent = label;
    amount.textContent = number(value);
    list.append(term, amount);
  }
  for (const button of panel.querySelectorAll('[data-action]')) button.disabled = busy || !conversation.threadId;
}

function positionPanel() {
  const rect = meter.getBoundingClientRect();
  panel.style.right = Math.max(10, Math.min(innerWidth - panel.offsetWidth - 10, innerWidth - rect.right)) + 'px';
  panel.style.bottom = Math.max(10, innerHeight - rect.top + 10) + 'px';
  panel.style.maxHeight = Math.max(120, rect.top - 20) + 'px';
}
panel.addEventListener('toggle', () => { if (panel.matches(':popover-open')) positionPanel(); });
window.addEventListener('resize', () => { if (panel.matches(':popover-open')) positionPanel(); });

export function locate(container, position, query) {
  if (position == null && !query) return null;
  const rows = Array.from(container.querySelectorAll(container.id === 'messages' ? '.message' : 'article'));
  const needle = query?.toLowerCase();
  const row = rows[position] || (needle && rows.find(row => (row.querySelector('.answer,.user-bubble')?.textContent || '').toLowerCase().includes(needle)
    || row.querySelector('.quote-text')?.textContent.toLowerCase().includes(needle)
    || [...row.querySelectorAll('.user-attachment')].some(file => file.textContent.toLowerCase().includes(needle))));
  if (!row) return null;
  row.classList.remove('found');
  requestAnimationFrame(() => row.classList.add('found'));
  return row;
}

export function installSelection(onQuote) {
  const button = $('#ask-selection');
  const input = $('#input');
  let quote;
  document.addEventListener('selectionchange', () => {
    const selection = getSelection();
    button.hidden = true;
    if (!selection.rangeCount || selection.isCollapsed || !$('#messages').contains(selection.anchorNode)
      || !$('#messages').contains(selection.focusNode)) return;
    const text = selection.toString().trim();
    if (!text) return;
    const range = selection.getRangeAt(0);
    const node = range.commonAncestorContainer;
    const origin = node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement;
    const source = origin.closest('.activity') ? 'tool' : origin.closest('.answer') ? 'assistant'
      : origin.closest('.user-bubble') ? 'user' : 'conversation';
    quote = { text, source };
    const box = range.getBoundingClientRect();
    button.style.left = Math.max(6, Math.min(innerWidth - 100, box.left + box.width / 2 - 44)) + 'px';
    button.style.top = Math.max(6, box.top - 40) + 'px';
    button.hidden = false;
  });
  $('#chat-scroll').addEventListener('scroll', () => { button.hidden = true; }, { passive: true });
  button.onmousedown = event => event.preventDefault();
  button.onclick = () => {
    if (quote.text.length > input.maxLength) {
      button.textContent = '引用最多 12000 字';
      setTimeout(() => { button.textContent = '引用追问'; }, 1600);
      return;
    }
    button.hidden = true;
    getSelection().removeAllRanges();
    onQuote(quote);
    input.focus({ preventScroll: true });
  };
}

export function installBreakReminder() {
  let last = Date.now(), active = 0;
  document.addEventListener('visibilitychange', () => {
    if (Date.now() - last > 300000) active = 0;
    last = Date.now();
  });
  function tick() {
    const now = Date.now();
    if (now - last > 300000) active = 0;
    else if (!document.hidden) active += now - last;
    last = now;
    if (active >= 7200000 && note.hidden && !$('.auth-locked')) {
      active = 0;
      notifyCat('已经忙了两小时，和我一起伸个懒腰吧。', null, 'inviting');
    }
  }
  document.addEventListener('pointerdown', tick);
  document.addEventListener('keydown', tick);
}
