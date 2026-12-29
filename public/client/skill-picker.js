import { $, form, input, makeIcon } from './dom.js';
import { session, navigationBlocked } from './state.js';

export function createSkillPicker({ openDesk, saveDraft }) {
  const panel = $('#skill-picker');
  const trigger = $('#skill-trigger');
  const chip = $('#skill-chip');
  const query = $('#skill-query');
  const list = $('#skill-options');
  const status = $('#skill-status');
  const open = () => panel.matches(':popover-open');
  let selected, token, request, skills, cursor = 0;

  function position() {
    if (!open()) return;
    const bounds = form.getBoundingClientRect();
    const viewport = window.visualViewport;
    const top = viewport?.offsetTop || 0;
    const bottom = top + (viewport?.height || innerHeight);
    const spaceAbove = bounds.top - top;
    const spaceBelow = bottom - bounds.bottom;
    const above = spaceAbove >= spaceBelow;
    const available = Math.max(spaceAbove, spaceBelow) - 14;
    panel.style.maxHeight = Math.min(bottom - top - 16, Math.max(172, available)) + 'px';
    panel.style.left = Math.max(8, Math.min(bounds.left, innerWidth - panel.offsetWidth - 8)) + 'px';
    panel.style.top = above
      ? Math.max(top + 8, bounds.top - panel.offsetHeight - 6) + 'px'
      : Math.min(bottom - panel.offsetHeight - 8, bounds.bottom + 6) + 'px';
  }

  function close() {
    if (open()) panel.hidePopover();
  }

  panel.onbeforetoggle = event => {
    if (event.newState !== 'closed') return;
    request?.abort();
    token = skills = request = null;
    query.value = '';
    list.replaceChildren();
    for (const el of [input, query]) el.removeAttribute('aria-activedescendant');
    input.removeAttribute('aria-controls');
    trigger.setAttribute('aria-expanded', 'false');
  };

  function restore(skill) {
    close();
    selected = skill?.id && skill.name ? { id: skill.id, name: skill.name } : null;
    chip.hidden = !selected;
    $('span', chip).textContent = selected ? '$' + selected.name : '';
    chip.title = selected ? '本次发送将使用 $' + selected.name : '';
  }

  function select(skill) {
    if (skill && (navigationBlocked() || session.activeReply || !session.currentUser)) return;
    const mention = token;
    restore(skill);
    // Replace just the typed token. Keep text on either side and the caret.
    if (mention && skill && input.value.slice(mention.start, mention.end) === '$' + mention.text) {
      input.setRangeText('', mention.start, mention.end, 'end');
      input.dispatchEvent(new Event('input'));
    } else saveDraft();
    input.focus({ preventScroll: true });
  }

  function highlight(index) {
    const buttons = list.children;
    const target = token ? input : query;
    if (!buttons.length) return target.removeAttribute('aria-activedescendant');
    buttons[cursor]?.setAttribute('aria-selected', 'false');
    cursor = (index + buttons.length) % buttons.length;
    buttons[cursor].setAttribute('aria-selected', 'true');
    target.setAttribute('aria-activedescendant', buttons[cursor].id);
    buttons[cursor].scrollIntoView({ block: 'nearest' });
  }

  function render() {
    if (!skills) return;
    const needle = (token?.text ?? query.value.trim()).toLowerCase();
    const matches = skills.filter(skill => (skill.name + ' ' + skill.description).toLowerCase().includes(needle));
    matches.sort((a, b) => Number(b.name === needle) - Number(a.name === needle));
    list.replaceChildren();
    matches.forEach((skill, i) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.id = 'skill-option-' + i;
      button.dataset.skillId = skill.id;
      button.setAttribute('role', 'option');
      button.tabIndex = -1;
      const name = document.createElement('strong');
      name.textContent = '$' + skill.name;
      const scope = document.createElement('small');
      scope.textContent = skill.scope === 'public' ? '公共' : '个人';
      const description = document.createElement('span');
      description.textContent = skill.description;
      button.append(makeIcon(selected?.id === skill.id ? 'check' : 'blocks'), name, scope, description);
      button.onclick = () => select(skill);
      list.append(button);
    });
    status.hidden = matches.length > 0;
    status.textContent = skills.length ? '没有匹配的技能' : '还没有可用的技能，去「管理技能」创建或启用。';
    list.scrollTop = 0;
    position();
    highlight(0);
  }

  async function show(mention) {
    if (navigationBlocked() || session.activeReply || !session.currentUser) return;
    token = mention;
    query.hidden = !!mention;
    if (mention) input.setAttribute('aria-controls', list.id);
    if (!open()) panel.showPopover({ source: trigger });
    trigger.setAttribute('aria-expanded', 'true');
    if (!mention) query.focus({ preventScroll: true });
    if (skills) return render();
    if (request) return;
    const controller = request = new AbortController();
    status.hidden = false;
    status.textContent = '正在读取技能…';
    position();
    try {
      const response = await fetch('/api/skills', { cache: 'no-store', signal: controller.signal });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || '暂时无法读取技能，请重试。');
      if (controller.signal.aborted) return;
      skills = data.skills.filter(skill => skill.enabled);
      render();
    } catch (error) {
      if (!controller.signal.aborted) status.textContent = error.message;
    } finally {
      if (request === controller) request = null;
    }
  }

  function suggest(event) {
    if (event.isComposing || session.activeReply || document.activeElement !== input) return;
    const end = input.selectionStart;
    const match = input.value.slice(0, end).match(/(?:^|\s)\$([a-z0-9-]*)$/);
    if (!match || /^\d+$/.test(match[1]) || input.selectionEnd !== end || /[\w-]/.test(input.value[end] || '')) {
      if (open()) close();
      return;
    }
    const text = match[1];
    void show({ start: end - text.length - 1, end, text });
  }

  function keydown(event) {
    if (!open() || event.isComposing || event.keyCode === 229 || event.shiftKey || event.metaKey || event.ctrlKey || event.altKey) return;
    if (event.key === 'Escape') close();
    else if (event.key === 'ArrowDown') highlight(cursor + 1);
    else if (event.key === 'ArrowUp') highlight(cursor - 1);
    else if (event.key === 'Enter' && (request || list.children[cursor])) list.children[cursor]?.click();
    else if (token && ['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return close();
    else return;
    event.preventDefault();
    event.stopImmediatePropagation();
  }

  trigger.onclick = event => {
    event.preventDefault();
    if (open()) close();
    else void show(null);
  };
  $('#skill-remove').onclick = () => select(null);
  $('#skill-manage').onclick = () => {
    close();
    openDesk('skills');
  };
  query.oninput = render;
  query.onkeydown = keydown;
  input.addEventListener('input', suggest);
  input.addEventListener('keydown', keydown, true);
  form.addEventListener('submit', close);
  $('#app').addEventListener('pagechange', close);
  window.addEventListener('resize', position);
  window.visualViewport?.addEventListener('resize', position);
  document.addEventListener('skills-changed', event => {
    close();
    if (!selected) return;
    const { path, skill, method } = event.detail || {};
    const previous = '/' + encodeURIComponent(selected.id);
    if (path === previous && (method === 'DELETE' || skill?.enabled === false)) restore(null);
    else if (path === previous + '/publish') restore(skill);
    else return;
    saveDraft();
  });
  return { select, restore, get selected() { return selected; } };
}
