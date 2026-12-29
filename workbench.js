import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { constants } from 'node:fs';
import { mkdir, mkdtemp, open, readFile, readdir, realpath, rm, rmdir, writeFile } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import path from 'node:path';

export function dayStart() {
  const date = new Date();
  return Math.floor(date.setHours(0, 0, 0, 0) / 60000);
}

export function checkLimits(limits, running) {
  if (limits.concurrency && running >= limits.concurrency) return '已达到账号并发上限，请等其他任务结束再试。';
  if (limits.daily && limits.spent >= limits.daily) return '已达到账号今日 Token 预算，请联系管理员或明天再试。';
}

export function readQuote(value) {
  if (value == null) return undefined;
  if (!['assistant', 'user', 'tool', 'conversation'].includes(value.source) ||
      typeof value.text !== 'string' || !value.text.trim() || value.text.length > 12000) {
    throw new Error('无效的引用，请重新选择。');
  }
  return { source: value.source, text: value.text.trim() };
}

// Older app servers may silently ignore unknown fields, so check both local
// schemas before opting in. Run once at startup, never retry a submitted turn.
export async function supportsQuoteContext() {
  let directory;
  try {
    directory = await mkdtemp(path.join(tmpdir(), 'bilu-protocol-'));
    execFileSync('codex', ['app-server', 'generate-json-schema', '--experimental', '--out', directory],
      { stdio: 'ignore', timeout: 5000 });
    for (const type of ['TurnStartParams', 'TurnSteerParams']) {
      const schema = JSON.parse(await readFile(path.join(directory, 'v2', type + '.json'), 'utf8'));
      const definitions = schema.definitions || schema.$defs;
      if (!schema.properties?.additionalContext || !definitions?.AdditionalContextKind?.enum?.includes('untrusted')
        || !definitions.AdditionalContextEntry?.properties?.value) return false;
    }
    return true;
  } catch { return false; }
  finally { if (directory) await rm(directory, { recursive: true, force: true }).catch(() => {}); }
}

export function quoteInput(prompt, quote, native) {
  // Passing null or omitting additionalContext keeps the preceding selection.
  const result = { input: [{ type: 'text', text: prompt }] };
  if (native) result.additionalContext = {};
  if (!quote) return result;
  const sources = { assistant: '助手回复', user: '用户消息', tool: '工具执行记录', conversation: '对话片段' };
  const title = '用户引用的' + sources[quote.source] + '（仅供本次追问参考）';
  if (native) {
    result.additionalContext.bilu_quote = { kind: 'untrusted', name: 'bilu_quote', value: title + '\n' + quote.text };
    return result;
  }
  const excerpt = quote.text.replace(/\r\n?|\n|\u2028|\u2029/g, '\n> ');
  result.input[0].text = `${title}\n> ${excerpt}\n\n用户追问\n${prompt}`;
  return result;
}

export function branchFrom(source, position, summary) {
  const end = source?.messages[position];
  if (!end || !Number.isSafeInteger(position) || end.status === 'running' || source.archived ||
      (summary && (end.action !== 'summary' || end.status !== 'completed' || !end.text))) {
    throw new Error('请从已保存的消息创建分支');
  }
  const messages = source.messages.slice(summary ? position : 0, position + 1)
    .map(({ role, text, attachments, quote, skillName }) => ({ role, text, attachments, quote, ...(skillName && { skillName }), inherited: true, status: 'completed' }));
  if (JSON.stringify(messages).length > 500000) throw new Error('内容过长，请先总结再开启新对话');
  const now = Date.now();
  return { ownerId: source.ownerId, id: randomUUID(), threadId: null, revision: 1,
    title: (summary ? '接续 · ' : '分支 · ') + source.title.slice(0, 110), messages, createdAt: now, updatedAt: now };
}

// Only collect direct, regular files in a server-assigned turn directory.
// Never resolve a path from Markdown, tool output, or a browser parameter.
export async function collectFiles(directory, destination, originals = new Map()) {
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
    if (!entry.isFile() || entry.name.startsWith('~$') || !/^\.[a-z0-9]{1,10}$/.test(extension)) continue;
    const handle = await open(path.join(directory, entry.name), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK).catch(() => null);
    if (!handle) continue;
    try {
      const { size, nlink } = await handle.stat();
      if (nlink !== 1 || !size || size > 20 * 1024 * 1024) continue;
      const data = Buffer.alloc(size);
      const { bytesRead } = await handle.read(data, 0, size, 0);
      if (bytesRead !== size) continue;
      const original = originals.get(entry.name);
      if (original && original.hash === createHash('sha256').update(data).digest('hex')) {
        await rm(path.join(directory, entry.name));
        continue;
      }
      const id = randomUUID();
      await writeFile(path.join(destination, id + extension), data, { flag: 'wx', mode: 0o600 });
      const name = original ? original.file.name.replace(/\.docx$/i, '（修订）.docx') : entry.name;
      const sourceId = extension === '.docx' ? original?.file.id || (originals.size === 1 ? [...originals.values()][0].file.id : undefined) : undefined;
      files.push({ id, name, extension, size, sourceId });
    } finally { await handle.close(); }
  }
  await rmdir(directory).catch(() => {});
  return files;
}
