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
const attachmentDialog = $('#attachment-dialog');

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
  attachmentDialog,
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
