import { attachmentControl } from './markdown.js';
import { makeIcon, actionButton, messages } from './dom.js';
import { session } from './state.js';

export function createMessageView({ composer, commands: { startBranch, rewriteQuestion }, viewport }) {
  function userMessage(text, persist = true, attachments = [], liveReply = null, quote = null) {
    const row = document.createElement('article');
    row.className = 'message user';
    const card = document.createElement('div');
    card.className = 'user-message-card';
    const bubble = document.createElement('div');
    bubble.className = 'user-bubble';
    bubble.textContent = text;
    if (quote) card.append(composer.sentQuote(quote));
    card.append(bubble);
    if (attachments.length) {
      const list = document.createElement('div');
      list.className = 'user-attachment-list';
      for (const attachment of attachments) {
        const chip = attachmentControl(attachment);
        chip.className = 'user-attachment';
        const icon = makeIcon(attachment.mime?.startsWith('image/') ? 'image' : 'file-text');
        const details = document.createElement('span');
        details.className = 'user-attachment-details';
        const name = document.createElement('strong');
        name.className = 'user-attachment-name';
        name.textContent = attachment.name;
        const kind = document.createElement('small');
        kind.textContent = attachment.mime?.startsWith('image/')
          ? '图片附件'
          : `${(attachment.extension || '').replace('.', '').toUpperCase() || '文件'} 附件`;
        details.append(name, kind);
        chip.append(icon, details);
        list.append(chip);
      }
      card.append(list);
    }
    const branch = actionButton('分支', 'git-branch', () => startBranch(row));
    const controls = document.createElement('div');
    controls.className = 'user-branch';
    controls.append(
      actionButton('编辑', 'square-pen', () => rewriteQuestion(row, false)),
      branch
    );
    card.append(controls);
    row.append(card);
    if (liveReply) {
      // A follow-up shares the live reply. Only the newest prompt owns the space.
      const turn = liveReply.closest('.reply-turn');
      if (turn) turn.before(turn.firstElementChild);
      liveReply.before(row);
    } else messages.append(row);
    viewport.questions.add(row, text, attachments);
    if (persist && session.activeConversation) {
      session.activeConversation.messages.push({ role: 'user', text, attachments, quote });
    }
    return row;
  }
  function createConversationId() {
    if (typeof globalThis.crypto?.randomUUID === 'function') return globalThis.crypto.randomUUID();
    const bytes = new Uint8Array(16);
    let filled = false;
    try {
      if (typeof globalThis.crypto?.getRandomValues === 'function') {
        globalThis.crypto.getRandomValues(bytes);
        filled = true;
      }
    } catch {}
    if (!filled) for (let index = 0; index < bytes.length; index++) bytes[index] = Math.floor(Math.random() * 256);
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    const hex = [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('');
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  }

  function addFiles(view) {
    for (const file of view.record?.attachments || []) {
      const chip = attachmentControl(file);
      chip.className = 'user-attachment';
      chip.append(makeIcon('file-text'), file.name);
      view.answer.after(chip);
    }
  }

  return { userMessage, addFiles, createConversationId };
}
