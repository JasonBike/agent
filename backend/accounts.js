import path from 'node:path';
import { dataDirectory, allowedOrigins } from './config.js';
import { promisify } from 'node:util';
import { scrypt as scryptCallback, randomBytes, randomUUID, createHash, timingSafeEqual } from 'node:crypto';
import { readFile, mkdir, writeFile, rm, rename } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { readJson } from './http.js';

const accountsPath = path.join(dataDirectory, 'accounts.json');
const adminDirectory = path.join(dataDirectory, 'admins');
const registrationCodePath = path.join(dataDirectory, 'registration-code');
const scrypt = promisify(scryptCallback);

let authState = { users: [], sessions: [] };
let authWrite = Promise.resolve();
let requiredRegistrationCode = process.env.CODEX_REGISTRATION_CODE || '';

function accountName(user) {
  return (user.username || user.email || '').trim().normalize('NFKC').toLowerCase();
}

async function createAccount(username, password) {
  if (typeof password !== 'string' || password.length < 8 || password.length > 200) {
    throw new Error('密码长度应为 8 至 200 位');
  }
  const salt = randomBytes(16).toString('hex');
  const passwordHash = (await scrypt(password, salt, 64)).toString('hex');
  return { id: randomUUID(), name: username, username, salt, passwordHash, createdAt: Date.now() };
}

function adminGrant(user) {
  return path.join(adminDirectory, encodeURIComponent(user.id) + '.role');
}

async function readAccounts() {
  try {
    const parsed = JSON.parse(await readFile(accountsPath, 'utf8'));
    if (!Array.isArray(parsed.users) || !Array.isArray(parsed.sessions)) throw new Error('账号文件格式错误');
    return parsed;
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return { users: [], sessions: [] };
  }
}

async function manageAdmin(action, username) {
  if (!['grant', 'revoke'].includes(action) || !username)
    throw new Error('用法：npm run admin -- grant|revoke 用户名');
  const { users } = await readAccounts();
  const name = accountName({ username });
  const matches = users.filter((user) => accountName(user) === name);
  if (matches.length !== 1 || !matches[0].id) throw new Error('请指定唯一且已注册的账号');
  const file = adminGrant(matches[0]);
  if (action === 'grant') {
    await mkdir(adminDirectory, { recursive: true, mode: 0o700 });
    await writeFile(file, '', { mode: 0o600 });
  } else {
    await rm(file, { force: true });
  }
  console.log(`${username} 的管理权限已${action === 'grant' ? '开通' : '撤销'}`);
}

async function loadAuthState() {
  delete process.env.BILU_ADMIN_PASSWORD;
  await mkdir(dataDirectory, { recursive: true, mode: 0o700 });
  authState = await readAccounts();
  authState.sessions = authState.sessions.filter((session) => session.expiresAt > Date.now());
  if (!requiredRegistrationCode) {
    try {
      requiredRegistrationCode = (await readFile(registrationCodePath, 'utf8')).trim();
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      requiredRegistrationCode = randomBytes(9).toString('base64url');
      await writeFile(registrationCodePath, requiredRegistrationCode, { encoding: 'utf8', mode: 0o600 });
    }
    console.log(`Local account registration code: ${requiredRegistrationCode}`);
  }
}

function persistAuthState() {
  const snapshot = JSON.stringify(authState);
  authWrite = authWrite
    .catch(() => {})
    .then(async () => {
      await mkdir(dataDirectory, { recursive: true });
      const tempPath = `${accountsPath}.${process.pid}.tmp`;
      await writeFile(tempPath, snapshot, { encoding: 'utf8', mode: 0o600 });
      await rename(tempPath, accountsPath);
    });
  return authWrite;
}

function cookieValue(request, name) {
  const pair = (request.headers.cookie || '')
    .split(';')
    .map((part) => part.trim())
    .find((part) => part.startsWith(`${name}=`));
  return pair ? decodeURIComponent(pair.slice(name.length + 1)) : null;
}

function isAdmin(user) {
  return Boolean(user?.id && existsSync(adminGrant(user)));
}

function publicUser(user) {
  return {
    id: user.id,
    name: user.name || user.username || user.email,
    username: user.username || user.email,
    createdAt: user.createdAt,
    isAdmin: isAdmin(user),
  };
}

function authenticatedUser(request) {
  const token = cookieValue(request, 'codex_web_session');
  if (!token) return null;
  const tokenHash = createHash('sha256').update(token).digest('hex');
  const session = authState.sessions.find(
    (entry) => entry.tokenHash === tokenHash && entry.expiresAt > Date.now()
  );
  return session ? authState.users.find((user) => user.id === session.userId) || null : null;
}

async function createLoginSession(user, response, request) {
  const token = randomBytes(32).toString('base64url');
  authState.sessions = authState.sessions.filter((entry) => entry.expiresAt > Date.now());
  authState.sessions.push({
    tokenHash: createHash('sha256').update(token).digest('hex'),
    userId: user.id,
    expiresAt: Date.now() + 30 * 24 * 60 * 60 * 1000,
  });
  await persistAuthState();
  const secure =
    request.socket.encrypted ||
    (allowedOrigins.has(request.headers.origin) && request.headers.origin.startsWith('https://'))
      ? '; Secure'
      : '';
  response.setHeader(
    'Set-Cookie',
    `codex_web_session=${encodeURIComponent(token)}; HttpOnly; SameSite=Strict; Path=/; Max-Age=2592000${secure}`
  );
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
    if (providedCode.length !== expectedCode.length || !timingSafeEqual(providedCode, expectedCode))
      throw new Error('注册授权码不正确');
    const cleanUsername = typeof username === 'string' ? username.trim().normalize('NFKC') : '';
    if (!/^[\p{L}\p{N}_-]{2,32}$/u.test(cleanUsername))
      throw new Error('用户名需为 2 到 32 位，可使用汉字、字母、数字、下划线或短横线');
    const user = await createAccount(cleanUsername, password);
    if (authState.users.some((entry) => accountName(entry) === cleanUsername.toLowerCase()))
      throw new Error('这个用户名已注册，请直接登录');
    authState.users.push(user);
    await createLoginSession(user, response, request);
    return true;
  }
  if (request.method === 'POST' && pathname === '/api/auth/login') {
    const { username, password } = await readJson(request, 10000);
    const cleanUsername = typeof username === 'string' ? username.trim().normalize('NFKC').toLowerCase() : '';
    const user = authState.users.find((entry) => accountName(entry) === cleanUsername);
    if (!user || typeof password !== 'string') throw new Error('用户名或密码不正确');
    const candidate = await scrypt(password, user.salt, 64);
    const saved = Buffer.from(user.passwordHash, 'hex');
    if (candidate.length !== saved.length || !timingSafeEqual(candidate, saved))
      throw new Error('用户名或密码不正确');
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

function getUsers() {
  return authState.users;
}
export { isAdmin, authenticatedUser, handleAuth, manageAdmin, loadAuthState, getUsers };
