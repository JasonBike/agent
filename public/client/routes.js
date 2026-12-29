// Only persist navigation state. Drafts, search text and share tokens stay out of the URL.
export function navigate(path, replace = false) {
  if (location.pathname + location.search === path) return;
  window.history[replace ? 'replaceState' : 'pushState'](null, '', path);
}

export function chatPath(id, position, emptyChat = false) {
  if (!id) return emptyChat ? '/?view=chat' : '/?view=home';
  const params = new URLSearchParams({ conversation: id });
  if (Number.isSafeInteger(position) && position >= 0) params.set('position', position);
  return '/?' + params;
}

export function workspacePath(view, options = {}) {
  const params = new URLSearchParams();
  if (view && view !== 'usage') params.set('view', view);
  for (const [key, value] of Object.entries(options)) {
    if (value) params.set(key, value);
  }
  return '/workspace' + (params.size ? '?' + params : '');
}
