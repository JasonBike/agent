import path from 'node:path';
import { root } from './config.js';
import { readFile } from 'node:fs/promises';

const staticFiles = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/workspace': ['index.html', 'text/html; charset=utf-8'],
  '/review.js': ['review.js', 'text/javascript; charset=utf-8'],
  '/library.js': ['library.js', 'text/javascript; charset=utf-8'],
  '/tools.js': ['tools.js', 'text/javascript; charset=utf-8'],
  '/preview.js': ['preview.js', 'text/javascript; charset=utf-8'],
  '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
  '/confirmation.js': ['confirmation.js', 'text/javascript; charset=utf-8'],
  '/questions.js': ['questions.js', 'text/javascript; charset=utf-8'],
  '/activity.js': ['activity.js', 'text/javascript; charset=utf-8'],
  '/question-index.js': ['question-index.js', 'text/javascript; charset=utf-8'],
  '/style.css': ['style.css', 'text/css; charset=utf-8'],
  '/coast-day.webp': ['coast-day.webp', 'image/webp'],
  '/coast-dusk.webp': ['coast-dusk.webp', 'image/webp'],
  '/coast-night.webp': ['coast-night.webp', 'image/webp'],
  '/bilu.png': ['bilu.png', 'image/png'],
  '/bilu-garden.webp': ['bilu-garden.webp', 'image/webp'],
  '/bilu-lake.webp': ['bilu-lake.webp', 'image/webp'],
  '/bilu.js': ['bilu.js', 'text/javascript; charset=utf-8'],
  '/bilu.svg': ['bilu.svg', 'image/svg+xml'],
  '/bilu-sleep.webp': ['bilu-sleep.webp', 'image/webp'],
  '/bilu-sleep-still.webp': ['bilu-sleep-still.webp', 'image/webp'],
  '/bilu-knead.webp': ['bilu-knead.webp', 'image/webp'],
  '/bilu-knead-still.webp': ['bilu-knead-still.webp', 'image/webp'],
};
const vendorFiles = {
  '/vendor/diff.min.js': ['diff/dist/diff.min.js', 'text/javascript; charset=utf-8'],
  '/vendor/lucide.css': ['lucide-static/font/lucide.css', 'text/css; charset=utf-8'],
  '/vendor/lucide.woff2': ['lucide-static/font/lucide.woff2', 'font/woff2'],
  '/vendor/katex.min.js': ['katex/dist/katex.min.js', 'text/javascript; charset=utf-8'],
  '/vendor/katex.min.css': ['katex/dist/katex.min.css', 'text/css; charset=utf-8'],
  '/vendor/texmath.js': ['markdown-it-texmath/texmath.js', 'text/javascript; charset=utf-8'],
  '/vendor/texmath.css': ['markdown-it-texmath/css/texmath.css', 'text/css; charset=utf-8'],
  '/vendor/markdown-it.umd.min.js': [
    'markdown-it/dist/browser/markdown-it.umd.min.js',
    'text/javascript; charset=utf-8',
  ],
  '/vendor/github-dark.min.css': ['highlight.js/styles/github-dark.min.css', 'text/css; charset=utf-8'],
};

async function serveAsset(url, response) {
  const local = /^\/(?:client\/[a-z-]+\.js|styles\/[a-z-]+\.css)$/.test(url.pathname);
  const asset = local
    ? [
        url.pathname.slice(1),
        url.pathname.endsWith('.js') ? 'text/javascript; charset=utf-8' : 'text/css; charset=utf-8',
      ]
    : staticFiles[url.pathname];
  const vendor = vendorFiles[url.pathname];
  const font = url.pathname.match(/^\/vendor\/fonts\/(KaTeX_[A-Za-z0-9_-]+\.(?:woff2?|ttf))$/);
  if (!asset && !vendor && !font) return false;
  const [name, type] = asset ||
    vendor || ['katex/dist/fonts/' + font[1], 'font/' + path.extname(font[1]).slice(1)];
  const file = path.join(root, asset ? 'public' : 'node_modules', name);
  try {
    const body = await readFile(file);
    response.writeHead(200, {
      'Content-Type': type,
      'Cache-Control': asset ? 'no-store' : font ? 'public, max-age=604800' : 'public, max-age=86400',
    });
    response.end(body);
  } catch {
    response.writeHead(404).end();
  }
  return true;
}
export { serveAsset };
