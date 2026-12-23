import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const port = Number(process.env.PORT || 4173);
const bindHost = process.env.BIND_HOST || '127.0.0.1';
const allowedOrigins = new Set([`http://127.0.0.1:${port}`, `http://localhost:${port}`]);
if (process.env.APP_ORIGIN) {
  const url = new URL(process.env.APP_ORIGIN);
  if (!['http:', 'https:'].includes(url.protocol)) throw new Error('APP_ORIGIN must use HTTP or HTTPS');
  allowedOrigins.add(url.origin);
}
const dataDirectory = path.join(root, '.data');

const previewTypes = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
};
const uploadIdPattern = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const uploadExtensionPattern = /^\.[a-z0-9]{1,10}$/;

export {
  root,
  port,
  bindHost,
  allowedOrigins,
  dataDirectory,
  previewTypes,
  uploadIdPattern,
  uploadExtensionPattern,
};
