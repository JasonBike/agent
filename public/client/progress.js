import { $, messages, makeIcon } from './dom.js';
import { startReplyCat, setCatPose } from '../bilu.js';
import { session } from './state.js';

export function createProgress({ viewport }) {
  function assistantMessage(record = null, running = true) {
    const row = $('#assistant-template').content.firstElementChild.cloneNode(true);
    const activity = $('.activity', row);
    const header = $('.activity-header', activity);
    const prompt = messages.lastElementChild;
    if (running && prompt?.classList.contains('user')) {
      const turn = document.createElement('div');
      turn.className = 'reply-turn';
      messages.append(turn);
      turn.append(prompt, row);
    } else messages.append(row);
    const view = {
      row,
      activity,
      header,
      cat: running ? startReplyCat(row) : null,
      list: $('.activity-list', activity),
      answer: $('.answer', row),
      meta: $('.message-meta', row),
      approvals: new Map(),
      steps: new Map(),
      stepTiming: new Map(),
      messageParts: new Map(),
      record,
      toolCount: 0,
      stepCount: 0,
      hasThinking: false,
      activeSteps: new Map(),
      writing: false,
      activityElapsedMs: 0,
      activityStartedAt: running ? Date.now() : null,
      timer: null,
    };
    header.addEventListener('click', () => toggleActivity(view, header.getAttribute('aria-expanded') !== 'true'));
    return view;
  }

  function displayActivitySteps(view) {
    const expanded = view.header.getAttribute('aria-expanded') === 'true';
    const live = view.activity.classList.contains('running') ? [...view.activeSteps.values()].at(-1) : null;
    if (view.currentStep !== live) {
      view.currentStep?.classList.remove('current-step');
      view.currentStep = live;
      live?.classList.add('current-step');
    }
    view.list.hidden = !expanded && !live;
  }

  function toggleActivity(view, expanded) {
    view.header.setAttribute('aria-expanded', String(expanded));
    displayActivitySteps(view);
    if (expanded) updateTimers(view);
    else {
      for (const step of view.list.querySelectorAll('details[open]')) step.open = false;
    }
  }

  function startReplyOutput(view) {
    if (view.writing) return;
    view.writing = true;
    if (!view.approvals.size) setCatPose(view, 'typing');
    view.activity.classList.remove('running');
    toggleActivity(view, false);
    $('.activity-current', view.activity).hidden = true;
  }
  function formatDuration(milliseconds) {
    const seconds = Math.max(0, milliseconds) / 1000;
    if (seconds < 60) return `${seconds.toFixed(1)}s`;
    const minutes = Math.floor(seconds / 60);
    return `${minutes} 分 ${String(Math.floor(seconds % 60)).padStart(2, '0')} 秒`;
  }
  function updateTimers(view) {
    const now = Date.now();
    const currentRunMs = view.activityStartedAt === null ? 0 : now - view.activityStartedAt;
    const totalMs = view.activityElapsedMs + currentRunMs;
    $('.activity-duration', view.activity).textContent =
      !view.steps.size && totalMs >= 1000 ? formatDuration(totalMs) : '';
    if (view.list.hidden) return;
    for (const [id, timing] of view.stepTiming) {
      const element = view.steps.get(id);
      if (!element || (timing.startedAtMs == null && timing.durationMs == null)) continue;
      if (view.header.getAttribute('aria-expanded') !== 'true' && element !== view.currentStep) continue;
      const elapsed = timing.durationMs ?? Math.max(0, (timing.completedAtMs ?? now) - timing.startedAtMs);
      const duration = $('.step-duration', element);
      const label = formatDuration(elapsed);
      if (duration.textContent !== label) duration.textContent = label;
    }
  }
  function friendlyActivity(text) {
    const knownLabels = {
      '正在连接本机 Codex': '正在准备',
      正在思考和处理: '正在思考',
      等待你确认: '需要你选择',
      本轮任务已完成: '已完成',
      '你已拒绝操作，任务已停止': '已取消，任务已停止',
    };
    return knownLabels[text] || text;
  }
  function setActivity(view, text, running = true) {
    text = friendlyActivity(text);
    if (view.approvals.size && running) {
      text = '需要你选择';
      running = false;
    }
    const now = Date.now();
    if (view.activityStartedAt !== null && !running) {
      view.activityElapsedMs += now - view.activityStartedAt;
      view.activityStartedAt = null;
    } else if (view.activityStartedAt === null && running) view.activityStartedAt = now;
    const count = Math.max(view.stepCount, view.steps.size, view.toolCount);
    view.header.hidden = !count;
    let title = view.toolCount ? '工具执行记录' : '处理过程';
    if (view.hasThinking) title = view.toolCount ? '思考和工具执行' : '思考记录';
    $('.activity-prefix', view.header).hidden = !view.hasThinking || !view.toolCount;
    $('.activity-kind', view.header).textContent = title;
    $('.activity-count', view.activity).textContent = count ? `${count} 步` : '';
    view.header.title = `共 ${count} 步，使用工具 ${view.toolCount} 次`;
    const current = $('.activity-current', view.activity);
    const waiting = text === '需要你选择';
    current.hidden = running
      ? view.writing || view.activeSteps.size > 0 || text === '正在继续'
      : view.approvals.size > 0 || text === '已完成' || text === '正在保存回复';
    $('.activity-label', current).textContent = text;
    view.activity.classList.toggle('running', running && !view.writing);
    view.activity.classList.toggle('waiting', waiting);
    displayActivitySteps(view);
    const usingTool = view.currentStep && !view.currentStep.classList.contains('step-thinking');
    if (waiting) setCatPose(view, 'waiting');
    else if (running) setCatPose(view, view.writing || usingTool ? 'typing' : 'thinking');
    updateTimers(view);
    if (running && !view.timer) view.timer = setInterval(() => updateTimers(view), 100);
    if (!running && view.timer) {
      clearInterval(view.timer);
      view.timer = null;
      updateTimers(view);
    }
    if (view.record) view.record.activity = text;
  }
  // Records saved before tool types were stored only have their display titles.
  const legacyTools = new Set([
    '执行操作',
    '执行命令',
    '更新内容',
    '文件变更',
    '查找资料',
    '查看内容',
    '整理信息',
    '生成图片',
  ]);
  const stepIcons = {
    执行命令: 'square-terminal',
    执行操作: 'square-terminal',
    思考过程: 'brain',
    思考中: 'brain',
    读取文件: 'file-text',
    查看目录: 'folder-open',
    搜索文件: 'file-search',
    搜索网页: 'globe',
    修改文件: 'file-pen-line',
    生成图片: 'image',
    查看图片: 'image',
    整理步骤: 'list-checks',
    等待: 'clock',
  };
  const stepStates = {
    running: 'loader-circle',
    error: 'circle-alert',
    interrupted: 'circle-stop',
    done: 'check',
  };

  function addStep(view, data) {
    const { id, title, subject = '', status = 'done', startedAtMs, completedAtMs, durationMs } = data;
    const isTool = data.isTool ?? (legacyTools.has(title) || title?.startsWith('调用工具'));
    const thinking = title === '思考过程' || title === '思考中';
    let step = view.steps.get(id);
    if (!step) {
      step = document.createElement('details');
      step.className = 'step';
      const summary = document.createElement('summary');
      const dot = document.createElement('span');
      dot.className = 'step-state';
      const label = document.createElement('span');
      label.className = 'step-label';
      const duration = document.createElement('span');
      duration.className = 'step-duration';
      summary.append(dot);
      if (thinking) {
        view.hasThinking = true;
        step.classList.add('step-thinking');
      } else summary.append(makeIcon(stepIcons[title] || 'wrench'));
      summary.append(label, duration, makeIcon('chevron-right'));
      step.append(summary);
      view.list.append(step);
      view.steps.set(id, step);
      if (isTool) view.toolCount++;
    }
    if ((isTool || thinking) && status === 'running') view.activeSteps.set(id, step);
    else if (view.activeSteps.delete(id) && !view.activeSteps.size) toggleActivity(view, false);
    if (step.dataset.status !== status) {
      step.dataset.status = status;
      $('.step-state', step).replaceChildren(makeIcon(stepStates[status] || 'check'));
    }
    const shell = title === '执行命令' || title === '执行操作';
    const label = thinking ? '思考过程' : shell ? '执行 Shell 命令' : subject ? `${title} · ${subject}` : title;
    $('.step-label', step).textContent = label;
    $('summary', step).title = subject || label;
    const previousTiming = view.stepTiming.get(id) || {};
    const timing = { ...previousTiming };
    for (const [key, value] of Object.entries({ startedAtMs, completedAtMs, durationMs }))
      if (value != null) timing[key] = value;
    if (status === 'running' && timing.startedAtMs == null) timing.startedAtMs = Date.now();
    if (status !== 'running' && timing.startedAtMs != null && timing.durationMs == null)
      timing.completedAtMs = timing.completedAtMs || Date.now();
    view.stepTiming.set(id, timing);
    let content = $('.step-content', step);
    const detail = data.detail?.trim() ? data.detail : content?.textContent || '';
    step.inert = !detail;
    if (thinking && status === 'done' && !detail) $('.step-label', step).textContent = '思考过程 · 未返回摘要';
    if (detail) {
      if (!content) {
        content = document.createElement('div');
        content.className = 'step-content';
        step.append(content);
        if (thinking && status === 'running' && view === session.activeReply) step.open = true;
      }
      content.textContent = detail;
    }
    if (view.record) {
      const existing = view.record.steps.find((item) => item.id === id);
      const saved = { id, title, isTool, subject, detail, status, ...timing };
      if (existing) Object.assign(existing, saved);
      else view.record.steps.push(saved);
      view.record.toolCount = view.toolCount;
      viewport.signalNewContent();
    }
  }
  function finish(view, label = '已完成') {
    for (const step of view.record?.steps || []) {
      if (step.status === 'running')
        addStep(view, { ...step, status: label === '已完成' ? 'done' : 'interrupted' });
    }
    setActivity(view, label, false);
    setCatPose(view, label === '已完成' ? 'happy' : 'idle');
    toggleActivity(view, false);
    view.meta.textContent = new Date().toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' });
    if (view.record) view.record.meta = view.meta.textContent;
    viewport.signalNewContent();
  }

  return { startReplyOutput, setActivity, formatDuration, addStep, finish, toggleActivity, assistantMessage };
}
