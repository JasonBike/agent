import { randomInt } from 'node:crypto';
import { createEphemeralGenerator } from './backend/ephemeral.js';

const topics = ['闹钟', '快递纸箱', '加班', '奶茶', '台风', '键盘', '健身房', '冰箱', '地铁', '存钱', '期末考试', '鱼罐头', '扫地机器人', '理发', '露营', '遥控器', '咖啡', '快递柜', '电梯', '洗衣机'];
const schema = {
  type: 'object', additionalProperties: false, required: ['setup', 'punchline'],
  properties: { setup: { type: 'string' }, punchline: { type: 'string' } },
};

function parseJoke(text) {
  const parsed = JSON.parse(text);
  const line = key => {
    const value = parsed?.[key];
    if (typeof value !== 'string' || !value.trim() || value.length > 60) throw new Error('Invalid joke');
    return value.trim().replace(/\s+/g, ' ');
  };
  return { setup: line('setup'), punchline: line('punchline') };
}

export function createJokeGenerator(rpc, readUsage, timeoutMs) {
  const generator = createEphemeralGenerator(rpc, readUsage, timeoutMs);
  return {
    ...generator,
    generate(model, run) {
      const topic = topics[randomInt(topics.length)];
      const text = `以「${topic}」为灵感，原创一个有意外反转的中文冷笑话。用橘猫比鲁的口吻，轻松可爱、适合所有年龄。setup 是铺垫，punchline 是包袱，每句最多 22 个汉字。不要解释或加标题。`;
      return generator.generate(model, run, {
        baseInstructions: '你是橘猫比鲁，专门创作简短中文冷笑话。只输出指定格式的笑话，不读取文件、不调用工具。',
        text, schema, parse: parseJoke,
      });
    },
  };
}
