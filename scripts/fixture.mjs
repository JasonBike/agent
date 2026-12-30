import { spawn } from 'node:child_process';
import { cp, mkdtemp, symlink, rm, chmod, readdir } from 'node:fs/promises';
import { createServer } from 'node:net';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export async function startFixture({ shutdownTimeoutMs } = {}) {
  const root = fileURLToPath(new URL('../', import.meta.url));
  const dir = await mkdtemp(join(tmpdir(), 'bilu-test-'));
  let child;
  async function close() {
    if (child && child.exitCode === null && child.signalCode === null) {
      child.kill('SIGTERM');
      const timer = setTimeout(() => child.kill('SIGKILL'), 1500);
      await once(child, 'exit');
      clearTimeout(timer);
    }
    await rm(dir, { recursive: true, force: true });
  }
  try {
    for (const name of await readdir(root)) {
      if (name.endsWith('.js') || ['backend', 'package.json'].includes(name))
        await cp(join(root, name), join(dir, name), { recursive: true });
    }
    for (const name of ['public', 'node_modules']) await symlink(join(root, name), join(dir, name), 'dir');
    await cp(join(root, 'scripts/mock-codex.mjs'), join(dir, 'codex'));
    await chmod(join(dir, 'codex'), 0o700);
    // Keep PATH limited to these two executables. Do not fall back to any installed CLI.
    await symlink(process.execPath, join(dir, 'node'));
    const sock = createServer();
    sock.listen(0, '127.0.0.1');
    await once(sock, 'listening');
    const { port } = sock.address();
    await new Promise((resolve) => sock.close(resolve));
    child = spawn(process.execPath, ['server.js'], {
      cwd: dir,
      env: {
        HOME: dir,
        CODEX_HOME: dir,
        PORT: String(port),
        BIND_HOST: '127.0.0.1',
        PATH: dir,
        CODEX_REGISTRATION_CODE: 'fixture',
        BILU_SHUTDOWN_TIMEOUT_MS: shutdownTimeoutMs?.toString(),
      },
      stdio: ['ignore', 'pipe', 'inherit'],
    });
    const base = 'http://127.0.0.1:' + port;
    await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('Server startup timed out')), 12000);
      child.stdout.on('data', (data) => {
        if (String(data).includes('listening')) {
          clearTimeout(timeout);
          resolve();
        }
      });
      child.once('exit', (code) => {
        clearTimeout(timeout);
        reject(new Error('Server exited ' + code));
      });
    });
    async function register(username) {
      const res = await fetch(base + '/api/auth/register', {
        method: 'POST',
        body: JSON.stringify({ username, password: 'fixture-only', registrationCode: 'fixture' }),
      });
      if (!res.ok) throw new Error(await res.text());
      const cookie = res.headers.get('set-cookie').split(';')[0];
      const user = (await res.json()).user;
      const request = (path, body, method = body ? 'POST' : 'GET') =>
        fetch(base + path, { method, headers: { cookie, ...(body && { 'Content-Type': 'application/json' }) }, body: body && JSON.stringify(body) });
      return { cookie, user, request };
    }
    return { base, dir, register, close, child };
  } catch (error) {
    await close();
    throw error;
  }
}
