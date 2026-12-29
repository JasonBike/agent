import { createSkillPicker } from './skill-picker.js';
import { installInputHistory } from './input-history.js';
import { $, input, form, makeIcon, workspaceView } from './dom.js';
import { session, navigationBlocked, drafts, userStorageKey } from './state.js';
import { installSelection, installBreakReminder } from '../tools.js';
import { installLibrary } from '../library.js';
import { showHistoryAction } from './menus.js';
import { closePreview } from '../preview.js';

export function createComposer({ commands: { openConversation, showWorkspacePage, openDesk, send }, controls }) {
  function resize() {
    input.style.height = 'auto';
    input.style.height = input.scrollHeight + 'px';
  }
  const inputHistory = installInputHistory({ input, form, session, resize });
  const skillPicker = createSkillPicker({ openDesk, saveDraft });
  const quoteCard = $('#draft-quote');
  function fillQuote(card, quote) {
    const labels = { assistant: '比鲁的回复', user: '我的消息', tool: '执行记录', conversation: '对话片段' };
    $('.quote-source', card).textContent = quote ? labels[quote.source] : '';
    const content = $('.quote-text', card);
    content.textContent = quote?.text || '';
    content.scrollTop = 0;
  }
  function setDraftQuote(quote) {
    session.draftQuote = quote || null;
    quoteCard.hidden = !session.draftQuote;
    fillQuote(quoteCard, session.draftQuote);
  }
  function sentQuote(quote) {
    const card = document.createElement('div');
    card.className = 'quote-card';
    card.append($('.quote-body', quoteCard).cloneNode(true));
    card.firstChild.removeAttribute('aria-live');
    fillQuote(card, quote);
    return card;
  }
  installSelection((quote) => {
    setDraftQuote(quote);
    saveDraft();
  });
  $('#remove-quote').onclick = () => {
    setDraftQuote(null);
    saveDraft();
    input.focus({ preventScroll: true });
  };
  installBreakReminder();
  const library = installLibrary(async (file) => {
    if (navigationBlocked()) return;
    if (!session.activeConversation && session.activeConversationId) {
      const id = session.activeConversationId;
      await openConversation(id);
      if (session.activeConversation?.id !== id) return;
    }
    if (session.activeReply) return showHistoryAction('请先切到空闲对话，或新建对话后引用文件。', true);
    if (session.selectedAttachments.length >= 5) return showHistoryAction('每条消息最多添加 5 个附件。', true);
    if (!session.selectedAttachments.some((item) => item.id === file.id)) session.selectedAttachments.push(file);
    closePreview();
    showWorkspacePage(false, { focus: true });
    renderAttachmentList();
    saveDraft();
  });

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    send(input.value);
  });
  input.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
      event.preventDefault();
      form.requestSubmit();
    }
  });
  input.addEventListener('input', () => {
    saveDraft();
    resize();
  });

  function forgetDraft(id) {
    drafts.delete(id);
    try {
      localStorage.removeItem(userStorageKey('draft:' + (id || 'new')));
    } catch {}
  }
  function saveDraft() {
    if (!session.currentUser || (!session.activeConversation && session.activeConversationId)) return;
    const text = inputHistory.draftText();
    if (text || session.draftQuote || session.selectedAttachments.length || skillPicker.selected) {
      drafts.set(session.activeConversationId, {
        text,
        attachments: session.selectedAttachments,
        quote: session.draftQuote,
        skill: skillPicker.selected,
      });
      try {
        localStorage.setItem(
          userStorageKey('draft:' + (session.activeConversationId || 'new')),
          JSON.stringify(drafts.get(session.activeConversationId))
        );
      } catch {
        $('#hint').textContent = '本机存储空间不足，草稿仅保存在本页';
      }
    } else forgetDraft(session.activeConversationId);
  }
  function restoreDraft() {
    inputHistory.reset();
    let draft = drafts.get(session.activeConversationId);
    try {
      draft ??= JSON.parse(
        localStorage.getItem(userStorageKey('draft:' + (session.activeConversationId || 'new')))
      );
    } catch {}
    skillPicker.restore(draft?.skill);
    setDraftQuote(draft?.quote);
    input.value = draft?.text || '';
    session.selectedAttachments = draft?.attachments || [];
    renderAttachmentList();
    input.dispatchEvent(new Event('input'));
  }

  function renderAttachmentList() {
    const container = $('#attachment-row');
    container.replaceChildren();
    container.hidden = session.selectedAttachments.length === 0;
    for (const [index, attachment] of session.selectedAttachments.entries()) {
      const chip = document.createElement('span');
      chip.className = 'attachment-chip';
      const icon = makeIcon(attachment.mime?.startsWith('image/') ? 'image' : 'file-text');
      const name = document.createElement('span');
      name.className = 'attachment-name';
      name.textContent = attachment.name;
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.setAttribute('aria-label', `移除 ${attachment.name}`);
      remove.append(makeIcon('x'));
      remove.onclick = () => {
        session.selectedAttachments.splice(index, 1);
        renderAttachmentList();
        saveDraft();
      };
      chip.append(icon, name, remove);
      container.append(chip);
    }
  }

  $('#attach-button').addEventListener('click', () => $('#file-input').click());
  async function uploadFiles(files) {
    files = [...files];
    if (
      !files.length ||
      session.activeReply ||
      session.uploadingCount ||
      session.historyLoading ||
      !session.currentUser
    )
      return;
    if (session.selectedAttachments.length + files.length > 5) {
      $('#hint').textContent = '每条消息最多添加 5 个附件';
      return;
    }
    session.uploadingCount++;
    $('#hint').textContent = '正在添加附件…';
    $('#hint').classList.remove('error');
    controls.updateControls();
    try {
      for (const file of files) {
        if (file.size > 20 * 1024 * 1024) throw new Error(`${file.name} 超过 20 MB`);
        const response = await fetch('/api/uploads', {
          method: 'POST',
          headers: {
            'Content-Type': file.type || 'application/octet-stream',
            'X-File-Name': encodeURIComponent(file.name),
            'X-File-Type': file.type || 'application/octet-stream',
          },
          body: file,
        });
        const result = await response.json();
        if (!response.ok) throw new Error(result.error || `无法添加 ${file.name}`);
        session.selectedAttachments.push(result);
      }
      $('#hint').textContent = '';
      $('#hint').classList.remove('error');
    } catch (error) {
      $('#hint').textContent = error.message;
      $('#hint').classList.add('error');
    } finally {
      session.uploadingCount--;
      renderAttachmentList();
      saveDraft();
      controls.updateControls();
    }
  }

  $('#file-input').addEventListener('change', (event) => {
    const files = [...event.target.files];
    event.target.value = '';
    void uploadFiles(files);
  });

  let fileDragDepth = 0;
  const fileDropOverlay = $('#file-drop-overlay');
  function hasDraggedFiles(event) {
    return Array.from(event.dataTransfer?.types || []).includes('Files');
  }
  function updateFileDropOverlay() {
    const title = $('#file-drop-title');
    const description = $('#file-drop-description');
    if (!session.currentUser) {
      title.textContent = '登录后即可上传';
      description.textContent = '登录后可添加图片和文档';
    } else if (session.activeReply || session.historyLoading) {
      title.textContent = '等当前回复完成';
      description.textContent = '完成后就可以添加附件';
    } else if (session.uploadingCount) {
      title.textContent = '正在添加附件';
      description.textContent = '请稍等片刻';
    } else {
      title.textContent = '松开即可上传';
      description.textContent = '最多添加 5 个文件，每个不超过 20 MB';
    }
    fileDropOverlay.hidden = false;
  }

  document.addEventListener('dragenter', (event) => {
    if (!hasDraggedFiles(event)) return;
    event.preventDefault();
    fileDragDepth++;
    updateFileDropOverlay();
  });
  document.addEventListener('dragover', (event) => {
    if (!hasDraggedFiles(event)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect =
      session.currentUser && !session.activeReply && !session.uploadingCount && !session.historyLoading
        ? 'copy'
        : 'none';
    if (fileDropOverlay.hidden) updateFileDropOverlay();
  });
  document.addEventListener('dragleave', (event) => {
    if (!hasDraggedFiles(event)) return;
    fileDragDepth = Math.max(0, fileDragDepth - 1);
    if (fileDragDepth === 0 || event.relatedTarget === null) {
      fileDragDepth = 0;
      fileDropOverlay.hidden = true;
    }
  });
  document.addEventListener('drop', (event) => {
    if (!hasDraggedFiles(event)) return;
    event.preventDefault();
    fileDragDepth = 0;
    fileDropOverlay.hidden = true;
    const files = [...(event.dataTransfer?.files || [])];
    if (!files.length) return;
    if (!session.currentUser) {
      $('#auth-error').textContent = '登录后即可上传文件。';
      $('#auth-error').hidden = false;
      return;
    }
    if (session.activeReply || session.historyLoading || session.uploadingCount) {
      $('#hint').textContent = session.uploadingCount ? '附件正在添加，请稍等。' : '回复完成后即可添加附件。';
      return;
    }
    if (session.selectedAttachments.length + files.length > 5) {
      $('#hint').textContent = '每条消息最多添加 5 个附件';
      $('#hint').classList.add('error');
      return;
    }
    if (!workspaceView.hidden) showWorkspacePage(false);
    void uploadFiles(files);
  });

  input.addEventListener('paste', (event) => {
    const images = [...(event.clipboardData?.items || [])]
      .filter((item) => item.kind === 'file' && item.type.startsWith('image/'))
      .map((item) => item.getAsFile())
      .filter(Boolean);
    if (!images.length) return;
    event.preventDefault();
    const files = images.map(
      (file, index) =>
        new File([file], file.name || `screenshot-${Date.now()}-${index + 1}.png`, { type: file.type })
    );
    const transfer = new DataTransfer();
    files.forEach((file) => transfer.items.add(file));
    const inputElement = $('#file-input');
    inputElement.files = transfer.files;
    inputElement.dispatchEvent(new Event('change'));
  });

  return {
    inputHistory,
    skillPicker,
    forgetDraft,
    sentQuote,
    setDraftQuote,
    saveDraft,
    renderAttachmentList,
    library,
    restoreDraft,
  };
}
