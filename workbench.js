import { constants } from 'node:fs';
import { mkdir, open, readdir, realpath, rmdir, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import path from 'node:path';

export function dayStart() {
  const date = new Date();
  return Math.floor(date.setHours(0, 0, 0, 0) / 60000);
}

export function checkLimits(limits, running) {
  if (limits.concurrency && running >= limits.concurrency) return '已达到账号并发上限，请等其他任务结束再试。';
  if (limits.daily && limits.spent >= limits.daily) return '已达到账号今日 Token 预算，请联系管理员或明天再试。';
}

export function branchFrom(source, position, summary) {
  const end = source?.messages[position];
  if (!end || !Number.isSafeInteger(position) || end.status === 'running' || source.archived ||
      (summary && (end.action !== 'summary' || end.status !== 'completed' || !end.text))) {
    throw new Error('请从已保存的消息创建分支');
  }
  const messages = source.messages.slice(summary ? position : 0, position + 1)
    .map(({ role, text, attachments }) => ({ role, text, attachments, inherited: true, status: 'completed' }));
  if (JSON.stringify(messages).length > 500000) throw new Error('内容过长，请先总结再开启新对话');
  const now = Date.now();
  return { ownerId: source.ownerId, id: randomUUID(), threadId: null, revision: 1,
    title: (summary ? '接续 · ' : '分支 · ') + source.title.slice(0, 110), messages, createdAt: now, updatedAt: now };
}

// Only collect direct, regular files in a server-assigned turn directory.
// Never resolve a path from Markdown, tool output, or a browser parameter.
export async function collectFiles(directory, destination) {
  const files = [];
  if (await realpath(directory) !== directory) return files;
  const entries = await readdir(directory, { withFileTypes: true });
  if (!entries.length) {
    await rmdir(directory).catch(() => {});
    return files;
  }
  await mkdir(destination, { recursive: true, mode: 0o700 });
  for (const entry of entries) {
    if (files.length >= 5) break;
    const extension = path.extname(entry.name).toLowerCase();
    if (!entry.isFile() || !/^\.[a-z0-9]{1,10}$/.test(extension)) continue;
    const handle = await open(path.join(directory, entry.name), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK).catch(() => null);
    if (!handle) continue;
    try {
      const { size, nlink } = await handle.stat();
      if (nlink !== 1 || !size || size > 20 * 1024 * 1024) continue;
      const data = Buffer.alloc(size);
      const { bytesRead } = await handle.read(data, 0, size, 0);
      if (bytesRead !== size) continue;
      const id = randomUUID();
      await writeFile(path.join(destination, id + extension), data, { flag: 'wx', mode: 0o600 });
      files.push({ id, name: entry.name, extension, size });
    } finally { await handle.close(); }
  }
  return files;
}
