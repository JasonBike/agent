import { createStreamingMarkdown } from './markdown.js';

export function createPlayback({ viewport, progress }) {
  function createReplyPlayback(target) {
    const renderer = createStreamingMarkdown(target);
    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
    const segmenter =
      typeof Intl.Segmenter === 'function' ? new Intl.Segmenter(undefined, { granularity: 'grapheme' }) : null;
    let text = '';
    let segments;
    let visible = 0;
    let painted = '';
    let frame = null;
    let previousTime = null;
    let credit = 0;
    const baseSpeed = 34;
    let speed = baseSpeed;
    let onDrained;

    function paint() {
      const prefix = text.slice(0, visible);
      if (prefix === painted) return;
      renderer.paint(prefix);
      painted = prefix;
      viewport.signalNewContent();
    }

    function settle() {
      previousTime = null;
      credit = 0;
      speed = baseSpeed;
      onDrained?.();
      onDrained = undefined;
    }

    function showRemaining() {
      if (frame !== null) cancelAnimationFrame(frame);
      frame = null;
      visible = text.length;
      paint();
      settle();
    }

    function tick(time) {
      frame = null;
      if (reducedMotion.matches || document.hidden) {
        showRemaining();
        return;
      }
      const elapsed = previousTime === null ? 16 : Math.min(time - previousTime, 32);
      previousTime = time;
      const targetSpeed = Math.min(118, baseSpeed + (text.length - visible) * 0.35);
      speed += (targetSpeed - speed) * (1 - Math.exp(-elapsed / 145));
      // Limit each frame so slow frames and large network chunks never cause a jump.
      credit = Math.min(2, credit + (speed * elapsed) / 1000);

      while (credit >= 1 && visible < text.length) {
        const segment = segments?.containing(visible);
        visible = segment
          ? segment.index + segment.segment.length
          : visible + (text.codePointAt(visible) > 0xffff ? 2 : 1);
        credit--;
      }
      paint();
      if (visible < text.length) frame = requestAnimationFrame(tick);
      else settle();
    }

    function onVisibilityChange() {
      if (document.hidden && frame !== null) showRemaining();
    }
    document.addEventListener('visibilitychange', onVisibilityChange);
    return {
      seed(nextText) {
        text = nextText;
        showRemaining();
      },
      update(nextText) {
        if (nextText === text) return;
        text = nextText;
        segments = segmenter?.segment(text);
        visible = Math.min(visible, text.length);
        if (reducedMotion.matches || document.hidden) showRemaining();
        else if (frame === null) frame = requestAnimationFrame(tick);
      },
      async drain() {
        if (frame !== null)
          await new Promise((resolve) => {
            onDrained = resolve;
          });
        if (target.isConnected) renderer.finish();
      },
      dispose() {
        document.removeEventListener('visibilitychange', onVisibilityChange);
        if (frame !== null) cancelAnimationFrame(frame);
        frame = null;
        settle();
      },
    };
  }

  function renderMessageParts(view) {
    const text = [...view.messageParts.values()].filter(Boolean).join('\n\n');
    if (text && text !== view.record.text) progress.startReplyOutput(view);
    view.playback.update(text);
    if (view.record) view.record.text = text;
  }

  return { renderMessageParts, createReplyPlayback };
}
