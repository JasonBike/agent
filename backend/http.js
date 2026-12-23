import hljs from 'highlight.js';

async function readJson(request, maxBytes = 30000) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > maxBytes) throw new Error('请求过长');
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks, size).toString('utf8'));
}

async function handleHighlight(request, response) {
  const payload = await readJson(request, 150000);
  if (typeof payload.code !== 'string' || payload.code.length > 100000) throw new Error('代码块太长，无法高亮');
  const languageAliases = {
    js: 'javascript',
    jsx: 'javascript',
    ts: 'typescript',
    tsx: 'typescript',
    py: 'python',
    sh: 'bash',
    shell: 'bash',
    yml: 'yaml',
  };
  const requestedLanguage = typeof payload.language === 'string' ? payload.language.toLowerCase() : '';
  const language = languageAliases[requestedLanguage] || requestedLanguage;
  const highlighted = hljs.getLanguage(language)
    ? hljs.highlight(payload.code, { language }).value
    : hljs.highlightAuto(payload.code).value;
  response.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  response.end(JSON.stringify({ html: highlighted }));
}

export { readJson, handleHighlight };
