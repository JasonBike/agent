import { makeIcon, $, archiveDirectory, workspaceView } from './dom.js';

let historyMenuTrigger = null;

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

function showActionMenu(trigger, groups) {
  if (historyMenuTrigger === trigger) return closeConversationMenu(true);
  closeConversationMenu();
  const menu = $('#conversation-menu');
  historyMenuTrigger = trigger;
  trigger.setAttribute('aria-expanded', 'true');
  menu.replaceChildren(
    ...groups.map((actions) => {
      const group = document.createElement('div');
      group.className = 'conversation-menu-group';
      for (const [label, icon, action, disabled, danger] of actions) {
        const button = document.createElement('button');
        button.type = 'button';
        button.disabled = Boolean(disabled);
        if (disabled) button.title = disabled === true ? '请先解锁这条对话' : disabled;
        button.classList.toggle('danger', Boolean(danger));
        button.append(makeIcon(icon), label);
        button.onclick = () => {
          closeConversationMenu(true);
          void action();
        };
        group.append(button);
      }
      return group;
    })
  );
  menu.hidden = false;
  const anchor = trigger.getBoundingClientRect();
  const rect = menu.getBoundingClientRect();
  menu.style.left = `${Math.max(8, Math.min(anchor.left, innerWidth - rect.width - 8))}px`;
  menu.style.top = `${Math.max(8, Math.min(anchor.bottom + 4, innerHeight - rect.height - 8))}px`;
  $('button:not(:disabled)', menu)?.focus({ preventScroll: true });
}

function showHistoryAction(message, error = false) {
  const status = $(
    archiveDirectory.open && !workspaceView.hidden ? '#archive-action-status' : '#history-action-status'
  );
  status.hidden = false;
  status.textContent = message;
  status.classList.toggle('error', error);
  clearTimeout(status.dismiss);
  status.dismiss = setTimeout(
    () => {
      status.hidden = true;
    },
    error ? 6500 : 3500
  );
}

$('#history').addEventListener('scroll', () => closeConversationMenu());
workspaceView.addEventListener('scroll', () => closeConversationMenu());
window.addEventListener('resize', () => closeConversationMenu());
document.addEventListener('click', (event) => {
  if (historyMenuTrigger && !event.target.closest('#conversation-menu, [data-conversation-menu]'))
    closeConversationMenu();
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
  const next =
    event.key === 'Home'
      ? 0
      : event.key === 'End'
        ? items.length - 1
        : (index + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
  event.preventDefault();
  items[next]?.focus();
});

export { showHistoryAction, closeConversationMenu, historyIconButton, showActionMenu };
