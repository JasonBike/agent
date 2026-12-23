import { questionMethod, questionFields, fieldError } from './confirmation.js';

// Unsubmitted responses survive a chat switch only in this tab. Never cache secret fields.
const drafts = new Map();
export function clearQuestionDrafts() { drafts.clear(); }

function element(tag, cls, text) {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text != null) node.textContent = text;
  return node;
}
function icon(name) {
  const i = element('i', 'icon-' + name);
  i.setAttribute('aria-hidden', 'true');
  return i;
}
function button(label, glyph, action, cls = '') {
  const node = element('button', cls);
  node.type = 'button';
  if (glyph) node.append(icon(glyph));
  node.append(label);
  node.onclick = action;
  return node;
}

function fieldControl(field, key, initial, changed) {
  const group = element('fieldset', 'question-field');
  const legend = element('legend', '', field.title);
  legend.append(element('small', field.required ? 'required' : '', field.required ? '必填' : '选填'));
  group.append(legend);
  if (field.description) group.append(element('p', 'field-description', field.description));
  const options = field.choices || [];
  const multi = field.type === 'array';
  const inputs = [];
  const grid = element('div', 'question-options');
  function choice(label, description, checked) {
    const wrapper = element('label', 'question-choice');
    const input = element('input');
    input.type = multi ? 'checkbox' : 'radio';
    input.name = key;
    input.checked = checked;
    inputs.push(input);
    const copy = element('span', '', label);
    if (description) copy.append(element('small', '', description));
    wrapper.append(input, copy);
    grid.append(wrapper);
    return input;
  }
  for (const option of options) {
    choice(option.label, option.description, multi ? initial?.includes(option.value) : initial === option.value);
  }
  let other, text;
  if (options.length) {
    if (field.custom) {
      other = choice('自行填写', '', initial != null && !inputs.some(i => i.checked));
    } else if (!field.required && !multi) {
      choice('不填写', '', false);
    }
    group.append(grid);
  }
  if (!options.length || other) {
    const numeric = ['number','integer'].includes(field.type);
    text = element(!field.secret && !numeric && !field.format ? 'textarea' : 'input', 'question-text');
    if (text.tagName === 'TEXTAREA') text.rows = options.length ? 2 : 3;
    else text.type = field.secret ? 'password' : numeric ? 'number' : field.format === 'date' ? 'date' : 'text';
    if (numeric) {
      text.step = field.type === 'integer' ? '1' : 'any';
      if (field.minimum != null) text.min = field.minimum;
      if (field.maximum != null) text.max = field.maximum;
    } else text.maxLength = field.maxLength ?? 12000;
    text.autocomplete = 'off';
    text.setAttribute('aria-label', field.title);
    text.placeholder = field.format === 'date-time' ? '例如 2026-12-23T10:00:00+08:00' : '请输入' + (field.required ? '' : '（可留空）');
    text.hidden = Boolean(other && !other.checked);
    text.value = text.hidden ? '' : initial ?? '';
    group.append(text);
  }
  const error = element('small','field-error');
  group.append(error);
  function value() {
    if (multi) return options.filter((_,i)=>inputs[i].checked).map(o=>o.value);
    if (!text || (other && !other.checked)) return options[inputs.findIndex(i=>i.checked)]?.value;
    if (text.type === 'number') return text.validity.badInput ? NaN : text.value === '' ? undefined : text.valueAsNumber;
    return text.value.trim() || undefined;
  }
  group.oninput = event => {
    if (other) {
      text.hidden = !other.checked;
      if (event.target === other) text.focus({preventScroll:true});
    }
    changed();
  };
  return { group, value, validate() {
    const current = value();
    const message = fieldError(field, current);
    const empty = current == null || (Array.isArray(current) && !current.length);
    error.textContent = empty ? '' : message;
    return !message;
  }};
}

function permissionInfo(method, params) {
  const permissions = params.permissions || params.additionalPermissions;
  const paths = permissions?.fileSystem;
  const lines = [params.command, params.cwd && '工作目录 · ' + params.cwd, params.grantRoot && '授权目录 · ' + params.grantRoot];
  for (const entry of paths?.entries || []) {
    const target = entry.path?.path || entry.path?.pattern || entry.path?.value?.kind || '相关内容';
    lines.push((entry.access === 'write' ? '修改' : entry.access === 'read' ? '查看' : '访问') + ' · ' + target);
  }
  for (const target of paths?.write || []) lines.push('修改 · ' + target);
  for (const target of paths?.read || []) lines.push('查看 · ' + target);
  if (permissions?.network?.enabled) lines.push('访问网络');
  if (params.networkApprovalContext?.host) lines.push('网络目标 · ' + params.networkApprovalContext.host);
  const file = method === 'item/fileChange/requestApproval';
  const grant = method === 'item/permissions/requestApproval';
  return {
    title:file ? '确认文件修改' : grant ? '确认访问权限' : '确认执行命令',
    reason:params.reason || (file ? '比鲁希望应用本次文件修改。' : grant ? '比鲁需要额外权限，授权仅在本轮有效。' : '请核对下方操作后再决定。'),
    detail:lines.filter(Boolean).join('\n'),
    decisions:grant ? ['decline','accept'] : params.availableDecisions || ['decline','accept'],
  };
}

export function createApprovalCard(approval, decide, stopTurn) {
  const { method, params, requestId, startedAt } = approval;
  const fields = questionFields(method, params);
  const native = method === questionMethod;
  const permission = fields ? null : permissionInfo(method, params);
  const card = element('section','approval-card');
  const header = element('header','confirm-head');
  const title = permission?.title || (native ? '需要你确认' : params.serverName + ' · 信息收集');
  const time = element('time');
  time.title = '已等待时间';
  const badge = element('small','confirm-badge',fields?.length ? '待填写' : '待确认');
  header.append(icon(fields ? 'clipboard-list' : 'shield-check'),element('strong','',title),icon('timer'),time,badge);
  const tabs = element('div','confirm-tabs');
  const body = element('div','confirm-body');
  const intro = permission?.reason || params.message;
  if (intro) body.append(element('p','approval-summary',intro));
  card.summaryText = native ? fields.map(f=>f.description).join(' · ') : intro;
  if (permission?.detail) body.append(element('pre','approval-detail',permission.detail));
  const footer = element('footer','confirm-footer');
  const actions = element('div','confirm-actions');
  const feedback = element('p','confirm-error');
  feedback.setAttribute('role','alert');
  card.append(header,tabs,body,feedback,footer);
  const draft = drafts.get(requestId);
  drafts.delete(requestId);
  let index = draft?.index || 0;
  let pending = false;
  const pageSize = native ? 1 : 4;
  const pageCount = Math.max(1, Math.ceil((fields?.length || 0) / pageSize));
  const controls = (fields || []).map((field,i)=>fieldControl(field,requestId+'-'+i,draft?.values[i],refresh));
  const entries = Array.from({length:pageCount},(_,i)=>{
    const slice = controls.slice(i*pageSize,(i+1)*pageSize);
    const label = native ? fields[i].title : '第 ' + (i+1) + ' 组';
    const tab = button(label,null,()=>select(i));
    tab.prepend(element('span','',i+1));
    tab.title = label;
    tabs.append(tab);
    const page = element('div','confirm-page');
    page.append(...slice.map(c=>c.group));
    body.append(page);
    return {tab,page,slice};
  });
  const counter = element('span','confirm-counter');
  const back = button('','chevron-left',()=>select(index-1));
  const forward = button('','chevron-right',()=>select(index+1));
  back.ariaLabel = '上一页';
  forward.ariaLabel = '下一页';
  tabs.hidden = pageCount < 2;
  if (pageCount>1) footer.append(counter,back,forward);
  footer.append(actions);
  const submit = button('提交并继续','send',()=>send('submit'),'confirm-primary');
  if (fields) {
    actions.append(button('停止任务','square',stopTurn,'confirm-stop'),
      button('跳过','skip-forward',()=>send('skip')),submit);
  } else {
    const labels = {cancel:'停止任务', decline:'拒绝', accept:'允许这次', acceptForSession:'允许本次会话'};
    for (const decision of ['cancel','decline','acceptForSession','accept']) {
      if (!permission.decisions.includes(decision)) continue;
      const cls = decision === 'cancel' ? 'confirm-stop' : decision === 'accept' ? 'confirm-primary' : '';
      actions.append(button(labels[decision],null,()=>send(decision),cls));
    }
    if (!permission.decisions.includes('cancel')) actions.prepend(button('停止任务','square',stopTurn,'confirm-stop'));
  }

  function refresh() {
    let valid = true;
    for (const {tab,slice} of entries) {
      const complete = slice.map(c=>c.validate()).every(Boolean);
      tab.classList.toggle('incomplete',!complete);
      valid &&= complete;
    }
    submit.disabled = pending || !valid;
    badge.textContent = pending ? '提交中' : fields?.length && !valid ? '待填写' : '待确认';
  }
  function select(i) {
    if (i<0 || i>=pageCount || pending) return;
    index=i;
    entries.forEach(({tab,page},n)=>{
      tab.setAttribute('aria-pressed',String(n===index));
      page.hidden=n!==index;
    });
    counter.textContent=(index+1)+' / '+pageCount;
    back.disabled=!index;
    forward.disabled=index===pageCount-1;
    body.scrollTop=0;
    if (card.isConnected) {
      const tab=entries[index].tab;
      tabs.scrollLeft=tab.offsetLeft-(tabs.clientWidth-tab.offsetWidth)/2;
    }
  }
  async function send(decision) {
    if (pending || (decision==='submit' && submit.disabled)) return;
    pending=true;
    card.inert=true;
    feedback.textContent='';
    refresh();
    try {
      await decide(decision,decision==='submit' ? controls.map(c=>c.value()) : undefined);
    } catch (error) {
      pending=false;
      card.inert=false;
      feedback.textContent=error.message;
      refresh();
    }
  }
  function revealInput() {
    const field = document.activeElement;
    if (!body.contains(field) || !field.matches('.question-text')) return;
    const input = field.getBoundingClientRect();
    const bounds = body.getBoundingClientRect();
    if (input.bottom > bounds.bottom) body.scrollTop += input.bottom - bounds.bottom + 10;
    else if (input.top < bounds.top) body.scrollTop -= bounds.top - input.top + 10;
  }
  const resize = new ResizeObserver(revealInput);
  resize.observe(body);
  body.addEventListener('focusin',revealInput);
  select(index);
  refresh();
  const tick=()=>{
    const elapsed=Math.max(0,Math.floor((Date.now()-startedAt)/1000));
    time.textContent=Math.floor(elapsed/60)+':'+String(elapsed%60).padStart(2,'0');
  };
  tick();
  const timer=setInterval(tick,1000);
  card.dispose = switching => {
    clearInterval(timer);
    resize.disconnect();
    if (switching && fields && !pending) {
      if (drafts.size>=30) drafts.delete(drafts.keys().next().value);
      drafts.set(requestId,{index,values:controls.map((c,i)=>fields[i].secret ? undefined : c.value())});
    } else drafts.delete(requestId);
  };
  return card;
}
