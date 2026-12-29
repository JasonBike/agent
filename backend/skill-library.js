import path from 'node:path';
import { constants } from 'node:fs';
import { mkdir, mkdtemp, open, readdir, rename, rm, lstat, symlink, readlink, writeFile } from 'node:fs/promises';
import { buildSkill, parseSkill, installedSkill, exportSkillZip } from './skill-files.js';

const validName = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const lookup = async file => lstat(file).catch(error => {
  if (error.code !== 'ENOENT') throw error;
  return null;
});

function fail(message, status = 400) {
  throw Object.assign(new Error(message), { status });
}

// Only the application root and the configured data directory are trusted.
// Never descend through a user-created link (including a workspace or .agents).
async function directory(base, parts, create = false) {
  for (const part of parts) {
    base = path.join(base, part);
    if (create) await mkdir(base, { mode: 0o700 }).catch(error => {
      if (error.code !== 'EEXIST') throw error;
    });
    const info = await lookup(base);
    if (!info) return null;
    if (!info.isDirectory()) fail('技能目录不可用，请检查目录权限和符号链接。');
  }
  return base;
}

async function readRegular(file, limit) {
  const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.nlink !== 1 || info.size > limit) fail('技能包含特殊文件或超出大小限制。');
    return await handle.readFile();
  } finally {
    await handle.close();
  }
}

async function loadFiles(folder) {
  const files = new Map();
  let bytes = 9 * 1024 * 1024, entries = 0;
  async function scan(prefix, depth) {
    if (depth > 8) fail('技能目录层级过深。');
    for (const item of await readdir(path.join(folder, prefix), { withFileTypes: true })) {
      if (++entries > 512 || files.size >= 64) fail('技能文件过多。');
      const name = prefix + item.name;
      if (item.isDirectory()) await scan(name + '/', depth + 1);
      else if (item.isFile()) {
        const data = await readRegular(path.join(folder, name), bytes);
        bytes -= data.length;
        files.set(name, data);
      } else fail('技能包包含链接或特殊文件。');
    }
  }
  await scan('', 0);
  parseSkill(files);
  return files;
}

// Stage outside the discovery tree. Codex must never see half an upload.
async function install(folder, files) {
  const tmp = await mkdtemp(path.join(path.dirname(path.dirname(folder)), '.install-'));
  try {
    for (const [name, data] of files) {
      const file = path.join(tmp, name);
      await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
      await writeFile(file, data, { flag: 'wx', mode: 0o600 });
    }
    await rename(tmp, folder);
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
}

async function removeSkill(folder) {
  const tmp = await mkdtemp(path.join(path.dirname(path.dirname(folder)), '.remove-'));
  try {
    await rename(folder, path.join(tmp, 'removed'));
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
}

export function createSkillLibrary({ root, dataDirectory, rpc, isAdmin }) {
  // Serialize filesystem changes, not chats. No model/RPC call holds this lock.
  let writes = Promise.resolve();
  const refreshed = new Map();
  function invalidate() { refreshed.clear(); }

  function workspace(user, create) {
    if (!/^[a-zA-Z0-9_-]+$/.test(user.id)) fail('账号不可用。');
    return directory(dataDirectory, ['workspaces', user.id], create);
  }

  async function location(user, scope, enabled, create = false) {
    const base = scope === 'public' ? root : await workspace(user, create);
    return base && directory(base, ['.agents', enabled ? 'skills' : 'disabled-skills'], create);
  }

  function canEdit(user, scope) {
    return scope === 'personal' || (scope === 'public' && isAdmin(user));
  }

  async function entry(user, scope, name, enabled) {
    const parent = await location(user, scope, enabled);
    const folder = parent && await directory(parent, [name]);
    if (!folder) return null;
    const raw = await readRegular(path.join(folder, 'SKILL.md'), 128 * 1024);
    const skill = installedSkill(raw, await readdir(folder, { withFileTypes: true }));
    if (skill.name !== name) fail('技能目录和名称不一致。');
    return { folder, skill: { ...skill, id: scope + '-' + name, scope, enabled, editable: !skill.external && canEdit(user, scope) } };
  }

  async function find(user, id, edit = false) {
    if (typeof id !== 'string' || id.length > 73) fail('无效的技能。');
    const match = /^(public|personal)-(.+)$/.exec(id);
    if (!match || !validName.test(match[2]) || match[2].length > 64) fail('无效的技能。');
    const [, scope, name] = match;
    if (edit && !canEdit(user, scope)) fail('只有管理员可以修改公共技能。', 403);
    const result = await entry(user, scope, name, true) || await entry(user, scope, name, false);
    if (!result) fail('技能不存在或已被删除。', 404);
    if (edit && result.skill.external) fail('请在服务器上管理预装技能。', 403);
    return result;
  }

  async function list(user) {
    await writes;
    const skills = [], errors = [];
    for (const scope of ['personal', 'public']) {
      for (const enabled of [true, false]) {
        const parent = await location(user, scope, enabled);
        if (!parent) continue;
        for (const item of await readdir(parent, { withFileTypes: true })) {
          if (!item.isDirectory() || !validName.test(item.name) || item.name.length > 64) continue;
          try {
            const { skill } = await entry(user, scope, item.name, enabled);
            const { instructions, ...summary } = skill;
            skills.push(summary);
          } catch {
            errors.push(item.name + ' 的 SKILL.md 无法读取，请检查名称和格式。');
          }
        }
      }
    }
    return { skills, errors, isAdmin: isAdmin(user) };
  }

  async function read(user, id, zip = false) {
    await writes;
    const { folder, skill } = await find(user, id);
    if (skill.external) {
      if (zip) fail('预装技能暂不支持导出。', 403);
      return { skill };
    }
    const files = await loadFiles(folder);
    if (zip) return { name: skill.name, data: exportSkillZip(skill.name, files) };
    return { skill: { ...skill, files: [...files.keys()] } };
  }

  async function destination(user, scope, name, enabled, exclude) {
    for (const current of [true, false]) {
      const parent = await location(user, scope, current);
      const target = parent && path.join(parent, name);
      if (target && target !== exclude && await lookup(target)) fail('已存在同名技能，请换一个名称。', 409);
    }
    const parent = await location(user, scope, enabled, true);
    return path.join(parent, name);
  }

  async function change(user, operation, id, body) {
    if (operation === 'create') {
      const { scope, files } = body;
      if (!canEdit(user, scope)) fail('只有管理员可以新建公共技能。', 403);
      const { name } = parseSkill(files);
      if (scope === 'personal' && await entry(user, 'public', name, true))
        fail('名称与公共技能重复，请换一个名称。', 409);
      const folder = await destination(user, scope, name, true);
      await install(folder, files);
      return { skill: (await entry(user, scope, name, true)).skill };
    }

    const { folder, skill } = await find(user, id, true);
    const { scope, name, enabled } = skill;
    // Validate the entire tree before exporting, publishing or removing it.
    const files = await loadFiles(folder);
    if (operation === 'delete') {
      await removeSkill(folder);
      return {};
    }
    if (operation === 'publish') {
      if (scope !== 'personal' || !isAdmin(user)) fail('只有管理员可以发布自己的个人技能。', 403);
      const target = await destination(user, 'public', name, true);
      // Public and personal storage can be on different filesystems.
      await install(target, files);
      try {
        await removeSkill(folder);
      } catch (error) {
        await removeSkill(target);
        throw error;
      }
      return { skill: (await entry(user, 'public', name, true)).skill };
    }
    if ('enabled' in body) {
      if (typeof body.enabled !== 'boolean' || Object.keys(body).length !== 1) fail('无效的技能开关。');
      if (enabled !== body.enabled) {
        const target = await destination(user, scope, name, body.enabled, folder);
        await rename(folder, target);
      }
      return { skill: { ...skill, enabled: body.enabled } };
    }
    if (Object.keys(body).some(key => !['description', 'instructions'].includes(key))) fail('只能修改技能描述和指令。');
    const next = buildSkill({ ...skill, ...body }, files);
    const tmp = await mkdtemp(path.join(path.dirname(path.dirname(folder)), '.edit-'));
    try {
      const file = path.join(tmp, 'SKILL.md');
      await writeFile(file, next.get('SKILL.md'), { mode: 0o600 });
      await rename(file, path.join(folder, 'SKILL.md'));
    } finally {
      await rm(tmp, { recursive: true, force: true });
    }
    return { skill: (await entry(user, scope, name, enabled)).skill };
  }

  function modify(...args) {
    const job = writes.then(() => change(...args));
    writes = job.catch(() => {}).finally(invalidate);
    return job;
  }

  async function prepare(user, skillId) {
    await writes;
    const selected = skillId == null ? null : await find(user, skillId);
    if (selected && !selected.skill.enabled) fail('技能已停用，请重新选择。');
    const personal = await location(user, 'personal', true);
    const useWorkspace = process.env.BILU_USER_WORKSPACES === '1' || personal;
    const cwd = useWorkspace ? await workspace(user, true) : root;
    const shared = await location(user, 'public', true);
    if (shared && cwd !== root && !await lookup(path.join(root, '.git'))) {
      // A release tarball has no Git ancestor for native skill discovery.
      const parent = personal || await location(user, 'personal', true, true);
      const link = path.join(parent, '_bilu_public');
      const target = path.relative(parent, shared);
      await symlink(target, link, 'dir').catch(async error => {
        if (error.code !== 'EEXIST' || await readlink(link) !== target)
          fail('公共技能目录连接异常，请联系管理员。');
      });
    }
    if (!personal && !shared) return { cwd };
    // Only index the two web-managed roots. Do not advertise the operator's
    // home directory, plugins or another account's files to web clients.
    let catalog = refreshed.get(cwd);
    if (selected || !catalog) {
      const barrier = writes;
      const data = await rpc('skills/list', { cwds: [cwd], forceReload: true }, 10000).catch(() => null);
      const available = data?.data?.find(row => row.cwd === cwd)?.skills;
      if (!available) {
        if (selected) fail('Codex 暂时无法读取技能，请检查版本或稍后重试。');
        return { cwd };
      }
      catalog = new Map();
      for (const { name, path: file, enabled, description } of available) {
        if (!enabled || !validName.test(name) || name.length > 64) continue;
        const parent = [personal, shared].find(dir => dir && path.join(dir, name, 'SKILL.md') === file);
        if (parent) catalog.set(file, { name, description: description?.slice(0, 180) });
      }
      if (barrier === writes) refreshed.set(cwd, catalog);
    }
    if (selected) {
      const file = path.join(selected.folder, 'SKILL.md');
      if (!catalog.has(file)) fail('Codex 未识别此技能，请检查配置或刷新后重试。');
      return { cwd, input: { type: 'skill', name: selected.skill.name, path: file } };
    }
    return { cwd, descriptions: [...catalog.values()].filter(item => item.description).slice(0, 32) };
  }

  return { list, read, modify, prepare, invalidate };
}
