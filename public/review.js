import { reviewPanel } from './preview.js';

const reduce = matchMedia('(prefers-reduced-motion: reduce)');
const url = file => '/api/uploads/' + file.id + file.extension;
const wordNote = '仅对比正文和表格文字，不含字体、图片和版式。';
function el(tag, text, cls) {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text != null) node.textContent = text;
  return node;
}

export function paragraphsFromXml(xml) {
  const doc = new DOMParser().parseFromString(xml, 'application/xml');
  if (doc.querySelector('parsererror') || doc.documentElement.localName !== 'document') throw new Error('无法读取文档结构');
  const ns = doc.documentElement.namespaceURI;
  const paragraphs = [];
  // A Word paragraph can span many runs. Compare the text, ignoring style boundaries.
  for (const p of doc.getElementsByTagNameNS(ns,'p')) {
    let text = '';
    for (const node of p.getElementsByTagNameNS(ns,'*')) {
      if (node.localName === 't') text += node.textContent;
      else if (node.localName === 'tab') text += '\t';
      else if (node.localName === 'br' || node.localName === 'cr') text += '\n';
    }
    if (text.trim()) paragraphs.push(text);
    if (paragraphs.length > 20000) throw new Error('文档段落过多，请下载查看。');
  }
  return paragraphs;
}
export async function wordParagraphs(path, signal) {
  const response = await fetch(path + '?word=1', {signal});
  if (!response.ok) throw new Error('无法预览，文档可能已加密、损坏或正文过大。请下载查看。');
  return paragraphsFromXml((await response.json()).xml);
}
export function renderDocument(content, paragraphs) {
  const paper = el('article', null, 'word-paper');
  for (const text of paragraphs) paper.append(el('p', text));
  if (!paper.childNodes.length) paper.textContent = '没有可显示的正文。';
  content.replaceChildren(el('small','Word · 正文预览，保留段落和表格文字','review-note'), paper);
}

// Keep unchanged paragraphs in place. Pair replacements for inline comparison.
function compareRows(before, after, word) {
  const parts = Diff.diffArrays(before, after, {timeout:200,maxEditLength:3000});
  if (!parts) throw new Error('差异较大，请分段比较或下载查看。');
  const rows = [];
  for (let i=0; i<parts.length; i++) {
    const part = parts[i];
    if (!part.added && !part.removed) {
      for (const text of part.value) rows.push({text});
      continue;
    }
    const old = part.removed ? part.value : [];
    const next = part.added ? part.value : parts[i+1]?.added ? parts[++i].value : [];
    if (!word) {
      for (const text of old) rows.push({old:text});
      for (const text of next) rows.push({next:text});
    } else {
      for (let n=0;n<Math.max(old.length,next.length);n++) rows.push({old:old[n],next:next[n]});
    }
  }
  return rows;
}

function patchRows(body) {
  let inHunk = false;
  return body.trimEnd().split('\n').map(line => {
    if (line.startsWith('@@')) inHunk = true;
    if (inHunk && line.startsWith('+')) return {next:line.slice(1)};
    if (inHunk && line.startsWith('-')) return {old:line.slice(1)};
    return {text:line};
  });
}

const segmenter = typeof Intl.Segmenter === 'function' ? new Intl.Segmenter('zh', { granularity:'word' }) : null;
function tokens(text) {
  return segmenter ? Array.from(segmenter.segment(text), part=>part.segment) : text.match(/\d+(?:[.,]\d+)*|./gsu) || [];
}

function draw(state, rows, word, description) {
  state.stop?.();
  const {tools,content,signal} = state;
  const changed = [], page = el('article', null, word ? 'word-paper' : 'patch-paper');
  let added=0, removed=0, edited=0;
  const start = performance.now();
  for (const row of rows) {
    const line = el('p', row.text);
    page.append(line);
    if (row.text != null) continue;
    changed.push(line);
    if (row.old == null) { line.append(el('ins',row.next)); added++; }
    else if (row.next == null) { line.append(el('del',row.old)); removed++; }
    else {
      edited++;
      const pieces = performance.now()-start < 120 && row.old.length+row.next.length < 10000 &&
        Diff.diffArrays(tokens(row.old),tokens(row.next),{timeout:15,maxEditLength:500});
      if (pieces) {
        for (const part of pieces) line.append(el(part.added?'ins':part.removed?'del':'span',part.value.join('')));
      } else line.append(el('del',row.old), el('ins',row.next));
    }
  }
  const actions = el('div', null, 'review-actions');
  const unit = word ? '段' : '行';
  actions.append(el('span','+' + added + ' ' + unit,'positive'), el('span','−' + removed + ' ' + unit,'negative'));
  if (word) actions.append(el('span','改写 ' + edited + ' 段'));
  const play = el('button','回放'), previous=el('button','上一处'), next=el('button','下一处');
  actions.append(previous,next,play);
  for (const button of [previous,next,play]) button.disabled = !changed.length;
  tools.querySelector('.review-actions')?.remove();
  tools.append(actions);
  content.replaceChildren(el('small',description,'review-note'));
  if (!changed.length) content.append(el('p',word?'没有检测到正文文字变化。':'没有行级增删。','review-empty'));
  content.append(page);
  let index=0, timer;
  function move(to, smooth=true) {
    changed[index]?.classList.remove('current-change');
    index = (to+changed.length)%changed.length;
    const target = changed[index];
    if (!target) return;
    target.classList.add('current-change');
    const offset = target.getBoundingClientRect().top - content.getBoundingClientRect().top;
    content.scrollTo({top:content.scrollTop+offset-content.clientHeight*.32,behavior:smooth && !reduce.matches?'smooth':'instant'});
  }
  let frame, finishText;
  function stop() {
    cancelAnimationFrame(frame);
    page.classList.remove('replaying');
    finishText?.();
    finishText=null;
    clearTimeout(timer);
    timer = null;
    play.textContent='回放';
  }
  function animate() {
    stop();
    if (!changed.length || signal.aborted || !page.isConnected) return;
    move(0,false);
    if (reduce.matches) return;
    play.textContent = '停止';
    page.classList.add('replaying');
    for (const row of changed) row.classList.add('upcoming');
    let cursor=0;
    // Animate only the inserted text. A hidden suffix reserves its final width
    // so changing the revealed prefix doesn't move later lines around.
    function typeLine(line, duration) {
      finishText?.();
      cancelAnimationFrame(frame);
      const fragments=[];
      let total=0;
      for(const node of line.querySelectorAll('ins')){
        const text=node.textContent;
        if(text.length>1200 || total>1200) break;
        const chars=Array.from(text);
        const prefix=document.createTextNode(''), suffix=el('span',text,'not-written');
        node.replaceChildren(prefix,suffix);
        fragments.push({node,text,chars,prefix,suffix,start:total});
        total+=chars.length;
      }
      if(!total)return;
      finishText=()=>{for(const part of fragments)part.node.textContent=part.text;};
      const began=performance.now();
      function tick(time){
        if(!line.isConnected || signal.aborted)return;
        const shown=Math.floor((time-began)/duration*total);
        if(shown>=total){finishText();finishText=null;return;}
        for(const part of fragments) {
          const n=Math.max(0,shown-part.start);
          part.suffix.classList.toggle('caret',shown>=part.start && n<part.chars.length);
          part.prefix.data=part.chars.slice(0,n).join('');
          part.suffix.textContent=part.chars.slice(n).join('');
        }
        frame=requestAnimationFrame(tick);
      }
      frame=requestAnimationFrame(tick);
    }
    function advance() {
      if (!page.isConnected || signal.aborted) return stop();
      const group = Math.max(1,Math.ceil(changed.length/16));
      const line = changed[cursor];
      if (line.getBoundingClientRect().bottom>content.getBoundingClientRect().bottom-40) move(cursor);
      else {
        changed[index]?.classList.remove('current-change');
        index=cursor;
        line.classList.add('current-change');
      }
      const pace=word ? (changed.length<=5 ? 900 : 480) : 180;
      for (const row of changed.slice(cursor,cursor+group)) row.classList.remove('upcoming');
      if (group===1) typeLine(line,pace*.8);
      for (const row of changed.slice(cursor,cursor+group).slice(0,20)) {
        for (const part of row.querySelectorAll('del,ins')) {
          part.animate([{opacity:.12,backgroundColor:'transparent'},{opacity:1}], {duration:340,easing:'ease-out'});
        }
        row.animate([{opacity:.4,transform:'translateY(4px)'},{opacity:1,transform:'none'}],{duration:240});
      }
      cursor+=group;
      timer=setTimeout(cursor<changed.length ? advance : stop,pace);
    }
    advance();
  }
  previous.onclick=()=>{stop();move(index-1);};
  next.onclick=()=>{stop();move(index+1);};
  play.onclick=()=>timer ? stop() : animate();
  content.onwheel=content.ontouchstart=stop;
  state.stop=stop;
  signal.onabort=stop;
  animate();
}

async function readFile(file, signal) {
  if (file.extension === '.docx') return wordParagraphs(url(file),signal);
  if (file.size>2000000) throw new Error('超过 2 MB 的文本请下载查看。');
  const response=await fetch(url(file),{signal});
  if (!response.ok) throw new Error('无法读取文件');
  const text=await response.text();
  if (text.includes('\0')) throw new Error('无法对比二进制内容');
  const lines=text.split(/\r?\n/);
  if (lines.length>20000) throw new Error('超过 20,000 行，请分段比较。');
  return lines;
}

export async function compareFiles(before,after) {
  const state=reviewPanel('版本对比',url(after),after.name);
  state.content.textContent='正在对比…';
  const word=after.extension==='.docx';
  try {
    const [a,b]=await Promise.all([before,after].map(file=>readFile(file,state.signal)));
    if (state.signal.aborted) return;
    state.tools.append(el('div',before.name+'  →  '+after.name,'review-title'));
    draw(state,compareRows(a,b,word),word,word?wordNote:'红色为删除，绿色为新增。');
  } catch(error) { if(!state.signal.aborted) state.content.textContent=error.message; }
}

// This panel is scoped to one reply. A stale stream must never replace another preview.
export function followFiles(view, force=false) {
  const record=view.record;
  const snapshot=view.snapshot;
  const files=record.changes?.files || [];
  const docs=(record.attachments || []).filter(file=>file.extension==='.docx');
  const hasChanges=snapshot || files.length || docs.length;
  if (!force && !hasChanges && !view.review) return;
  if (!force && view.review && record.status!=='running' && view.review.final) return;
  if (!force && (!view.review || view.review.signal.aborted)) {
    if (view.review || !matchMedia('(min-width:1081px)').matches || !document.querySelector('#preview').hidden ||
        !document.querySelector('#workspace-view').hidden || document.hidden) return;
  }
  if (force || !view.review) view.review=reviewPanel('文件修改');
  const state=view.review;
  const {tools, content, signal}=state;
  state.stop?.();
  const live=record.status==='running';
  state.final=!live;
  const options=[];
  for (const file of files) options.push({label:file.name+'  +'+file.additions+' −'+file.deletions, patch:file});
  if (live && snapshot) options.push({label:snapshot.name, snapshot});
  for (const doc of docs) options.push({label:doc.name, doc});
  const picker=el('select');
  picker.setAttribute('aria-label','查看修改的文件');
  options.forEach((option,i)=>picker.add(new Option(option.label,i)));
  const banner=el('div',null,'review-title');
  banner.append(el('span',live?'跟随修改':record.status==='completed'?'本轮修改':'修改记录',live?'live-indicator':''));
  if (options.length) banner.append(picker);
  tools.replaceChildren(banner);
  if (!options.length) {
    const original=view.inputs?.find(file=>file.extension==='.docx');
    if (live && original) {
      content.textContent='正在打开原稿…';
      const token=state.selected={};
      readFile(original,signal).then(paragraphs=>{
        if (state.selected!==token || signal.aborted) return;
        renderDocument(content,paragraphs);
        content.firstChild.textContent='原稿 · 等待下一次保存';
      }).catch(()=>{ if (state.selected===token && !signal.aborted) content.textContent='等待文档保存…'; });
    } else {
      state.selected=null;
      content.textContent=live?'等待文件保存或收到补丁…':'本轮没有可预览的修改。';
    }
    return;
  }
  const latest = options.findLastIndex(option=>option.snapshot || (option.doc && option.doc.sourceId));
  picker.selectedIndex=latest>=0 ? latest : options.length-1;
  async function paint(){
    const option=options[picker.selectedIndex];
    state.selected=option;
    const stale=()=>signal.aborted || state.selected!==option || !picker.isConnected;
    tools.querySelector('.review-actions')?.remove();
    try {
      if (option.patch) {
        draw(state,patchRows(option.patch.body),false,record.changes.partial?'补丁较长，仅展示部分内容。':'按补丁对比 · 红色删除，绿色新增');
        return;
      }
      const source=option.snapshot?.source || view.inputs?.find(input=>input.id===option.doc?.sourceId);
      const after=option.snapshot? paragraphsFromXml(option.snapshot.xml):await readFile(option.doc,signal);
      if (stale()) return;
      if (!source) {
        if (live) draw(state,compareRows([],after,true),true,'新文档 · 当前已保存正文');
        else renderDocument(content,after);
        return;
      }
      if (state.sourceId!==source.id) {
        state.sourceId=source.id;
        state.original=readFile(source,signal);
      }
      const before=await state.original;
      if (!stale()) draw(state,compareRows(before,after,true),true,wordNote);
    } catch(error){if (!stale()) content.textContent=error.message;}
  }
  picker.onchange=paint;
  void paint();
}
