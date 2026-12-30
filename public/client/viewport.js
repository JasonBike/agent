import { navigate, chatPath } from './routes.js';
import { createQuestionIndex } from '../question-index.js';
import { scroll, newContent, messages, messagePosition, $, workspaceView } from './dom.js';
import { locate } from '../tools.js';
import { session, userStorageKey } from './state.js';

export function createViewport({ notifications }) {
  const questions = createQuestionIndex(scroll, row => {
    const position = messagePosition(row);
    if (session.activeConversationId && position >= 0) navigate(chatPath(session.activeConversationId, position));
    jumpToQuestion(row);
  });
  let followingLatest = true;
  let lastScrollTop = 0;
  let sendAnimation;

  function contentBelowViewport() {
    return scroll.scrollHeight - scroll.clientHeight - scroll.scrollTop > 2;
  }

  function jumpToLatest() {
    followingLatest = true;
    newContent.hidden = true;
    scroll.scrollTop = scroll.scrollHeight;
    lastScrollTop = scroll.scrollTop;
  }

  function questionTop(row) {
    return scroll.scrollTop + row.getBoundingClientRect().top - scroll.getBoundingClientRect().top - 24;
  }

  function showSentQuestion(row) {
    sendAnimation?.cancel();
    const top = questionTop(row);
    const distance = top - scroll.scrollTop;
    scroll.scrollTo({ top, behavior: 'instant' });
    lastScrollTop = scroll.scrollTop;
    // A very long prompt may itself exceed the viewport. Keep its first line visible.
    followingLatest = !contentBelowViewport();
    newContent.hidden = true;
    questions.sync();

    // Move the transcript visually from its previous position. The actual scroll
    // position is already settled, so streamed content can't interrupt the slide.
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const entering = distance < 1 || distance > scroll.clientHeight;
    const lift = entering ? Math.min(160, scroll.clientHeight * 0.35) : distance;
    sendAnimation = messages.animate(
      [
        { transform: `translateY(${lift}px)`, opacity: entering ? 0.4 : 1 },
        { transform: 'translateY(0)', opacity: 1 },
      ],
      { duration: 200, easing: 'cubic-bezier(.25, .65, .35, 1)' }
    );
  }

  function jumpToQuestion(row) {
    sendAnimation?.cancel();
    const top = questionTop(row);
    const atEnd = top >= scroll.scrollHeight - scroll.clientHeight - 2;
    // Pause following before the first frame of a smooth scroll, even during streaming.
    followingLatest = atEnd && !contentBelowViewport();
    const behavior = window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth';
    scroll.scrollTo({ top, behavior });
  }

  function signalNewContent(complete = false) {
    if (followingLatest) return;
    if (newContent.hidden || complete !== newContent.classList.contains('has-reply')) {
      newContent.classList.toggle('has-reply', complete);
      $('span', newContent).textContent = complete ? notifications.newReplyLabel : '有新内容';
      newContent.title = complete ? '跳到新回答' : '跳到最新消息';
      newContent.hidden = false;
    }
  }

  function jumpToAnswer(fromPrompt = false) {
    const row = locate(messages, session.activeConversation.messages.length - 1);
    newContent.hidden = true;
    notifications.readThrough(session.activeConversationId, session.activeConversation.revision);
    // Land at the beginning of a long answer unless the reader is already in it.
    if (!row || (fromPrompt && questionTop(row) <= scroll.scrollTop)) {
      jumpToLatest();
    } else if (fromPrompt) {
      jumpToQuestion(row);
    } else {
      // A freshly opened chat just scrolled to its end. Settle the destination
      // before the queued scroll/resize events can resume auto-follow.
      scroll.scrollTo({ top: questionTop(row), behavior: 'instant' });
      followingLatest = !contentBelowViewport();
      lastScrollTop = scroll.scrollTop;
    }
    questions.sync();
  }

  scroll.addEventListener(
    'scroll',
    () => {
      if (!scroll.clientHeight) return;
      if (!contentBelowViewport()) {
        followingLatest = true;
        newContent.hidden = true;
        if (!session.activeReply && workspaceView.hidden && !document.hidden) notifications.readThrough(session.activeConversationId, session.activeConversation?.revision);
      } else if (scroll.scrollTop < lastScrollTop) {
        followingLatest = false;
      }
      lastScrollTop = scroll.scrollTop;
      questions.sync();
    },
    { passive: true }
  );

  // Follow changes in rendered height, including images, code blocks and the composer.
  const chatResize = new ResizeObserver(() => {
    if (!scroll.clientHeight || !messages.childElementCount) return;
    if (followingLatest) jumpToLatest();
    questions.sync();
  });
  chatResize.observe(messages);
  chatResize.observe(scroll);

  newContent.addEventListener('click', () => {
    scroll.focus({ preventScroll: true });
    if (newContent.classList.contains('has-reply')) jumpToAnswer(true);
    else {
      jumpToLatest();
      questions.sync();
    }
  });

  function savePosition() {
    if (!session.activeConversation || !scroll.clientHeight || !session.currentUser) return;
    const key = userStorageKey('position:' + session.activeConversation.id);
    try {
      if (followingLatest) {
        localStorage.removeItem(key);
        return;
      }
      const top = scroll.getBoundingClientRect().top;
      const rows = [...messages.querySelectorAll('.message')];
      const index = rows.findIndex((row) => row.getBoundingClientRect().bottom > top);
      if (index >= 0)
        localStorage.setItem(key, JSON.stringify([index, rows[index].getBoundingClientRect().top - top]));
    } catch {}
  }
  function restorePosition() {
    try {
      const saved = localStorage.getItem(userStorageKey('position:' + session.activeConversation.id));
      if (!saved) return;
      const [index, offset] = JSON.parse(saved);
      const row = messages.querySelectorAll('.message')[index];
      if (row) {
        followingLatest = false;
        scroll.scrollTop += row.getBoundingClientRect().top - scroll.getBoundingClientRect().top - offset;
        lastScrollTop = scroll.scrollTop;
      }
    } catch {}
  }
  window.addEventListener('pagehide', savePosition);

  function isFollowing() {
    return followingLatest;
  }
  function clearViewport() {
    sendAnimation?.cancel();
    questions.clear();
  }
  function resetScroll() {
    followingLatest = true;
    newContent.hidden = true;
  }
  return {
    questions,
    signalNewContent,
    isFollowing,
    showSentQuestion,
    clearViewport,
    jumpToLatest,
    jumpToQuestion,
    savePosition,
    jumpToAnswer,
    restorePosition,
    resetScroll,
  };
}
