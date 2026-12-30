import { createConnection, createServer } from 'node:net';
import { randomUUID } from 'node:crypto';
import { mkdir, lstat, unlink } from 'node:fs/promises';
import { once } from 'node:events';
import { setTimeout as sleep } from 'node:timers/promises';
import path from 'node:path';
import { dataDirectory } from './config.js';

// A private local control socket avoids sending a signal to a stale PID. Use a
// short relative name when started from a deeply nested checkout on macOS.
const directory = path.join(dataDirectory, 'run');
const absolute = path.join(directory, 'server.sock');
const relative = path.relative(process.cwd(), absolute);
const socketPath = relative.length < absolute.length ? relative : absolute;

async function command(action) {
  const socket = createConnection(socketPath);
  socket.setTimeout(3000, () => socket.destroy(new Error('本地服务未响应。')));
  try {
    await once(socket, 'connect');
    socket.write(action);
    let data = '';
    for await (const chunk of socket) data += chunk;
    return JSON.parse(data);
  } finally {
    socket.destroy();
  }
}

export async function openRestartControl() {
  if (typeof process.execve !== 'function' || process.platform === 'win32') return null;
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const info = await lstat(directory);
  if (!info.isDirectory() || info.uid !== process.getuid() || (info.mode & 0o077))
    throw new Error('请确保 .data/run 是仅服务账号可访问的目录（0700）。');
  const boot = randomUUID();
  let restart;
  const server = createServer(socket => {
    socket.on('error', () => socket.destroy());
    socket.setTimeout(2000, () => socket.destroy());
    socket.once('data', data => {
      const accepted = data.toString() === 'restart' && Boolean(restart?.());
      socket.end(JSON.stringify({ boot, ready: Boolean(restart), accepted }));
    });
  });
  async function listen() {
    server.listen(socketPath);
    await once(server, 'listening');
  }
  try {
    await listen();
  } catch (error) {
    if (error.code !== 'EADDRINUSE' || !(await lstat(absolute)).isSocket()) throw error;
    const live = await command('status').catch(cause => {
      if (cause.code !== 'ECONNREFUSED') throw cause;
      return null;
    });
    if (live) throw new Error('该数据目录已有服务运行，请用 npm run restart 重启。');
    await unlink(absolute);
    await listen();
  }
  return {
    ready(handler) { restart = handler; },
    close() { return new Promise(resolve => server.close(resolve)); },
  };
}

export async function requestRestart() {
  const current = await command('restart').catch(() => {
    throw new Error('无法连接本地重启接口。请确认此目录的服务已用新版 npm start 启动。');
  });
  if (!current.accepted) throw new Error('服务正在启动或停止，未接受重启请求。');
  console.log('已请求重启。正在等待进行中的任务结束…');
  let unavailable = 0;
  for (;;) {
    await sleep(500);
    const next = await command('status').catch(() => null);
    if (next?.ready && next.boot !== current.boot) {
      console.log('AgentWeb 已重新启动。');
      return;
    }
    if (next?.boot === current.boot) unavailable = 0;
    else if (++unavailable >= 120) throw new Error('一分钟内未确认新版服务就绪，请查看服务日志。');
  }
}
