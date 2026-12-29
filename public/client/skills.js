import { $, makeIcon } from './dom.js';
import { session } from './state.js';

const scopeLabels = { all: '全部', personal: '个人', public: '公共' };
const skillPath = skill => '/' + encodeURIComponent(skill.id);

function element(tag, cls, text) {
  const el = document.createElement(tag);
  if (cls) el.className = cls;
  if (text != null) el.textContent = text;
  return el;
}

function button(label, icon, click, action, cls = '') {
  const el = element('button', 'sk-button ' + cls);
  el.type = 'button';
  if (icon) el.append(makeIcon(icon));
  el.append(label);
  el.dataset.action = action;
  el.onclick = click;
  return el;
}

function message(target, text = '', error = false) {
  target.classList.toggle('error', error);
  target.textContent = text;
}

async function request(path = '', method = 'GET', data) {
  const owner = session.currentUser;
  const zip = data instanceof File;
  const response = await fetch('/api/skills' + path, {
    method, cache: 'no-store',
    ...(data && {
      headers: { 'Content-Type': zip ? 'application/zip' : 'application/json' },
      body: zip ? data : JSON.stringify(data),
    }),
  });
  const result = await response.json().catch(() => null);
  if (owner !== session.currentUser) throw new Error('登录账户已变更');
  if (!response.ok || !result) throw new Error(result?.error || '技能服务暂时不可用，请重试。');
  return result;
}

export function createSkillsUI({ useSkill }) {
  const pane = $('#desk-skills');
  pane.setAttribute('aria-label', '技能库');
  // Only static templates use innerHTML. Skill text, filenames and AI output
  // are untrusted and are never rendered as HTML.
  pane.innerHTML = `
    <div class="sk-head">
      <div><h2>技能库</h2><p>保存常用流程，在对话中输入 <kbd>$</kbd> 选择技能。</p></div>
      <div class="sk-actions"></div>
    </div>
    <div class="sk-tools">
      <div id="skill-filters" role="group" aria-label="筛选技能"></div>
      <label class="sk-search"><i class="icon-search" aria-hidden="true"></i>
        <input id="skill-search" type="search" placeholder="搜索名称或用途" aria-label="搜索名称或用途">
      </label>
      <button id="skill-refresh" class="tool-button" type="button" title="刷新技能" aria-label="刷新技能"><i class="icon-refresh-cw"></i></button>
    </div>
    <p class="sk-status" role="status"></p>
    <p class="sk-status sk-warnings" role="alert"></p>
    <div class="sk-list"></div>
    <dialog id="skill-dialog" aria-labelledby="skill-dialog-title"></dialog>`;
  const actions = $('.sk-actions', pane);
  const refresh = $('#skill-refresh');
  const search = $('#skill-search');
  const filters = $('#skill-filters');
  const list = $('.sk-list', pane);
  const status = $('.sk-status', pane);
  const warnings = $('.sk-warnings', pane);
  const dialog = $('#skill-dialog');
  let skills = [], scope = 'all', isAdmin = false, loaded = false, version = 0, inspection = 0;

  function toolbar(label, icon, click, id, cls) {
    const el = button(label, icon, click, id, cls);
    el.id = 'skill-' + id;
    actions.append(el);
  }
  toolbar('导入 ZIP', 'file-up', importZip, 'import');
  toolbar('AI 创建', 'sparkles', () => draft(), 'ai', 'sk-tinted');
  toolbar('新建技能', 'plus', () => editor(), 'new', 'primary');
  for (const [key, label] of Object.entries(scopeLabels)) {
    const el = button(label, null, () => { scope = key; render(); }, 'filter');
    el.dataset.scope = key;
    el.append(element('small'));
    filters.append(el);
  }
  refresh.onclick = () => show();
  search.oninput = render;

  async function show(notice = '') {
    const current = ++version;
    inspection++;
    refresh.disabled = true;
    isAdmin = session.currentUser.isAdmin;
    message(warnings);
    message(status, '正在读取技能…');
    try {
      const data = await request();
      if (current !== version) return;
      skills = data.skills;
      isAdmin = data.isAdmin;
      loaded = true;
      message(status, notice);
      message(warnings, (data.errors || []).join('\n'), true);
    } catch (error) {
      if (current !== version) return;
      loaded = false;
      skills = [];
      message(status, error.message, true);
    } finally {
      if (current === version) {
        refresh.disabled = false;
        render();
      }
    }
  }

  function render() {
    const query = search.value.toLowerCase().trim().replace(/^\$/, '');
    const matches = skills.filter(s => (s.name + ' ' + s.description).toLowerCase().includes(query));
    const inScope = key => key === 'all' ? matches : matches.filter(s => s.scope === key);
    for (const filter of filters.children) {
      const key = filter.dataset.scope;
      filter.setAttribute('aria-pressed', String(scope === key));
      $('small', filter).textContent = loaded ? inScope(key).length : '–';
    }
    list.replaceChildren(...inScope(scope).map(card));
    if (list.childElementCount || !loaded) return;
    const empty = element('div', 'sk-empty');
    empty.append(makeIcon(query ? 'search' : 'puzzle'));
    if (query) {
      empty.append(element('strong', '', '没有匹配的技能'), button('清除搜索', null, () => {
        search.value = '';
        render();
        search.focus();
      }, 'clear'));
    } else if (scope === 'public') {
      empty.append(element('strong', '', '还没有公共技能'), element('p', '', '管理员发布的技能会出现在这里。'));
    } else {
      empty.append(element('strong', '', '创建你的第一个技能'),
        element('p', '', '比如让比鲁每次整理会议记录时，都列出结论、负责人和截止日期。'),
        button('用这个例子创建', 'wand-sparkles', () => draft('', '整理会议记录，提取结论和待办事项，逐项列出负责人和截止日期。'), 'example', 'sk-tinted'));
    }
    list.append(empty);
  }

  function card(skill) {
    const row = element('article', 'skill-card');
    row.dataset.name = skill.name;
    row.dataset.scope = skill.scope;
    row.dataset.enabled = skill.enabled;
    const head = element('div', 'sk-row');
    const title = element('h3', '', skill.name);
    title.title = skill.name;
    const badge = element('span', 'sk-badge', scopeLabels[skill.scope]);
    badge.prepend(makeIcon(skill.scope === 'personal' ? 'user-round' : 'globe'));
    head.append(title, badge);
    const description = element('p', 'sk-description', skill.description);
    const footer = element('div', 'sk-row');
    const state = element('span', 'sk-state', skill.enabled ? '已启用' : '已停用');
    if (skill.editable) {
      const toggle = button('', null, () => toggleSkill(skill, toggle), 'toggle', 'sk-toggle');
      toggle.role = 'switch';
      toggle.ariaLabel = '启用 ' + skill.name;
      toggle.setAttribute('aria-checked', String(skill.enabled));
      state.prepend(toggle);
    }
    footer.append(state, button('详情', null, () => inspect(skill), 'details'));
    if (skill.editable) footer.append(button('编辑', null, () => inspect(skill, true), 'edit'));
    if (skill.enabled) footer.append(useButton(skill));
    row.append(head, description, footer);
    return row;
  }

  function useButton(skill) {
    return button('使用', 'arrow-up-right', () => {
      close();
      useSkill(skill);
    }, 'use', 'sk-tinted');
  }

  function close() {
    dialog.close();
    dialog.replaceChildren();
  }
  dialog.oncancel = event => { event.preventDefault(); close(); };

  // Each step owns a fresh form. A late response must never reopen a closed
  // dialog, populate a newer editor or cross an account change.
  function open(title, submitLabel, submit, busyLabel = '正在保存…') {
    inspection++;
    if (!refresh.disabled) message(status);
    const form = element('form');
    form.autocomplete = 'off';
    const fields = element('fieldset');
    const head = element('div', 'sk-row');
    const heading = element('h2', '', title);
    heading.id = 'skill-dialog-title';
    const dismiss = button('关闭', 'x', close, 'close', 'sk-icon');
    dismiss.ariaLabel = '关闭';
    head.append(heading, dismiss);
    const body = element('div', 'sk-body');
    const feedback = element('p', 'sk-status');
    feedback.role = 'status';
    const foot = element('div', 'sk-actions');
    if (submit) {
      const save = button(submitLabel, null, null, 'submit', 'primary');
      save.type = 'submit';
      foot.append(button('取消', null, close, 'cancel'), save);
    }
    fields.append(body, feedback, foot);
    form.append(head, fields);
    dialog.replaceChildren(form);
    form.onsubmit = async event => {
      event.preventDefault();
      if (!submit || fields.disabled) return;
      const data = Object.fromEntries(new FormData(form));
      fields.disabled = true;
      message(feedback, busyLabel);
      try {
        await submit(data, form);
      } catch (error) {
        message(feedback, error.message, true);
        feedback.scrollIntoView({ block: 'nearest' });
      } finally {
        fields.disabled = false;
      }
    };
    return {
      body, foot, form,
      display() {
        if (!dialog.open) dialog.showModal();
        dialog.scrollTop = 0;
        const target = $('input:not([readonly]),textarea,select', body) || dismiss;
        target.focus({ preventScroll: true });
      },
    };
  }

  async function write(path, method, data, notice, form) {
    const { skill } = await request(path, method, data);
    document.dispatchEvent(new CustomEvent('skills-changed', { detail: { path, method, skill } }));
    if (pane.hidden || !session.currentUser) return;
    if (dialog.contains(form)) close();
    if (method === 'POST') {
      search.value = '';
      if (scope !== skill?.scope) scope = 'all';
    }
    await show(notice);
  }

  async function toggleSkill(skill, toggle) {
    const action = skill.enabled ? '停用' : '启用';
    const data = { enabled: !skill.enabled };
    if (skill.scope === 'public') {
      confirmChange(skill, action, '操作将对所有账号生效。', '', 'PATCH', data);
      return;
    }
    toggle.disabled = true;
    try {
      await write(skillPath(skill), 'PATCH', data, '已' + action + ' ' + skill.name, toggle);
    } catch (error) {
      if (toggle.isConnected) message(status, error.message, true);
    } finally { toggle.disabled = false; }
  }

  function confirmChange(skill, action, info, suffix, method, data) {
    const prompt = open(action + '「' + skill.name + '」', '确认' + action, (_, form) =>
      write(skillPath(skill) + suffix, method, data, '已' + action + ' ' + skill.name, form));
    prompt.body.append(element('p', '', info));
    if (method === 'DELETE') $('button[type="submit"]', prompt.form).classList.add('sk-danger');
    prompt.display();
  }

  async function inspect(item, editing = false) {
    const current = ++inspection;
    message(status, '正在读取技能…');
    try {
      const { skill } = await request(skillPath(item));
      if (current !== inspection) return;
      message(status);
      if (editing && skill.editable && !skill.external) return editor(skill);
      const view = open(skill.name);
      const content = element('pre', 'sk-instructions', skill.instructions);
      view.body.append(element('p', '', scopeLabels[skill.scope] + '技能 · ' + (skill.enabled ? '已启用' : '已停用')),
        element('p', '', skill.description), content);
      if (skill.files?.length) {
        const files = element('details', 'sk-files');
        files.append(element('summary', '', '技能文件（' + skill.files.length + '）'));
        for (const path of skill.files) files.append(element('div', '', path));
        view.body.append(files);
      }
      if (skill.external) {
        view.body.append(element('p', 'sk-note', '这是预装技能。请在服务器上管理和备份它的资源文件。'));
      } else {
        const download = element('a', 'sk-button', '导出 ZIP');
        download.prepend(makeIcon('download'));
        download.dataset.action = 'export';
        download.href = '/api/skills' + skillPath(skill) + '/export';
        download.download = skill.name + '.zip';
        view.foot.append(download);
      }
      if (skill.editable && !skill.external) {
        view.foot.append(button('删除', 'trash-2', () => confirmChange(skill, '删除',
          '将一并删除技能文件，操作无法撤销。' + (skill.scope === 'public' ? '所有账号都将失去这个技能。' : ''), '', 'DELETE'),
          'delete', 'sk-delete'));
        if (isAdmin && skill.scope === 'personal') {
          view.foot.append(button('发布为公共', 'globe', () => confirmChange(skill, '发布',
            '将此技能移至公共技能库并启用。所有账号均可查看、使用和下载其中的文件，请先检查是否包含私密信息。', '/publish', 'POST', {}), 'publish'));
        }
        view.foot.append(button('编辑', 'pencil', () => editor(skill), 'edit'));
      }
      if (skill.enabled) view.foot.append(useButton(skill));
      view.display();
    } catch (error) {
      if (current === inspection) message(status, error.message, true);
    }
  }

  function chooseScope(body) {
    if (!isAdmin) return;
    const label = element('label', '', '保存到');
    const select = element('select');
    select.name = 'scope';
    select.add(new Option('个人技能', 'personal'));
    select.add(new Option('公共技能 · 所有人可查看和下载', 'public'));
    label.append(select);
    body.append(label);
  }

  function editor(skill, preview = false) {
    const editing = Boolean(skill?.id);
    const view = open(editing ? '编辑技能' : preview ? '检查技能草稿' : '新建技能', editing ? '保存修改' : '保存技能',
      (data, form) => {
        const { name, description, instructions, scope = 'personal' } = data;
        return editing
          ? write(skillPath(skill), 'PATCH', { description, instructions }, '已更新 ' + skill.name, form)
          : write('', 'POST', { name, description, instructions, scope }, '已创建 ' + name, form);
      });
    const { body } = view;
    body.innerHTML = `
      <label>技能名称<input name="name" required maxlength="64" pattern="[a-z0-9]+(-[a-z0-9]+)*"
        placeholder="meeting-notes" title="使用小写英文字母和数字，可用单个短横线分隔">
        <small>输入 $ 加名称即可调用。名称仅支持小写英文字母、数字和短横线，保存后不能更改。</small>
      </label>
      <label>用途和触发场景<textarea name="description" rows="2" required maxlength="1024" placeholder="用户希望从会议记录中提取结论和待办事项时使用。"></textarea></label>
      <label>执行指令<textarea name="instructions" rows="7" required maxlength="30000" placeholder="先总结结论，再用表格列出事项、负责人和截止日期。缺少的信息标记为待确认。"></textarea></label>`;
    for (const name of ['name', 'description', 'instructions']) view.form.elements[name].value = skill?.[name] || '';
    view.form.elements.name.readOnly = editing;
    if (!editing) chooseScope(body);
    if (preview) body.prepend(element('p', 'sk-note', 'AI 草稿尚未保存，请核对指令并删除隐私信息。'));
    if (skill?.scope === 'public') body.prepend(element('p', 'sk-note', '修改公共技能会影响所有账号。'));
    view.display();
  }

  function importZip() {
    const view = open('导入技能', '导入 ZIP', ({ zip, scope = 'personal' }, form) => {
      if (zip.size > 10 * 1024 * 1024) throw new Error('ZIP 文件不能超过 10 MB。');
      return write('/import?scope=' + scope, 'POST', zip, '技能已导入', form);
    }, '正在导入…');
    view.body.innerHTML = `
      <label>技能压缩包<input type="file" name="zip" required accept=".zip,application/zip"></label>
      <p>请只导入可信来源的技能。压缩包内应有一个 SKILL.md，可附带文档和图片。上传上限 10 MB，解压后不超过 9 MB、64 个文件。</p>
      <details class="sk-files"><summary>支持的目录和文件</summary>
        <div>附带的文件可放在技能根目录或 references、templates、examples、assets 目录内。</div>
        <div>支持 Markdown、TXT、CSV、TSV、PDF、DOCX、XLSX、PPTX、PNG、JPEG 和 WebP。</div>
        <div>不支持脚本、配置、隐藏文件和符号链接。</div>
      </details>`;
    chooseScope(view.body);
    view.display();
  }

  function draft(conversationId = '', prompt = '') {
    const view = open('用 AI 创建技能', '生成草稿', async (data, form) => {
      if (!data.conversationId && !data.prompt.trim()) throw new Error('请描述用途或选择一条对话。');
      const { draft } = await request('/draft', 'POST', {
        prompt: data.prompt.trim(), conversationId: data.conversationId || undefined,
      });
      if (form.isConnected) editor(draft, true);
    }, '比鲁正在整理技能草稿…');
    view.body.innerHTML = `
      <label>希望比鲁怎么做？<textarea name="prompt" rows="5" maxlength="4000" placeholder="描述需要重复完成的任务，或从下方选择一条已有对话。"></textarea></label>
      <label>参考对话（可选）<select name="conversationId"><option value="">不使用对话</option></select>
        <small>也可在历史列表中选择「从对话创建技能」。</small></label>
      <p>生成草稿会调用模型并消耗额度。选择对话后会发送最多 12 条消息的文字，不含附件。检查草稿并保存后，技能才会生效。</p>`;
    const select = view.form.elements.conversationId;
    const options = new Map(session.conversations.map(item => [item.id, item.title]));
    if (conversationId && !options.has(conversationId)) options.set(conversationId, '所选对话');
    for (const [id, title] of options) select.add(new Option(title, id));
    select.value = conversationId;
    view.form.elements.prompt.value = prompt;
    view.display();
  }

  function hide() {
    version++;
    inspection++;
    close();
    refresh.disabled = false;
    list.replaceChildren();
    skills = [];
    loaded = false;
    message(status);
    message(warnings);
  }
  return {
    show, hide, fromConversation: draft,
    clear() {
      hide();
      isAdmin = false;
      search.value = '';
      scope = 'all';
      render();
    },
  };
}
