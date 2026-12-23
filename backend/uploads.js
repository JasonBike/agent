import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { dataDirectory, previewTypes, uploadIdPattern, uploadExtensionPattern } from './config.js';
import { mkdir, writeFile, open } from 'node:fs/promises';
import { documentXml } from '../documents.js';
import { pipeline } from 'node:stream/promises';

function createUploads({ historyStore, historyWriter }) {
  async function handleUpload(request, response, user) {
    const nameHeader = request.headers['x-file-name'];
    let originalName = 'attachment';
    try {
      if (typeof nameHeader === 'string') originalName = decodeURIComponent(nameHeader);
    } catch {}
    originalName =
      path
        .basename(originalName)
        .replace(/[\u0000-\u001f\u007f]/g, '')
        .slice(0, 180) || 'attachment';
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
    const file = {
      id,
      name: originalName,
      extension,
      mime: String(request.headers['x-file-type'] || '').slice(0, 100),
      size,
    };
    await historyWriter.enqueue(() => historyStore.registerUpload(user.id, file));
    response.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    response.end(JSON.stringify(file));
  }

  async function serveUpload(response, user, file, preview, word) {
    const extension = path.extname(file);
    const id = path.basename(file, extension);
    const inlineType = preview ? previewTypes[extension] : undefined;
    if (
      file !== `${id}${extension}` ||
      !uploadIdPattern.test(id) ||
      !uploadExtensionPattern.test(extension) ||
      (preview && !inlineType)
    ) {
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
      if (word) {
        if (extension !== '.docx' || stat.size > 20 * 1024 * 1024) return response.writeHead(400).end();
        try {
          const xml = await documentXml(await handle.readFile());
          return response
            .writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'private, no-store' })
            .end(JSON.stringify({ xml }));
        } catch {
          return response.writeHead(422).end();
        }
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

  return { handleUpload, serveUpload };
}
export { createUploads };
