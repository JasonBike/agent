// Local browser regression tests use a fresh profile, database and stub CLI.
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { setTimeout as wait } from 'node:timers/promises';
import assert from 'node:assert/strict';
import { readEvents } from '../public/client/event-stream.js';
import { startFixture } from './fixture.mjs';
const binary =
  process.env.CHROME_BIN ||
  [
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
  ].find(fs.existsSync);
if (!binary) throw new Error('Set CHROME_BIN to the Chrome executable');
const app = await startFixture();
const { base } = app;
let chrome, ws;
try {
  const { cookie } = await app.register('browser');
  chrome = spawn(
    binary,
    [
      '--headless=new',
      '--user-data-dir=' + app.dir + '/chrome',
      '--remote-debugging-port=0',
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-gpu',
      '--use-mock-keychain',
      '--password-store=basic',
      '--no-proxy-server',
      '--disable-background-networking',
      'about:blank',
    ],
    { stdio: 'ignore', env: { HOME: app.dir, PATH: '/usr/bin:/bin', TMPDIR: app.dir } }
  );
  const portFile = app.dir + '/chrome/DevToolsActivePort';
  let port;
  // Chrome can create the file a moment before it writes the port.
  for (let i = 0; i < 100 && !port; i++) {
    await wait(100);
    if (fs.existsSync(portFile)) port = Number(fs.readFileSync(portFile, 'utf8').split('\n')[0]);
  }
  if (!port) throw new Error('Chrome did not publish its debugging port');
  const tab = (await (await fetch('http://127.0.0.1:' + port + '/json/list')).json()).find(
    (t) => t.type === 'page'
  );
  ws = new WebSocket(tab.webSocketDebuggerUrl);
  await once(ws, 'open');
  let id = 0;
  const calls = new Map(),
    errors = [];
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.id) {
      calls.get(m.id)?.(m.result);
      calls.delete(m.id);
    }
    if (m.method === 'Runtime.exceptionThrown') {
      errors.push(m.params.exceptionDetails.exception?.description);
      console.log(errors.at(-1));
    }
    if (m.method === 'Page.javascriptDialogOpening') rpc('Page.handleJavaScriptDialog', { accept: true });
  };
  function rpc(method, params = {}) {
    return new Promise((r) => {
      calls.set(++id, r);
      ws.send(JSON.stringify({ id, method, params }));
    });
  }
  const js = async (expression) => {
    const ret = await rpc('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (ret.exceptionDetails) throw Error(ret.exceptionDetails.exception?.description);
    return ret.result.value;
  };
  const until = async (exp) => {
    for (let i = 0; i < 100; i++) {
      if (await js(exp)) return;
      await wait(80);
    }
    throw Error(
      exp +
        ' timeout ' +
        (await js(
          'document.body.textContent.match(/.{0,40}查看详情.{0,300}/)?.[0] || document.body.innerText.slice(-350)'
        ))
    );
  };
  const click = async (s) => js('document.querySelector(' + JSON.stringify(s) + ').click()');
  const view = (width) =>
    rpc('Emulation.setDeviceMetricsOverride', { width, height: 800, deviceScaleFactor: 1, mobile: false });
  await rpc('Page.enable');
  await rpc('Runtime.enable');
  await view(1400);
  await rpc('Network.setCookie', { url: base, name: 'codex_web_session', value: cookie.split('=')[1] });
  await rpc('Page.navigate', { url: base });
  await until(
    "document.querySelector('#app') && !document.querySelector('#app').classList.contains('auth-locked')"
  );
  await until("document.querySelector('#model-trigger').disabled===false");

  const send = (text) =>
    js(
      "document.getElementById('input').value=" +
        JSON.stringify(text) +
        ";document.getElementById('form').requestSubmit()"
    );
  const finish = () =>
    until(
      "document.querySelector('#stop').classList.contains('hidden') && !!document.querySelector('.reply-button')"
    );
  const blocks = await js(
    "(async()=>{const md=await import('/client/markdown.js');const target=document.createElement('div');const renderer=md.createStreamingMarkdown(target);const first='第一段\\n\\n';renderer.paint(first+'第二段');const start=target.querySelector('p');renderer.paint(first+'第二段补充');const preserved=start===target.querySelector('p');renderer.finish();return [preserved,target.querySelectorAll('p').length,target.textContent.trim()]})()"
  );
  assert.equal(blocks[0], true);
  assert.equal(blocks[1], 2);
  // New accounts see suggestions, never fabricated history or a blocking dialog.
  assert(await js("document.querySelector('#app').dataset.page === 'home' && !document.querySelector('dialog[open]')"));
  await click('.sea-actions .theme-trigger');
  assert(await js("document.documentElement.dataset.theme === 'night' && !document.querySelector('dialog[open]')"));
  await click('.sea-actions .theme-trigger');
  await until("document.querySelector('#app').dataset.scene==='live'");
  await js("const sky=document.getElementById('scene-weather');sky.value='rain';sky.dispatchEvent(new Event('change'))");
  await until("document.querySelector('#app').dataset.weather==='rain'");
  await js("sky.value='clear';sky.dispatchEvent(new Event('change'))");
  await click('#christmas-toggle');
  await until("document.documentElement.dataset.theme==='christmas' && !!document.querySelector('#christmas-scene')?.sheet");
  const motion = await js("!matchMedia('(prefers-reduced-motion: reduce)').matches");
  if (motion) {
    await until("!document.querySelector('#snowfall').hidden");
    await click('#snow-toggle');
    await until("document.querySelector('#snowfall').hidden");
    await click('#snow-toggle');
  }
  await click('#sea-profile');
  await until("document.querySelector('#app').dataset.page==='workspace' && document.querySelector('#snowfall').hidden");
  for (const width of [390, 1400]) {
    await view(width);
    assert(await js(`['.workarea', '#workspace-view'].every(selector => {
      const el = document.querySelector(selector);
      const box = el.getBoundingClientRect();
      return box.x === 0 && box.y === 0 && box.width === innerWidth && box.height === innerHeight
        && el.scrollWidth === el.clientWidth;
    })`));
  }
  await click('#sea-home');
  if (motion) await until("!document.querySelector('#snowfall').hidden");
  await click('#christmas-toggle');
  await until("document.documentElement.dataset.theme==='garden' && document.querySelector('#snowfall').hidden");
  await click('#postcard');
  assert(await js("document.querySelector('#input').value.includes('海边') && !document.querySelector('.message')"));
  await click('#sea-talk');
  await until("document.querySelector('#app').dataset.page === 'chat'");
  assert(await js("document.querySelector('#input').value.includes('海边') && !document.querySelector('.message')"));
  await view(390);
  await js('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))');
  await click('#open-sidebar');
  await until("document.querySelector('#app').dataset.page === 'history'");
  await click('#close-sidebar');
  await until("document.querySelector('#app').dataset.page === 'chat'");
  await view(1400);
  await click('#sea-home');
  const checkFullChat = async () => {
    assert(await js(`(() => {
      const box = document.querySelector('.workarea').getBoundingClientRect();
      const top = document.querySelector('.topbar').getBoundingClientRect();
      return box.top === 0 && box.left === 0 && box.width === innerWidth && box.height === innerHeight
        && top.top === 0 && top.right <= innerWidth && document.querySelector('#sea-home').offsetWidth > 0;
    })()`));
  };
  await send('hello');
  await finish();
  const toastVisible = "document.querySelector('#cat-note.reply-notice')?.offsetHeight > 0";
  await until(toastVisible);
  const toast = async () => js("Array.from(document.querySelectorAll('#cat-note-text > *'), el => el.textContent)");
  const [firstTitle, firstStatus, firstSentence] = await toast();
  assert.ok(['hello', '首次问候与回应'].includes(firstTitle));
  assert.deepEqual([firstStatus, firstSentence], ['已回复', '已收到 hello']);
  assert(await js("document.activeElement===document.querySelector('#input') && !document.querySelector('dialog[open]')"));
  await checkFullChat();
  assert.equal(await js("document.querySelector('.answer').innerText.trim()"), '已收到 hello');
  const chatUrl = await js('location.href');
  assert.ok(new URL(chatUrl).searchParams.get('conversation'));
  await until("document.querySelector('#chat-title').textContent==='首次问候与回应' && document.querySelector('#history').textContent.includes('首次问候与回应')");
  assert.equal(await js('document.title'), '首次问候与回应 · 比鲁');
  assert.deepEqual(await toast(), ['首次问候与回应', '已回复', '已收到 hello']);
  await until("document.querySelector('#cat-note').hidden");
  assert(await js("document.activeElement===document.querySelector('#input') && !document.querySelector('#open-sidebar').classList.contains('has-reply')"));
  // Capture only this test page's copy requests without touching the OS clipboard.
  await js("Object.defineProperty(navigator,'clipboard',{value:{writeText:async text=>{window.copied=text}}});true");
  await click('.message.user [aria-label^=复制消息链接]');
  assert.equal(await js('window.copied'), chatUrl + '&position=0');
  await click('.message.assistant [aria-label^=复制消息链接]');
  const answerUrl = await js('window.copied');
  assert.equal(answerUrl, chatUrl + '&position=1');
  await click('.activity-header');
  await click('.step-thinking summary');
  assert.match(await js("document.querySelector('.step-content').textContent"), /测试摘要/);
  await click('.reply-button[aria-label=更多]');
  await click('#conversation-menu .icon-chart-no-axes-column');
  await until("!!document.querySelector('.assistant .inline-report')");
  assert.equal(await js("document.querySelectorAll('dialog[open]').length"), 0);
  await click('.inline-report button');
  await send('confirm');
  await until("!!document.querySelector('.question-choice')");
  await click('.question-choice input');
  await click('#sea-home');
  await until("document.querySelector('#app').dataset.page === 'home'");
  await click('#task-note');
  await until("!!document.querySelector('.question-choice input:checked')");
  await click('.confirm-primary');
  await finish();
  assert.equal(await js("document.querySelectorAll('.answer')[1].innerText.trim()"), '甲');
  await send('slow example');
  await until("!document.querySelector('#stop').disabled");
  await click('#new-chat');
  await until("document.querySelector('#cat-note-text').innerText.includes('有新消息')");
  assert.deepEqual(await toast(), ['首次问候与回应', '有新消息', '已收到 slow example']);
  await click('#cat-note-text');
  await until("document.querySelectorAll('.answer').length===3");
  const key = async (key) => {
    await rpc('Input.dispatchKeyEvent', { type: 'keyDown', key, code: key });
    await rpc('Input.dispatchKeyEvent', { type: 'keyUp', key, code: key });
  };
  await js("window.entry=document.querySelector('#input');entry.focus()");
  await key('ArrowUp');
  assert.equal(await js('entry.value'), 'slow example');
  await key('ArrowUp');
  assert.equal(await js('entry.value'), 'confirm');
  await key('ArrowDown');
  assert.equal(await js('entry.value'), 'slow example');
  await key('Escape');
  assert.equal(await js('entry.value'), '');
  await js("entry.value='draft';entry.dispatchEvent(new Event('input'));entry.focus()");
  await key('ArrowUp');
  assert.equal(await js('entry.value'), 'draft');
  await click('#history-trigger');
  await click('#input-history-list button');
  assert.equal(await js('entry.value'), 'slow example');
  await key('Escape');
  assert.equal(await js('entry.value'), 'draft');
  await click('#new-chat');
  await js('entry.focus()');
  await key('ArrowUp');
  await until("entry.value==='slow example'");
  await key('ArrowDown');
  assert.equal(await js('entry.value'), '');
  await click('#sea-talk');
  await until("entry.value==='draft'");
  await checkFullChat();
  await js(
    "entry.value='';entry.dispatchEvent(new Event('input'));entry.focus();entry.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowUp',isComposing:true}))"
  );
  assert.equal(await js('entry.value'), '');
  console.log('Input recall: both scopes, draft, IME and keyboard passed.');

  await js(
    "window.draft=document.querySelector('#input');draft.value='未发送';draft.dispatchEvent(new Event('input'))"
  );
  await rpc('Page.reload');
  await wait(350);
  await until("document.querySelector('#input')?.value==='未发送'");
  await view(390);
  await wait(300);
  await checkFullChat();
  assert(
    await js(
      "document.body.scrollWidth<=innerWidth && getComputedStyle(document.querySelector('#app')).display==='flex'"
    )
  );
  await click('#history-trigger');
  await until("document.querySelector('#input-history').matches(':popover-open')");
  assert(await js("document.querySelector('#input-history').getBoundingClientRect().right <= innerWidth"));
  await key('Escape');
  await view(1400);
  await wait(320);
  await click('#nav-home');
  await click('#library summary');
  const { root } = await rpc('DOM.getDocument');
  const { nodeId } = await rpc('DOM.querySelector', { nodeId: root.nodeId, selector: '#library-input' });
  const files = ['original', 'revised'].map((name) =>
    fileURLToPath(new URL('../test/fixtures/' + name + '.docx', import.meta.url))
  );
  await rpc('DOM.setFileInputFiles', { files, nodeId });
  await until("document.querySelectorAll('.file-row').length===2");
  await js(
    "Array.from(document.querySelectorAll('.file-row')).find(row=>row.innerText.includes('original')).querySelector('[title=版本对比]').click()"
  );
  await js(
    "Array.from(document.querySelectorAll('.file-row')).find(row=>row.innerText.includes('revised')).querySelector('[title=版本对比]').click()"
  );
  await until("document.querySelector('.word-paper')?.textContent.includes('每周五')");
  assert.equal(await js("document.querySelector('.word-paper p:last-child del').textContent"), '50');
  await click('#close-preview');
  console.log('Word comparison and library passed.');
  await click('#sea-tasks');
  await until("document.querySelectorAll('#finished-tasks .task-row').length>=3");
  assert.equal(await js('document.title'), '任务 · 比鲁');
  await click('#task-filters [data-filter=error]');
  assert.equal(await js('location.search'), '?view=tasks&filter=error');
  await js('history.back()');
  await until("document.querySelector('#task-filters [aria-pressed=true]').dataset.filter==='' && !!document.querySelector('#finished-tasks .task-head')");
  await click('#finished-tasks .task-head');
  await until("new URLSearchParams(location.search).has('position') && !!document.querySelector('.message.found')");
  assert.equal(await js("new URLSearchParams(location.search).get('conversation')"), new URL(chatUrl).searchParams.get('conversation'));
  await js('history.back()');
  await until("location.search==='?view=tasks' && !!document.querySelector('#finished-tasks .task-head')");
  await click('[data-desk="projects"]');
  await until("!!document.querySelector('.project-editor input')");
  await js("document.querySelector('.project-editor input').value='测试路由';document.querySelector('.project-editor').requestSubmit()");
  await until("!!document.querySelector('.project-tabs button')");
  await click('.project-tabs button:nth-child(2)');
  await until("new URLSearchParams(location.search).has('project') && location.search.endsWith('type=file')");
  await rpc('Page.reload');
  await wait(350);
  await until("document.querySelector('.project-tabs button:nth-child(2)')?.getAttribute('aria-pressed')==='true'");
  await click('[data-desk="routines"]');
  await click('#desk-routines .rt-head .rt-primary');
  assert(await js("!document.querySelector('#desk-routines [name=enabled]').checked"));
  await click('[data-desk="memory"]');
  await until("!!document.querySelector('#desk-memory .rt-head')");
  console.log('Desk navigation, task history and scheduler defaults passed.');
  await click('#sea-home');
  assert.equal(await js('document.title'), '比鲁');
  assert.equal(fs.readFileSync(app.dir + '/title-calls.log', 'utf8'), 'title\n');
  await send('second conversation');
  await until("document.querySelector('.answer')?.innerText.includes('second conversation') && !!document.querySelector('.reply-button')");
  const secondUrl = await js('location.href');
  assert.notEqual(secondUrl, chatUrl);
  const firstId = new URL(chatUrl).searchParams.get('conversation');
  await until("document.querySelectorAll('#history .history-item').length >= 2");
  await click('#history [data-id="' + firstId + '"] .history-item');
  const firstPage = "location.href===" + JSON.stringify(chatUrl) + " && document.querySelector('.answer')?.innerText.includes('hello')";
  await until(firstPage);
  await js('history.back()');
  await until("location.href===" + JSON.stringify(secondUrl) + " && document.querySelector('.answer')?.innerText.includes('second conversation')");
  await js('history.forward()');
  await until(firstPage);
  await js('history.back()');
  await until("document.querySelector('.answer')?.innerText.includes('second conversation')");
  await rpc('Page.navigate', { url: chatUrl });
  await wait(350);
  await until(firstPage);
  assert.equal(await js("document.querySelector('#chat-title').textContent"), '首次问候与回应');
  assert.equal(await js('document.title'), '首次问候与回应 · 比鲁');
  await rpc('Page.navigate', { url: answerUrl });
  await wait(350);
  await until("document.querySelector('.message.assistant.found .answer')?.textContent.includes('已收到 hello')");
  await until("!!document.querySelector('#history .selected [data-conversation-menu]')");
  await click('#history .selected [data-conversation-menu]');
  await click('#conversation-menu .icon-pencil');
  await js("document.querySelector('#conversation-title-input').value='手动标题'");
  await click('#conversation-action-submit');
  await until("document.title==='手动标题 · 比鲁'");
  await click('#sea-files');
  assert.equal(await js('document.title'), '我的文件 · 比鲁');
  await js('history.back()');
  await until("document.title==='手动标题 · 比鲁'");
  console.log('Browser tab titles, manual names, first-turn generation and private message links passed.');
  console.log('Chat URLs, cross-thread back/forward, direct links and persisted titles passed.');
  await click('#history .selected [data-conversation-menu]');
  await click('#conversation-menu .icon-blocks');
  await until("document.querySelector('#skill-dialog [name=conversationId]')?.value===" + JSON.stringify(firstId));
  assert.equal(await js('location.search'), '?view=skills');
  await click('#skill-dialog [type=submit]');
  await until("document.querySelector('#skill-dialog [name=name]')?.value==='from-conversation'");
  assert.equal(await js("document.querySelectorAll('.skill-card').length"), 0);
  await click('#skill-dialog [type=submit]');
  await until("!!document.querySelector('.skill-card[data-name=from-conversation] [data-action=use]')");
  await click('.skill-card [data-action=use]');
  await until("document.querySelector('#skill-chip span').textContent==='$from-conversation'");
  await click('#skill-remove');
  await js("document.querySelector('#input').focus()");
  await rpc('Input.insertText', { text: '$from' });
  await until("!!document.querySelector('#skill-options [data-skill-id]')");
  await key('Enter');
  await until("document.querySelector('#input').value==='' && !document.querySelector('#skill-chip').hidden");
  await send('整理记录');
  await finish();
  await until("document.querySelector('.answer')?.innerText.includes('$from-conversation 整理记录')");
  await rpc('Page.reload');
  await wait(350);
  await until("document.querySelector('.sent-skill')?.textContent==='$from-conversation'");
  assert.equal(await js("document.querySelector('.user-bubble').textContent"), '整理记录');
  assert(await js("document.querySelector('#skill-chip').hidden"));
  console.log('Skill preview, save, picker, keyboard selection and persisted message label passed.');
  await until("document.title==='测试会话摘要 · 比鲁'");
  // A task finishing while the task list is visible still gets a non-modal toast.
  await send('slow test task。后续内容不要展示。');
  await until("!document.querySelector('#stop').disabled");
  await click('#sea-tasks');
  await until(toastVisible);
  assert.deepEqual(await toast(), ['测试会话摘要', '有新消息', '已收到 slow test task。']);
  assert(await js("location.search==='?view=tasks' && !document.querySelector('dialog[open]')"));
  await click('#cat-note-text');
  await until("document.querySelector('#app').dataset.page==='chat' && document.querySelectorAll('.answer').length===2");
  // Simulate notification permission inside this isolated page, without generating OS alerts.
  await js(`window.deliveries = [];
    window.Notification = class {
      static permission = 'granted';
      static requestPermission = async () => 'granted';
      constructor(title, options) { this.title = title; this.options = options; deliveries.push(this); queueMicrotask(() => this.onshow?.()); }
      close() { this.closed = true; this.onclose?.(); }
    };
    Object.defineProperty(document,'hidden',{configurable:true,value:true}); true`);
  await click('#task-alerts');
  await send('hidden tab! private follow-up.');
  await until('deliveries.length===1');
  assert.equal(await js('deliveries[0].options.requireInteraction'), false);
  assert.equal(await js('deliveries[0].title'), '测试会话摘要');
  assert.equal(await js('deliveries[0].options.body'), '已收到 hidden tab!');
  await until('deliveries[0].closed');
  await js("delete document.hidden; document.dispatchEvent(new Event('visibilitychange'))");
  assert(await js("document.querySelector('#cat-note').hidden && deliveries.length===1"));
  console.log('Completion toasts, focus, auto-dismissal and optional desktop alerts passed.');
  if (typeof process.execve === 'function' && process.platform !== 'win32') {
    // Keep one approval open across a real restart while another account writes.
    const { request } = await app.register('holder');
    const pending = await request('/api/codex', { conversationId: 'held', prompt: 'confirm', revision: 0 });
    const stream = readEvents(pending.body);
    let requestId;
    while (!requestId) {
      const { value, done } = await stream.next();
      assert.ok(!done);
      if (value.type === 'approval') requestId = value.requestId;
    }
    const chat = await js('location.href');
    const draft = '  等待重启后手动发送  ';
    app.child.kill('SIGHUP');
    await until("(async()=> (await (await fetch('/api/codex/runs?details=1')).json()).draining)()");
    await send(draft);
    await until("!document.querySelector('#drain-notice').hidden && document.querySelector('#hint').textContent.includes('暂不接收')");
    assert.equal(await js("document.querySelector('#input').value"), draft);
    assert.equal((await request('/api/approval', { requestId, decision: 'submit', values: ['乙'] })).status, 200);
    assert.equal((await Array.fromAsync(stream)).at(-1).report.status, 'completed');
    await until("document.querySelector('#drain-notice').hidden && !document.querySelector('#hint').textContent");
    assert.equal(await js('location.href'), chat);
    assert.equal(await js("document.querySelector('#input').value"), draft);
    await js("document.querySelector('#form').requestSubmit()");
    await until("document.querySelector('#messages').innerText.includes('已收到 等待重启后手动发送')");
    console.log('Graceful restart, draft retention and manual resubmission passed.');
  }
  assert.deepEqual(errors, []);
  console.log('Browser: reply, summary, report, approvals, navigation, unread and drafts passed.');
} finally {
  ws?.close();
  if (chrome?.pid && chrome.exitCode === null) {
    chrome.kill();
    await once(chrome, 'exit');
  }
  await app.close();
}
