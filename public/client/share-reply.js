import { $, copyText } from './dom.js';

async function shareReply(id, position) {
  const dialog = $('#reply-share');
  const preview = $('#reply-share-preview');
  const link = $('#reply-share-url');
  const status = $('#reply-share-status');
  const confirm = $('#reply-share-confirm');
  const revoke = $('#reply-unshare');
  const close = $('#reply-share-close');
  const url = '/api/reply-share?' + new URLSearchParams({ id, position });
  const session = new AbortController();
  function dismiss() {
    session.abort();
    preview.textContent = link.value = '';
    dialog.close();
  }
  link.hidden = revoke.hidden = true;
  confirm.textContent = '生成公开链接';
  confirm.disabled = true;
  status.textContent = '正在读取回答…';
  close.textContent = '取消';
  close.disabled = false;
  close.onclick = dismiss;
  dialog.showModal();
  let revision;
  async function request(method) {
    const changing = method !== 'GET';
    confirm.disabled = revoke.disabled = true;
    if (changing) {
      close.disabled = true;
      status.textContent = '正在处理…';
    }
    try {
      const response = await fetch(url, {
        method,
        signal: session.signal,
        ...(method === 'POST'
          ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ revision }) }
          : {}),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || '暂时无法分享。');
      if (session.signal.aborted) return;
      revision = data.revision;
      preview.textContent = data.text;
      link.hidden = revoke.hidden = !data.token;
      link.value = data.token ? new URL('/share/' + data.token, location.origin).href : '';
      confirm.textContent = data.token ? '复制链接' : '生成公开链接';
      close.textContent = data.token ? '完成' : '取消';
      status.textContent = method === 'DELETE' ? '公开链接已撤销。' : '';
    } catch (error) {
      if (!session.signal.aborted) status.textContent = error.message;
    } finally {
      if (!session.signal.aborted) {
        close.disabled = revoke.disabled = false;
        confirm.disabled = revision == null;
      }
    }
  }
  dialog.oncancel = (event) => {
    event.preventDefault();
    if (!close.disabled) dismiss();
  };
  revoke.onclick = () => request('DELETE');
  confirm.onclick = async () => {
    if (link.hidden) return request('POST');
    link.select();
    try {
      await copyText(link.value);
      status.textContent = '已复制公开链接。';
    } catch {
      status.textContent = '请手动复制上方链接。';
    }
  };
  await request('GET');
}

export { shareReply };
