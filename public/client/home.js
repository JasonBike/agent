import { $, input, makeIcon } from './dom.js';
import { session, navigationBlocked } from './state.js';
import { preview } from '../preview.js';

// Suggestions only fill the composer. They never submit or spend quota.
const examples = [
  ['一周晚餐计划', '帮我安排一周的晚餐，工作日尽量在半小时内做好，再列一份采购清单。'],
  ['海边一日游', '帮我安排一个轻松的海边一日游，想散步、拍照，也留点时间看海。'],
  ['读书会邀请函', '写一封简短的读书会邀请函，周六下午三点，在街角书店，每人带一本书。'],
];

export function createHome({ commands, notifications }) {
  const app = $('#app');
  const note = $('#task-note');
  const photo = $('#postcard');
  const letter = $('#file-note');
  let recent = [];
  let file;
  let request;
  let started = false;
  let ideas = false;

  function suggest(index) {
    const prompt = examples[index][1];
    if (!input.value.includes(prompt)) {
      const addition = (input.value ? '\n' : '') + prompt;
      if (input.value.length + addition.length > input.maxLength) {
        input.focus();
        $('#hint').textContent = '草稿太长，无法再加入示例。';
        return;
      }
      input.setRangeText(addition, input.value.length, input.value.length, 'end');
      input.dispatchEvent(new Event('input'));
    }
    input.focus();
  }

  function update(items) {
    if (items) recent = items;
    if (!started || app.dataset.page !== 'home') return;
    const runs = session.backgroundReplies;
    const pending = [...runs.keys()].find((id) => runs.get(id) === '待确认');
    const important = pending || runs.keys().next().value || notifications.unread.keys().next().value;
    const task = ideas ? null : important
      ? recent.find((item) => item.id === important) || { id: important, title: '后台对话' }
      : recent[0];
    const other = !ideas && recent.find((item) => item.id !== task?.id);
    const latest = !ideas && file;
    const status = task && (runs.get(task.id) || notifications.unread.get(task.id));
    $('#pending span').textContent = task ? status || (task.pinned ? '置顶对话' : '最近对话') : '灵感 · 计划';
    $('strong', note).textContent = task ? task.title || '新对话' : examples[0][0];
    $('#task-hint').textContent = task ? (status ? '查看进度' : '继续上次对话') : '填入示例';
    note.title = task ? task.title || '查看对话' : examples[0][1];
    note.onclick = () => task ? commands.openConversation(task.id, { latest: Boolean(status) }) : suggest(0);

    $('.print', photo).textContent = other ? '最近对话' : '灵感';
    $('b', photo).textContent = other ? other.title || '新对话' : examples[1][0];
    photo.title = other ? other.title || '查看对话' : examples[1][1];
    photo.onclick = () => other ? commands.openConversation(other.id) : suggest(1);

    $('.caption span', letter).textContent = latest ? '最近文件' : '灵感 · 写作';
    $('strong', letter).textContent = latest ? latest.name : examples[2][0];
    $('.bottom span', letter).textContent = latest ? '打开文件' : '填入示例';
    letter.title = latest ? latest.name : examples[2][1];
    letter.onclick = () => {
      if (!latest) return suggest(2);
      if (navigationBlocked()) return;
      commands.showWorkspacePage(true, { files: true });
      void preview(latest.name, '/api/uploads/' + latest.id + latest.extension);
    };
    $('#ideas').hidden = !recent.length && !file && !important;
    $('#ideas').setAttribute('aria-pressed', String(ideas));
    $('#ideas span').textContent = ideas ? '最近' : '灵感';
  }

  async function enter() {
    request?.abort();
    if (!started || app.dataset.page !== 'home') return;
    ideas = false;
    const hour = new Date().getHours();
    $('#greet').textContent = (hour < 6 ? '你好' : hour < 11 ? '早上好' : hour < 14 ? '中午好'
      : hour < 18 ? '下午好' : '晚上好') + '，';
    update();
    const controller = new AbortController();
    request = controller;
    try {
      // The library endpoint returns one bounded page of metadata, newest first.
      const response = await fetch('/api/files', { signal: controller.signal, cache: 'no-store' });
      const data = response.ok ? await response.json() : null;
      if (controller.signal.aborted) return;
      file = data?.files[0];
      update();
    } catch {
      if (!controller.signal.aborted) {
        file = null;
        update();
      }
    }
  }

  function fold(hidden) {
    app.classList.toggle('tidy', hidden);
    $('#papers').inert = hidden;
    $('#tidy').replaceChildren(makeIcon(hidden ? 'eye' : 'eye-off'), hidden ? '展开便签' : '收起便签');
    $('#tidy').setAttribute('aria-expanded', String(!hidden));
  }
  $('#tidy').onclick = () => fold(!app.classList.contains('tidy'));
  $('#ideas').onclick = () => {
    ideas = !ideas;
    fold(false);
    $('#papers').scrollLeft = 0;
    update();
  };
  app.addEventListener('pagechange', enter);
  return {
    update,
    start() {
      started = true;
      fold(false);
      void enter();
    },
    clear() {
      started = false;
      request?.abort();
      recent = [];
      file = null;
      note.onclick = photo.onclick = letter.onclick = null;
    },
  };
}
