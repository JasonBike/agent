// Measure the same snapshot via a full transcript write and a live-tail write.
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openHistoryStore } from '../history-store.js';

const dir = await mkdtemp(join(tmpdir(), 'bilu-bench-'));
try {
  const store = await openHistoryStore(dir);
  const rows = [];
  for (const turns of [10, 100, 500]) {
    const messages = [];
    for (let i = 0; i < turns; i++) {
      const createdAt = Date.now() - 60000 * (turns - i);
      messages.push(
        { role: 'user', text: '请检查结果。', createdAt },
        {
          role: 'assistant',
          status: 'completed',
          text: '测试文字'.repeat(250),
          steps: [{ title: '执行命令', detail: 'x'.repeat(1000) }],
          createdAt,
          usage: { inputTokens: 200, cachedInputTokens: 100, outputTokens: 100, totalTokens: 300 },
        }
      );
    }
    const reply = messages.at(-1);
    reply.status = 'running';
    delete reply.usage;
    const conversation = {
      id: String(turns),
      ownerId: 'qa',
      threadId: 'mock',
      title: '临时测试',
      messages,
      revision: 1,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
    store.save([conversation]);
    for (const mode of ['full', 'checkpoint']) {
      const samples = [];
      for (let j = 0; j < 35; j++) {
        reply.text = '测试文字'.repeat(250) + j;
        const start = performance.now();
        if (mode === 'full') store.save([conversation], { indexText: false });
        else store.checkpoint({ conversation, reply, steerMessages: [] });
        if (j >= 5) samples.push(performance.now() - start);
      }
      samples.sort((a, b) => a - b);
      rows.push({
        turns,
        mode,
        bodyBytes: Buffer.byteLength(JSON.stringify(mode === 'full' ? messages : [reply])),
        samples: samples.length,
        medianMs: ((samples[14] + samples[15]) / 2).toFixed(3),
        p95Ms: samples[28].toFixed(3),
      });
    }
  }
  console.table(rows);
} finally {
  await rm(dir, { recursive: true, force: true });
}
