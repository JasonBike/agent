import { $, input, makeIcon } from './dom.js';
import { session, navigationBlocked } from './state.js';
import { showActionMenu, showHistoryAction } from './menus.js';
import { navigate, workspacePath } from './routes.js';
import { closePreview, preview } from '../preview.js';

// All identifiers and assignments are account-scoped by the server. No
// project file or sibling chat is sent as context merely by grouping it.
let ui;
export function chooseProject(type, item, trigger) {
  return ui?.choose(type, item, trigger);
}
export function draftProjectId(conversation) {
  if (!conversation.revision && !conversation.threadId) return ui?.draftId() || undefined;
}
export function projectStarted(conversation) {
  if (!conversation.revision && session.activeConversation === conversation) ui?.sync();
}

function element(tag, className, text) {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text != null) el.textContent = text;
  return el;
}
function button(text, icon, action, style = '') {
  const el = element('button', 'project-btn ' + style);
  el.type = 'button';
  el.append(makeIcon(icon), text);
  el.onclick = action;
  return el;
}

async function request(path = '', method = 'GET', data) {
  const user = session.currentUser;
  if (!user) throw new DOMException('请先登录', 'AbortError');
  const response = await fetch('/api/projects' + path, {
    method,
    cache: 'no-store',
    ...(data && { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) }),
  });
  const result = await response.json().catch(() => null);
  if (user !== session.currentUser) throw new DOMException('账户已切换', 'AbortError');
  if (!response.ok || !result) throw new Error(result?.error || '项目操作未完成');
  return result;
}
function report(error) {
  if (error.name !== 'AbortError') showHistoryAction(error.message || '项目暂时不可用', true);
}
const assign = (type, item, projectId) => request('/links', 'PUT', { type, item, projectId });

export function createProjectsUI({ openConversation, reset, openDesk }) {
  const pane = $('#desk-projects');
  const strip = $('#project-strip');
  const menu = element('div', 'project-menu');
  const detail = element('div', 'project-detail');
  const date = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'short', timeStyle: 'short' });
  let selected = null;
  let draft = null;
  let projects = [];
  let currentType = 'chat';
  let stripVersion = 0;
  let pageVersion = 0;
  let createFor;
  let searchTimer;
  pane.append(menu, detail);

  function paintStrip(id, conversationId) {
    strip.replaceChildren();
    if (!projects.length) return;
    const select = element('select');
    select.ariaLabel = '所属项目';
    select.add(new Option('未分组', ''));
    for (const project of projects) select.add(new Option(project.name, project.id));
    select.value = id || '';
    select.onchange = async () => {
      const next = select.value || null;
      if (navigationBlocked() || conversationId !== session.activeConversationId ||
          (conversationId && session.activeReply)) {
        select.value = id || '';
        return showHistoryAction('请等当前操作结束后再切换项目。');
      }
      if (conversationId) {
        select.disabled = true;
        try {
          await assign('chat', conversationId, next);
          if (!select.isConnected) return;
          showHistoryAction(next ? '已移动，下一轮起使用项目指令' : '已移出项目');
        } catch (error) {
          select.value = id || '';
          report(error);
          return;
        } finally {
          select.disabled = false;
        }
      } else draft = next;
      paintStrip(next, conversationId);
    };
    const link = button('项目', 'folder-open', () => {
      selected = id;
      openDesk('projects');
    });
    link.title = '打开项目空间';
    strip.append(link, select);
    strip.classList.toggle('assigned', Boolean(id));
  }

  async function sync() {
    const version = ++stripVersion;
    const id = session.activeConversationId;
    draft = null;
    strip.replaceChildren();
    if (!session.currentUser) return;
    try {
      const data = await request(id ? '?chat=' + encodeURIComponent(id) : '');
      if (version !== stripVersion || id !== session.activeConversationId) return;
      projects = data.projects;
      paintStrip(data.projectId, id);
    } catch (error) {
      if (version === stripVersion) report(error);
    }
  }

  async function choose(type, item, trigger) {
    try {
      const data = await request('?' + new URLSearchParams({ [type]: item }));
      if (!trigger.isConnected || !trigger.offsetWidth) return;
      const move = async (id) => {
        try {
          await assign(type, item, id);
          if (type === 'chat' && item === session.activeConversationId) void sync();
          showHistoryAction(id ? '已移入项目' : '已移出项目');
        } catch (error) { report(error); }
      };
      const options = data.projects.map((project) => {
        const active = project.id === data.projectId;
        return [project.name, active ? 'check' : 'folder', () => move(project.id), active ? '当前所属项目' : false];
      });
      const actions = [['新建项目并移入', 'folder-plus', () => {
        createFor = { type, item };
        openDesk('projects');
      }]];
      if (data.projectId) actions.unshift(['移出项目', 'folder-minus', () => move(null)]);
      showActionMenu(trigger, options.length ? [options, actions] : [actions]);
    } catch (error) { report(error); }
  }

  function start(project) {
    if (navigationBlocked()) return;
    reset({ focus: false, emptyChat: true });
    // Ignore the response of the reset's ungrouped-draft refresh.
    stripVersion++;
    draft = project.id;
    paintStrip(draft, null);
    input.focus({ preventScroll: true });
  }

  function sidebar() {
    const create = button('新建项目', 'plus', () => editor());
    menu.replaceChildren(create);
    for (const project of projects) {
      const row = element('button', 'project-link');
      row.type = 'button';
      if (project.id === selected) row.setAttribute('aria-current', 'true');
      const name = element('strong', '', project.name);
      name.title = project.name;
      const counts = element('small', '', project.chats + ' 个对话 · ' + project.files + ' 个文件');
      row.append(makeIcon('folder-closed'), name, counts);
      row.onclick = () => {
        selected = project.id;
        currentType = 'chat';
        void openProject();
      };
      menu.append(row);
    }
  }

  function editor(project = null, target = null) {
    const version = ++pageVersion;
    clearTimeout(searchTimer);
    const form = element('form', 'project-editor');
    const name = element('input');
    name.placeholder = '例如，春季旅行';
    name.value = project?.name ?? '';
    name.required = true;
    name.maxLength = 60;
    const instructions = element('textarea');
    instructions.value = project?.instructions ?? '';
    instructions.placeholder = '例如，行程按天整理。列出预算、交通方式和备选方案。';
    instructions.rows = 5;
    instructions.maxLength = 4000;
    const nameField = element('label', '', '项目名称');
    nameField.append(name);
    const brief = element('label', '', '项目指令（选填）');
    brief.append(instructions);
    const title = project ? '项目设置' : target ? '新建项目并移入' : projects.length ? '新建项目' : '创建第一个项目';
    form.append(element('h2', '', title),
      element('p', '', '项目内每轮对话会带上这些指令。文件仅做归组，需要使用时请手动添加。'),
      nameField, brief);
    const notice = element('p', 'error');
    notice.role = 'status';
    const footer = element('div', 'project-actions');
    const save = button(project ? '保存' : '创建项目', 'check', null, 'primary');
    save.type = 'submit';
    const cancel = button('取消', 'x', () => show());
    if (project) {
      const remove = button('删除项目', 'trash-2', () => {
        const confirm = button('确认删除', 'trash-2', async () => {
          confirm.disabled = true;
          try {
            await request('/' + project.id, 'DELETE');
            if (version !== pageVersion) return;
            if (draft === project.id) draft = null;
            selected = null;
            await show();
          } catch (error) { report(error); }
          finally { confirm.disabled = false; }
        }, 'danger');
        footer.replaceChildren(element('span', '', '仅解除归组，保留原对话和文件。'),
          button('取消', 'arrow-left', () => footer.replaceChildren(remove, cancel, save)), confirm);
      }, 'danger');
      footer.append(remove);
    }
    if (projects.length || target) footer.append(cancel);
    footer.append(save);
    form.append(notice, footer);
    form.onsubmit = async (event) => {
      event.preventDefault();
      if (save.disabled || !save.isConnected) return;
      save.disabled = true;
      try {
        const saved = await request(project ? '/' + project.id : '', project ? 'PATCH' : 'POST',
          { name: name.value, instructions: instructions.value });
        if (version !== pageVersion) return;
        selected = saved.id;
        if (target) {
          currentType = target.type;
          try { await assign(target.type, target.item, selected); }
          catch { showHistoryAction('项目已创建，但移入未完成，请在项目中重试。', true); }
        }
        await show();
      } catch (error) {
        if (version === pageVersion) notice.textContent = error.message;
      } finally { save.disabled = false; }
    };
    detail.replaceChildren(form);
    if (projects.length || target) name.focus({ preventScroll: true });
  }

  function row(item, project, type, adding, refresh) {
    const isChat = type === 'chat';
    const title = isChat ? item.title : item.name;
    const block = element('div', 'project-item');
    const target = element('button', 'project-target');
    target.type = 'button';
    target.title = title;
    const caption = item.currentProject ? '来自 ' + item.currentProject
      : isChat ? (item.archived ? '已归档' : '对话') : (item.origin === 'generated' ? '比鲁生成' : '我的上传');
    target.append(makeIcon(isChat ? 'message-square' : 'file-text'), element('strong', '', title),
      element('small', '', caption + ' · ' + date.format(item.updatedAt ?? item.created)));
    const url = '/api/uploads/' + item.id + item.extension;
    target.onclick = () => isChat ? openConversation(item.id) : preview(item.name, url);
    block.append(target);
    if (!isChat) {
      const download = element('a', 'tool-button');
      download.href = url;
      download.download = item.name;
      download.ariaLabel = download.title = '下载';
      download.append(makeIcon('download'));
      block.append(download);
    }
    const move = button(adding ? '移入' : '移出', adding ? 'plus' : 'minus', async () => {
      move.disabled = true;
      try {
        await assign(type, item.id, adding ? project.id : null);
        if (selected !== project.id || !block.isConnected) return;
        const p = projects.find((entry) => entry.id === project.id);
        p[isChat ? 'chats' : 'files'] += adding ? 1 : -1;
        sidebar();
        if (isChat && item.id === session.activeConversationId) void sync();
        showHistoryAction(adding ? '已移入项目' : '已移出项目');
        void refresh();
      } catch (error) { report(error); }
      finally { move.disabled = false; }
    });
    move.ariaLabel = move.title = (adding ? '移入项目 · ' : '移出项目 · ') + title;
    block.append(move);
    return block;
  }

  function projectPath() {
    return workspacePath('projects', { project: selected, type: currentType === 'file' ? 'file' : '' });
  }

  async function openProject(adding = false, replace = false) {
    navigate(projectPath(), replace);
    const version = ++pageVersion;
    clearTimeout(searchTimer);
    const id = selected;
    const type = currentType;
    const isChat = type === 'chat';
    sidebar();
    const search = element('input', 'project-search');
    search.type = 'search';
    search.ariaLabel = search.placeholder = isChat ? '搜索对话标题' : '搜索文件名';
    const list = element('div', 'project-items');
    const notice = element('p', 'project-hint');
    notice.role = 'status';
    const more = button('加载更多', 'chevron-down', () => load(next));
    more.hidden = true;
    let next = null, serial = 0;
    async function load(offset = 0) {
      const token = ++serial;
      more.hidden = true;
      notice.textContent = '正在读取…';
      const query = new URLSearchParams({ type, offset });
      if (adding) query.set('search', search.value.trim());
      try {
        const data = await request('/' + id + '?' + query);
        if (version !== pageVersion || token !== serial) return;
        if (!list.isConnected) {
          const { project } = data;
          const title = element('div', 'project-title');
          title.append(element('h2', '', project.name),
            button('设置', 'pencil', () => editor(project)),
            button('新对话', 'square-pen', () => start(project), 'primary'));
          const info = project.instructions
            ? element('details', 'project-instructions')
            : button('添加项目指令', 'plus', () => editor(project));
          if (project.instructions) {
            info.append(element('summary', '', '查看项目指令'), element('p', '', project.instructions));
          }
          const tabs = element('div', 'project-tabs');
          for (const [value, label, icon] of [['chat','对话','messages-square'], ['file','文件','files']]) {
            const tab = button(label, icon, () => { currentType = value; void openProject(); });
            tab.setAttribute('aria-pressed', String(type === value));
            tabs.append(tab);
          }
          tabs.append(adding ? button('返回项目', 'arrow-left', () => openProject()) :
            button(isChat ? '移入对话' : '移入文件', 'list-plus', () => openProject(true)));
          detail.replaceChildren(title, info, tabs);
          if (adding) detail.append(search, element('p','project-hint','每项只能归属一个项目，移入后自动移出原项目。'));
          detail.append(list, notice, more);
        }
        if (!offset) list.replaceChildren();
        list.append(...data.items.map((item) => row(item, data.project, type, adding, load)));
        next = data.next;
        more.hidden = next === null;
        notice.textContent = list.childElementCount ? '' : adding ? '没有可移入的结果' :
          isChat ? '从「新对话」开始，或移入已有对话。' : '这里会收集项目对话生成的文件，也可以移入已有文件。';
      } catch (error) {
        if (version !== pageVersion || token !== serial) return;
        notice.textContent = '暂时无法加载，请重试。';
        if (!list.isConnected) detail.replaceChildren(notice, button('重试', 'refresh-cw', show));
        else more.hidden = next === null;
      }
    }
    search.oninput = () => {
      serial++;
      more.hidden = true;
      clearTimeout(searchTimer);
      searchTimer = setTimeout(() => load(), 200);
    };
    detail.replaceChildren(notice);
    await load();
  }

  function restore() {
    const params = new URLSearchParams(location.search);
    selected = params.get('project') || selected;
    currentType = params.get('type') === 'file' ? 'file' : 'chat';
    return show();
  }

  async function show() {
    closePreview();
    const version = ++pageVersion;
    const currentStrip = ++stripVersion;
    const id = session.activeConversationId;
    const target = createFor;
    createFor = null;
    detail.replaceChildren(element('p','project-hint','正在读取项目…'));
    try {
      const data = await request(id ? '?chat=' + encodeURIComponent(id) : '');
      if (version !== pageVersion) return;
      projects = data.projects;
      if (currentStrip === stripVersion && id === session.activeConversationId) {
        if (!projects.some((p) => p.id === draft)) draft = null;
        paintStrip(id ? data.projectId : draft, id);
      }
      if (!projects.some((p) => p.id === selected)) selected = projects[0]?.id;
      sidebar();
      if (!selected || target) editor(null, target);
      else await openProject(false, true);
      if (!selected) navigate(workspacePath('projects'), true);
    } catch (error) {
      if (version === pageVersion) detail.replaceChildren(element('p','project-hint','项目暂时不可用'), button('重试','refresh-cw',show));
    }
  }

  ui = {
    show: restore, sync, choose,
    hide() {
      pageVersion++;
      clearTimeout(searchTimer);
    },
    draftId: () => draft,
    clear() {
      stripVersion++;
      pageVersion++;
      clearTimeout(searchTimer);
      draft = selected = createFor = null;
      projects = [];
      currentType = 'chat';
      strip.replaceChildren();
      menu.replaceChildren();
      detail.replaceChildren();
    },
  };
  return ui;
}
