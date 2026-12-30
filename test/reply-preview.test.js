import test from 'node:test';
import assert from 'node:assert/strict';
import { replyPreview } from '../public/client/reply-preview.js';

test('preview takes the first sentence, preserving punctuation and URL queries', () => {
  assert.equal(replyPreview('  已完成！接下来可以继续。'), '已完成！');
  assert.equal(replyPreview('他说：“可以吗？！” 然后继续。'), '他说：“可以吗？！”');
  assert.equal(replyPreview('Version 3.14 is ready. See details.'), 'Version 3.14 is ready.');
  assert.equal(replyPreview('See https://a.example/foo?v=1.5&x=2. More.'), 'See https://a.example/foo?v=1.5&x=2.');
  assert.equal(replyPreview('查看 <https://x.test/?a=b>。下文略。'), '查看 https://x.test/?a=b。');
  assert.equal(replyPreview('All set... Next step'), 'All set...');
});

test('preview prefers body text and strips Markdown decoration and link targets', () => {
  assert.equal(replyPreview('## 概览\r\n\r\n> 1. **完成** [核对](https://x.test/(a))。下一步。'), '完成 核对。');
  assert.equal(replyPreview('# **已完成** ##'), '已完成');
  assert.equal(replyPreview('- [x] __已整理__   [资料][doc]\n[doc]: https://x.test'), '已整理 资料');
  assert.equal(replyPreview('![图片](image.png)\n\n这是正文。'), '这是正文。');
  assert.equal(replyPreview('[![图片](photo.jpg)](private)\n正文'), '正文');
});

test('preview omits fenced, indented, inline code, hidden HTML, and empty input', () => {
  assert.equal(replyPreview('```js\nalert(1)\n```\n已完成。'), '已完成。');
  assert.equal(replyPreview('> ~~~\n> raw\n> ~~~\n    hidden\n完成！'), '完成！');
  assert.equal(replyPreview('<script>secret()</script><b>操作</b> `rm` 已结束。'), '操作 已结束。');
  assert.equal(replyPreview('<div title="x > 0">已完成。</div>'), '已完成。');
  assert.equal(replyPreview('1. ```sh\ninternal command\n```\n已恢复。'), '已恢复。');
  for (const source of [null, undefined, '  ', '---', '```js\nprivate()', '<pre>secret</pre>', '![alt](photo)'])
    assert.equal(replyPreview(source), '');
});

test('preview is bounded by Unicode characters, including the ellipsis', () => {
  const text = '🐈'.repeat(72);
  assert.equal(replyPreview(text), text);
  assert.equal(replyPreview(text + '猫'), '🐈'.repeat(71) + '…');
});
