export function createLibrary(db, transaction) {
  // Index retained attachments once. Reading the library never loads transcripts.
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='library_files'").get()) {
    transaction(() =>
      db.exec(`
      CREATE TABLE library_files (
        owner TEXT NOT NULL, id TEXT NOT NULL, name TEXT NOT NULL, extension TEXT NOT NULL,
        mime TEXT NOT NULL, size INTEGER NOT NULL, origin TEXT NOT NULL, created INTEGER NOT NULL,
        PRIMARY KEY (owner, id)
      );
      CREATE INDEX library_recent ON library_files(owner, created DESC, id DESC);
      INSERT OR IGNORE INTO library_files
        SELECT c.owner, a.value->>'id', a.value->>'name', lower(a.value->>'extension'),
          coalesce(a.value->>'mime',''), coalesce(a.value->>'size',0),
          CASE WHEN m.value->>'role'='assistant' THEN 'generated' ELSE 'upload' END,
          coalesce(m.value->>'createdAt',c.created)
        FROM conversations c, json_each(c.messages) m, json_each(m.value,'$.attachments') a
        WHERE json_array_length(c.stats,'$.attachments')>0 AND NOT coalesce(m.value->>'inherited',0)
        ORDER BY 8 ASC;
    `)
    );
  }
  const rememberFile = db.prepare('INSERT OR IGNORE INTO library_files VALUES (?,?,?,?,?,?,?,?)');
  const fileById = db.prepare('SELECT id,name,extension,mime,size FROM library_files WHERE owner=? AND id=?');
  const filesPage = db.prepare(`SELECT id,name,extension,mime,size,origin,created FROM library_files
    WHERE owner=? AND instr(lower(name),lower(?))>0 AND (?='' OR origin=?)
    AND (?='' OR CASE
      WHEN extension IN ('.png','.jpg','.jpeg','.gif','.webp') THEN 'image'
      WHEN extension IN ('.csv','.tsv','.xls','.xlsx') THEN 'sheet'
      WHEN extension IN ('.md','.markdown','.docx','.doc','.pdf','.txt','.rtf','.odt') THEN 'document'
      WHEN extension IN ('.html','.htm','.css','.js','.jsx','.ts','.tsx','.json','.py','.go','.java','.sql','.sh','.rs','.c','.cpp','.vue','.diff','.patch','.yaml','.yml','.xml','.swift','.kt','.php','.rb') THEN 'code'
      ELSE 'other' END=?)
    ORDER BY created DESC,id DESC LIMIT ? OFFSET ?`);
  function indexFile(owner, file, origin, created) {
    return rememberFile.run(owner, file.id, file.name, file.extension, file.mime || '', file.size || 0, origin, created).changes > 0;
  }

  return {
    indexFile,
    methods: {
      registerUpload(owner, file) {
        indexFile(owner, file, 'upload', Date.now());
      },
      file(owner, id) {
        return fileById.get(owner, id);
      },
      files(owner, { query = '', origin = '', type = '', offset = 0, limit = 30 } = {}) {
        return filesPage.all(owner, query, origin, origin, type, type, limit, offset);
      },
    },
  };
}
