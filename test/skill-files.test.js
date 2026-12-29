import test from 'node:test';
import assert from 'node:assert/strict';
import { buildSkill, parseSkill, parseSkillZip, exportSkillZip } from '../backend/skill-files.js';

const skill = { name: 'brief-2026', description: '提炼会议记录，输出要点', instructions: '## 执行\n按主题生成摘要。' };
const markdown = source => new Map([['SKILL.md', Buffer.from(source)]]);

test('skill form fields round-trip without injecting YAML fields or changing scalar types', () => {
  const draft = { ...skill, name: 'true', description: '内容: "测试"\nhooks: 不属于元数据\n---' };
  assert.deepEqual(parseSkill(buildSkill(draft)), draft);
  for (const name of ['test/dir', '../bad', 'Aa', '-x', 'x-', 'a--b', 'a'.repeat(65)])
    assert.throws(() => buildSkill({ ...skill, name }), /名称/);
  for (const description of ['', ' ', null, 'a'.repeat(1025), 'a\0b'])
    assert.throws(() => buildSkill({ ...skill, description }), /描述/);
  for (const instructions of ['', ' ', 5, 'a'.repeat(30001)])
    assert.throws(() => buildSkill({ ...skill, instructions }), /指令/);
});

test('editing a Unicode skill keeps its resource bytes and additional metadata', async () => {
  const input = markdown([
    '---', 'name: brief-2026', 'description: >-', '  会议记录', '  摘要',
    'license: MIT', 'metadata:', '  author: 比鲁', '---', '原指令',
  ].join('\r\n'));
  input.set('references/约定.md', Buffer.from('请遵循团队模板。'));
  input.set('templates/年度/记录.docx', Buffer.from([0x50, 0x4b, 0xff, 0, 1]));
  assert.equal(parseSkill(input).description, '会议记录 摘要');
  const updated = buildSkill(skill, input);
  assert.deepEqual(parseSkill(updated), skill);
  assert.equal(parseSkill(input).instructions, '原指令');
  assert.match(updated.get('SKILL.md').toString(), /license: MIT/);
  assert.match(updated.get('SKILL.md').toString(), /author: 比鲁/);
  assert.deepEqual(updated.get('templates/年度/记录.docx'), input.get('templates/年度/记录.docx'));
  assert.deepEqual(await parseSkillZip(exportSkillZip(skill.name, updated)), updated);
  assert.throws(() => exportSkillZip('../unsafe', updated), /名称/);
});

test('malformed or privileged frontmatter, invalid UTF-8 and unsupported resources are rejected', () => {
  for (const header of [
    'name: other', 'metadata: !other x', 'metadata: &a [*a]', 'allowed-tools: shell',
    'hooks: {}', 'metadata: [', 'metadata: ' + 'x'.repeat(8200),
  ]) {
    assert.throws(() => parseSkill(markdown('---\nname: x\ndescription: text\n' + header + '\n---\nBody')));
  }
  assert.throws(() => parseSkill(markdown(Buffer.from([0xff]))), /UTF-8/);
  for (const file of [
    '../bad.md', 'assets//bad.md', 'examples/../documents.md', '/absolute.md', 'C:\\evil.md',
    'references/secret.md\0.txt', 'assets/.env.txt', 'references/SKILL.md', 'AGENTS.md',
    'agents/openai.yaml', 'scripts/run.py', 'templates/macro.xlsm', 'references/icon.svg',
  ]) assert.throws(() => parseSkill(buildSkill(skill).set(file, Buffer.from('demo'))), file);
  const file = Buffer.from('demo');
  assert.throws(() => parseSkill(buildSkill(skill).set('a.md', file).set('A.MD', file)), /重名/);
  assert.throws(() => parseSkill(buildSkill(skill).set('references/a.md', file).set('references/a.md/b.md', file)), /重名/);
  assert.throws(() => parseSkill(buildSkill(skill).set('run.md', Buffer.from('#!/bin/sh'))), /脚本/);
  assert.throws(() => parseSkill(buildSkill(skill).set('big.txt', Buffer.alloc(9 * 1024 * 1024))), /9 MB/);
  const tooMany = buildSkill(skill);
  for (let i = 0; i < 64; i++) tooMany.set(i + '.txt', file);
  assert.throws(() => parseSkill(tooMany), /64/);
});

// Deflated, unwrapped SKILL.md with a UTF-8 BOM, produced by Python zipfile.
const deflated = Buffer.from(
  'UEsDBBQAAAAIAAAAIQCiDASSNQAAADkAAAAIAAAAU0tJTEwubWR7v3u/rq4uV15ibqqVQkZqTk4+V0pqcXJRZkFJZn6elUJ6UWpqSWZeOhdIFVdwYiVEkR4XAFBLAQIUAxQAAAAIAAAAIQCiDASSNQAAADkAAAAIAAAAAAAAAAAAAACAAQAAAABTS0lMTC5tZFBLBQYAAAAAAQABADYAAABbAAAAAAA=',
  'base64'
);

test('ZIP import supports deflate and rejects corrupted data, traversal, links and forged sizes', async () => {
  const files = await parseSkillZip(deflated);
  assert.equal(files.get('SKILL.md').subarray(0, 3).toString(), '---');
  assert.deepEqual(parseSkill(files), {
    name: 'hello', description: 'greeting', instructions: 'Say hello.',
  });
  const central = deflated.indexOf('PK\x01\x02');
  for (const modify of [
    zip => zip.write('../a.txt', central + 46),
    zip => zip.writeUInt32LE(0xa1ff0000, central + 38), // Unix symlink
    zip => zip.writeUInt16LE(1, central + 8), // encrypted
    zip => zip.writeUInt32LE(1, central + 24), // output exceeds declared size
    zip => zip.writeUInt32LE(9 * 1024 * 1024 + 1, central + 24),
    zip => zip.writeUInt32LE(0, central + 16), // CRC mismatch
  ]) {
    const copy = Buffer.from(deflated);
    modify(copy);
    await assert.rejects(parseSkillZip(copy));
  }
  await assert.rejects(parseSkillZip(Buffer.from('not an archive')), /ZIP/);
  await assert.rejects(parseSkillZip(Buffer.alloc(10 * 1024 * 1024 + 1)), /10 MB/);
});
