export const schema = `
  PRAGMA journal_mode = WAL;
  PRAGMA busy_timeout = 5000;
  PRAGMA cache_size = -8192;
  PRAGMA temp_store = FILE;
  PRAGMA foreign_keys = ON;

  CREATE TABLE IF NOT EXISTS conversations (
    row_id INTEGER PRIMARY KEY,
    owner TEXT NOT NULL,
    id TEXT NOT NULL,
    thread TEXT,
    title TEXT NOT NULL,
    created INTEGER NOT NULL,
    updated INTEGER NOT NULL,
    revision INTEGER NOT NULL,
    messages TEXT NOT NULL,
    stats TEXT NOT NULL,
    UNIQUE (owner, id)
  );
  CREATE INDEX IF NOT EXISTS conversation_list ON conversations(owner, updated DESC, id DESC);
  CREATE INDEX IF NOT EXISTS conversation_activity ON conversations(updated DESC, row_id DESC);
  CREATE INDEX IF NOT EXISTS conversation_thread ON conversations(thread);
  CREATE VIRTUAL TABLE IF NOT EXISTS search_index USING fts5(owner UNINDEXED, content, tokenize='trigram');
  CREATE TABLE IF NOT EXISTS conversation_settings (
    conversation INTEGER PRIMARY KEY REFERENCES conversations(row_id) ON DELETE CASCADE,
    title TEXT, pinned INTEGER NOT NULL DEFAULT 0, archived INTEGER NOT NULL DEFAULT 0,
    locked INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE IF NOT EXISTS conversation_shares (
    conversation INTEGER PRIMARY KEY REFERENCES conversations(row_id) ON DELETE CASCADE,
    token TEXT NOT NULL UNIQUE, snapshot TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS reply_shares (
    conversation INTEGER NOT NULL REFERENCES conversations(row_id) ON DELETE CASCADE,
    position INTEGER NOT NULL, token TEXT NOT NULL UNIQUE, snapshot TEXT NOT NULL,
    PRIMARY KEY(conversation, position)
  );
  CREATE TABLE IF NOT EXISTS conversation_archive_jobs (
    conversation INTEGER PRIMARY KEY REFERENCES conversations(row_id) ON DELETE CASCADE,
    archived INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS deleted_conversations (
    owner TEXT NOT NULL, id TEXT NOT NULL, PRIMARY KEY (owner, id)
  );

  CREATE TABLE IF NOT EXISTS account_stats (
    owner TEXT PRIMARY KEY, conversations INTEGER NOT NULL, prompts INTEGER NOT NULL,
    attachments INTEGER NOT NULL, unmeasured INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS attachment_refs (
    owner TEXT NOT NULL, id TEXT NOT NULL, refs INTEGER NOT NULL, PRIMARY KEY (owner, id)
  );
  CREATE TABLE IF NOT EXISTS token_minutes (
    owner TEXT NOT NULL, minute INTEGER NOT NULL, total INTEGER NOT NULL, input INTEGER NOT NULL,
    cached INTEGER NOT NULL, output INTEGER NOT NULL, reasoning INTEGER NOT NULL, turns INTEGER NOT NULL,
    PRIMARY KEY (owner, minute)
  );

  CREATE TABLE IF NOT EXISTS account_limits (
    owner TEXT PRIMARY KEY, concurrency INTEGER NOT NULL, daily INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS removed_usage (
    owner TEXT NOT NULL, minute INTEGER NOT NULL, total INTEGER NOT NULL, PRIMARY KEY(owner, minute)
  );
  CREATE TABLE IF NOT EXISTS bookmarks (
    conversation INTEGER REFERENCES conversations(row_id) ON DELETE CASCADE,
    position INTEGER, excerpt TEXT, saved INTEGER, PRIMARY KEY(conversation, position)
  );
  CREATE TABLE IF NOT EXISTS title_usage (
    owner TEXT NOT NULL, minute INTEGER NOT NULL, model TEXT NOT NULL, total INTEGER NOT NULL,
    input INTEGER NOT NULL, cached INTEGER NOT NULL, output INTEGER NOT NULL, reasoning INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS title_owner_time ON title_usage(owner, minute);
  CREATE TABLE IF NOT EXISTS skill_usage (
    owner TEXT NOT NULL, minute INTEGER NOT NULL, model TEXT NOT NULL, total INTEGER NOT NULL,
    input INTEGER NOT NULL, cached INTEGER NOT NULL, output INTEGER NOT NULL, reasoning INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS skill_owner_time ON skill_usage(owner, minute);
  CREATE TABLE IF NOT EXISTS joke_calls (
    id INTEGER PRIMARY KEY, owner TEXT NOT NULL, model TEXT NOT NULL,
    started INTEGER NOT NULL, duration INTEGER, status TEXT NOT NULL,
    total INTEGER, input INTEGER, cached INTEGER, output INTEGER, reasoning INTEGER
  );
  CREATE INDEX IF NOT EXISTS joke_time ON joke_calls(started);
  CREATE INDEX IF NOT EXISTS joke_owner_time ON joke_calls(owner, started);
  CREATE TABLE IF NOT EXISTS reply_checkpoints (
    conversation INTEGER PRIMARY KEY REFERENCES conversations(row_id) ON DELETE CASCADE,
    revision INTEGER NOT NULL, owner TEXT NOT NULL, updated INTEGER NOT NULL,
    title TEXT NOT NULL, tail TEXT NOT NULL, supplements INTEGER NOT NULL, minute INTEGER NOT NULL,
    model TEXT, total INTEGER, input INTEGER, cached INTEGER, output INTEGER, reasoning INTEGER
  );
  CREATE INDEX IF NOT EXISTS checkpoint_owner ON reply_checkpoints(owner);
  CREATE TEMP VIEW live_conversations AS
    SELECT c.row_id, c.id, c.owner, c.messages, coalesce(k.updated,c.updated) AS updated, coalesce(k.title,c.title) AS title,
      CASE WHEN k.total IS NULL THEN c.stats ELSE json_insert(c.stats,
        '$.minutes[#]',json_array(k.minute,json_array(k.total,k.input,k.cached,k.output,k.reasoning,1)),
        '$.models[#]',json_array(k.minute,k.model,k.total)) END AS stats
    FROM conversations c LEFT JOIN reply_checkpoints k ON k.conversation=c.row_id;
  CREATE TEMP VIEW measured_usage AS
    SELECT owner, minute, total, input, cached, output, reasoning, 1 AS turns FROM reply_checkpoints WHERE total IS NOT NULL
    UNION ALL
    SELECT owner, minute, total, input, cached, output, reasoning, turns FROM token_minutes
    UNION ALL
    SELECT owner, started / 60000, total, input, cached, output, reasoning, 1
      FROM joke_calls WHERE total IS NOT NULL
    UNION ALL
    SELECT owner, minute, total, input, cached, output, reasoning, 1 FROM title_usage
    UNION ALL
    SELECT owner, minute, total, input, cached, output, reasoning, 1 FROM skill_usage;
`;
