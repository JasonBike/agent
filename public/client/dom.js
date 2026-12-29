const $ = (selector, root = document) => root.querySelector(selector);
const messages = $('#messages');
const input = $('#input');
const form = $('#form');
const scroll = $('#chat-scroll');
const newContent = $('#new-content');

const workspaceView = $('#workspace-view');
const sidebar = $('#sidebar');
const compactLayout = window.matchMedia('(max-width: 800px)');
const archiveDirectory = $('#archive-directory');

const formatCount = new Intl.NumberFormat('zh-CN');

function makeIcon(name) {
  const icon = document.createElement('i');
  icon.className = `icon-${name}`;
  icon.setAttribute('aria-hidden', 'true');
  return icon;
}

async function copyText(text) {
  if (navigator.clipboard?.writeText && window.isSecureContext) {
    try {
      return await navigator.clipboard.writeText(text);
    } catch {
      /* Try the HTTP-compatible copy path. */
    }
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

function actionButton(label, icon, handler) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'reply-action';
  button.title = button.ariaLabel = label;
  button.append(makeIcon(icon), label);
  button.onclick = handler;
  return button;
}

export {
  makeIcon,
  $,
  archiveDirectory,
  workspaceView,
  copyText,
  formatCount,
  scroll,
  newContent,
  messages,
  input,
  form,
  compactLayout,
  sidebar,
  actionButton,
};

export function setChatTitle(title = '新对话') {
  $('#chat-title').textContent = title;
  syncTabTitle();
}

function syncTabTitle() {
  let title = '';
  if (!workspaceView.hidden) {
    title = workspaceView.classList.contains('desk-active')
      ? $('#desk-nav [aria-current="page"]').textContent.trim()
      : $('#space-heading').textContent;
  } else if ($('#welcome').classList.contains('hidden')) {
    title = $('#chat-title').textContent.trim();
  }
  const next = title ? title + ' · 比鲁' : '比鲁';
  if (document.title !== next) document.title = next;
}

export function messagePosition(row) {
  return [...messages.querySelectorAll('.message')].indexOf(row);
}

// Keep the landscape, navigation and work area in sync even when a reply
// or a restored thread replaces the welcome screen outside the router.
export function syncPage() {
  syncTabTitle();
  const app = $('#app');
  const page = sidebar.classList.contains('open') ? 'history'
    : !workspaceView.hidden ? (workspaceView.classList.contains('files-only') ? 'files' : 'workspace')
    : $('#welcome').classList.contains('hidden') ? 'chat' : 'home';
  const tasks = page === 'workspace' && workspaceView.dataset.tab === 'tasks';
  const changed = app.dataset.page !== page;
  if (changed) app.dataset.page = page;
  // Both full-window views share their title row with the global navigation.
  const header = $('.sea-header');
  const host = page === 'chat' ? $('.topbar') : page === 'workspace' ? $('.space-hero') : app;
  if (header.parentElement !== host) {
    if (host === app) host.prepend(header);
    else host.append(header);
  }
  const selected = { home: 'home', history: 'talk', chat: 'talk', files: 'files', workspace: tasks ? 'tasks' : 'profile' }[page];
  for (const id of ['home', 'talk', 'tasks', 'files', 'profile']) {
    const button = $('#sea-' + id);
    if (id === selected) button.setAttribute('aria-current', 'page');
    else button.removeAttribute('aria-current');
  }
  if (changed) app.dispatchEvent(new Event('pagechange'));
}
