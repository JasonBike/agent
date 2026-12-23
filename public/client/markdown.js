import { session } from './state.js';
import { makeIcon, $, attachmentDialog, copyText } from './dom.js';
import { preview } from '../preview.js';

let renderingArchive = false;

let markdownRenderer = null;
if (window.markdownit && window.texmath && window.katex) {
  markdownRenderer = window
    .markdownit({
      html: false,
      linkify: true,
      breaks: false,
    })
    .use(window.texmath, {
      engine: window.katex,
      delimiters: ['dollars', 'brackets', 'beg_end'],
      katexOptions: { throwOnError: false, strict: 'ignore' },
    });
}

function renderMarkdown(target, text) {
  clearTimeout(target.highlightTimer);
  target.highlightController?.abort();
  try {
    if (!markdownRenderer) throw new Error('Markdown unavailable');
    target.innerHTML = markdownRenderer.render(text);
    target.classList.remove('answer-plain');
  } catch {
    target.classList.add('answer-plain');
    target.textContent = text;
    return;
  }
  decorateFileCitations(target);
  decorateCodeBlocks(target);
  target.highlightTimer = setTimeout(() => highlightCodeBlocks(target), 180);
}

function appendErrorDetails(target, detail) {
  const disclosure = document.createElement('details');
  disclosure.className = 'error-details';
  const summary = document.createElement('summary');
  summary.textContent = '查看详情';
  const output = document.createElement('pre');
  output.textContent = detail;
  disclosure.append(summary, output);
  target.append(disclosure);
}

function decorateFileCitations(target) {
  const walker = document.createTreeWalker(target, NodeFilter.SHOW_TEXT);
  const textNodes = [];
  while (walker.nextNode()) {
    const node = walker.currentNode;
    if (!node.parentElement?.closest('pre, code')) textNodes.push(node);
  }
  for (const node of textNodes) {
    const source = node.textContent || '';
    const citations = [...source.matchAll(/:codex-file-citation\{path="([^"]+)"(?:\s+purpose="([^"]*)")?\}/g)];
    if (!citations.length) continue;
    const fragment = document.createDocumentFragment();
    let offset = 0;
    for (const citation of citations) {
      fragment.append(document.createTextNode(source.slice(offset, citation.index)));
      fragment.append(makeFileCitation(citation[1], citation[2] || ''));
      offset = citation.index + citation[0].length;
    }
    fragment.append(document.createTextNode(source.slice(offset)));
    node.replaceWith(fragment);
  }
}

function makeFileCitation(filePath, purpose) {
  const storedName = filePath.split(/[\\/]/).pop() || '';
  const fileId = storedName.replace(/\.[^.]+$/, '');
  const uploadedFile = session.activeConversation?.messages
    ?.flatMap((message) => message.attachments || [])
    .find((attachment) => attachment.id === fileId);
  const fallbackName = /^[0-9a-f-]{36}$/i.test(fileId)
    ? `附件${storedName.slice(fileId.length)}`
    : storedName || '附件';
  const fileName = uploadedFile?.name || fallbackName;
  const label = purpose === 'source' ? '参考文件' : purpose === 'generated' ? '生成文件' : '文件引用';
  const chip = uploadedFile ? attachmentControl(uploadedFile) : document.createElement('span');
  chip.className = 'file-citation';
  const icon = makeIcon('file-text');
  const copy = document.createElement('span');
  copy.className = 'file-citation-copy';
  const kind = document.createElement('small');
  kind.textContent = label;
  const name = document.createElement('strong');
  name.textContent = fileName;
  copy.append(kind, name);
  chip.append(icon, copy);
  return chip;
}

function attachmentControl(attachment) {
  const extension = attachment.extension?.toLowerCase() || '';
  if (
    !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(attachment.id || '') ||
    !/^\.[a-z0-9]{1,10}$/.test(extension)
  ) {
    return document.createElement('span');
  }
  const url = `/api/uploads/${attachment.id}${extension}`;
  if (!$('#archive-preview').open && !renderingArchive) {
    const button = document.createElement('button');
    button.type = 'button';
    button.title = '预览或下载';
    button.onclick = () => preview(attachment.name, url);
    return button;
  }
  if (!/^\.(png|jpe?g|gif|webp)$/.test(extension)) {
    const link = document.createElement('a');
    link.href = url;
    link.download = attachment.name;
    link.title = '下载附件';
    return link;
  }
  const button = document.createElement('button');
  button.type = 'button';
  button.title = '预览图片';
  button.addEventListener('click', () => {
    const image = $('#attachment-image');
    image.alt = attachment.name;
    image.hidden = false;
    $('#attachment-preview-error').hidden = true;
    $('#attachment-title').textContent = attachment.name;
    const download = $('#attachment-download');
    download.href = url;
    download.download = attachment.name;
    image.src = `${url}?preview=1`;
    attachmentDialog.showModal();
  });
  return button;
}

function decorateCodeBlocks(target) {
  for (const pre of target.querySelectorAll('pre')) {
    if (pre.parentElement?.classList.contains('code-card')) continue;
    const code = pre.querySelector('code');
    if (!code) continue;
    const languageClass = [...code.classList].find((name) => name.startsWith('language-')) || '';
    const language = languageClass
      .slice('language-'.length)
      .replace(/[^\w+#.-]/g, '')
      .toLowerCase();
    const card = document.createElement('section');
    card.className = 'code-card';
    const head = document.createElement('div');
    head.className = 'code-card-head';
    const label = document.createElement('span');
    label.className = 'code-language';
    label.textContent = language || 'CODE';
    const copy = document.createElement('button');
    copy.className = 'code-copy';
    copy.type = 'button';
    copy.textContent = '复制代码';
    copy.addEventListener('click', async () => {
      try {
        await copyText(code.textContent || '');
        copy.textContent = '已复制';
        setTimeout(() => {
          copy.textContent = '复制代码';
        }, 1300);
      } catch {
        copy.textContent = '复制失败';
      }
    });
    const show = document.createElement('button');
    show.type = 'button';
    show.className = 'code-preview';
    show.textContent = '预览';
    show.onclick = () => preview('比鲁.' + (language || 'txt'), null, code.textContent);
    head.append(label);
    if (!renderingArchive) head.append(show);
    head.append(copy);
    pre.replaceWith(card);
    card.append(head, pre);
  }
}

async function highlightCodeBlocks(target) {
  const blocks = [...target.querySelectorAll('.code-card code')];
  if (!target.isConnected || !blocks.length) return;
  const controller = new AbortController();
  target.highlightController = controller;
  await Promise.all(
    blocks.map(async (code) => {
      const source = code.textContent || '';
      if (!source.trim() || source.length > 100000) return;
      const languageClass = [...code.classList].find((name) => name.startsWith('language-')) || '';
      const language = languageClass
        .slice('language-'.length)
        .replace(/[^\w+#.-]/g, '')
        .toLowerCase();
      try {
        const response = await fetch('/api/highlight', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ code: source, language }),
          signal: controller.signal,
        });
        const result = await response.json();
        if (response.ok && code.isConnected && code.textContent === source && typeof result.html === 'string') {
          code.innerHTML = result.html;
          code.classList.add('hljs');
        }
      } catch (error) {
        if (error.name !== 'AbortError') console.warn('Code highlighting unavailable:', error);
      }
    })
  );
}

$('#close-attachment').addEventListener('click', () => attachmentDialog.close());
$('#attachment-image').addEventListener('error', (event) => {
  event.target.hidden = true;
  $('#attachment-preview-error').hidden = false;
});
attachmentDialog.addEventListener('close', () => $('#attachment-image').removeAttribute('src'));

function withArchivedTranscript(render) {
  renderingArchive = true;
  try {
    return render();
  } finally {
    renderingArchive = false;
  }
}
export { withArchivedTranscript, renderMarkdown, attachmentControl, appendErrorDetails };

// Freeze completed top-level blocks while streaming. A blank line alone isn't
// sufficient: lists, blockquotes and fenced code can all contain blank lines.
// The final full render resolves references defined later in the answer.
export function createStreamingMarkdown(target) {
  let tail;
  let boundary = 0;
  let previous = '';
  function block() {
    const node = document.createElement('div');
    node.className = 'stream-piece';
    target.append(node);
    return node;
  }
  return {
    paint(text) {
      if (!tail || !text.startsWith(previous)) {
        target.replaceChildren();
        boundary = 0;
        previous = '';
        tail = block();
      }
      const suffix = text.slice(boundary);
      const appended = text.slice(Math.max(boundary, previous.length - 2));
      if (markdownRenderer && /\n\n\S/.test(appended) && !suffix.includes('\r')) {
        try {
          const tokens = markdownRenderer.parse(suffix, {});
          const start = tokens.findLast((t) => t.level === 0 && t.map)?.map[0];
          if (start > 0) {
            const split = suffix.split('\n', start).join('\n').length + 1;
            renderMarkdown(tail, suffix.slice(0, split));
            boundary += split;
            tail = block();
          }
        } catch {
          /* renderMarkdown has a plain-text fallback */
        }
      }
      renderMarkdown(tail, text.slice(boundary));
      previous = text;
    },
    finish() {
      if (!tail) return;
      for (const part of target.children) {
        clearTimeout(part.highlightTimer);
        part.highlightController?.abort();
      }
      renderMarkdown(target, previous);
      tail = null;
    },
  };
}
