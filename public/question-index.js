// All entries come from the current transcript, in the same order as its user messages.
export function createQuestionIndex(scroll, onJump) {
  const trigger = document.getElementById('index-trigger');
  const nav = document.getElementById('question-index');
  const rail = document.getElementById('question-rail');
  const panel = document.getElementById('question-panel');
  const count = document.getElementById('question-count');
  const list = document.getElementById('question-list');
  const rows = [];
  let current = -1;
  let selected = -1;
  let pinned = false;
  let closeTimer;
  let highlightTimer;
  let highlighted = -1;
  let drag;

  function add(row, text, attachments) {
    if (highlighted !== -1) clearHighlight();
    const index = rows.push(row) - 1;
    const button = document.createElement('button');
    button.type = 'button';
    button.tabIndex = -1;
    const number = document.createElement('span');
    number.textContent = index + 1;
    const label = document.createElement('span');
    const prompt = (text || '').trim().replace(/\s+/g, ' ');
    const files = attachments.map(file => file.name).join('、');
    label.textContent = files && (!prompt || prompt === '请查看附件并帮助我处理。') ? files : prompt || '附件';
    if (label.textContent.length > 16) label.title = label.textContent;
    button.append(number, label);
    button.addEventListener('click', () => jump(index));
    list.append(button);
    count.textContent = `共 ${rows.length} 轮`;
    trigger.hidden = nav.hidden = false;
  }

  function clearHighlight() {
    clearTimeout(highlightTimer);
    rows[highlighted]?.classList.remove('question-target');
    highlighted = -1;
  }

  function clear() {
    close();
    clearHighlight();
    rows.length = 0;
    current = selected = -1;
    rail.replaceChildren();
    list.replaceChildren();
    trigger.hidden = nav.hidden = true;
  }

  // Find the last question above the reading edge without measuring every message.
  function visibleIndex() {
    if (scroll.scrollHeight - scroll.clientHeight - scroll.scrollTop <= 2) {
      // The last few questions can share one scroll position.
      if (highlighted !== -1 && rows[highlighted].getBoundingClientRect().top >= scroll.getBoundingClientRect().top + 22) {
        return highlighted;
      }
      return rows.length - 1;
    }
    const edge = scroll.getBoundingClientRect().top + 32;
    let low = 0, high = rows.length;
    while (low + 1 < high) {
      const mid = (low + high) >> 1;
      if (rows[mid].getBoundingClientRect().top <= edge) low = mid;
      else high = mid;
    }
    return low;
  }

  function sync() {
    if (!rows.length || !scroll.clientHeight) return;
    // Keep marks distinct on long threads. The list always includes every question.
    const size = Math.min(rows.length, 36, Math.max(1, Math.floor((scroll.clientHeight - 32) / 10)));
    if (rail.childElementCount !== size) {
      rail.replaceChildren();
      for (let i = 0; i < size; i++) {
        const mark = document.createElement('button');
        mark.type = 'button';
        mark.tabIndex = -1;
        const target = () => Math.round(i * (rows.length - 1) / Math.max(1, size - 1));
        mark.addEventListener('click', () => jump(target()));
        mark.addEventListener('pointerenter', event => {
          if (event.pointerType === 'mouse' && !pinned) select(target(), false);
        });
        rail.append(mark);
      }
    }
    const index = visibleIndex();
    if (current !== index) {
      list.children[current]?.removeAttribute('aria-current');
      current = index;
      list.children[current].setAttribute('aria-current', 'location');
    }
    const mark = rail.children[Math.round(current * (size - 1) / Math.max(1, rows.length - 1))];
    if (!mark.classList.contains('current')) {
      rail.querySelector('.current')?.classList.remove('current');
      mark.classList.add('current');
    }
  }

  function select(index, focus) {
    if (selected !== -1) list.children[selected].tabIndex = -1;
    selected = index;
    const item = list.children[selected];
    item.tabIndex = 0;
    if (focus) item.focus({ preventScroll: true });
    item.scrollIntoView({ block: 'nearest', behavior: 'instant' });
  }

  function open(pin) {
    if (!rows.length || !scroll.clientHeight) return;
    clearTimeout(closeTimer);
    pinned = pin;
    sync();
    panel.inert = false;
    trigger.setAttribute('aria-expanded', 'true');
    select(current, pin);
  }

  function close(restoreFocus = false) {
    clearTimeout(closeTimer);
    pinned = false;
    drag = null;
    list.classList.remove('dragging');
    panel.inert = true;
    trigger.setAttribute('aria-expanded', 'false');
    if (restoreFocus) trigger.focus({ preventScroll: true });
  }

  function jump(index) {
    close();
    scroll.focus({ preventScroll: true });
    clearHighlight();
    highlighted = index;
    rows[index].classList.add('question-target');
    highlightTimer = setTimeout(clearHighlight, 2000);
    onJump(rows[index]);
    sync();
  }

  trigger.addEventListener('click', () => pinned ? close() : open(true));
  document.getElementById('close-index').addEventListener('click', () => close(true));
  rail.addEventListener('pointerenter', event => {
    if (event.pointerType === 'mouse' && panel.inert) open(false);
  });
  nav.addEventListener('pointerenter', () => clearTimeout(closeTimer));
  nav.addEventListener('pointerleave', () => {
    if (!pinned) closeTimer = setTimeout(close, 200);
  });
  function closeOutside(event) {
    if (!panel.inert && !nav.contains(event.target) && !trigger.contains(event.target)) close();
  }
  document.addEventListener('pointerdown', closeOutside);
  document.addEventListener('focusin', closeOutside);
  document.addEventListener('keydown', event => {
    if (panel.inert || event.defaultPrevented || event.isComposing) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      close(nav.contains(document.activeElement));
      return;
    }
    if (!list.contains(event.target) && (pinned || event.target.matches('input, button, [contenteditable]') ||
        (event.target.matches('textarea') && event.target.value))) return;
    const last = rows.length - 1;
    const next = { ArrowUp: Math.max(0, selected - 1), ArrowDown: Math.min(last, selected + 1), Home: 0, End: last };
    if (Object.hasOwn(next, event.key)) {
      event.preventDefault();
      pinned = true;
      clearTimeout(closeTimer);
      select(next[event.key], true);
    }
  });

  // Touch and trackpad scrolling stay native. A mouse drag must not also select a row.
  list.addEventListener('pointerdown', event => {
    if (event.pointerType !== 'mouse' || event.button !== 0 || !event.target.closest('button')) return;
    drag = { y: event.clientY, top: list.scrollTop };
  });
  list.addEventListener('pointermove', event => {
    if (!drag || !(event.buttons & 1)) return;
    const offset = drag.y - event.clientY;
    if (Math.abs(offset) < 5 && !list.hasPointerCapture(event.pointerId)) return;
    list.setPointerCapture(event.pointerId);
    list.classList.add('dragging');
    list.scrollTop = drag.top + offset;
  });
  function endDrag() {
    drag = null;
    list.classList.remove('dragging');
  }
  list.addEventListener('pointerup', endDrag);
  list.addEventListener('pointercancel', endDrag);
  return { add, clear, sync, close };
}
