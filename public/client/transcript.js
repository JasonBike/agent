import { closePreview } from '../preview.js';
import { closeConversationMenu } from './menus.js';
import { notifyCat, updateMeter } from '../tools.js';
import { messages, scroll, newContent } from './dom.js';
import { setWelcome } from '../bilu.js';
import { renderMarkdown, appendErrorDetails } from './markdown.js';

export function createTranscript({ viewport, messageView, progress, replyActions }) {
  function clearTranscript() {
    closePreview();
    closeConversationMenu();
    notifyCat();
    updateMeter(null);

    viewport.clearViewport();
    messages.replaceChildren();
  }

  function renderTranscript(conversation, preservePosition = false, running = false) {
    const position = scroll.scrollTop;
    newContent.hidden = true;
    clearTranscript();
    const hasMessages = Boolean(conversation?.messages?.length);
    setWelcome(!hasMessages);
    if (!hasMessages) return;
    let liveView;
    for (const [position, message] of conversation.messages.entries()) {
      if (message.role === 'user') {
        messageView.userMessage(message.text, false, message.attachments || [], null, message.quote, message.skillName);
        continue;
      }
      const live = running && message === conversation.messages.at(-1);
      const view = progress.assistantMessage(null, live);
      for (const step of message.steps || []) progress.addStep(view, step);
      view.toolCount = Math.max(view.toolCount, message.toolCount || 0);
      view.stepCount = message.stepCount || 0;
      renderMarkdown(view.answer, message.text || '');
      if (message.errorDetail) appendErrorDetails(view.answer, message.errorDetail);
      if (!live) {
        view.record = message;
        view.position = position;
        replyActions.addReplyActions(view, message.text);
        messageView.addFiles(view);
        replyActions.addChanges(view);
        view.record = null;
      }
      view.meta.textContent = message.meta === 'Codex 本机会话' ? '' : message.meta || '';
      const incomplete = message.status === 'running' || message.status === 'interrupted';
      progress.setActivity(
        view,
        live ? '正在接回回复' : incomplete ? '回复未完成' : message.activity || '已完成',
        live
      );
      if (!live && !view.steps.size && (!message.status || message.status === 'completed')) view.activity.remove();
      if (live) {
        view.record = message;
        liveView = view;
      }
    }
    if (preservePosition && !viewport.isFollowing()) {
      scroll.scrollTo({ top: position, behavior: 'instant' });
      viewport.signalNewContent();
    } else viewport.jumpToLatest();
    updateMeter(conversation, running);
    viewport.questions.sync();
    return liveView;
  }

  return { renderTranscript, clearTranscript };
}
