// Produce plain text for a notification, without running a Markdown or HTML renderer.
function firstSentence(line) {
  // Keep URL queries intact. Mask only for boundary detection so offsets still match.
  const masked = line.replace(/(?:https?:\/\/|www\.)[^\s。！？，“”「」『』（）]+/gi,
    url => url.replace(/[?!](?=\S)/g, '_'));
  const end = /(?:[。！？!?]+|\.+(?=[\s”’"'」』）)\]]|$))[。！？!?….]*[”’"'」』）)\]]*/.exec(masked);
  const sentence = end ? line.slice(0, end.index + end[0].length) : line;
  const chars = Array.from(sentence);
  return chars.length > 72 ? chars.slice(0, 71).join('').trimEnd() + '…' : sentence;
}

export function replyPreview(text) {
  if (typeof text !== 'string') return '';
  // Match the bounded prefix used by the stored-task preview endpoint.
  const source = Array.from(text.slice(0, 8192)).slice(0, 4096).join('')
    .replace(/<!--[\s\S]*?(?:-->|$)/g, '')
    .replace(/<(script|style|pre|code)\b[^>]*>[\s\S]*?(?:<\/\1\s*>|$)/gi, '')
    .replace(/<(https?:\/\/[^>\s]+)>/gi, '$1')
    .replace(/<\/?[a-z!](?:[^"'<>]|"[^"]*"|'[^']*')*>/gi, '');
  let fence = '', heading = '';
  for (const raw of source.split(/\r\n?|\n/)) {
    const line = raw.replace(/^(?: {0,3}> ?)+/, '');
    if (fence) {
      if (line.trim().startsWith(fence) && /^`+$|^~+$/.test(line.trim())) fence = '';
      continue;
    }
    const start = /^\s*(?:(?:[-+*]|\d+[.)])\s+)?(`{3,}|~{3,})/.exec(line);
    if (start) {
      fence = start[1];
      continue;
    }
    if (/^(?: {4}|\t)|^\s*\[[^\]]+\]:/.test(line)) continue;
    const clean = line.trim()
      .replace(/^#{1,6}\s+|\s+#+$/g, '')
      .replace(/^(?:[-+*]|\d+[.)])\s+(?:\[[ xX]\]\s+)?/, '')
      .replace(/`+[^`]*(?:`+|$)/g, '')
      .replace(/!\[[^\]]*\](?:\((?:[^()]|\([^()]*\))*\)|\[[^\]]*\])?/g, '')
      .replace(/\[([^\[\]]*)\](?:\((?:[^()]|\([^()]*\))*\)|\[[^\]]*\])/g, '$1')
      .replace(/\*\*|__|~~/g, '')
      .replace(/\s+/g, ' ').trim();
    if (!clean || /^[\s\p{P}=]+$/u.test(clean)) continue;
    if (/^\s*#{1,6}\s/.test(line)) heading ||= clean;
    else return firstSentence(clean);
  }
  return firstSentence(heading);
}
