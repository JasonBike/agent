import http from 'node:http';
import { spawn } from 'node:child_process';
import { randomUUID, randomBytes, createHash, scrypt as scryptCallback, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { readFile, writeFile, mkdir, rename, open } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import readline from 'node:readline';
import { pipeline } from 'node:stream/promises';
import hljs from 'highlight.js';

const root = path.dirname(fileURLToPath(import.meta.url));
const port = Number(process.env.PORT || 4173);
const bindHost = process.env.BIND_HOST || '127.0.0.1';
const allowedOrigins = new Set([`http://127.0.0.1:${port}`, `http://localhost:${port}`]);
if (process.env.APP_ORIGIN) {
  const url = new URL(process.env.APP_ORIGIN);
  if (!['http:', 'https:'].includes(url.protocol)) throw new Error('APP_ORIGIN must use HTTP or HTTPS');
  allowedOrigins.add(url.origin);
}
const dataDirectory = path.join(root, '.data');
const historyPath = path.join(dataDirectory, 'conversations.json');
const accountsPath = path.join(dataDirectory, 'accounts.json');
const registrationCodePath = path.join(dataDirectory, 'registration-code');
const scrypt = promisify(scryptCallback);
const previewTypes = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp' };
const uploadIdPattern = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const uploadExtensionPattern = /^\.[a-z0-9]{1,10}$/;
const staticFiles = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/workspace': ['index.html', 'text/html; charset=utf-8'],
  '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
  '/style.css': ['style.css', 'text/css; charset=utf-8'],
};
const vendorFiles = {
  '/vendor/katex.min.js': ['katex/dist/katex.min.js', 'text/javascript; charset=utf-8'],
  '/vendor/katex.min.css': ['katex/dist/katex.min.css', 'text/css; charset=utf-8'],
  '/vendor/texmath.js': ['markdown-it-texmath/texmath.js', 'text/javascript; charset=utf-8'],
  '/vendor/texmath.css': ['markdown-it-texmath/css/texmath.css', 'text/css; charset=utf-8'],
  '/vendor/markdown-it.umd.min.js': ['markdown-it/dist/browser/markdown-it.umd.min.js', 'text/javascript; charset=utf-8'],
  '/vendor/github-dark.min.css': ['highlight.js/styles/github-dark.min.css', 'text/css; charset=utf-8'],
};

const sessions = new Map();
const streams = new Map();
const pendingApprovals = new Map();
const pendingRpc = new Map();
const historyTurns = new Map();
let historyCheckpoint = null;
let modelCatalogPromise;
let rateLimitsCache = null;
let rateLimitsCacheAt = 0;
let rateLimitsRequest = null;
let appServer;
let rpcSequence = 0;
let history = [];
let historyWrite = Promise.resolve();
let authState = { users: [], sessions: [] };
let authWrite = Promise.resolve();
let requiredRegistrationCode = process.env.CODEX_REGISTRATION_CODE || '';
const tokenFields = ['totalTokens', 'inputTokens', 'cachedInputTokens', 'outputTokens', 'reasoningOutputTokens'];

function writeRpc(message) {
  if (!appServer?.stdin?.writable) throw new Error('Codex app-server is not available');
  appServer.stdin.write(`${JSON.stringify(message)}\n`);
}

function rpc(method, params = {}, timeoutMs = 30000) {
  const id = ++rpcSequence;
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      pendingRpc.delete(id);
      reject(new Error(`Codex request timed out: ${method}`));
    }, timeoutMs);
    pendingRpc.set(id, { resolve, reject, timeout });
    try {
      writeRpc({ method, id, params });
    } catch (error) {
      clearTimeout(timeout);
      pendingRpc.delete(id);
      reject(error);
    }
  });
}

function notify(method, params = {}) {
  writeRpc({ method, params });
}

function writeStreamEvent(response, payload) {
  if (!response.destroyed && !response.writableEnded) response.write(`data: ${JSON.stringify(payload)}\n\n`);
}

function openReplyStream(response) {
  response.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache, no-transform', 'X-Accel-Buffering': 'no' });
  response.flushHeaders();
}

function attachReplyStream(run, response) {
  run.clients.add(response);
  const heartbeat = setInterval(() => {
    if (!response.destroyed && !response.writableEnded) response.write(': keepalive\n\n');
  }, 15000);
  response.once('close', () => {
    clearInterval(heartbeat);
    run.clients.delete(response);
  });
}

function sendToThread(threadId, payload) {
  const run = sessions.get(threadId)?.historyTurn;
  if (run) {
    if (payload.type === 'reasoning-delta') {
      const previous = run.steps.get(payload.itemId);
      run.steps.set(payload.itemId, { ...payload, delta: (previous?.delta || '') + payload.delta });
    } else if (payload.event?.item && !['agentMessage', 'userMessage'].includes(payload.event.item.type)) {
      const id = payload.event.item.id;
      const previous = run.steps.get(id);
      run.steps.set(id, previous?.type === 'reasoning-delta' && payload.event.type !== 'item.completed' ? previous : payload);
    }
  }
  for (const response of (run?.clients || streams.get(threadId) || [])) writeStreamEvent(response, payload);
}

function recordReplyText(run, itemId, text, append) {
  if (!run || run.saved) return;
  run.parts.set(itemId, append ? (run.parts.get(itemId) || '') + text : text);
  run.reply.text = [...run.parts.values()].filter(Boolean).join('\n\n');
  run.conversation.updatedAt = Date.now();
  scheduleHistoryCheckpoint();
}

function scheduleHistoryCheckpoint() {
  if (historyCheckpoint === null) {
    historyCheckpoint = setTimeout(() => {
      historyCheckpoint = null;
      void persistHistory().catch(error => console.error('Could not save reply in progress:', error.message));
    }, 350);
  }
}

function readTokenUsage(value) {
  if (!Number.isSafeInteger(value?.totalTokens) || value.totalTokens < 0) return null;
  return Object.fromEntries(tokenFields.map(field => {
    const count = value[field];
    return [field, Number.isSafeInteger(count) && count >= 0 ? count : 0];
  }));
}

function recordTurnUsage(session, { turnId, tokenUsage }) {
  const total = readTokenUsage(tokenUsage?.total);
  if (!session || !total) return;
  const previous = session.tokenTotal;
  session.tokenTotal = total;
  const run = session.historyTurn;
  if (!run || run.saved || !turnId || turnId !== session.turnId) return;

  // Restored thread totals act as a baseline. The first live event can supply
  // its own increment when the installed CLI sends no restored snapshot.
  const delta = previous && total.totalTokens >= previous.totalTokens
    ? Object.fromEntries(tokenFields.map(field => [field, Math.max(0, total[field] - previous[field])]))
    : readTokenUsage(tokenUsage.last) || (!run.hadThread ? total : null);
  if (!delta) return;
  const current = run.reply.usage;
  run.reply.usage = Object.fromEntries(tokenFields.map(field => [field, (current?.[field] || 0) + delta[field]]));
  scheduleHistoryCheckpoint();
}

function finishHistoryTurn(run, status, error) {
  if (!run) return Promise.resolve();
  if (run.saved) return run.saved;
  run.reply.status = ['completed', 'interrupted'].includes(status) ? status : 'error';
  run.reply.activity = status === 'completed' ? '已完成' : status === 'interrupted' ? '回复未完成' : '回复失败';
  run.reply.errorDetail = typeof error?.message === 'string' ? error.message.slice(0, 4000) : '';
  run.reply.meta = new Date().toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' });
  run.conversation.updatedAt = Date.now();
  run.conversation.revision++;
  run.saved = persistHistory().then(() => { run.ready = true; });
  return run.saved;
}

async function endThreadStream(threadId, status, error, readTitle = false) {
  const run = sessions.get(threadId)?.historyTurn;
  const responses = run?.clients || streams.get(threadId) || [];
  try {
    if (readTitle) await publishThreadName(threadId, run);
    await finishHistoryTurn(run, status, error);
    for (const response of responses) {
      if (!response.destroyed && !response.writableEnded) {
        response.end(`data: ${JSON.stringify({ type: 'done', revision: run?.conversation.revision })}\n\n`);
      }
    }
  } catch (failure) {
    console.error('Could not save completed reply:', failure.message);
    for (const response of responses) {
      if (!response.destroyed && !response.writableEnded) {
        response.end(`data: ${JSON.stringify({ type: 'error', message: '暂时无法保存回复' })}\n\n`);
      }
    }
  } finally {
    run?.resolveFinished();
  }
}

function approvalRequest(message) {
  const { id, method, params } = message;
  const threadId = params?.threadId;
  if (id === undefined || typeof threadId !== 'string') {
    writeRpc({ id, error: { code: -32600, message: 'Invalid approval request' } });
    return;
  }
  if (!['item/commandExecution/requestApproval', 'item/fileChange/requestApproval', 'item/permissions/requestApproval'].includes(method)) {
    writeRpc({ id, error: { code: -32601, message: `Unsupported approval request: ${method}` } });
    return;
  }
  pendingApprovals.set(String(id), { id, method, params });
  sendToThread(threadId, { type: 'approval', requestId: id, method, params });
}

function handleAppServerMessage(message) {
  if (Object.hasOwn(message, 'id') && pendingRpc.has(message.id)) {
    const pending = pendingRpc.get(message.id);
    pendingRpc.delete(message.id);
    clearTimeout(pending.timeout);
    if (message.error) pending.reject(new Error(message.error.message || 'Codex request failed'));
    else pending.resolve(message.result);
    return;
  }
  if (message.id !== undefined && typeof message.method === 'string') {
    if (message.method.endsWith('/requestApproval')) approvalRequest(message);
    else writeRpc({ id: message.id, error: { code: -32601, message: 'Unsupported client request' } });
    return;
  }
  if (typeof message.method !== 'string') return;
  const threadId = message.params?.threadId || message.params?.thread?.id;
  if (!threadId) return;
  if (message.method === 'thread/tokenUsage/updated') {
    recordTurnUsage(sessions.get(threadId), message.params);
    return;
  }
  if (message.method === 'turn/completed') {
    const turn = message.params?.turn || {};
    const session = sessions.get(threadId);
    if (session && session.turnId === turn.id) session.turnId = null;
    for (const [id, approval] of pendingApprovals) if (approval.params.threadId === threadId) pendingApprovals.delete(id);
    const eventType = turn.status === 'completed' ? 'turn.completed' : turn.status === 'interrupted' ? 'turn.interrupted' : 'turn.failed';
    sendToThread(threadId, { type: 'event', event: { type: eventType, status: turn.status, ...(turn.status === 'completed' ? {} : { error: turn.error }), usage: turn.usage } });
    const run = session?.historyTurn;
    if (run) run.outcome = { status: turn.status, error: turn.error };
    void endThreadStream(threadId, turn.status, turn.error, true);
    return;
  }
  if (message.method === 'turn/failed') {
    const session = sessions.get(threadId);
    if (session) session.turnId = null;
    sendToThread(threadId, { type: 'event', event: { type: 'turn.failed', error: message.params?.error } });
    if (session?.historyTurn) session.historyTurn.outcome = { status: 'error', error: message.params?.error };
    void endThreadStream(threadId, 'error', message.params?.error);
    return;
  }
  if (message.method === 'turn/started') {
    const turnId = message.params.turn?.id;
    const session = sessions.get(threadId);
    if (session) session.turnId = turnId;
    sendToThread(threadId, { type: 'event', event: { type: 'turn.started', turnId } });
    return;
  }
  if (message.method === 'thread/name/updated' && typeof message.params?.threadName === 'string') {
    const run = sessions.get(threadId)?.historyTurn;
    if (run && message.params.threadName.trim()) run.conversation.title = message.params.threadName.trim().slice(0, 120);
    sendToThread(threadId, { type: 'thread-name', threadId, name: message.params.threadName });
    return;
  }
  if (message.method === 'item/agentMessage/delta' && typeof message.params?.delta === 'string') {
    recordReplyText(sessions.get(threadId)?.historyTurn, message.params.itemId, message.params.delta, true);
    sendToThread(threadId, { type: 'delta', itemId: message.params.itemId, delta: message.params.delta });
    return;
  }
  if (message.method === 'item/reasoning/summaryTextDelta' && typeof message.params?.delta === 'string') {
    sendToThread(threadId, { type: 'reasoning-delta', itemId: message.params.itemId, delta: message.params.delta });
    return;
  }
  const itemEvents = {
    'item/started': 'item.started',
    'item/updated': 'item.updated',
    'item/completed': 'item.completed',
  };
  if (itemEvents[message.method] && message.params?.item) {
    const item = message.params.item;
    if (message.method === 'item/completed' && item.type === 'agentMessage' && item.text) {
      recordReplyText(sessions.get(threadId)?.historyTurn, item.id, item.text, false);
    }
    sendToThread(threadId, { type: 'event', event: { type: itemEvents[message.method], item: message.params.item } });
  }
}

async function startAppServer() {
  appServer = spawn('codex', ['app-server', '--listen', 'stdio://'], {
    cwd: root,
    env: process.env,
    stdio: ['pipe', 'pipe', 'inherit'],
  });
  appServer.stdin.on('error', () => {});
  const lines = readline.createInterface({ input: appServer.stdout });
  lines.on('line', (line) => {
    try { handleAppServerMessage(JSON.parse(line)); }
    catch (error) { console.error('Invalid Codex app-server message:', error.message); }
  });
  appServer.on('error', (error) => console.error('Codex app-server failed:', error.message));
  appServer.on('exit', (code) => {
    const error = new Error(`Codex app-server exited (${code ?? 'unknown'})`);
    for (const pending of pendingRpc.values()) { clearTimeout(pending.timeout); pending.reject(error); }
    pendingRpc.clear();
    for (const run of historyTurns.values()) {
      run.outcome ||= { status: 'interrupted', error };
      if (run.conversation.threadId && sessions.get(run.conversation.threadId)?.historyTurn === run) {
        sendToThread(run.conversation.threadId, { type: 'event', event: { type: 'turn.interrupted' } });
        void endThreadStream(run.conversation.threadId, run.outcome.status, run.outcome.error);
      }
    }
    for (const clients of streams.values()) for (const response of clients) {
      if (!response.writableEnded) { response.write(`data: ${JSON.stringify({ type: 'error', message: error.message })}\n\n`); response.end(); }
    }
    streams.clear();
  });
  await rpc('initialize', { clientInfo: { name: 'agentweb', title: 'Codex 助手', version: '1.0.0' } });
  notify('initialized', {});
}

async function publishThreadName(threadId, run) {
  try {
    const result = await rpc('thread/read', { threadId, includeTurns: false }, 3000);
    const name = result?.thread?.name;
    if (typeof name === 'string' && name.trim()) {
      if (run) run.conversation.title = name.trim().slice(0, 120);
      if (sessions.get(threadId)?.historyTurn === run) sendToThread(threadId, { type: 'thread-name', threadId, name: name.trim() });
    }
  } catch (error) {
    console.error('Could not read Codex thread name:', error.message);
  }
}

async function readJson(request, maxBytes = 30000) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > maxBytes) throw new Error('请求过长');
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks, size).toString('utf8'));
}

async function handleHighlight(request, response) {
  const payload = await readJson(request, 150000);
  if (typeof payload.code !== 'string' || payload.code.length > 100000) throw new Error('代码块太长，无法高亮');
  const languageAliases = { js: 'javascript', jsx: 'javascript', ts: 'typescript', tsx: 'typescript', py: 'python', sh: 'bash', shell: 'bash', yml: 'yaml' };
  const requestedLanguage = typeof payload.language === 'string' ? payload.language.toLowerCase() : '';
  const language = languageAliases[requestedLanguage] || requestedLanguage;
  const highlighted = hljs.getLanguage(language)
    ? hljs.highlight(payload.code, { language }).value
    : hljs.highlightAuto(payload.code).value;
  response.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  response.end(JSON.stringify({ html: highlighted }));
}

async function loadAuthState() {
  try {
    const parsed = JSON.parse(await readFile(accountsPath, 'utf8'));
    if (Array.isArray(parsed.users) && Array.isArray(parsed.sessions)) authState = parsed;
  } catch (error) {
    if (error.code !== 'ENOENT') console.error('Could not load local accounts:', error.message);
  }
  authState.sessions = authState.sessions.filter((session) => session.expiresAt > Date.now());
  if (!requiredRegistrationCode) {
    try { requiredRegistrationCode = (await readFile(registrationCodePath, 'utf8')).trim(); }
    catch (error) {
      if (error.code !== 'ENOENT') throw error;
      requiredRegistrationCode = randomBytes(9).toString('base64url');
      await mkdir(dataDirectory, { recursive: true });
      await writeFile(registrationCodePath, requiredRegistrationCode, { encoding: 'utf8', mode: 0o600 });
    }
    console.log(`Local account registration code: ${requiredRegistrationCode}`);
  }
}

function persistAuthState() {
  const snapshot = JSON.stringify(authState);
  authWrite = authWrite.catch(() => {}).then(async () => {
    await mkdir(dataDirectory, { recursive: true });
    const tempPath = `${accountsPath}.${process.pid}.tmp`;
    await writeFile(tempPath, snapshot, { encoding: 'utf8', mode: 0o600 });
    await rename(tempPath, accountsPath);
  });
  return authWrite;
}

function cookieValue(request, name) {
  const pair = (request.headers.cookie || '').split(';').map((part) => part.trim()).find((part) => part.startsWith(`${name}=`));
  return pair ? decodeURIComponent(pair.slice(name.length + 1)) : null;
}

function publicUser(user) {
  return { id: user.id, name: user.name || user.username || user.email, username: user.username || user.email, createdAt: user.createdAt };
}

function authenticatedUser(request) {
  const token = cookieValue(request, 'codex_web_session');
  if (!token) return null;
  const tokenHash = createHash('sha256').update(token).digest('hex');
  const session = authState.sessions.find((entry) => entry.tokenHash === tokenHash && entry.expiresAt > Date.now());
  return session ? authState.users.find((user) => user.id === session.userId) || null : null;
}

async function createLoginSession(user, response, request) {
  const token = randomBytes(32).toString('base64url');
  authState.sessions = authState.sessions.filter((entry) => entry.expiresAt > Date.now());
  authState.sessions.push({ tokenHash: createHash('sha256').update(token).digest('hex'), userId: user.id, expiresAt: Date.now() + 30 * 24 * 60 * 60 * 1000 });
  await persistAuthState();
  const secure = request.socket.encrypted || (allowedOrigins.has(request.headers.origin) && request.headers.origin.startsWith('https://')) ? '; Secure' : '';
  response.setHeader('Set-Cookie', `codex_web_session=${encodeURIComponent(token)}; HttpOnly; SameSite=Strict; Path=/; Max-Age=2592000${secure}`);
  response.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
  response.end(JSON.stringify({ user: publicUser(user) }));
}

async function handleAuth(request, response, pathname) {
  if (request.method === 'GET' && pathname === '/api/auth/me') {
    const user = authenticatedUser(request);
    response.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    response.end(JSON.stringify({ user: user ? publicUser(user) : null }));
    return true;
  }
  if (request.method === 'POST' && pathname === '/api/auth/register') {
    const { username, password, registrationCode } = await readJson(request, 10000);
    const configuredCode = requiredRegistrationCode;
    if (!configuredCode) throw new Error('注册尚未开放。请管理员配置注册授权码。');
    if (typeof registrationCode !== 'string') throw new Error('请输入注册授权码');
    const providedCode = Buffer.from(registrationCode);
    const expectedCode = Buffer.from(configuredCode);
    if (providedCode.length !== expectedCode.length || !timingSafeEqual(providedCode, expectedCode)) throw new Error('注册授权码不正确');
    const cleanUsername = typeof username === 'string' ? username.trim().normalize('NFKC') : '';
    if (!/^[\p{L}\p{N}_-]{2,32}$/u.test(cleanUsername)) throw new Error('用户名需为 2 到 32 位，可使用汉字、字母、数字、下划线或短横线');
    if (typeof password !== 'string' || password.length < 8 || password.length > 200) throw new Error('密码至少需要 8 位');
    if (authState.users.some((user) => (user.username || user.email || '').normalize('NFKC').toLowerCase() === cleanUsername.toLowerCase())) throw new Error('这个用户名已注册，请直接登录');
    const salt = randomBytes(16).toString('hex');
    const passwordHash = (await scrypt(password, salt, 64)).toString('hex');
    const user = { id: randomUUID(), name: cleanUsername, username: cleanUsername, salt, passwordHash, createdAt: Date.now() };
    const firstAccount = authState.users.length === 0;
    authState.users.push(user);
    if (firstAccount) {
      history = history.map((conversation) => conversation.ownerId ? conversation : { ...conversation, ownerId: user.id });
      await persistHistory();
    }
    await createLoginSession(user, response, request);
    return true;
  }
  if (request.method === 'POST' && pathname === '/api/auth/login') {
    const { username, password } = await readJson(request, 10000);
    const cleanUsername = typeof username === 'string' ? username.trim().normalize('NFKC').toLowerCase() : '';
    const user = authState.users.find((entry) => (entry.username || entry.email || '').normalize('NFKC').toLowerCase() === cleanUsername);
    if (!user || typeof password !== 'string') throw new Error('用户名或密码不正确');
    const candidate = await scrypt(password, user.salt, 64);
    const saved = Buffer.from(user.passwordHash, 'hex');
    if (candidate.length !== saved.length || !timingSafeEqual(candidate, saved)) throw new Error('用户名或密码不正确');
    await createLoginSession(user, response, request);
    return true;
  }
  if (request.method === 'POST' && pathname === '/api/auth/logout') {
    const token = cookieValue(request, 'codex_web_session');
    if (token) {
      const tokenHash = createHash('sha256').update(token).digest('hex');
      authState.sessions = authState.sessions.filter((entry) => entry.tokenHash !== tokenHash);
      await persistAuthState();
    }
    response.setHeader('Set-Cookie', 'codex_web_session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0');
    response.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    response.end(JSON.stringify({ ok: true }));
    return true;
  }
  return false;
}

function cleanConversation(value) {
  if (!value || typeof value.id !== 'string' || typeof value.title !== 'string' || !Array.isArray(value.messages)) return null;
  return {
    id: value.id.slice(0, 100),
    ownerId: typeof value.ownerId === 'string' ? value.ownerId.slice(0, 100) : null,
    threadId: typeof value.threadId === 'string' ? value.threadId.slice(0, 100) : null,
    title: value.title.slice(0, 120),
    createdAt: Number(value.createdAt) || Date.now(),
    updatedAt: Number(value.updatedAt) || Date.now(),
    revision: Number.isSafeInteger(value.revision) && value.revision >= 0 ? value.revision : 0,
    messages: value.messages.map((message) => ({
      role: message?.role === 'user' ? 'user' : 'assistant',
      text: typeof message?.text === 'string' ? message.text : '',
      attachments: Array.isArray(message?.attachments) ? message.attachments.slice(0, 5).map((attachment) => ({
        id: String(attachment?.id || '').slice(0, 36),
        name: String(attachment?.name || '').slice(0, 180),
        extension: String(attachment?.extension || '').slice(0, 12),
        mime: String(attachment?.mime || '').slice(0, 100),
        size: Number(attachment?.size) || 0,
      })) : [],
      activity: typeof message?.activity === 'string' ? message.activity.slice(0, 300) : '',
      meta: typeof message?.meta === 'string' ? message.meta.slice(0, 300) : '',
      status: typeof message?.status === 'string' ? message.status.slice(0, 40) : '',
      createdAt: Number(message?.createdAt) || null,
      usage: readTokenUsage(message?.usage),
      errorDetail: typeof message?.errorDetail === 'string' ? message.errorDetail.slice(0, 4000) : '',
      steps: Array.isArray(message?.steps) ? message.steps.slice(0, 50).map((step) => ({
        id: String(step?.id || '').slice(0, 160),
        title: String(step?.title || '').slice(0, 400),
        detail: String(step?.detail || '').slice(0, 4000),
        status: String(step?.status || 'done').slice(0, 40),
        startedAtMs: Number(step?.startedAtMs) || null,
        completedAtMs: Number(step?.completedAtMs) || null,
        durationMs: Number(step?.durationMs) || null,
      })) : [],
    })),
  };
}

async function loadHistory() {
  try {
    const parsed = JSON.parse(await readFile(historyPath, 'utf8'));
    if (Array.isArray(parsed)) history = parsed.map(cleanConversation).filter(Boolean);
  } catch (error) {
    if (error.code !== 'ENOENT') console.error('Could not load local conversation history:', error.message);
  }
}

function persistHistory() {
  const snapshot = history;
  historyWrite = historyWrite.catch(() => {}).then(async () => {
    await mkdir(dataDirectory, { recursive: true });
    const tempPath = `${historyPath}.${process.pid}.tmp`;
    await writeFile(tempPath, JSON.stringify(snapshot), { encoding: 'utf8', mode: 0o600 });
    await rename(tempPath, historyPath);
  });
  return historyWrite;
}

async function saveHistory(request, response, user) {
  const body = await readJson(request, 16_000_000);
  const single = Object.hasOwn(body, 'conversation');
  const values = single ? [body.conversation] : body.conversations;
  if (!Array.isArray(values)) throw new Error('历史记录格式无效');
  const incoming = values.map(cleanConversation);
  if (incoming.some(conversation => !conversation)) throw new Error('历史记录格式无效');
  const updated = new Map();
  for (const conversation of incoming) {
    if (conversation.ownerId && conversation.ownerId !== user.id) throw new Error('不能修改其他账户的对话');
    const threadOwner = history.find((item) => item.threadId && item.threadId === conversation.threadId && item.ownerId !== user.id);
    if (threadOwner) throw new Error('Codex 线程属于其他账户');
    const previous = history.find(item => item.ownerId === user.id && item.id === conversation.id);
    const run = historyTurns.get(`${user.id}/${conversation.id}`);
    if ((run && !run.ready) ||
        (previous && (conversation.revision !== previous.revision || conversation.messages.length < previous.messages.length))) {
      response.writeHead(409, { 'Content-Type': 'application/json; charset=utf-8' });
      response.end(JSON.stringify({ error: '这条对话已在其他页面更新' }));
      return;
    }
    // The server owns usage bookkeeping. A client saving display metadata
    // cannot overwrite or supply token figures.
    for (const [index, message] of conversation.messages.entries()) {
      message.usage = previous?.messages[index]?.usage ?? null;
      message.createdAt = previous?.messages[index]?.createdAt ?? null;
    }
    conversation.ownerId = user.id;
    conversation.revision = (previous?.revision ?? 0) + 1;
    updated.set(conversation.id, conversation);
  }
  history = [...updated.values(), ...history.filter(item => item.ownerId !== user.id || !updated.has(item.id))]
    .sort((a, b) => b.updatedAt - a.updatedAt);
  await persistHistory();
  response.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
  response.end(JSON.stringify({ ok: true, ...(single && { revision: incoming[0].revision }) }));
}

function beginHistoryTurn(user, id, revision, threadId, prompt, attachments) {
  if (typeof id !== 'string' || !id || id.length > 100) throw new Error('无效的对话 ID');
  const key = `${user.id}/${id}`;
  let conversation = history.find(item => item.ownerId === user.id && item.id === id);
  if (historyTurns.has(key)) throw new Error('这条对话仍在处理中，请稍后重试');
  if ((conversation?.revision ?? 0) !== revision || (conversation?.threadId ?? null) !== (threadId ?? null)) {
    throw new Error('这条对话已更新，请刷新页面后再发送');
  }
  const now = Date.now();
  if (!conversation) {
    conversation = { id, ownerId: user.id, title: prompt.slice(0, 64), threadId: null, createdAt: now, updatedAt: now, revision: 0, messages: [] };
    history = [conversation, ...history];
  }
  const [question, assistant] = cleanConversation({
    id, title: conversation.title, messages: [
      { role: 'user', text: prompt, attachments, createdAt: now },
      { role: 'assistant', status: 'running', activity: '正在生成', createdAt: now },
    ],
  }).messages;
  conversation.messages.push(question, assistant);
  conversation.updatedAt = now;
  conversation.revision++;
  let resolveFinished;
  const finished = new Promise(resolve => { resolveFinished = resolve; });
  const run = { key, conversation, reply: assistant, hadThread: Boolean(threadId), parts: new Map(), steps: new Map(), clients: new Set(), finished, resolveFinished };
  historyTurns.set(key, run);
  return run;
}

function reconnectHistoryTurn(response, user, conversationId) {
  const run = historyTurns.get(`${user.id}/${conversationId}`);
  if (!run) {
    response.writeHead(204, { 'Cache-Control': 'no-store' }).end();
    return;
  }
  openReplyStream(response);
  attachReplyStream(run, response);
  writeStreamEvent(response, { type: 'reply-snapshot', parts: [...run.parts] });
  const threadId = run.conversation.threadId;
  if (threadId) writeStreamEvent(response, { type: 'session', sessionId: threadId });
  const turnId = sessions.get(threadId)?.turnId;
  if (turnId) writeStreamEvent(response, { type: 'event', event: { type: 'turn.started', turnId } });
  for (const payload of run.steps.values()) writeStreamEvent(response, payload);
  if (run.outcome) {
    const { status, error } = run.outcome;
    const type = status === 'completed' ? 'turn.completed' : status === 'interrupted' ? 'turn.interrupted' : 'turn.failed';
    writeStreamEvent(response, { type: 'event', event: { type, error } });
  } else if (threadId) {
    for (const approval of pendingApprovals.values()) {
      if (approval.params.threadId === threadId) {
        writeStreamEvent(response, { type: 'approval', requestId: approval.id, method: approval.method, params: approval.params });
      }
    }
  }
}

async function getModels() {
  if (!modelCatalogPromise) {
    modelCatalogPromise = (async () => {
      const models = [];
      let cursor;
      do {
        const page = await rpc('model/list', { includeHidden: false, limit: 100, cursor });
        models.push(...(page.data || []));
        cursor = page.nextCursor || null;
      } while (cursor);
      return models.map((model) => ({
        id: model.id,
        model: model.model,
        displayName: model.displayName,
        isDefault: model.isDefault,
        defaultReasoningEffort: model.defaultReasoningEffort,
        supportedReasoningEfforts: model.supportedReasoningEfforts || [],
      }));
    })().catch((error) => { modelCatalogPromise = null; throw error; });
  }
  return modelCatalogPromise;
}

async function getRateLimits(forceRefresh = false) {
  const cacheTtlMs = 45_000;
  if (!forceRefresh && rateLimitsCache && Date.now() - rateLimitsCacheAt < cacheTtlMs) return { rateLimits: rateLimitsCache, fetchedAt: rateLimitsCacheAt };
  if (rateLimitsRequest) return rateLimitsRequest;
  rateLimitsRequest = rpc('account/rateLimits/read', { excludeResetCreditDetails: true }, 12000)
    .then((result) => {
      if (!result || !result.rateLimits) throw new Error('额度信息暂不可用');
      rateLimitsCache = result;
      rateLimitsCacheAt = Date.now();
      return { rateLimits: result, fetchedAt: rateLimitsCacheAt };
    })
    .finally(() => { rateLimitsRequest = null; });
  return rateLimitsRequest;
}

function workspaceSummary(user, days, timeZone) {
  let dateFormat;
  try { dateFormat = new Intl.DateTimeFormat('sv-SE', { dateStyle: 'short', timeZone }); }
  catch { dateFormat = new Intl.DateTimeFormat('sv-SE', { dateStyle: 'short', timeZone: 'UTC' }); }
  const today = Date.parse(`${dateFormat.format(new Date())}T00:00:00Z`);
  const daily = new Map();
  const zero = () => Object.fromEntries(tokenFields.map(key => [key, 0]));
  for (let i = days - 1; i >= 0; i--) {
    const date = new Date(today - i * 86400000).toISOString().slice(0, 10);
    daily.set(date, { date, ...zero(), measuredTurns: 0 });
  }
  const summary = {
    conversations: 0, prompts: 0, attachments: 0, measuredTurns: 0,
    unmeasuredTurns: 0, usage: zero(), daily: [...daily.values()],
  };
  const attachments = new Set();
  for (const conversation of history) {
    if (conversation.ownerId !== user.id) continue;
    summary.conversations++;
    for (const message of conversation.messages) {
      if (message.role === 'user') summary.prompts++;
      for (const attachment of message.attachments || []) if (attachment.id) attachments.add(attachment.id);
      if (message.role !== 'assistant') continue;
      if (!message.createdAt || !message.usage) {
        if (message.status !== 'running') summary.unmeasuredTurns++;
        continue;
      }
      const day = daily.get(dateFormat.format(new Date(message.createdAt)));
      if (!day) continue;
      for (const field of tokenFields) {
        day[field] += message.usage[field];
        summary.usage[field] += message.usage[field];
      }
      day.measuredTurns++;
      summary.measuredTurns++;
    }
  }
  summary.attachments = attachments.size;
  return summary;
}

async function handleChat(request, response, user) {
  const { prompt, sessionId, conversationId, revision, model: requestedModel, effort: requestedEffort, attachments = [] } = await readJson(request, 16_000_000);
  if (typeof prompt !== 'string' || !prompt.trim() || prompt.length > 12000) throw new Error('请输入不超过 12000 字的内容');
  if (sessionId && (typeof sessionId !== 'string' || sessionId.length > 100)) throw new Error('无效的会话 ID');
  if (!Array.isArray(attachments) || attachments.length > 5) throw new Error('每次最多添加 5 个附件');
  const run = conversationId === undefined ? null : beginHistoryTurn(user, conversationId, revision, sessionId, prompt, attachments);
  let session;
  let ownsSession = false;
  let failure;
  try {
    if (run) {
      await persistHistory();
      if (!response.destroyed) {
        openReplyStream(response);
        attachReplyStream(run, response);
      }
    }
    const models = await getModels();
    const selectedModel = requestedModel ? models.find((candidate) => candidate.id === requestedModel) : models.find((candidate) => candidate.isDefault) || models[0];
    if (requestedModel && !selectedModel) throw new Error('所选模型已不可用，请重新选择');
    if (!selectedModel) throw new Error('当前 Codex 账号没有可用模型');
    const selectedEffort = requestedEffort
      ? selectedModel.supportedReasoningEfforts.find((option) => option.reasoningEffort === requestedEffort)?.reasoningEffort
      : selectedModel.defaultReasoningEffort;
    if (requestedEffort && !selectedEffort) throw new Error('所选思考程度不受当前模型支持，请重新选择');

    if (sessionId) {
      session = sessions.get(sessionId);
      if (session && session.ownerId !== user.id) throw new Error('Codex 会话属于其他账户');
      if (!session) {
        const ownedConversation = history.find((item) => item.ownerId === user.id && item.threadId === sessionId);
        if (!ownedConversation) throw new Error('找不到这条账户下的 Codex 会话');
        session = { threadId: sessionId, ownerId: user.id, busy: false };
        sessions.set(sessionId, session);
      }
    } else session = { threadId: null, ownerId: user.id, busy: false };
    if (session.busy) throw new Error('当前会话正在处理中，请等待完成');
    session.busy = true;
    ownsSession = true;
    session.historyTurn = run;

    if (!run && response.destroyed) return;
    if (!run) openReplyStream(response);
    if (!session.threadId) {
      const started = await rpc('thread/start', { cwd: root, model: selectedModel.model || selectedModel.id, approvalPolicy: 'on-request', approvalsReviewer: 'user', sandbox: 'read-only' });
      session.threadId = started.thread.id;
      sessions.set(session.threadId, session);
    } else {
      await rpc('thread/resume', { threadId: session.threadId, cwd: root, approvalPolicy: 'on-request', approvalsReviewer: 'user', sandbox: 'read-only', excludeTurns: true });
    }

    const threadId = session.threadId;
    if (run) {
      run.conversation.threadId = threadId;
      await persistHistory();
    }
    if (!run) {
      if (!streams.has(threadId)) streams.set(threadId, new Set());
      streams.get(threadId).add(response);
    }
    sendToThread(threadId, { type: 'session', sessionId: threadId });
    const finished = run?.finished || new Promise((resolve) => {
      if (response.destroyed) resolve();
      else response.once('close', resolve);
    });
    const input = [{ type: 'text', text: prompt }];
    for (const attachment of attachments) {
      if (!uploadIdPattern.test(attachment?.id || '') || !uploadExtensionPattern.test(attachment?.extension?.toLowerCase() || '')) throw new Error('附件信息无效');
      const filename = `${attachment.id}${attachment.extension.toLowerCase()}`;
      const filePath = path.join(dataDirectory, 'uploads', user.id, filename);
      const contents = await readFile(filePath);
      const image = /^image\/(png|jpeg|gif|webp)$/.test(attachment.mime || '');
      if (image) {
        input.push({ type: 'localImage', path: filePath });
      } else if (/\.(txt|md|markdown|json|csv|tsv|yaml|yml|xml|html|css|js|jsx|ts|tsx|py|go|java|sql|log|toml|sh|rs|swift)$/i.test(attachment.extension)) {
        input.push({ type: 'text', text: `\n\n[附件：${String(attachment.name || filename).slice(0, 180)}]\n${contents.toString('utf8').slice(0, 200000)}` });
      } else {
        input.push({ type: 'text', text: `\n\n用户附加了文件“${String(attachment.name || filename).slice(0, 180)}”，请按需读取：${path.relative(root, filePath)}` });
      }
    }
    if (!run && response.destroyed) return;
    await rpc('turn/start', { threadId, input, model: selectedModel.model || selectedModel.id, effort: selectedEffort });
    await finished;
    if (!run && !response.writableEnded && session.turnId) {
      await rpc('turn/interrupt', { threadId, turnId: session.turnId }, 12000).catch(() => {});
    }
  } catch (error) {
    failure = error;
    if (run) {
      run.outcome = { status: 'error', error };
      for (const client of run.clients) writeStreamEvent(client, { type: 'error', message: error.message });
      try {
        await finishHistoryTurn(run, 'error', error);
        for (const client of run.clients) writeStreamEvent(client, { type: 'done', revision: run.conversation.revision });
      } finally {
        for (const client of run.clients) if (!client.destroyed && !client.writableEnded) client.end();
      }
    } else if (response.headersSent) {
      writeStreamEvent(response, { type: 'error', message: error.message });
    }
    if (!response.headersSent && !response.destroyed) throw error;
  } finally {
    try {
      if (run) {
        const { status, error } = run.outcome || { status: failure ? 'error' : 'interrupted', error: failure };
        await finishHistoryTurn(run, status, error);
      }
    } catch (error) {
      console.error('Could not finalize reply history:', error.message);
    } finally {
      if (run) historyTurns.delete(run.key);
      if (ownsSession) {
        session.busy = false;
        session.historyTurn = null;
        if (session.threadId) {
          const clients = streams.get(session.threadId);
          clients?.delete(response);
          if (!clients?.size) streams.delete(session.threadId);
        }
      }
      if (response.headersSent && !response.writableEnded) response.end();
    }
  }
}

async function stopTurn(request, response, user) {
  const { threadId, turnId } = await readJson(request);
  const session = sessions.get(threadId);
  if (session?.ownerId !== user.id) throw new Error('找不到当前任务');
  if (typeof turnId === 'string' && session.turnId === turnId) {
    await rpc('turn/interrupt', { threadId, turnId }, 12000);
  }
  response.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
  response.end(JSON.stringify({ ok: true }));
}

async function handleApproval(request, response, user) {
  const { requestId, decision } = await readJson(request);
  const approval = pendingApprovals.get(String(requestId));
  if (!approval) throw new Error('审批请求已失效');
  if (sessions.get(approval.params.threadId)?.ownerId !== user.id) throw new Error('审批请求属于其他账户');
  if (approval.method === 'item/permissions/requestApproval') {
    if (!['accept', 'decline'].includes(decision)) throw new Error('无效的权限决定');
    const approved = decision === 'accept';
    pendingApprovals.delete(String(requestId));
    writeRpc({ id: approval.id, result: { permissions: approved ? approval.params.permissions : {}, scope: 'turn' } });
    response.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    response.end(JSON.stringify({ ok: true }));
    return;
  }
  const allowed = ['accept', 'acceptForSession', 'decline', 'cancel'];
  if (!allowed.includes(decision)) throw new Error('无效的审批决定');
  const offered = approval.params?.availableDecisions;
  if (Array.isArray(offered) && !offered.some((entry) => (typeof entry === 'string' ? entry : JSON.stringify(entry)) === decision)) throw new Error('Codex 未提供这个审批选项');
  pendingApprovals.delete(String(requestId));
  writeRpc({ id: approval.id, result: { decision } });
  response.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
  response.end(JSON.stringify({ ok: true }));
}

async function handleUpload(request, response, user) {
  const nameHeader = request.headers['x-file-name'];
  let originalName = 'attachment';
  try { if (typeof nameHeader === 'string') originalName = decodeURIComponent(nameHeader); } catch {}
  originalName = path.basename(originalName).replace(/[\u0000-\u001f\u007f]/g, '').slice(0, 180) || 'attachment';
  const extension = path.extname(originalName).toLowerCase();
  if (!/^\.[a-z0-9]{1,10}$/.test(extension)) throw new Error('文件类型不支持');
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > 20 * 1024 * 1024) throw new Error('单个附件不能超过 20 MB');
    chunks.push(chunk);
  }
  if (!size) throw new Error('附件为空');
  const id = randomUUID();
  const userDirectory = path.join(dataDirectory, 'uploads', user.id);
  const filePath = path.join(userDirectory, `${id}${extension}`);
  await mkdir(userDirectory, { recursive: true, mode: 0o700 });
  await writeFile(filePath, Buffer.concat(chunks), { mode: 0o600 });
  response.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
  response.end(JSON.stringify({ id, name: originalName, extension, mime: String(request.headers['x-file-type'] || '').slice(0, 100), size }));
}

async function serveUpload(response, user, file, preview) {
  const extension = path.extname(file);
  const id = path.basename(file, extension);
  const inlineType = preview ? previewTypes[extension] : undefined;
  if (file !== `${id}${extension}` || !uploadIdPattern.test(id) || !uploadExtensionPattern.test(extension) || (preview && !inlineType)) {
    response.writeHead(404).end();
    return;
  }
  const filePath = path.join(dataDirectory, 'uploads', user.id, file);
  const handle = await open(filePath, 'r').catch(() => null);
  if (!handle) {
    response.writeHead(404).end();
    return;
  }
  try {
    const stat = await handle.stat();
    if (!stat.isFile()) {
      response.writeHead(404).end();
      return;
    }
    response.writeHead(200, {
      'Content-Type': inlineType || 'application/octet-stream',
      'Content-Disposition': preview ? 'inline' : 'attachment',
      'Content-Length': stat.size,
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'private, no-store',
    });
    await pipeline(handle.createReadStream(), response);
  } finally {
    await handle.close();
  }
}

async function main() {
  await startAppServer();
  await loadAuthState();
  await loadHistory();
  const server = http.createServer(async (request, response) => {
    const url = new URL(request.url, `http://127.0.0.1:${port}`);
    if (request.method === 'GET' && staticFiles[url.pathname]) {
      const [name, type] = staticFiles[url.pathname];
      try { response.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-store' }); response.end(await readFile(path.join(root, 'public', name))); }
      catch { response.writeHead(404); response.end(); }
      return;
    }
    if (request.method === 'GET' && vendorFiles[url.pathname]) {
      const [name, type] = vendorFiles[url.pathname];
      try { response.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'public, max-age=86400' }); response.end(await readFile(path.join(root, 'node_modules', name))); }
      catch { response.writeHead(404); response.end(); }
      return;
    }
    const katexFont = request.method === 'GET' && url.pathname.match(/^\/vendor\/fonts\/(KaTeX_[A-Za-z0-9_-]+\.(?:woff2?|ttf))$/);
    if (katexFont) {
      const extension = path.extname(katexFont[1]);
      const type = extension === '.woff2' ? 'font/woff2' : extension === '.woff' ? 'font/woff' : 'font/ttf';
      try { response.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'public, max-age=604800' }); response.end(await readFile(path.join(root, 'node_modules/katex/dist/fonts', katexFont[1]))); }
      catch { response.writeHead(404); response.end(); }
      return;
    }
    if (request.method !== 'GET' && request.headers.origin && !allowedOrigins.has(request.headers.origin)) {
      response.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8' });
      response.end(JSON.stringify({ error: '当前访问地址未配置，请联系管理员。' }));
      return;
    }
    try {
      if (await handleAuth(request, response, url.pathname)) return;
      const user = authenticatedUser(request);
      if (!user && url.pathname.startsWith('/api/')) {
        response.writeHead(401, { 'Content-Type': 'application/json; charset=utf-8' });
        response.end(JSON.stringify({ error: '请先登录' }));
        return;
      }
      if (request.method === 'GET' && url.pathname === '/api/models') {
        try {
          response.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
          response.end(JSON.stringify({ models: await getModels() }));
        } catch (error) {
          response.writeHead(503, { 'Content-Type': 'application/json; charset=utf-8' });
          response.end(JSON.stringify({ error: `读取 Codex 模型失败：${error.message}` }));
        }
        return;
      }
      if (request.method === 'GET' && url.pathname === '/api/status') {
        try {
          const status = await getRateLimits(url.searchParams.get('refresh') === '1');
          response.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
          response.end(JSON.stringify(status));
        } catch {
          response.writeHead(503, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
          response.end(JSON.stringify({ error: '额度信息暂不可用' }));
        }
        return;
      }
      if (request.method === 'POST' && url.pathname === '/api/highlight') { await handleHighlight(request, response); return; }
      if (request.method === 'GET' && url.pathname === '/api/conversations') {
        const conversations = history.filter(conversation => conversation.ownerId === user.id);
        response.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
        response.end(JSON.stringify({
          conversations: conversations.sort((left, right) => right.updatedAt - left.updatedAt),
          runningConversationIds: conversations.filter(conversation => {
            const run = historyTurns.get(`${user.id}/${conversation.id}`);
            return run && !run.ready;
          }).map(conversation => conversation.id),
        }));
        return;
      }
      if (request.method === 'GET' && url.pathname === '/api/workspace') {
        const days = url.searchParams.get('days') === '30' ? 30 : 7;
        const timeZone = url.searchParams.get('timeZone') || 'UTC';
        const data = workspaceSummary(user, days, timeZone);
        response.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
        response.end(JSON.stringify(data));
        return;
      }
      if (request.method === 'POST' && url.pathname === '/api/codex') await handleChat(request, response, user);
      else if (request.method === 'GET' && url.pathname === '/api/codex/stream') reconnectHistoryTurn(response, user, url.searchParams.get('conversationId'));
      else if (request.method === 'POST' && url.pathname === '/api/codex/stop') await stopTurn(request, response, user);
      else if (request.method === 'POST' && url.pathname === '/api/approval') await handleApproval(request, response, user);
      else if (request.method === 'POST' && url.pathname === '/api/uploads') await handleUpload(request, response, user);
      else if (request.method === 'GET' && url.pathname.startsWith('/api/uploads/')) await serveUpload(response, user, url.pathname.slice('/api/uploads/'.length), url.searchParams.get('preview') === '1');
      else if (request.method === 'PUT' && url.pathname === '/api/conversations') await saveHistory(request, response, user);
      else { response.writeHead(404); response.end(); }
    } catch (error) {
      if (!response.headersSent) response.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
      response.end(JSON.stringify({ error: error.message }));
    }
  });
  server.listen(port, bindHost, () => console.log(`Codex assistant listening on ${bindHost}:${port}`));
  const shutdown = () => { server.close(); appServer?.kill('SIGTERM'); };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((error) => { console.error('Unable to start Codex app-server:', error); process.exitCode = 1; });
