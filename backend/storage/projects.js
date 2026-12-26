import { randomUUID } from 'node:crypto';

// One project per item gives each conversation an unambiguous set of instructions.
// Composite foreign keys keep membership within the account, even on direct writes.
export function createProjectStore(db, transaction) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS projects (
      owner TEXT NOT NULL, id TEXT NOT NULL, name TEXT NOT NULL,
      instructions TEXT NOT NULL, updated INTEGER NOT NULL,
      PRIMARY KEY(owner, id)
    );
    CREATE TABLE IF NOT EXISTS project_chats (
      owner TEXT NOT NULL, item TEXT NOT NULL, project TEXT NOT NULL,
      PRIMARY KEY(owner, item),
      FOREIGN KEY(owner, item) REFERENCES conversations(owner, id) ON DELETE CASCADE,
      FOREIGN KEY(owner, project) REFERENCES projects(owner, id) ON DELETE CASCADE
    );
    CREATE TABLE IF NOT EXISTS project_files (
      owner TEXT NOT NULL, item TEXT NOT NULL, project TEXT NOT NULL,
      PRIMARY KEY(owner, item),
      FOREIGN KEY(owner, item) REFERENCES library_files(owner, id) ON DELETE CASCADE,
      FOREIGN KEY(owner, project) REFERENCES projects(owner, id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS project_chats_by_project ON project_chats(owner, project);
    CREATE INDEX IF NOT EXISTS project_files_by_project ON project_files(owner, project);
  `);
  const lookup = db.prepare('SELECT id, name, instructions FROM projects WHERE owner=? AND id=?');
  const list = db.prepare(`SELECT p.id, p.name, p.updated AS updatedAt,
    (SELECT count(*) FROM project_chats c WHERE c.owner=p.owner AND c.project=p.id) AS chats,
    (SELECT count(*) FROM project_files f WHERE f.owner=p.owner AND f.project=p.id) AS files
    FROM projects p WHERE p.owner=? ORDER BY p.updated DESC, p.id`);
  const create = db.prepare('INSERT INTO projects(owner,id,name,instructions,updated) VALUES(?,?,?,?,?)');
  const update = db.prepare('UPDATE projects SET name=?, instructions=?, updated=? WHERE owner=? AND id=?');
  const remove = db.prepare('DELETE FROM projects WHERE owner=? AND id=?');
  const chats = db.prepare(`SELECT c.id, coalesce(s.title,c.title) AS title, c.updated AS updatedAt,
    coalesce(s.archived,0) AS archived
    FROM project_chats m JOIN conversations c ON c.owner=m.owner AND c.id=m.item
    LEFT JOIN conversation_settings s ON s.conversation=c.row_id
    WHERE m.owner=? AND m.project=? ORDER BY c.updated DESC,c.id DESC LIMIT ? OFFSET ?`);
  const files = db.prepare(`SELECT f.id, f.name, f.extension, f.mime, f.size, f.origin, f.created
    FROM project_files m JOIN library_files f ON f.owner=m.owner AND f.id=m.item
    WHERE m.owner=? AND m.project=? ORDER BY f.created DESC,f.id DESC LIMIT ? OFFSET ?`);
  const availableChats = db.prepare(`SELECT c.id, coalesce(s.title,c.title) AS title, c.updated AS updatedAt,
    p.name AS currentProject FROM conversations c
    LEFT JOIN conversation_settings s ON s.conversation=c.row_id
    LEFT JOIN project_chats m ON c.owner=m.owner AND c.id=m.item
    LEFT JOIN projects p ON p.owner=m.owner AND p.id=m.project
    WHERE c.owner=? AND coalesce(m.project,'')<>? AND coalesce(s.archived,0)=0
      AND instr(lower(coalesce(s.title,c.title)),lower(?))>0
    ORDER BY c.updated DESC,c.id DESC LIMIT ? OFFSET ?`);
  const availableFiles = db.prepare(`SELECT f.id, f.name, f.extension, f.mime, f.size, f.origin, f.created,
    p.name AS currentProject FROM library_files f
    LEFT JOIN project_files m ON f.owner=m.owner AND f.id=m.item
    LEFT JOIN projects p ON p.owner=m.owner AND p.id=m.project
    WHERE f.owner=? AND coalesce(m.project,'')<>? AND instr(lower(f.name),lower(?))>0
    ORDER BY f.created DESC,f.id DESC LIMIT ? OFFSET ?`);

  function checkProject(owner, id) {
    if (id == null || id === '') return null;
    const project = typeof id === 'string' && lookup.get(owner, id);
    if (!project) throw new Error('找不到这个项目');
    return project;
  }

  function links(table, target) {
    const find = db.prepare(`SELECT p.id, p.name, p.instructions FROM ${table} m
      JOIN projects p ON p.owner=m.owner AND p.id=m.project WHERE m.owner=? AND m.item=?`);
    const exists = db.prepare(`SELECT 1 FROM ${target} WHERE owner=? AND id=?`);
    const set = db.prepare(`INSERT INTO ${table}(owner,item,project) VALUES(?,?,?)
      ON CONFLICT(owner,item) DO UPDATE SET project=excluded.project`);
    const clear = db.prepare(`DELETE FROM ${table} WHERE owner=? AND item=?`);
    return {
      find: (owner, id) => find.get(owner, id) ?? null,
      // Also called inside the conversation writer's existing transaction.
      attach(owner, id, projectId) {
        if (typeof id !== 'string' || !exists.get(owner, id)) throw new Error('找不到这条对话或文件');
        if (checkProject(owner, projectId)) set.run(owner, id, projectId);
        else clear.run(owner, id);
      },
    };
  }

  const chat = links('project_chats', 'conversations');
  const file = links('project_files', 'library_files');
  function byType(type) {
    if (type === 'chat') return chat;
    if (type === 'file') return file;
    throw new Error('请选择对话或文件');
  }

  return {
    checkProject,
    projectFor: chat.find,
    attachChat: chat.attach,
    attachFile: file.attach,
    projects(owner, type, item) {
      const current = type ? byType(type).find(owner, item) : null;
      return { projects: list.all(owner), projectId: current?.id ?? null };
    },
    projectItems(owner, id, type, offset = 0, search = null) {
      const project = checkProject(owner, id);
      if (!project) throw new Error('请选择项目');
      if (!Number.isSafeInteger(offset) || offset < 0) throw new Error('无效页码');
      const isChat = byType(type) === chat;
      const items = search === null
        ? (isChat ? chats : files).all(owner, id, 31, offset)
        : (isChat ? availableChats : availableFiles).all(owner, id, search.slice(0, 120), 31, offset);
      return { project, items: items.slice(0, 30), next: items.length > 30 ? offset + 30 : null };
    },
    assign(owner, type, item, projectId) {
      if (projectId === undefined) throw new Error('未指定项目');
      transaction(() => byType(type).attach(owner, item, projectId));
    },
    saveProject(owner, id, data) {
      const existing = checkProject(owner, id);
      if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('无效的项目设置');
      const { name = existing?.name, instructions = existing?.instructions ?? '' } = data;
      if (typeof name !== 'string' || !name.trim() || name.trim().length > 60)
        throw new Error('请输入 1 到 60 个字符的项目名称');
      if (typeof instructions !== 'string' || instructions.length > 4000)
        throw new Error('项目指令不能超过 4000 个字符');
      const project = { id: id ?? randomUUID(), name: name.trim(), instructions: instructions.trim() };
      if (id == null) create.run(owner, project.id, project.name, project.instructions, Date.now());
      else if (!update.run(project.name, project.instructions, Date.now(), owner, id).changes)
        throw new Error('找不到这个项目');
      return project;
    },
    deleteProject(owner, id) {
      if (!remove.run(owner, id).changes) throw new Error('找不到这个项目');
    },
  };
}
