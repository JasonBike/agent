import { crc32 } from 'node:zlib';
import { Document, isAlias, isMap, parseDocument, visit } from 'yaml';
import { fromBufferPromise } from 'yauzl';

// Imports stay in memory until the entire package passes validation. All paths
// returned to the storage layer are relative to the single SKILL.md.
const MiB = 1024 * 1024;
const maxFiles = 64;
const resourceFolders = new Set(['references', 'templates', 'examples', 'assets']);
const resourceType = /\.(md|markdown|txt|csv|tsv|pdf|docx|xlsx|pptx|png|jpe?g|webp)$/i;
const metadata = new Set(['name', 'description', 'license', 'compatibility', 'metadata']);
const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

function checkPath(name, wrapped = false) {
  if (typeof name !== 'string' || Buffer.byteLength(name) > (wrapped ? 768 : 512))
    throw new Error('技能文件路径过长');
  const parts = name.split('/');
  if (parts.length > (wrapped ? 9 : 8) || parts.some(part =>
    !part || part.startsWith('.') || part !== part.trim() || part.endsWith('.') ||
    Buffer.byteLength(part) > 255 || /[\\:\u0000-\u001f\u007f\ufffd]/.test(part)
  )) throw new Error('技能包含不安全的文件路径');
  return parts;
}

function checkFiles(files) {
  if (!(files instanceof Map) || !files.has('SKILL.md')) throw new Error('技能根目录必须包含 SKILL.md');
  if (files.size > maxFiles) throw new Error('技能最多包含 64 个文件');
  const paths = new Set();
  let total = 0;
  for (const [name, content] of files) {
    const parts = checkPath(name);
    const file = parts.at(-1);
    if (name !== 'SKILL.md' && (
      (parts.length > 1 && !resourceFolders.has(parts[0])) ||
      !resourceType.test(file) || /^(?:skill|agents(?:\.override)?)\.md$/i.test(file)
    )) throw new Error('技能包只支持 SKILL.md、文档、表格和图片等参考资料，不支持脚本或配置');
    if (!Buffer.isBuffer(content)) throw new Error('无效的技能文件');
    if (content[0] === 0x23 && content[1] === 0x21) throw new Error('技能包不支持可执行脚本');
    total += content.length;
    if (total > 9 * MiB) throw new Error('技能解压后不能超过 9 MB');
    const key = name.normalize('NFC').toLowerCase();
    if (paths.has(key)) throw new Error('技能包含重名文件');
    paths.add(key);
  }
  for (const name of paths) {
    const parts = name.split('/');
    while (parts.length > 1) {
      parts.pop();
      if (paths.has(parts.join('/'))) throw new Error('技能文件与目录重名');
    }
  }
}

function fields({ name, description, instructions }) {
  if (typeof name !== 'string' || name.length > 64 || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name))
    throw new Error('技能名称请使用 1 至 64 位小写英文字母、数字和连接词组的单连字符');
  function text(value, label, limit) {
    if (typeof value !== 'string' || !value.trim() || value.trim().length > limit ||
        /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value))
      throw new Error(label + '不能为空或包含控制字符，最多 ' + limit + ' 字');
    return value.trim();
  }
  return { name, description: text(description, '技能描述', 1024), instructions: text(instructions, '技能指令', 30000) };
}

function readSkill(files, installed = false) {
  checkFiles(files);
  const source = files.get('SKILL.md');
  if (source.length > 128 * 1024) throw new Error('SKILL.md 不能超过 128 KB');
  let raw;
  try { raw = utf8.decode(source); }
  catch { throw new Error('请将 SKILL.md 保存为 UTF-8 编码'); }
  const match = /^---\r?\n([\s\S]*?)\r?\n---[ \t]*\r?\n([\s\S]*)$/.exec(raw);
  if (!match || match[1].length > 8192) throw new Error('SKILL.md 开头需要以 --- 包裹的 YAML 元数据，最多 8192 字');
  const doc = parseDocument(match[1], { prettyErrors: false });
  if (doc.errors.length || doc.warnings.length || !isMap(doc.contents))
    throw new Error('SKILL.md 的 YAML 格式无效，请检查缩进和重复字段');
  const external = doc.contents.items.some(pair => !metadata.has(pair.key?.value));
  if (external && !installed)
    throw new Error('技能元数据仅支持 name、description、license、compatibility 和 metadata');
  visit(doc, (_, node) => {
    if (isAlias(node) || node?.tag || node?.anchor) throw new Error('技能元数据不支持 YAML 别名、标签和锚点');
  });
  const skill = fields({ name: doc.get('name'), description: doc.get('description'), instructions: match[2] });
  return { doc, skill, external };
}

// Server-installed packages may include extra metadata or trusted scripts.
// They are available to Codex but cannot be edited, exported or uploaded here.
export function installedSkill(raw, entries) {
  const { skill, external } = readSkill(new Map([['SKILL.md', raw]]), true);
  const extra = entries.some(item => item.isDirectory() ? !resourceFolders.has(item.name)
    : !item.isFile() || (item.name !== 'SKILL.md' && (!resourceType.test(item.name) || item.name.startsWith('.'))));
  return { ...skill, external: external || extra };
}

export function parseSkill(files) {
  return readSkill(files).skill;
}

export function buildSkill(data, previousFiles) {
  const { name, description, instructions } = fields(data ?? {});
  const doc = previousFiles ? readSkill(previousFiles).doc : new Document();
  doc.set('name', name);
  doc.set('description', description);
  const files = new Map(previousFiles);
  files.set('SKILL.md', Buffer.from('---\n' + doc.toString({ lineWidth: 0 }) + '---\n\n' + instructions + '\n'));
  parseSkill(files);
  return files;
}

class PackageError extends Error {}

async function readZip(data) {
  const zip = await fromBufferPromise(data, { strictFileNames: true });
  try {
    if (zip.entryCount > 128) throw new PackageError('ZIP 目录项过多');
    const files = new Map();
    let total = 0;
    for await (const entry of zip.eachEntry()) {
      const name = entry.fileName;
      const directory = name.endsWith('/');
      const type = (entry.externalFileAttributes >>> 16) & 0xf000;
      if (entry.isEncrypted() || (type && type !== (directory ? 0x4000 : 0x8000)))
        throw new PackageError('不支持加密文件、符号链接或其他特殊文件');
      if (name.startsWith('__MACOSX/') || name.split('/').at(-1) === '.DS_Store') continue;
      checkPath(directory ? name.slice(0, -1) : name, true);
      if (directory) continue;
      if (files.size >= maxFiles) throw new PackageError('技能最多包含 64 个文件');
      if (files.has(name)) throw new PackageError('ZIP 中存在同名文件');
      total += entry.uncompressedSize;
      if (total > 9 * MiB) throw new PackageError('技能解压后不能超过 9 MB');
      // yauzl checks the actual inflated byte count against the declared size.
      const stream = await zip.openReadStreamPromise(entry);
      const chunks = [];
      for await (const chunk of stream) chunks.push(chunk);
      const content = Buffer.concat(chunks);
      if (crc32(content) !== entry.crc32) throw new PackageError('ZIP 数据校验失败');
      files.set(name, content);
    }
    return files;
  } finally {
    zip.close();
  }
}

export async function parseSkillZip(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length > 10 * MiB) throw new Error('ZIP 文件不能超过 10 MB');
  let files;
  try {
    files = await readZip(buffer);
  } catch (error) {
    if (error instanceof PackageError) throw error;
    throw new Error('无法读取技能 ZIP，请检查文件格式和路径');
  }
  if (files.size && !files.has('SKILL.md')) {
    const prefix = files.keys().next().value.split('/')[0] + '/';
    if ([...files.keys()].every(name => name.startsWith(prefix)))
      files = new Map([...files].map(([name, data]) => [name.slice(prefix.length), data]));
  }
  // Codex requires the YAML delimiter at byte zero, including on Windows exports.
  const source = files.get('SKILL.md');
  if (source?.length >= 3 && source.readUIntBE(0, 3) === 0xefbbbf) files.set('SKILL.md', source.subarray(3));
  parseSkill(files);
  return files;
}

// Small, bounded ZIP32 archive with UTF-8 names and stored (uncompressed) data.
// Keep resource bytes intact and never carry over source file permissions.
export function exportSkillZip(name, files) {
  if (parseSkill(files).name !== name) throw new Error('技能名称与目录不一致');
  const body = [], directory = [];
  let offset = 0, size = 0;
  for (const [key, content] of files) {
    const filename = Buffer.from(name + '/' + key);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x800, 6);
    local.writeUInt16LE(0x21, 12); // DOS epoch, 1980-01-01
    local.writeUInt32LE(crc32(content), 14);
    local.writeUInt32LE(content.length, 18);
    local.writeUInt32LE(content.length, 22);
    local.writeUInt16LE(filename.length, 26);
    body.push(local, filename, content);

    const record = Buffer.alloc(46);
    record.writeUInt32LE(0x02014b50);
    record.writeUInt16LE(20, 4);
    local.copy(record, 6, 4);
    record.writeUInt32LE(offset, 42);
    directory.push(record, filename);
    size += record.length + filename.length;
    offset += local.length + filename.length + content.length;
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(files.size, 8);
  end.writeUInt16LE(files.size, 10);
  end.writeUInt32LE(size, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...body, ...directory, end]);
}
