import { fromBufferPromise } from 'yauzl';
import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { writeFile, open, readdir, realpath } from 'node:fs/promises';
import path from 'node:path';

export async function documentXml(data) {
  const zip = await fromBufferPromise(data);
  try {
    if (zip.entryCount > 10000) throw new Error('文档内文件过多');
    for await (const entry of zip.eachEntry()) {
      if (entry.fileName !== 'word/document.xml') continue;
      if (entry.isEncrypted() || entry.uncompressedSize > 8 * 1024 * 1024) throw new Error('正文过大或已加密');
      const chunks = [];
      const stream = await zip.openReadStreamPromise(entry);
      for await (const chunk of stream) chunks.push(chunk);
      const xml = Buffer.concat(chunks).toString('utf8');
      if (/<!DOCTYPE|<!ENTITY/i.test(xml)) throw new Error('不支持自定义 XML 实体');
      return xml;
    }
    throw new Error('缺少 Word 正文');
  } finally { zip.close(); }
}

// Work on a copy. A tool that edits in place should still produce a new attachment.
export async function stageDocument(run, file, data) {
  const name = randomUUID() + '.docx';
  const target = path.join(run.outputDirectory, name);
  await writeFile(target, data, { flag:'wx', mode:0o600 });
  run.originals ??= new Map();
  run.originals.set(name, { file, hash: createHash('sha256').update(data).digest('hex') });
  return target;
}

function fileDiff(name, body) {
  let additions = 0, deletions = 0, hunk = false;
  for (const line of body.split('\n')) {
    if (line.startsWith('@@')) hunk = true;
    if (hunk && line.startsWith('+')) additions++;
    if (hunk && line.startsWith('-')) deletions++;
  }
  return { name, additions, deletions, body };
}

export function turnChanges(run) {
  const files = [];
  const limit = 300000;
  const patch = run.patch;
  if (patch !== undefined) {
    for (const body of patch.slice(0, limit).split(/(?=^diff --git )/m)) {
      if (!body.trim() || files.length >= 100) continue;
      const name = body.match(/^\+\+\+ (?:b\/)?([^\n\t]+)/m)?.[1];
      const previous = body.match(/^--- (?:a\/)?([^\n\t]+)/m)?.[1];
      const fallback = body.match(/^diff --git .+ b\/(.+)$/m)?.[1];
      files.push(fileDiff(name && name !== '/dev/null' ? name : previous || fallback || '变更内容', body));
    }
    return { files, partial: patch.length > limit || files.length >= 100 };
  }
  // Older servers can supply individual applied patches without an aggregate.
  let remaining = limit;
  for (const { event } of run.steps.values()) {
    const item = event?.item;
    if (item?.type !== 'fileChange' || event.type !== 'item.completed' || item.status !== 'completed') continue;
    for (const change of item.changes || []) {
      if (files.length >= 100 || remaining <= 0) return { files, partial: true };
      const diff = change.diff || '';
      let body = diff.slice(0, remaining);
      if (change.kind?.type === 'add' || change.kind?.type === 'delete') {
        const marker = change.kind.type === 'add' ? '+' : '-';
        body = '@@ @@\n' + body.replace(/\n$/, '').split('\n').map(line => marker + line).join('\n');
      }
      files.push(fileDiff(change.path, body));
      remaining -= Math.max(body.length, diff.length);
    }
  }
  return { files, partial: remaining < 0 };
}

// Only stream completed, readable snapshots from this turn's private output directory.
export function watchDocuments(run, publish) {
  const versions = new Map();
  let busy = false;
  const timer = setInterval(async () => {
    if (busy || run.saved || !run.clients.size) return;
    busy = true;
    try {
      if (await realpath(run.outputDirectory) !== run.outputDirectory) return;
      const entries = await readdir(run.outputDirectory, { withFileTypes: true });
      for (const entry of entries.filter(e => e.isFile() && /\.docx$/i.test(e.name) && !e.name.startsWith('~$')).slice(0, 5)) {
        const handle = await open(path.join(run.outputDirectory, entry.name), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
        try {
          const stat = await handle.stat();
          const version = [stat.ino, stat.mtimeMs, stat.size].join(':');
          if (versions.get(entry.name) === version || !stat.isFile() || stat.nlink !== 1 || !stat.size || stat.size > 20*1024*1024) continue;
          const data = Buffer.alloc(stat.size);
          if ((await handle.read(data,0,data.length,0)).bytesRead !== data.length) continue;
          const original = run.originals?.get(entry.name);
          if (original && original.hash === createHash('sha256').update(data).digest('hex')) {
            versions.set(entry.name, version);
            continue;
          }
          const xml = await documentXml(data);
          if (run.saved) return;
          versions.set(entry.name, version);
          if (xml.length > 2000000) continue;
          const source = original?.file || (run.originals?.size === 1 ? [...run.originals.values()][0].file : null);
          run.liveDoc = { type:'word-snapshot', name:original?.file.name || entry.name, source, xml };
          publish(run.liveDoc);
        } catch { /* A save may be in progress. Retry the next complete snapshot. */ }
        finally { await handle.close(); }
      }
    } catch { /* A tool can replace a file while the directory is being inspected. */ }
    finally { busy = false; }
  }, 1100);
  timer.unref();
  return timer;
}
