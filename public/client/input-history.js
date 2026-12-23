// A recalled prompt is a preview until the user edits it or submits it.
// Keep the draft separately so browsing never writes old prompts into storage.
export function recentPrompts(items) {
  const result = [];
  for (const item of items) {
    if (typeof item !== 'string' || !item.trim() || item.length > 12000) continue;
    if (result.at(-1) !== item) result.push(item);
    if (result.length === 50) break;
  }
  return result;
}

export function installInputHistory({ input, form, session, resize }) {
  const trigger = document.getElementById('history-trigger');
  const panel = document.getElementById('input-history');
  const list = document.getElementById('input-history-list');
  const restore = document.getElementById('restore-input');
  const tabs = panel.querySelectorAll('[data-scope]');
  let request,
    cursor = -1,
    entries = [],
    original,
    scope = 'chat',
    selected;
  const isOpen = () => panel.matches(':popover-open');
  function reset() {
    request?.abort();
    request = null;
    entries = [];
    cursor = -1;
    selected = original = undefined;
    restore.hidden = true;
    list.replaceChildren();
    if (isOpen()) panel.hidePopover();
  }
  function show(index) {
    if (index < 0) {
      if (original !== undefined) {
        input.value = original;
        resize();
      }
      reset();
    } else {
      original ??= input.value;
      cursor = Math.min(entries.length - 1, index);
      input.value = entries[cursor];
      restore.hidden = false;
      restore.textContent = '历史 ' + (cursor + 1) + ' / ' + entries.length + ' · 还原草稿';
      resize();
      if (isOpen()) panel.hidePopover();
    }
    input.focus({ preventScroll: true });
    input.setSelectionRange(input.value.length, input.value.length);
  }
  function position() {
    if (!isOpen()) return;
    const bounds = form.getBoundingClientRect();
    const top = bounds.top,
      below = innerHeight - bounds.bottom;
    const above = top >= below;
    const available = (above ? top : below) - 16;
    const small = available < 165;
    panel.style.left = Math.max(8, Math.min(bounds.left, innerWidth - panel.offsetWidth - 8)) + 'px';
    panel.style.maxHeight = (small ? innerHeight - 32 : available) + 'px';
    panel.style.bottom = small ? '16px' : above ? innerHeight - top + 6 + 'px' : 'auto';
    panel.style.top = small || above ? 'auto' : bounds.bottom + 6 + 'px';
  }
  function render() {
    list.replaceChildren();
    if (!entries.length) list.textContent = '暂无可用的输入历史';
    entries.forEach((text, i) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.title = button.textContent = text;
      button.onclick = () => show(i);
      list.append(button);
    });
    position();
  }
  async function load(nextScope, recall = false) {
    request?.abort();
    const controller = (request = new AbortController());
    const chat = session.activeConversation;
    const owner = session.currentUser;
    scope = nextScope;
    selected = chat;
    function localPrompts() {
      const items = chat?.messages || [];
      const prompts = [];
      for (let i = items.length - 1; i >= 0 && prompts.length < 50; i--) {
        const m = items[i];
        if (m.role === 'user' && !m.automatic && !m.inherited && !items[i + 1]?.action) prompts.push(m.text);
      }
      return prompts;
    }
    for (const tab of tabs) tab.setAttribute('aria-pressed', String(tab.dataset.scope === scope));
    list.textContent = '读取中…';
    position();
    try {
      if (scope === 'account') {
        const response = await fetch('/api/input-history', { cache: 'no-store', signal: controller.signal });
        if (!response.ok) throw new Error('读取失败，请重试');
        const { prompts } = await response.json();
        if (controller.signal.aborted || owner !== session.currentUser || chat !== session.activeConversation)
          return;
        entries = recentPrompts(prompts);
      } else entries = recentPrompts(localPrompts());
      if (recall && entries.length) show(0);
      else {
        if (recall) panel.showPopover();
        render();
      }
    } catch (error) {
      if (controller.signal.aborted) return;
      list.textContent = error.message;
      if (recall) panel.showPopover();
      position();
    }
  }
  const defaultScope = () => (session.activeConversation ? 'chat' : 'account');
  trigger.onclick = () => {
    if (isOpen()) return panel.hidePopover();
    if (cursor >= 0) show(-1);
    panel.showPopover();
    void load(defaultScope());
  };
  for (const tab of tabs) tab.onclick = () => load(tab.dataset.scope);
  panel.ontoggle = () => trigger.setAttribute('aria-expanded', String(isOpen()));
  window.addEventListener('resize', position);
  restore.onclick = () => show(-1);
  function keydown(event) {
    if (
      event.isComposing ||
      event.keyCode === 229 ||
      event.ctrlKey ||
      event.altKey ||
      event.metaKey ||
      event.shiftKey
    )
      return;
    if (event.key === 'Escape' && (cursor >= 0 || request)) {
      event.preventDefault();
      show(-1);
      return;
    }
    if (!['ArrowUp', 'ArrowDown'].includes(event.key) || !session.currentUser || session.historyLoading) return;
    if (input.selectionStart !== input.selectionEnd || isOpen()) return;
    if (cursor < 0) {
      if (event.key !== 'ArrowUp' || input.value) return;
      event.preventDefault();
      void load(defaultScope(), true);
      return;
    }
    if (selected !== session.activeConversation || input.selectionStart !== input.value.length) return;
    event.preventDefault();
    show(cursor + (event.key === 'ArrowUp' ? 1 : -1));
  }
  input.addEventListener('keydown', keydown);
  input.addEventListener('input', reset);
  form.addEventListener('submit', reset);
  return {
    reset,
    draftText: () => original ?? input.value,
    cancel() {
      if (cursor >= 0) show(-1);
      else reset();
    },
  };
}
