import { $, makeIcon } from './dom.js';

const frequencies = { once: '仅一次', daily: '每天', weekly: '每周' };
const outcomes = { running: '正在执行', completed: '已完成', interrupted: '已停止', error: '未成功' };
const browserZone = Intl.DateTimeFormat().resolvedOptions().timeZone;

function element(tag, cls, text) {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text) node.textContent = text;
  return node;
}

function button(label, icon, run, cls = '') {
  const el = element('button', 'rt-button ' + cls);
  el.type = 'button';
  el.title = el.ariaLabel = label;
  if (icon) el.append(makeIcon(icon));
  el.append(label);
  el.onclick = run;
  return el;
}

// Keep the editor in the browser's local time and send an absolute first occurrence.
function localTime(epoch) {
  const date = new Date(epoch);
  return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}

function describeTime(epoch) {
  return new Date(epoch).toLocaleString('zh-CN', {
    month: 'numeric', day: 'numeric', weekday: 'short', hour: '2-digit', minute: '2-digit', hour12: false,
  });
}

function memoryFields() {
  return '<label>要记住什么？' +
    '<textarea name="content" rows="3" required maxlength="400" placeholder="例如，解释技术问题时，先给结论，再给一个简短的例子。"></textarea></label>' +
    '<label class="rt-consent"><input type="checkbox" name="enabled">在后续对话和定时任务中使用这条记忆</label>' +
    '<p>仅保存你手动填写的内容，请勿输入密码、证件号等敏感信息。停用或删除不会改写历史对话。</p>';
}

function scheduleFields() {
  return '<label>任务名称<input name="name" required maxlength="60" placeholder="例如，每周阅读简报"></label>' +
    '<label>任务内容<textarea name="prompt" rows="3" required maxlength="12000" placeholder="描述要做的事、可用资料和期望的结果。每次都会开启新对话。"></textarea></label>' +
    '<div class="rt-fields"><label>执行时间<input name="firstAt" type="datetime-local" required></label>' +
    '<label>重复<select name="frequency"><option value="once">仅一次</option><option value="daily">每天</option>' +
    '<option value="weekly">每周同一天</option></select></label></div>' +
    '<p class="rt-zone"></p>' +
    '<label class="rt-consent"><input type="checkbox" name="enabled">启用计划，允许按时调用默认模型并消耗共享额度</label>' +
    '<p>服务需保持运行，关掉网页不影响执行。停机后每个计划最多补跑一次。涉及审批时会等你确认。</p>';
}

function createPane(root, isMemory, openConversation) {
  const path = isMemory ? '/api/routines/memories' : '/api/routines';
  const createLabel = isMemory ? '添加记忆' : '新建计划';
  const title = isMemory ? '个人记忆' : '定时任务';
  const intro = isMemory ? '按需告诉比鲁你的偏好，随时可以停用。' : '每次执行都会生成独立对话，结果可在任务中心查看。';
  root.classList.add('rt-pane');
  root.setAttribute('aria-label', title);
  const head = element('div', 'rt-head');
  const about = element('div');
  const count = element('small');
  const heading = element('h2', '', title);
  heading.append(count);
  about.append(heading, element('p', '', intro));
  const add = button(createLabel, 'plus', () => edit(), 'rt-primary');
  const refresh = button('刷新', 'rotate-cw', () => load(), 'rt-icon');
  head.append(about, refresh, add);

  const form = element('form', 'rt-form');
  form.hidden = true;
  form.autocomplete = 'off';
  const fields = element('fieldset');
  const legend = element('legend');
  // Static field templates only. User data is always assigned via .value or .textContent.
  fields.innerHTML = isMemory ? memoryFields() : scheduleFields();
  fields.prepend(legend);
  const field = name => fields.querySelector('[name="' + name + '"]');
  const foot = element('div', 'rt-actions');
  const submit = element('button', 'rt-button rt-primary');
  submit.type = 'submit';
  foot.append(button('取消', null, closeEditor), submit);
  fields.append(foot);
  form.append(fields);
  const message = element('div', 'rt-message');
  message.setAttribute('role', 'status');
  const list = element('div', 'rt-list');
  root.append(head, form, message, list);

  let items = [], editingId, controller, poll, confirmation;
  let zone = browserZone, writing = false, loaded = false;

  function updateButton() {
    submit.textContent = isMemory ? '保存记忆' : field('enabled').checked ? '保存并启用' : '保存为暂停';
  }
  field('enabled').onchange = updateButton;

  function edit(item) {
    confirmation?.remove();
    confirmation = null;
    message.textContent = '';
    editingId = item?.id;
    legend.textContent = item ? (isMemory ? '编辑记忆' : '编辑计划') : createLabel;
    if (isMemory) {
      field('content').value = item?.content || '';
    } else {
      field('name').value = item?.name || '';
      field('prompt').value = item?.prompt || '';
      field('firstAt').value = localTime(item?.nextAt || item?.firstAt || Date.now() + 3600000);
      field('frequency').value = item?.frequency || 'once';
      $('.rt-zone', fields).textContent = zone === browserZone
        ? '按 ' + zone + ' 时间执行。每周任务按所选日期的星期重复。'
        : '输入和展示使用 ' + browserZone + '。重复计划按服务器 ' + zone + ' 的当地时间计算。';
    }
    field('enabled').checked = item ? item.enabled : isMemory;
    updateButton();
    form.hidden = false;
    add.hidden = true;
    render();
    form.scrollIntoView({ block: 'nearest' });
    field(isMemory ? 'content' : 'name').focus({ preventScroll: true });
  }

  function closeEditor() {
    form.reset();
    form.hidden = true;
    editingId = null;
    add.hidden = false;
    message.textContent = '';
    render();
  }

  function confirmAt(row, label, detail, handler) {
    confirmation?.remove();
    const box = confirmation = element('div', 'rt-confirm');
    box.append(element('span', '', detail), button('取消', null, () => {
      box.remove();
      confirmation = null;
    }), button(label, null, handler, 'rt-primary'));
    row.append(box);
    box.scrollIntoView({ block: 'nearest' });
  }

  function actions(item, row) {
    const group = element('div', 'rt-actions');
    const running = item.status === 'running';
    const patch = () => load('PATCH', item.id, { enabled: !item.enabled, consent: true });
    const toggle = () => {
      if (isMemory || item.enabled) return patch();
      if (item.frequency === 'once' && item.firstAt <= Date.now()) return edit(item);
      confirmAt(row, '确认启用', '启用后将按计划调用默认模型，消耗共享额度。', patch);
    };
    if (!(running && item.frequency === 'once')) {
      group.append(button(item.enabled ? (isMemory ? '停用' : '暂停') : '启用', item.enabled ? 'pause' : 'play', toggle));
    }
    if (!running) group.append(button('编辑', 'pencil', () => edit(item)));
    group.append(button('删除', 'trash-2', () => confirmAt(row, '确认删除',
      isMemory ? '删除这条记忆？后续请求不再带入。' : '删除此计划？已经开始的任务和对话会保留。',
      () => load('DELETE', item.id)), 'rt-delete'));
    return group;
  }

  function scheduleBody(item, body) {
    const status = item.status === 'running' ? '正在执行'
      : item.enabled ? frequencies[item.frequency] : item.status && item.frequency === 'once' && item.lastAt >= item.firstAt
        ? outcomes[item.status] : '已暂停';
    const name = element('h3', '', item.name);
    name.append(element('small', 'rt-badge', status));
    const prompt = element('p', 'rt-prompt', item.prompt);
    body.append(name, prompt);
    if (item.prompt.length > 65 || item.prompt.includes('\n')) {
      const reveal = button('展开任务内容', null, () => {
        const open = prompt.classList.toggle('rt-expanded');
        reveal.title = reveal.ariaLabel = reveal.textContent = open ? '收起任务内容' : '展开任务内容';
        reveal.setAttribute('aria-expanded', String(open));
      }, 'rt-reveal');
      reveal.setAttribute('aria-expanded', 'false');
      body.append(reveal);
    }
    const meta = element('div', 'rt-meta');
    if (item.nextAt) meta.append(element('span', '', '下次 ' + describeTime(item.nextAt)));
    else if (!item.lastAt || item.lastAt < item.firstAt || item.frequency !== 'once')
      meta.append(element('span', '', frequencies[item.frequency] + ' · ' + describeTime(item.firstAt)));
    if (item.lastAt) {
      const last = element('span', '', '上次 ' + describeTime(item.lastAt) + ' · ' + outcomes[item.status]);
      if (item.status === 'error' || item.status === 'interrupted') last.className = 'error';
      meta.append(last);
    }
    if (item.conversationId)
      meta.append(button('打开对话', 'arrow-up-right', () => openConversation(item.conversationId, { latest: true }), 'rt-link'));
    body.append(meta);
    if (item.note) body.append(element('p', 'rt-failure', item.note));
  }

  function render() {
    const enabledCount = items.filter(item => item.enabled).length;
    count.textContent = loaded ? '已启用 ' + enabledCount + ' / ' + items.length : '';
    list.replaceChildren();
    if (loaded && !items.length && form.hidden) {
      const empty = element('div', 'rt-empty');
      empty.append(makeIcon(isMemory ? 'notebook-pen' : 'alarm-clock'),
        element('strong', '', isMemory ? '还没有保存的记忆' : '还没有定时任务'),
        element('p', '', isMemory ? '试着添加一个写作习惯或常用语言。' : '可以从每周一次的资料整理开始。'));
      list.append(empty);
    }
    for (const item of items) {
      const row = element('article', 'rt-item' + (item.enabled || item.status === 'running' ? ' rt-active' : ''));
      const icon = element('span', 'rt-iconbox');
      icon.append(makeIcon(isMemory ? 'notebook-pen' : 'clock-3'));
      const body = element('div', 'rt-content');
      if (isMemory) {
        body.append(element('p', '', item.content), element('small', '', item.enabled ? '使用中' : '已停用'));
      } else scheduleBody(item, body);
      row.append(icon, body);
      if (form.hidden) row.append(actions(item, row));
      else if (item.id === editingId) row.append(element('small', '', '编辑中'));
      list.append(row);
    }
  }

  function scheduleRefresh() {
    clearTimeout(poll);
    if (isMemory || !items.some(i => i.enabled || i.status === 'running')) return;
    poll = setTimeout(() => {
      if (!root.getClientRects().length) return;
      if (writing || !form.hidden || confirmation || document.hidden || $('.rt-expanded', list) || list.contains(document.activeElement))
        return scheduleRefresh();
      void load('GET', '', undefined, true);
    }, 10000);
  }

  async function load(method = 'GET', id, data, quiet = false) {
    if (writing) return;
    controller?.abort();
    const request = controller = new AbortController();
    writing = method !== 'GET';
    if (!quiet) message.textContent = writing ? '正在保存…' : '正在读取…';
    list.inert = fields.disabled = add.disabled = refresh.disabled = writing;
    try {
      const response = await fetch(path + (id ? '/' + id : ''), {
        method,
        cache: 'no-store',
        signal: request.signal,
        headers: data ? { 'Content-Type': 'application/json' } : {},
        body: data && JSON.stringify(data),
      });
      const result = await response.json();
      if (request.signal.aborted) return;
      if (!response.ok) throw new Error(result.error || '暂时无法保存。');
      if (quiet && (!form.hidden || confirmation)) return;
      loaded = true;
      items = result.items;
      zone = result.timeZone;
      confirmation = null;
      message.textContent = '';
      if (writing) closeEditor();
      else render();
    } catch (error) {
      if (!request.signal.aborted && !quiet) {
        message.textContent = error instanceof TypeError ? '连接失败，请重试。' : error.message;
        message.scrollIntoView({ block: 'nearest' });
      }
    } finally {
      if (request === controller) {
        list.inert = fields.disabled = add.disabled = refresh.disabled = writing = false;
        scheduleRefresh();
      }
    }
  }

  form.onsubmit = event => {
    event.preventDefault();
    const data = { enabled: field('enabled').checked };
    if (isMemory) data.content = field('content').value;
    else {
      data.name = field('name').value;
      data.prompt = field('prompt').value;
      data.firstAt = new Date(field('firstAt').value).getTime();
      data.frequency = field('frequency').value;
      data.consent = data.enabled;
    }
    void load(editingId ? 'PUT' : 'POST', editingId, data);
  };

  return {
    show() { void load(); },
    clear() {
      clearTimeout(poll);
      controller?.abort();
      controller = null;
      items = [];
      loaded = writing = false;
      confirmation = null;
      list.inert = fields.disabled = add.disabled = refresh.disabled = false;
      message.textContent = '';
      closeEditor();
    },
  };
}

export function createRoutinesUI({ openConversation }) {
  const panes = {
    memory: createPane($('#desk-memory'), true, openConversation),
    routines: createPane($('#desk-routines'), false, openConversation),
  };
  return {
    show(tab) { panes[tab]?.show(); },
    clear() { Object.values(panes).forEach(pane => pane.clear()); },
  };
}
