const panel = document.querySelector('#preview');
const content = panel.querySelector('#preview-body');
const mode = panel.querySelector('#preview-mode');
const download = panel.querySelector('a');
const edit = panel.querySelector('#preview-edit');
const note = panel.querySelector('#preview-editor-note');
// Unsaved text copies live only in this page and are dropped on logout.
const copies = new Map();
export function clearPreviewCopies() {
  closePreview();
  copies.clear();
}
function setDownload(url, name) {
  if (download.href.startsWith('blob:')) URL.revokeObjectURL(download.href);
  download.href = url;
  download.download = name;
}
let current;

export function closePreview() {
  current?.abort();
  current = null;
  if (download.href.startsWith('blob:')) URL.revokeObjectURL(download.href);
  download.removeAttribute('href');
  download.hidden = false;
  panel.querySelector('#review-tools').replaceChildren();
  content.onwheel = content.ontouchstart = null;
  content.replaceChildren();
  panel.hidden = true;
  panel.classList.remove('expanded');
  mode.onclick = edit.onclick = null;
  edit.hidden = note.hidden = true;
}
panel.querySelector('#close-preview').onclick = closePreview;
panel.querySelector('#expand-preview').onclick = () => panel.classList.toggle('expanded');
document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && !event.defaultPrevented &&
      !document.querySelector('dialog[open], :popover-open, #model-popover:not([hidden]), #conversation-menu:not([hidden])')) closePreview();
});

function table(text, separator) {
  const grid = document.createElement('table');
  let row = grid.insertRow(), field = '', quoted = false, count = 0;
  for (let i = 0; i <= text.length; i++) {
    const char = text[i];
    if (char === '"') {
      if (quoted && text[i + 1] === '"') { field += '"'; i++; }
      else quoted = !quoted;
    } else if (char === undefined || (!quoted && (char === separator || char === '\n'))) {
      row.insertCell().textContent = field.replace(/\r$/, '');
      field = '';
      if (++count >= 10000 || grid.rows.length >= 501) {
        content.append('仅预览前 500 行或 10,000 个单元格');
        break;
      }
      if (char === '\n') row = grid.insertRow();
    } else field += char;
  }
  content.append(grid);
}

function documentFrame(html) {
  // Parse in an inert template. No scripts, external requests, forms or navigation.
  const template = document.createElement('template');
  template.innerHTML = html;
  for (const el of template.content.querySelectorAll('script,meta,base,iframe,object,embed,link,form,svg,math,template')) el.remove();
  for (const link of template.content.querySelectorAll('[href]')) link.removeAttribute('href');
  const frame = document.createElement('iframe');
  frame.title = '静态文档预览';
  frame.setAttribute('sandbox', '');
  frame.srcdoc = `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy"
    content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; form-action 'none'; base-uri 'none'">
    <style>body{font:16px/1.85 system-ui;padding:clamp(8px,4vw,42px);color:#182f43;overflow-wrap:anywhere}h1,h2{font-family:"Songti SC",serif;line-height:1.4}pre{white-space:pre-wrap}img{max-width:100%}</style>${template.innerHTML}`;
  content.append(frame);
}

export function reviewPanel(title, url, name) {
  closePreview();
  const request = current = new AbortController();
  panel.hidden = false;
  mode.hidden = true;
  panel.querySelector('strong').textContent = title;
  download.hidden = !url;
  if (url) { download.href = url; download.download = name; }
  return { content, tools: panel.querySelector('#review-tools'), signal: request.signal };
}

export async function preview(name, url, source) {
  closePreview();
  const request = current = new AbortController();
  const ext = name.split('.').pop().toLowerCase();
  panel.hidden = false;
  panel.querySelector('strong').textContent = name;
  download.href = url || URL.createObjectURL(new Blob([source], { type: 'application/octet-stream' }));
  download.download = name;
  mode.hidden = true;
  if (ext === 'docx' && url) {
    content.textContent = '正在读取 Word 正文…';
    try {
      const { wordParagraphs, renderDocument } = await import('./review.js');
      const paragraphs = await wordParagraphs(url, request.signal);
      if (!request.signal.aborted) renderDocument(content, paragraphs);
    } catch (error) {
      if (!request.signal.aborted) content.textContent = error.message;
    }
    return;
  }
  if (/^(png|jpe?g|gif|webp)$/.test(ext) && url) {
    const image = new Image();
    image.alt = name;
    image.src = url + '?preview=1';
    content.append(image);
    return;
  }
  content.textContent = '正在读取…';
  try {
    if (url) {
      const response = await fetch(url, { signal: request.signal });
      if (!response.ok) throw new Error('文件暂不可用');
      if (Number(response.headers.get('content-length')) > 2_000_000 || /^(pdf|zip|docx?|xlsx?|pptx?|rtf|odt|ods|odp)$/.test(ext)) {
        request.abort();
        throw new Error('该文件暂不支持预览，可点击上方下载。');
      }
      source = await response.text();
      if (source.includes('\0')) throw new Error('请下载后查看二进制文件。');
    }
    if (request !== current) return;
    let raw = false;
    let editing = false;
    const editable = Boolean(url) && /^(md|markdown|txt)$/.test(ext);
    const original = source;
    function updateDownload() {
      if (source === original) {
        copies.delete(url);
        setDownload(url, name);
      } else {
        copies.set(url, source);
        const copy = new Blob([source], { type: 'text/plain;charset=utf-8' });
        setDownload(URL.createObjectURL(copy), name.replace(/\.[^.]+$/, '-副本.' + ext));
      }
      note.hidden = !editing && source === original;
    }
    if (editable) {
      source = copies.get(url) ?? original;
      updateDownload();
      edit.hidden = false;
      edit.onclick = () => {
        editing = !editing;
        paint();
      };
    }
    mode.hidden = !/^(html?|md|markdown|csv|tsv|diff|patch)$/.test(ext);
    function paint() {
      content.replaceChildren();
      mode.textContent = raw ? '预览' : '源码';
      if (editable) {
        edit.title = edit.ariaLabel = editing ? '完成编辑' : '编辑副本';
        edit.firstElementChild.className = editing ? 'icon-check' : 'icon-pencil';
        mode.hidden = editing || ext === 'txt';
        note.hidden = !editing && source === original;
        if (editing) {
          const area = document.createElement('textarea');
          area.ariaLabel = '编辑文本副本';
          area.value = source;
          area.oninput = () => {
            source = area.value;
            updateDownload();
          };
          content.append(area);
          area.focus();
          return;
        }
      }
      if (!raw && /^(html?|md|markdown)$/.test(ext)) {
        documentFrame(ext.startsWith('h') ? source : window.markdownit({ html:false }).render(source));
      } else if (!raw && /^(csv|tsv)$/.test(ext)) table(source, ext === 'csv' ? ',' : '\t');
      else {
        const pre = document.createElement('pre');
        if (!raw && /^(diff|patch)$/.test(ext) && source.length < 300000) {
          for (const line of source.split('\n')) {
            const span = document.createElement('span');
            span.textContent = line + '\n';
            span.className = line.startsWith('+') ? 'added' : line.startsWith('-') ? 'removed' : '';
            pre.append(span);
          }
        } else pre.textContent = source;
        content.append(pre);
      }
    }
    mode.onclick = () => { raw = !raw; paint(); };
    paint();
  } catch (error) {
    if (current === request) content.textContent = error.message;
  }
}
